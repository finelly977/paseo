import { SessionTitles } from "./session-titles.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { waitForAgentInitialization } from "./agent-loading.js";
import {
  AGENT_LIFECYCLE_STATUSES,
  type AgentLifecycleStatus,
} from "@getpaseo/protocol/agent-lifecycle";
import {
  getParentAgentIdFromLabels,
  isDelegatedAgent,
  PARENT_AGENT_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import type { Logger } from "pino";
import { z } from "zod";
import {
  assertOrchestrationProvider,
  buildPrimaryOrchestrationPrompt,
} from "./orchestration-presets.js";
import { composeSystemPromptParts } from "./system-prompt.js";
import type { OrchestrationPreset, CodexProviderInjection } from "@getpaseo/protocol/messages";
import type { TerminalManager } from "../../terminal/terminal-manager.js";

import {
  getAgentStreamEventTurnId,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentCreateSessionOptions,
  type AgentResumeSessionOptions,
  type AgentFeature,
  type AgentLaunchContext,
  type AgentSlashCommand,
  type AgentMode,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentPermissionResult,
  type AgentPersistenceHandle,
  type AgentProviderNotice,
  type AgentPromptInput,
  type AgentProvider,
  type AgentRunOptions,
  type AgentSteerOptions,
  type AgentRunResult,
  type AgentSession,
  type AgentSessionConfig,
  type SteerResult,
  type AgentStreamEvent,
  type AgentTimelineItem,
  type AgentUsage,
  type AgentRuntimeInfo,
  type ForkProviderSessionContext,
  type ForkProviderSessionInput,
  type ImportedProviderSession,
  type ImportedTimelineEntry,
  type ImportableProviderSession,
  type ListImportableSessionsOptions,
} from "./agent-sdk-types.js";
import { buildArchivedAgentRecord, type ArchivedStoredAgentRecord } from "./agent-archive.js";
import type { StoredAgentRecord, AgentStorage } from "./agent-storage.js";
import type { AgentOwner } from "./agent-owner.js";
import {
  InMemoryAgentTimelineStore,
  type SeedAgentTimelineOptions,
} from "./agent-timeline-store.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineCursor,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
} from "./agent-timeline-store-types.js";
import { DurableTimelineBuffer, type DurableTimelineTimers } from "./durable-timeline-buffer.js";
import { reconcileProviderHistory, locateHistoryPreviewRows } from "./history-reconciliation.js";
import {
  AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
  AgentStreamCoalescer,
} from "./agent-stream-coalescer.js";
import { limitAgentTimelineItemContent } from "./agent-timeline-content.js";
import {
  AgentRunState,
  type ForegroundTurnWaiter,
  type PendingForegroundRun,
} from "./agent-run-state.js";
import { getAgentProviderDefinition } from "@getpaseo/protocol/provider-manifest";
import { withoutAgyPrefix } from "./providers/agy-rewind-prefix-store.js";
import { invokeRewindCapability, type RewindMode } from "./rewind/rewind.js";
import { isSystemInjectedEnvelope } from "./agent-prompt.js";
import { stripInternalPaseoMcpServer, withRuntimePaseoMcpServer } from "./runtime-mcp-config.js";
import { resolveCreateAgentTitles } from "./create-agent-title.js";
import type { PaseoToolCatalogFactory } from "./tools/types.js";
import {
  ProviderSubagentStore,
  type ProviderSubagentDescriptor,
  type ProviderSubagentStoreEvent,
} from "./provider-subagents/store.js";

const RELOAD_SESSION_CLOSE_TIMEOUT_MS = 3_000;
interface PendingAgentReload {
  overrides: Partial<AgentSessionConfig> | undefined;
  rehydrateFromDisk: boolean;
  promise: Promise<ManagedAgent>;
}
const INTERRUPT_SESSION_TIMEOUT_MS = 2_000;
const STORED_AGENT_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

type TimeoutResult = "completed" | "timed_out";

export class AgentManagerShuttingDownError extends Error {
  constructor() {
    super("Agent manager is shutting down");
    this.name = "AgentManagerShuttingDownError";
  }
}

export class AgentRunCancellationError extends Error {
  constructor(agentId: string, action: "reload" | "replace" | "rewind" | "stop") {
    super(
      `Cannot ${action} agent ${agentId} because its active run cancellation was not acknowledged`,
    );
    this.name = "AgentRunCancellationError";
  }
}

export type AgentRunCancellationResult =
  | { status: "not_running" }
  | { status: "settled" }
  | { status: "refused" };

interface PreparedSessionConfig {
  storedConfig: AgentSessionConfig;
  launchConfig: AgentSessionConfig;
  launchEnv?: Record<string, string>;
}

interface NormalizeConfigOptions {
  resolveDefaultModel?: boolean;
  env?: Record<string, string>;
}

interface TimeoutOptions {
  operation: Promise<void>;
  timeoutMs: number;
  onLateError?: (error: unknown) => void;
}

function formatProviderList(providers: readonly string[]): string {
  return providers.length > 0 ? providers.join(", ") : "none";
}

function isMetadataRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function applyCodexProviderInjection(
  config: AgentSessionConfig,
  injection: CodexProviderInjection,
): AgentSessionConfig {
  if (config.provider !== "codex") {
    throw new Error("Codex 服务商注入只能用于 Codex 会话");
  }

  const existingCodexConfig = config.extra?.codex ?? {};
  const existingDefinitionsValue = existingCodexConfig.model_providers;
  if (existingDefinitionsValue !== undefined && !isMetadataRecord(existingDefinitionsValue)) {
    throw new Error("Codex 会话中的 model_providers 必须是对象");
  }
  const existingDefinitions = existingDefinitionsValue ?? {};

  return {
    ...config,
    extra: {
      ...config.extra,
      codex: {
        ...existingCodexConfig,
        model_provider: injection.modelProvider,
        model_providers: {
          ...existingDefinitions,
          [injection.modelProvider]: injection.definition,
        },
      },
    },
  };
}

function switchOrchestrationConfig<
  T extends {
    orchestrationRoleId?: string | null;
    orchestrationBaseSystemPrompt?: string;
    systemPrompt?: string | null;
  },
>(current: T, labels: Record<string, string>, presetId: string | null) {
  const config = { ...current, orchestrationPresetId: presetId ?? undefined };
  if (!current.orchestrationRoleId) return { config, labels };
  // 用户显式切换后，当前会话接受新的主角色。父子关系不变，旧辅角色的定位不再参与冷启动。
  const retainedLabels = { ...labels };
  for (const key of [
    "paseo.orchestrationRoleId",
    "paseo.orchestrationRoleName",
    "paseo.orchestrationPresetId",
  ])
    delete retainedLabels[key];
  return {
    config: {
      ...config,
      systemPrompt: current.orchestrationBaseSystemPrompt,
      orchestrationRoleId: undefined,
      orchestrationRoleName: undefined,
      orchestrationBaseSystemPrompt: undefined,
    },
    labels: retainedLabels,
  };
}

function buildStoredAgentConfig(record: StoredAgentRecord): AgentSessionConfig {
  const config: AgentSessionConfig = {
    provider: record.provider,
    cwd: record.cwd,
  };
  if (!record.config) {
    return config;
  }
  if (record.config.modeId != null) config.modeId = record.config.modeId;
  if (record.config.model != null) config.model = record.config.model;
  if (record.config.thinkingOptionId != null) {
    config.thinkingOptionId = record.config.thinkingOptionId;
  }
  if (record.config.featureValues != null) {
    config.featureValues = record.config.featureValues;
  }
  if (record.config.orchestrationBaseSystemPrompt !== undefined)
    config.orchestrationBaseSystemPrompt = record.config.orchestrationBaseSystemPrompt;
  if (record.config.orchestrationPresetId != null)
    config.orchestrationPresetId = record.config.orchestrationPresetId;
  if (record.config.orchestrationRoleId != null)
    config.orchestrationRoleId = record.config.orchestrationRoleId;
  if (record.config.orchestrationRoleName != null)
    config.orchestrationRoleName = record.config.orchestrationRoleName;
  if (record.config.codexProviderInjectionId != null) {
    config.codexProviderInjectionId = record.config.codexProviderInjectionId;
  }
  if (record.config.extra != null) config.extra = record.config.extra;
  if (record.config.systemPrompt != null) {
    config.systemPrompt = record.config.systemPrompt;
  }
  if (record.config.mcpServers != null) config.mcpServers = record.config.mcpServers;
  return stripInternalPaseoMcpServer(config);
}

export { AGENT_LIFECYCLE_STATUSES, type AgentLifecycleStatus };
export type {
  AgentTimelineCursor,
  AgentTimelineFetchDirection,
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineWindow,
} from "./agent-timeline-store-types.js";

export type AgentManagerEvent =
  | { type: "agent_metadata"; agentId: string; record: StoredAgentRecord }
  | { type: "agent_state"; agent: ManagedAgent }
  | { type: "provider_subagent"; event: ProviderSubagentStoreEvent }
  | { type: "timeline_replacement"; agentId: string; epoch: string; rebase?: HistoryPreviewRebase }
  | {
      type: "agent_stream";
      agentId: string;
      event: AgentStreamEvent;
      seq?: number;
      epoch?: string;
      timestamp?: string;
    };

export type AgentSubscriber = (event: AgentManagerEvent) => void;

export interface SubscribeOptions {
  agentId?: string;
  replayState?: boolean;
}

interface HydrateTimelineOptions {
  force?: boolean;
  broadcast?: boolean | (() => boolean);
  broadcastTimeline?: boolean | (() => boolean);
  emitReplacement?: boolean;
}

interface HistoryPreviewRebase {
  previousEpoch: string;
  minSeq: number;
  positions: Array<{ previousSeq: number; seq: number }>;
}

interface ProgressiveHistoryLoad {
  run: () => Promise<void>;
  promise: Promise<void> | null;
  error: Error | null;
}

export type ImportablePersistedAgentQueryOptions = ListImportableSessionsOptions & {
  /**
   * When set, only providers in this set are scanned, in addition to the
   * built-in importable allowlist + enabled + non-derived rules.
   */
  providerFilter?: Set<string>;
};

export interface ManagedImportableProviderSession extends ImportableProviderSession {
  provider: AgentProvider;
}

export type AgentAttentionCallback = (params: {
  agentId: string;
  provider: AgentProvider;
  reason: "finished" | "error" | "permission";
}) => void;

export type AgentArchivedCallback = (agentId: string) => Promise<void> | void;

export interface ProviderAvailability {
  provider: AgentProvider;
  available: boolean;
  error: string | null;
}

interface AgentManagerRescueTimeouts {
  reloadSessionCloseMs?: number;
  interruptSessionMs?: number;
}

interface ProviderEnabledFlag {
  enabled: boolean;
  derivedFromProviderId?: string | null;
}
type ProviderEnabledMap = Partial<Record<AgentProvider, ProviderEnabledFlag>>;
type ProviderClientMap = Partial<Record<AgentProvider, AgentClient>>;

export interface CreateAgentOptions {
  labels?: Record<string, string>;
  initialPrompt?: string;
  env?: Record<string, string>;
  persistSession?: boolean;
  initialTitle?: string | null;
  // undefined is an explicit decision: the agent never appears in the sidebar.
  workspaceId: string | undefined;
  owner?: AgentOwner;
}

export interface AgentManagerOptions {
  clients?: ProviderClientMap;
  providerDefinitions?: ProviderEnabledMap;
  idFactory?: () => string;
  registry?: AgentStorage;
  onAgentAttention?: AgentAttentionCallback;
  onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  durableTimelineStore?: AgentTimelineStore;
  terminalManager?: TerminalManager | null;
  mcpBaseUrl?: string;
  mcpAuthToken?: string;
  paseoToolsEnabled?: boolean;
  paseoToolCatalogFactory?: PaseoToolCatalogFactory;
  appendSystemPrompt?: string;
  resolveOrchestrationPreset?: (presetId: string) => OrchestrationPreset | undefined;
  resolveCodexProviderInjection?: (id: string) => CodexProviderInjection | null;
  agentStreamCoalesceWindowMs?: number;
  durableTimelineCoalesceWindowMs?: number;
  durableTimelineTimers?: DurableTimelineTimers;
  rescueTimeouts?: AgentManagerRescueTimeouts;
  beforeSteerUnavailableFallback?: (input: {
    agentId: string;
    expectedTurnId: string;
  }) => Promise<void>;
  logger: Logger;
}

export type ActiveTurnSteerDispatchResult =
  | { status: "inactive" | "steered" }
  | { status: "replaced"; iterator: AsyncGenerator<AgentStreamEvent> };

function stripSteerOptions(options?: AgentSteerOptions): AgentRunOptions | undefined {
  if (!options) return undefined;
  const { clearPendingPermissions: _, ...runOptions } = options;
  return runOptions;
}

export interface WaitForAgentOptions {
  signal?: AbortSignal;
  waitForActive?: boolean;
}

export interface WaitForAgentResult {
  status: AgentLifecycleStatus;
  permission: AgentPermissionRequest | null;
  lastMessage: string | null;
}

export interface WaitForAgentStartOptions {
  signal?: AbortSignal;
}

type AttentionState =
  | { requiresAttention: false }
  | {
      requiresAttention: true;
      attentionReason: "finished" | "error" | "permission";
      attentionTimestamp: Date;
    };

function resolveInitialAttention(input: AttentionState | undefined): AttentionState {
  if (input == null || !input.requiresAttention) {
    return { requiresAttention: false };
  }
  return {
    requiresAttention: true,
    attentionReason: input.attentionReason,
    attentionTimestamp: new Date(input.attentionTimestamp),
  };
}

function resolveStoredAttention(record: StoredAgentRecord): AttentionState {
  if (record.requiresAttention !== true) {
    return { requiresAttention: false };
  }
  if (!record.attentionReason || !record.attentionTimestamp) {
    throw new Error(`智能体 ${record.id} 的注意状态不完整`);
  }

  const attentionTimestamp = new Date(record.attentionTimestamp);
  if (Number.isNaN(attentionTimestamp.getTime())) {
    throw new Error(`智能体 ${record.id} 的注意时间无效`);
  }
  return {
    requiresAttention: true,
    attentionReason: record.attentionReason,
    attentionTimestamp,
  };
}

interface StreamEventFlags {
  shouldDispatchEvent: boolean;
  shouldNotifyWaiters: boolean;
}

type ActiveTurnTerminalDisposition = "closed_current" | "stale" | "untracked";

interface HandleStreamEventOptions {
  fromHistory?: boolean;
}

interface ManagedAgentBase {
  id: string;
  provider: AgentProvider;
  cwd: string;
  /**
   * Workspace this agent belongs to, stamped at creation. Independent of cwd:
   * cwd answers "where does it run", workspaceId answers "which workspace owns it".
   * Null/undefined for legacy agents created before ownership stamping.
   */
  workspaceId?: string;
  owner?: AgentOwner;
  capabilities: AgentCapabilityFlags;
  config: AgentSessionConfig;
  runtimeInfo?: AgentRuntimeInfo;
  createdAt: Date;
  updatedAt: Date;
  availableModes: AgentMode[];
  features?: AgentFeature[];
  currentModeId: string | null;
  pendingPermissions: Map<string, AgentPermissionRequest>;
  bufferedPermissionResolutions: Map<
    string,
    Extract<AgentStreamEvent, { type: "permission_resolved" }>
  >;
  inFlightPermissionResponses: Set<string>;
  pendingReplacement: boolean;
  persistence: AgentPersistenceHandle | null;
  historyPrimed: boolean;
  lastUserMessageAt: Date | null;
  activeTurnId: string | null;
  activeTurnStartedAt: Date | null;
  lastUsage?: AgentUsage;
  lastError?: string;
  attention: AttentionState;
  foregroundTurnWaiters: Set<ForegroundTurnWaiter>;
  finalizedForegroundTurnIds: Set<string>;
  unsubscribeSession: (() => void) | null;
  /**
   * Internal agents are hidden from listings and don't trigger notifications.
   */
  internal?: boolean;
  /**
   * User-defined labels for categorizing agents (e.g., { surface: "workspace" }).
   */
  labels: Record<string, string>;
}

type ManagedAgentWithSession = ManagedAgentBase & {
  session: AgentSession;
};

type ManagedAgentInitializing = ManagedAgentWithSession & {
  lifecycle: "initializing";
  activeForegroundTurnId: null;
};

type ManagedAgentIdle = ManagedAgentWithSession & {
  lifecycle: "idle";
  activeForegroundTurnId: null;
};

type ManagedAgentRunning = ManagedAgentWithSession & {
  lifecycle: "running";
  activeForegroundTurnId: string | null;
};

type ManagedAgentError = ManagedAgentWithSession & {
  lifecycle: "error";
  activeForegroundTurnId: null;
  lastError: string;
};

type ManagedAgentClosed = ManagedAgentBase & {
  lifecycle: "closed";
  session: null;
  activeForegroundTurnId: null;
};

export type ManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError
  | ManagedAgentClosed;

export interface AgentMetricsSnapshot {
  total: number;
  subscriptionCount: number;
  byLifecycle: Record<string, number>;
  withActiveForegroundTurn: number;
  timelineStats: {
    totalItems: number;
    maxItemsPerAgent: number;
  };
}

export interface IdleAgentCollectionEntry {
  agentId: string;
  provider: AgentProvider;
  sessionId?: string;
}

export interface IdleAgentCollectionFailure extends IdleAgentCollectionEntry {
  error: unknown;
}

export interface IdleAgentCollectionResult {
  collected: IdleAgentCollectionEntry[];
  failures: IdleAgentCollectionFailure[];
}

type ActiveManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError;

type LiveManagedAgent = ActiveManagedAgent;
type AgentLabelPatch = Record<string, string | null>;

function attachManagedTurnIdentity(
  agent: ActiveManagedAgent,
  event: AgentStreamEvent,
  fromHistory: boolean,
): { event: AgentStreamEvent; turnId: string | undefined } {
  const existingTurnId = getAgentStreamEventTurnId(event);
  if (fromHistory || existingTurnId !== undefined) {
    return { event, turnId: existingTurnId };
  }
  switch (event.type) {
    case "turn_started": {
      const turnId =
        agent.activeForegroundTurnId ?? agent.activeTurnId ?? `autonomous-${randomUUID()}`;
      return { event: { ...event, turnId }, turnId };
    }
    case "turn_completed":
    case "turn_failed":
    case "turn_canceled": {
      const turnId = agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
      return turnId ? { event: { ...event, turnId }, turnId } : { event, turnId };
    }
    case "timeline": {
      // Live provider items belong to the foreground turn that owns their dispatch.
      // History deliberately keeps absent IDs so old persisted rows retain legacy grouping.
      const turnId = agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
      return turnId ? { event: { ...event, turnId }, turnId } : { event, turnId };
    }
    default:
      return { event, turnId: undefined };
  }
}

function limitAgentStreamEventContent(event: AgentStreamEvent): AgentStreamEvent {
  return event.type === "timeline"
    ? { ...event, item: limitAgentTimelineItemContent(event.item) }
    : event;
}
interface WriteLabelsResult {
  record: StoredAgentRecord | null;
  live: boolean;
}

interface AgentMetadataPatch {
  title?: string;
  labels?: AgentLabelPatch;
}

function attachPersistenceCwd(
  handle: AgentPersistenceHandle | null,
  cwd: string,
): AgentPersistenceHandle | null {
  if (!handle) {
    return null;
  }
  return {
    ...handle,
    metadata: {
      ...handle.metadata,
      cwd,
    },
  };
}

interface SubscriptionRecord {
  callback: AgentSubscriber;
  agentId: string | null;
}

interface SteerEventBarrier {
  events: AgentStreamEvent[];
}

const BUSY_STATUSES: Set<AgentLifecycleStatus> = new Set(["initializing", "running"]);
const AgentIdSchema = z.guid();

function isAgentBusy(status: AgentLifecycleStatus): boolean {
  return BUSY_STATUSES.has(status);
}

function submittedPromptText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  return prompt
    .flatMap((block) => (block.type === "text" && !("mimeType" in block) ? [block.text] : []))
    .join("\n")
    .trim();
}

function isTurnTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  );
}

function abortMessage(reason: unknown, fallbackMessage: string): string {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  return fallbackMessage;
}

function createAbortError(signal: AbortSignal | undefined, fallbackMessage: string): Error {
  const message = abortMessage(signal?.reason, fallbackMessage);
  return Object.assign(new Error(message), { name: "AbortError" });
}

function validateAgentId(agentId: string, source: string): string {
  const result = AgentIdSchema.safeParse(agentId);
  if (!result.success) {
    throw new Error(`${source}: agentId must be a UUID`);
  }
  return result.data;
}

function applyLabelPatch(
  labels: Record<string, string>,
  patch: AgentLabelPatch,
): Record<string, string> {
  const nextLabels = { ...labels };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete nextLabels[key];
    } else {
      nextLabels[key] = value;
    }
  }
  return nextLabels;
}

function buildExplicitTimelineSeedForRegister(
  now: Date,
  options:
    | {
        timeline?: AgentTimelineItem[];
        timelineRows?: AgentTimelineRow[];
        timelineNextSeq?: number;
        createdAt?: Date;
        updatedAt?: Date;
      }
    | undefined,
): SeedAgentTimelineOptions | null {
  const hasTimeline = Boolean(options?.timeline?.length);
  const hasTimelineRows = Boolean(options?.timelineRows?.length);
  const hasTimelineNextSeq = options?.timelineNextSeq !== undefined;
  if (!hasTimeline && !hasTimelineRows && !hasTimelineNextSeq) {
    return null;
  }
  return {
    items: options?.timeline,
    rows: options?.timelineRows,
    nextSeq: options?.timelineNextSeq,
    timestamp: (options?.updatedAt ?? options?.createdAt ?? now).toISOString(),
  };
}

function buildImportedTimelineRows(entries: readonly ImportedTimelineEntry[]): AgentTimelineRow[] {
  const rows: AgentTimelineRow[] = [];
  for (const entry of entries) {
    if (entry.item.type === "user_message" && isSystemInjectedEnvelope(entry.item.text)) {
      continue;
    }
    rows.push({
      seq: rows.length + 1,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      ...(entry.turnId ? { turnId: entry.turnId } : {}),
      item: limitAgentTimelineItemContent(entry.item),
    });
  }
  return rows;
}

function formatForkedTitle(sourceTitle: string | null | undefined): string | undefined {
  const trimmed = sourceTitle?.trim();
  if (!trimmed) return undefined;
  return trimmed.endsWith("(分叉)") ? trimmed : `${trimmed} (分叉)`;
}

function resolveImportedAgentTitle(
  config: AgentSessionConfig,
  timelineRows: readonly AgentTimelineRow[],
): string | null {
  const initialPrompt = getFirstUserMessageTextFromRows(timelineRows);
  if (!initialPrompt) {
    return null;
  }
  const { explicitTitle, provisionalTitle } = resolveCreateAgentTitles({
    configTitle: config.title,
    initialPrompt,
  });
  return explicitTitle ?? provisionalTitle ?? null;
}

function getFirstUserMessageTextFromRows(rows: readonly AgentTimelineRow[]): string | null {
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "user_message") {
      continue;
    }
    const text = item.text.trim();
    if (text) {
      return text;
    }
  }
  return null;
}

export class AgentManager {
  private sessionTitles: SessionTitles | null = null;
  private titleRefresh: Promise<void> | null = null;

  private getSessionTitles(): SessionTitles {
    if (this.sessionTitles) return this.sessionTitles;
    this.sessionTitles = new SessionTitles({
      storage: this.requireRegistry(),
      canRename: (provider) =>
        this.requireClient(provider).capabilities.supportsSessionRename === true,
      readNative: async (record) => (await this.readNativeSessionTitle(record.id)).title,
      renameNative: async (record, title) => {
        this.requireEnabledProvider(record.provider);
        const client = this.requireClient(record.provider);
        if (client.renameNativeSessionTitle && record.persistence) {
          await client.renameNativeSessionTitle({ handle: record.persistence, title });
          return;
        }
        const agent = await ensureAgentLoaded(record.id, {
          agentManager: this,
          agentStorage: this.requireRegistry(),
          logger: this.logger,
        });
        if (!agent.session?.renameSessionTitle) throw new Error("该智能体运行时不支持原生改名。");
        if (agent.persistence?.sessionId !== record.persistence?.sessionId)
          throw new Error("原生会话身份已变化，请重新操作。");
        await agent.session.renameSessionTitle(title);
      },
      changed: async (record) => {
        const live = this.agents.get(record.id);
        if (live) {
          live.updatedAt = new Date(record.updatedAt);
          this.emitState(live, { persist: false });
          return;
        }
        this.dispatch({ type: "agent_metadata", agentId: record.id, record });
      },
    });
    return this.sessionTitles;
  }

  async refreshAgentSessionTitle(agentId: string): Promise<void> {
    if (!this.registry) return;
    const agent = this.agents.get(agentId);
    if (!agent?.session.getSessionTitle) return;
    const snapshot = await this.registry.get(agentId);
    if (!snapshot) return;
    const title = await agent.session.getSessionTitle();
    await this.getSessionTitles().synchronize(snapshot, title);
  }

  async readNativeSessionTitle(
    agentId: string,
  ): Promise<{ title: string | null; supported: boolean; sessionId: string | null }> {
    const record = await this.requireRegistry().get(agentId);
    if (!record) throw new Error("会话不存在。");
    const supported =
      this.requireClient(record.provider).capabilities.supportsSessionRename === true;
    if (!record.persistence || !supported)
      return { title: null, supported, sessionId: record.persistence?.sessionId ?? null };
    this.requireEnabledProvider(record.provider);
    const client = this.requireClient(record.provider);
    if (client.getNativeSessionTitle) {
      return {
        title: await client.getNativeSessionTitle(record.persistence),
        supported,
        sessionId: record.persistence.sessionId,
      };
    }
    const agent = await ensureAgentLoaded(agentId, {
      agentManager: this,
      agentStorage: this.requireRegistry(),
      logger: this.logger,
    });
    if (!agent.session?.getSessionTitle) throw new Error("该运行时无法读取原生会话名称。");
    return {
      title: await agent.session.getSessionTitle(),
      supported,
      sessionId: record.persistence.sessionId,
    };
  }

  refreshNativeSessionTitles(): Promise<void> {
    if (!this.registry) return Promise.resolve();
    if (this.titleRefresh) return this.titleRefresh;
    const refresh = this.refreshNativeSessionTitlesInternal();
    this.titleRefresh = refresh;
    return refresh.finally(() => {
      if (this.titleRefresh === refresh) this.titleRefresh = null;
    });
  }

  private async refreshNativeSessionTitlesInternal(): Promise<void> {
    const records = await this.requireRegistry().list();
    const providers = new Set(
      records
        .filter((record) => !record.internal && record.persistence)
        .map((record) => record.provider),
    );
    // 目录探测可能启动 CLI；顺序扫描避免打开应用时同时启动所有提供方。
    for (const provider of providers) {
      const client = this.clients.get(provider);
      if (!client?.listImportableSessions || this.providerEnabled.get(provider) === false) continue;
      try {
        const sessions = await client.listImportableSessions();
        const byId = new Map(sessions.map((session) => [session.providerHandleId, session]));
        for (const record of records) {
          if (record.provider !== provider || !record.persistence || record.internal) continue;
          const handle = record.persistence;
          const nativeId =
            typeof handle.nativeHandle === "string" ? handle.nativeHandle : handle.sessionId;
          const session = byId.get(nativeId) ?? byId.get(handle.sessionId);
          if (session) await this.getSessionTitles().synchronize(record, session.title);
        }
      } catch (error) {
        this.logger.error({ err: error, provider }, "Failed to synchronize native session titles");
      }
    }
  }
  private readonly clients = new Map<AgentProvider, AgentClient>();
  private readonly providerEnabled = new Map<AgentProvider, boolean>();
  private readonly agents = new Map<string, LiveManagedAgent>();
  private readonly timelineStore = new InMemoryAgentTimelineStore();
  private readonly progressiveHistoryLoads = new Map<string, ProgressiveHistoryLoad>();
  private readonly completeNativeHistories = new WeakSet<AgentSession>();
  private readonly nativeHistoryCommits = new WeakMap<AgentSession, Promise<void>>();
  private readonly nativeTimelineWrites = new WeakMap<AgentSession, Promise<void>>();
  private readonly historyPreviewRebases = new Map<
    string,
    HistoryPreviewRebase & { epoch: string }
  >();
  private readonly providerSubagents = new ProviderSubagentStore();
  private readonly providerSubagentReads = new WeakMap<AgentSession, Map<string, Promise<void>>>();
  private readonly providerSubagentStatusReads = new WeakMap<AgentSession, Promise<void>>();
  private readonly agentsAwaitingInitialSnapshotPersist = new Set<string>();
  private readonly sessionEventTails = new Map<string, Promise<void>>();
  private readonly steerEventBarriers = new Map<string, SteerEventBarrier>();
  private readonly foregroundMutationTails = new Map<string, Promise<void>>();
  private readonly runs = new AgentRunState();
  private readonly subscribers = new Set<SubscriptionRecord>();
  private readonly idFactory: () => string;
  private readonly registry?: AgentStorage;
  private readonly durableTimelineStore?: AgentTimelineStore;
  private readonly durableTimelineBuffer?: DurableTimelineBuffer;
  private readonly previousStatuses = new Map<string, AgentLifecycleStatus>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly durableTimelineUpdates = new Map<string, Set<Promise<void>>>();
  private readonly agentRegistrationTasks = new Set<Promise<void>>();
  private readonly inFlightAgentCloses = new Map<string, Promise<void>>();
  private readonly inFlightRuntimeReleases = new Map<string, Promise<void>>();
  private readonly runtimeReleaseVersions = new Map<string, number>();
  private readonly pendingAgentReloads = new Map<string, PendingAgentReload>();
  private readonly agentStreamCoalescer: AgentStreamCoalescer;
  private mcpBaseUrl: string | null;
  private readonly mcpAuthToken: string | null;
  private paseoToolsEnabled = true;
  private paseoToolCatalogFactory: PaseoToolCatalogFactory | null = null;
  private appendSystemPrompt: string;
  private onAgentAttention?: AgentAttentionCallback;
  private onAgentArchived?: AgentArchivedCallback;
  private onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  private logger: Logger;
  private readonly rescueTimeouts: Required<AgentManagerRescueTimeouts>;
  private readonly beforeSteerUnavailableFallback?: AgentManagerOptions["beforeSteerUnavailableFallback"];
  private readonly resolveOrchestrationPreset?: AgentManagerOptions["resolveOrchestrationPreset"];
  private readonly resolveCodexProviderInjection?: AgentManagerOptions["resolveCodexProviderInjection"];
  private acceptingAgentRegistrations = true;

  constructor(options: AgentManagerOptions) {
    this.idFactory = options?.idFactory ?? (() => randomUUID());
    this.registry = options?.registry;
    this.durableTimelineStore = options?.durableTimelineStore;
    this.onAgentAttention = options?.onAgentAttention;
    this.onWorkspaceStateMayHaveChanged = options?.onWorkspaceStateMayHaveChanged;
    this.mcpBaseUrl = options?.mcpBaseUrl ?? null;
    this.mcpAuthToken = options?.mcpAuthToken ?? null;
    this.configurePaseoTools(options);
    this.appendSystemPrompt = options.appendSystemPrompt ?? "";
    this.resolveOrchestrationPreset = options.resolveOrchestrationPreset;
    this.resolveCodexProviderInjection = options.resolveCodexProviderInjection;
    this.logger = options.logger.child({ module: "agent", component: "agent-manager" });
    this.durableTimelineBuffer = this.createDurableTimelineBuffer(options);
    this.rescueTimeouts = {
      reloadSessionCloseMs:
        options.rescueTimeouts?.reloadSessionCloseMs ?? RELOAD_SESSION_CLOSE_TIMEOUT_MS,
      interruptSessionMs:
        options.rescueTimeouts?.interruptSessionMs ?? INTERRUPT_SESSION_TIMEOUT_MS,
    };
    this.beforeSteerUnavailableFallback = options.beforeSteerUnavailableFallback;
    this.agentStreamCoalescer = new AgentStreamCoalescer({
      windowMs: options.agentStreamCoalesceWindowMs ?? AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
      timers: { setTimeout, clearTimeout },
      onFlush: ({ agentId, item, provider, turnId }) => {
        const event = this.recordAndDispatchTimelineItem(agentId, item, provider, turnId);
        this.notifyForegroundTurnWaiters(agentId, event);
      },
    });
    this.updateProviderRegistry({
      providerDefinitions: options.providerDefinitions ?? {},
      clients: options.clients ?? {},
    });
  }

  private createDurableTimelineBuffer(
    options: AgentManagerOptions,
  ): DurableTimelineBuffer | undefined {
    if (!this.durableTimelineStore) return undefined;
    return new DurableTimelineBuffer(
      this.durableTimelineStore,
      options.durableTimelineCoalesceWindowMs ?? 350,
      options.durableTimelineTimers ?? { setTimeout, clearTimeout },
      (agentId, error) => {
        this.logger.error({ err: error, agentId }, "Failed to persist queued timeline rows");
      },
    );
  }

  private configurePaseoTools(options: AgentManagerOptions): void {
    this.paseoToolsEnabled = options.paseoToolsEnabled ?? true;
    this.paseoToolCatalogFactory = options.paseoToolCatalogFactory ?? null;
  }

  registerClient(provider: AgentProvider, client: AgentClient): void {
    this.clients.set(provider, client);
  }

  supportsClaudePlugins(): boolean {
    return this.clients.get("claude")?.claudePlugins !== undefined;
  }
  getClaudePlugins() {
    const service = this.clients.get("claude")?.claudePlugins;
    if (!service)
      throw new Error("当前主机没有可用的 Claude Code 插件市场，请启用并更新 Claude Code");
    return service;
  }

  supportsCodexPlugins(): boolean {
    return this.clients.get("codex")?.codexPlugins !== undefined;
  }

  getCodexPlugins() {
    const service = this.clients.get("codex")?.codexPlugins;
    if (!service) throw new Error("当前主机没有可用的 Codex 插件市场，请启用并更新 Codex");
    return service;
  }

  updateProviderRegistry(input: {
    providerDefinitions: ProviderEnabledMap;
    clients: ProviderClientMap;
  }): void {
    this.providerEnabled.clear();
    for (const [provider, definition] of Object.entries(input.providerDefinitions)) {
      if (definition) {
        this.providerEnabled.set(provider, definition.enabled);
      }
    }

    this.clients.clear();
    for (const [provider, client] of Object.entries(input.clients)) {
      if (client) {
        this.clients.set(provider, client);
      }
    }
  }

  getRegisteredProviderIds(): AgentProvider[] {
    return Array.from(this.clients.keys());
  }

  setAgentAttentionCallback(callback: AgentAttentionCallback): void {
    this.onAgentAttention = callback;
  }

  setAgentArchivedCallback(callback: AgentArchivedCallback): void {
    this.onAgentArchived = callback;
  }

  setMcpBaseUrl(url: string | null): void {
    this.mcpBaseUrl = url;
  }

  prepareForShutdown(): void {
    this.acceptingAgentRegistrations = false;
  }

  setPaseoToolsEnabled(enabled: boolean): void {
    this.paseoToolsEnabled = enabled;
  }

  setPaseoToolCatalogFactory(factory: PaseoToolCatalogFactory | null): void {
    this.paseoToolCatalogFactory = factory;
  }

  /**
   * Capability token the daemon's own MCP clients must present to the Agent MCP
   * endpoint when a daemon password is configured. Read by the per-client
   * session to authenticate its own MCP connection. Stays in the daemon — never
   * sent to remote clients.
   */
  getMcpAuthToken(): string | null {
    return this.mcpAuthToken;
  }

  setAppendSystemPrompt(prompt: string | null | undefined): void {
    this.appendSystemPrompt = prompt ?? "";
  }

  public getMetricsSnapshot(): AgentMetricsSnapshot {
    const byLifecycle: Record<string, number> = {};
    let withActiveForegroundTurn = 0;
    let totalItems = 0;
    let maxItemsPerAgent = 0;

    for (const agent of this.agents.values()) {
      byLifecycle[agent.lifecycle] = (byLifecycle[agent.lifecycle] ?? 0) + 1;

      if (agent.activeForegroundTurnId !== null) {
        withActiveForegroundTurn++;
      }

      if (!this.timelineStore.has(agent.id)) {
        continue;
      }

      const len = this.timelineStore.getItems(agent.id).length;
      totalItems += len;
      if (len > maxItemsPerAgent) {
        maxItemsPerAgent = len;
      }
    }

    return {
      total: this.agents.size,
      subscriptionCount: this.subscribers.size,
      byLifecycle,
      withActiveForegroundTurn,
      timelineStats: {
        totalItems,
        maxItemsPerAgent,
      },
    };
  }

  private touchUpdatedAt(agent: ManagedAgent): Date {
    const nowMs = Date.now();
    const previousMs = agent.updatedAt.getTime();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    const next = new Date(nextMs);
    agent.updatedAt = next;
    return next;
  }

  private nextStoredUpdatedAt(record: StoredAgentRecord): string {
    const previousMs = Date.parse(record.updatedAt);
    const nowMs = Date.now();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    return new Date(nextMs).toISOString();
  }

  hasInFlightRun(agentId: string): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) {
      return false;
    }

    return (
      agent.lifecycle === "running" ||
      Boolean(agent.activeForegroundTurnId) ||
      this.runs.hasRun(agentId)
    );
  }

  subscribe(callback: AgentSubscriber, options?: SubscribeOptions): () => void {
    const targetAgentId =
      options?.agentId == null ? null : validateAgentId(options.agentId, "subscribe");
    const record: SubscriptionRecord = {
      callback,
      agentId: targetAgentId,
    };
    this.subscribers.add(record);

    if (options?.replayState !== false) {
      if (record.agentId) {
        const agent = this.agents.get(record.agentId);
        if (agent) {
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      } else {
        // For global subscribers, skip internal agents during replay
        for (const agent of this.agents.values()) {
          if (agent.internal) {
            continue;
          }
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      }
    }

    return () => {
      this.subscribers.delete(record);
    };
  }

  subscriptionCount(): number {
    return this.subscribers.size;
  }

  listAgents(): ManagedAgent[] {
    return Array.from(this.agents.values())
      .filter((agent) => !agent.internal)
      .map((agent) => Object.assign({}, agent));
  }

  async listImportableSessions(
    options?: ImportablePersistedAgentQueryOptions,
  ): Promise<ManagedImportableProviderSession[]> {
    const providerEntries = Array.from(this.clients.entries()).filter(
      ([provider, client]) =>
        client.capabilities.supportsSessionListing &&
        !!client.listImportableSessions &&
        this.isProviderImportable(provider, options?.providerFilter),
    );
    const sessionLists = await Promise.all(
      providerEntries.map(async ([provider, client]) => {
        try {
          return (
            await client.listImportableSessions!({
              limit: options?.limit,
              cwd: options?.cwd,
            })
          ).map((session) => Object.assign(session, { provider }));
        } catch (error) {
          this.logger.warn(
            { err: error, provider },
            "Failed to list importable sessions for provider",
          );
          return [];
        }
      }),
    );
    const sessions: ManagedImportableProviderSession[] = sessionLists.flat();

    const sortedSessions = sessions.sort(
      (a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
    );
    return options?.limit === undefined ? sortedSessions : sortedSessions.slice(0, options.limit);
  }

  private isProviderImportable(
    provider: AgentProvider,
    providerFilter: Set<string> | undefined,
  ): boolean {
    if (this.providerEnabled.get(provider) === false) {
      return false;
    }
    if (providerFilter && !providerFilter.has(provider)) {
      return false;
    }
    return true;
  }

  async listProviderAvailability(): Promise<ProviderAvailability[]> {
    return Promise.all(
      Array.from(this.clients.keys()).map((provider) => this.getProviderAvailability(provider)),
    );
  }

  async getProviderAvailability(provider: AgentProvider): Promise<ProviderAvailability> {
    const client = this.clients.get(provider);
    if (!client) {
      return {
        provider,
        available: false,
        error: `No client registered for provider '${provider}'`,
      };
    }

    try {
      const available = await client.isAvailable();
      return {
        provider,
        available,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error, provider }, "Failed to check provider availability");
      return {
        provider,
        available: false,
        error: message,
      };
    }
  }

  async listDraftCommands(config: AgentSessionConfig): Promise<AgentSlashCommand[]> {
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    if (!normalizedConfig.model && !client.listCommands) {
      return [];
    }
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${normalizedConfig.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }

    if (client.listCommands) {
      return await client.listCommands(normalizedConfig);
    }

    const session = await client.createSession(normalizedConfig);
    try {
      if (!session.listCommands) {
        throw new Error(
          `Provider '${normalizedConfig.provider}' does not support listing commands`,
        );
      }
      return await session.listCommands();
    } finally {
      try {
        await session.close();
      } catch (error) {
        this.logger.warn(
          { err: error, provider: normalizedConfig.provider },
          "Failed to close draft command listing session",
        );
      }
    }
  }

  async listDraftFeatures(config: AgentSessionConfig): Promise<AgentFeature[]> {
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    if (!normalizedConfig.model) {
      return [];
    }
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${normalizedConfig.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }

    if (client.listFeatures) {
      return await client.listFeatures(normalizedConfig);
    }

    const session = await client.createSession(normalizedConfig);
    try {
      return session.features ?? [];
    } finally {
      try {
        await session.close();
      } catch (error) {
        this.logger.warn(
          { err: error, provider: normalizedConfig.provider },
          "Failed to close draft feature listing session",
        );
      }
    }
  }

  getAgent(id: string): ManagedAgent | null {
    const agent = this.agents.get(id);
    return agent ? { ...agent } : null;
  }

  touchAgentActivity(id: string): ManagedAgent | null {
    const agent = this.agents?.get(id);
    if (!agent) {
      return null;
    }
    this.touchUpdatedAt(agent);
    return { ...agent };
  }

  async waitForAgentClose(agentId: string): Promise<void> {
    await this.inFlightAgentCloses?.get(agentId)?.catch(() => undefined);
  }

  getTimeline(id: string): AgentTimelineItem[] {
    this.requireAgent(id);
    return this.timelineStore.getItems(id);
  }

  async getTimelineRows(id: string): Promise<AgentTimelineRow[]> {
    this.requireAgent(id);
    await this.ensureCanonicalHistory(id);
    if (this.durableTimelineStore) {
      return await this.durableTimelineStore.getCommittedRows(id);
    }
    return this.timelineStore.getRows(id);
  }

  /** 只读搜索允许读取尚未初始化的历史；调用方须先校验公开会话目录。 */
  async getTimelineForSearch(id: string): Promise<AgentTimelineItem[]> {
    const saved = this.durableTimelineStore
      ? (await this.durableTimelineStore.getCommittedRows(id)).map((row) => row.item)
      : [];
    const current = this.agents.has(id) ? this.timelineStore.getItems(id) : [];
    return [...saved, ...current];
  }

  getReadonlyTimelineSnapshot(id: string) {
    return this.timelineStore.getReadonlySnapshot(id);
  }
  getConversationIndex(id: string, full: boolean) {
    return this.timelineStore.getConversationIndex(id, full);
  }

  fetchTimeline(id: string, options?: AgentTimelineFetchOptions): AgentTimelineFetchResult {
    this.requireAgent(id);
    const cursor = options?.cursor ? this.resolveTimelineCursor(id, options.cursor) : undefined;
    const result = this.timelineStore.fetch(id, cursor ? { ...options, cursor } : options);
    return this.progressiveHistoryLoads.has(id) ? { ...result, hasOlder: true } : result;
  }

  resolveTimelineCursor(id: string, cursor: AgentTimelineCursor): AgentTimelineCursor {
    const rebase = this.historyPreviewRebases.get(id);
    const mapped =
      rebase && cursor.epoch === rebase.previousEpoch
        ? rebase.positions.find((position) => position.previousSeq === cursor.seq)
        : undefined;
    return mapped && rebase ? { epoch: rebase.epoch, seq: mapped.seq } : cursor;
  }

  getNativeHistory(id: string) {
    return this.requireSessionAgent(id).session.nativeHistory;
  }

  private prepareNativeTimelineWrites(agent: LiveManagedAgent): Promise<void> {
    const store = this.durableTimelineStore;
    if (!agent.session.nativeHistory || !store) return Promise.resolve();
    const session = agent.session;
    if (this.completeNativeHistories.has(session)) return Promise.resolve();
    const pending = this.nativeTimelineWrites.get(session);
    if (pending) return pending;
    const task = (async () => {
      await this.nativeHistoryCommits.get(session);
      const latestSeq = await store.getLatestCommittedSeq(agent.id);
      if (this.agents.get(agent.id) !== agent) throw new Error("准备历史写入期间会话已释放。");
      const current = this.timelineStore.fetch(agent.id, { limit: 0 });
      // 浏览不读取旧正文；首次实际写入才接续磁盘序号，防止新运行从 1 开始覆盖旧记录。
      this.timelineStore.initialize(agent.id, {
        rows: current.rows,
        epoch: current.epoch,
        nextSeq: Math.max(latestSeq + 1, current.window.nextSeq),
      });
    })();
    this.nativeTimelineWrites.set(session, task);
    void task.catch((error) => {
      this.nativeTimelineWrites.delete(session);
      this.logger.error(
        { err: error, agentId: agent.id },
        "Failed to prepare native timeline writes",
      );
    });
    return task;
  }

  async ensureCanonicalHistory(id: string): Promise<void> {
    const agent = this.requireSessionAgent(id);
    if (!agent.session.nativeHistory || this.completeNativeHistories.has(agent.session)) return;
    const pending = this.nativeHistoryCommits.get(agent.session);
    if (pending) return pending;
    const task = this.hydrateTimelineFromProvider(id, { force: true, broadcastTimeline: false });
    this.nativeHistoryCommits.set(agent.session, task);
    const clear = () => {
      this.nativeHistoryCommits.delete(agent.session);
    };
    void task.then(clear, clear);
    await task;
  }

  hasPendingHistory(id: string): boolean {
    return this.progressiveHistoryLoads.has(id);
  }

  async waitForBackgroundHistory(id: string): Promise<void> {
    const load = this.progressiveHistoryLoads.get(id);
    if (!load) return;
    if (!load.promise) this.startProgressiveHistoryLoad(id, load);
    await load.promise;
    if (load.error) throw load.error;
  }

  private startProgressiveHistoryLoad(id: string, load: ProgressiveHistoryLoad): void {
    load.error = null;
    const task = load
      .run()
      .catch((error: unknown) => {
        this.logger.error({ err: error, agentId: id }, "Failed to load remaining native history");
        if (this.progressiveHistoryLoads.get(id) === load) {
          load.error = error instanceof Error ? error : new Error(String(error));
        }
      })
      .finally(() => {
        if (load.promise === task) load.promise = null;
      });
    load.promise = task;
    this.trackBackgroundTask(task);
  }

  listProviderSubagents(parentAgentId: string): ProviderSubagentDescriptor[] {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.list(parentAgentId);
  }

  getProviderSubagent(
    parentAgentId: string,
    subagentId: string,
  ): ProviderSubagentDescriptor | null {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.get(parentAgentId, subagentId);
  }

  fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options?: AgentTimelineFetchOptions,
  ): AgentTimelineFetchResult {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.fetchTimeline(parentAgentId, subagentId, options);
  }

  async refreshProviderSubagentStatuses(parentAgentId: string): Promise<void> {
    const { session } = this.requireSessionAgent(parentAgentId);
    const refresh = session.refreshProviderSubagentStatuses;
    if (!refresh) return;
    const pending = this.providerSubagentStatusReads.get(session);
    if (pending) return pending;
    const operation = (async () => {
      await refresh.call(session);
      await this.drainSessionEvents(parentAgentId);
      if (this.agents.get(parentAgentId)?.session !== session)
        throw new Error("核对子智能体状态期间父会话已释放。");
    })();
    this.providerSubagentStatusReads.set(session, operation);
    try {
      await operation;
    } finally {
      if (this.providerSubagentStatusReads.get(session) === operation)
        this.providerSubagentStatusReads.delete(session);
    }
  }

  async refreshProviderSubagentTimeline(parentAgentId: string, subagentId: string): Promise<void> {
    const agent = this.requireSessionAgent(parentAgentId);
    const session = agent.session;
    const reader = session.readProviderSubagentTimeline;
    // 流式子任务提供方只使用其现有事件历史；Codex 额外具备原生子会话定向读取。
    if (!reader) return;
    let reads = this.providerSubagentReads.get(session);
    if (!reads) {
      reads = new Map();
      this.providerSubagentReads.set(session, reads);
    }
    const existing = reads.get(subagentId);
    if (existing) return existing;
    const operation = (async () => {
      const entries = await reader.call(session, subagentId);
      await this.drainSessionEvents(parentAgentId);
      if (this.agents.get(parentAgentId)?.session !== session)
        throw new Error("读取子智能体期间父会话已释放。");
      if (entries === null) return;
      const descriptor = this.providerSubagents.get(parentAgentId, subagentId);
      if (!descriptor) throw new Error("原生子智能体已移除。");
      // 当前轮还在输出时保留规范实时流，不能用较早的原生读取截短它。
      const current = this.providerSubagents.fetchTimeline(parentAgentId, subagentId, { limit: 1 });
      if (descriptor.status === "running" && current.rows.length > 0) return;
      this.providerSubagents.replaceTimeline(parentAgentId, subagentId, entries);
    })();
    reads.set(subagentId, operation);
    try {
      await operation;
    } finally {
      if (reads.get(subagentId) === operation) reads.delete(subagentId);
    }
  }

  createAgent(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(this.createAgentInternal(config, agentId, options));
  }

  private async createAgentInternal(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(agentId ?? this.idFactory(), "createAgent");
    await this.deleteAgentState(resolvedAgentId);
    const { storedConfig, launchConfig, launchEnv } = await this.prepareSessionConfig(
      config,
      resolvedAgentId,
      options.env,
    );
    this.requireEnabledProvider(storedConfig.provider);
    const client = await this.requireAvailableClient({
      provider: storedConfig.provider,
    });
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      launchEnv,
      options.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const createOptions = this.buildCreateSessionOptions(options);
    const session = await client.createSession(providerLaunchConfig, launchContext, createOptions);
    return this.registerSession(session, storedConfig, resolvedAgentId, {
      labels: options.labels,
      initialTitle: options.initialTitle,
      workspaceId: options.workspaceId,
      owner: options.owner,
      historyPrimed: true,
    });
  }

  private buildCreateSessionOptions(options?: {
    persistSession?: boolean;
  }): AgentCreateSessionOptions | undefined {
    return options?.persistSession === undefined
      ? undefined
      : { persistSession: options.persistSession };
  }

  // Reconstruct an agent from provider persistence. Callers should explicitly
  // hydrate timeline history after resume.
  resumeAgentFromPersistence(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(
      this.resumeAgentFromPersistenceInternal(handle, overrides, agentId, options, resumeOptions),
    );
  }

  private async resumeAgentFromPersistenceInternal(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(
      agentId ?? this.idFactory(),
      "resumeAgentFromPersistence",
    );
    const metadata = withoutAgyPrefix(handle.metadata ?? {}) as Partial<AgentSessionConfig>;
    const mergedConfig = {
      ...metadata,
      ...overrides,
      provider: handle.provider,
    } as AgentSessionConfig;
    const { storedConfig, launchConfig, launchEnv } = await this.prepareSessionConfig(
      mergedConfig,
      resolvedAgentId,
    );

    const client = this.requireClient(handle.provider);
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${handle.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      launchEnv,
      options?.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const session = await client.resumeSession(
      handle,
      providerLaunchConfig,
      launchContext,
      resumeOptions,
    );
    return this.registerSession(session, storedConfig, resolvedAgentId, {
      ...options,
      persistence: handle,
    });
  }

  importProviderSession(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    title?: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(this.importProviderSessionInternal(input));
  }

  forkAgent(input: {
    sourceAgentId: string;
    workspaceId: string;
    cwd: string;
    nativeTurnId?: string;
    messageIds?: readonly string[];
    turnIndex?: number;
    overrides?: Partial<AgentSessionConfig>;
    title?: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(this.forkAgentInternal(input));
  }

  private async importProviderSessionInternal(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    title?: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(this.idFactory(), "importProviderSession");
    this.requireEnabledProvider(input.provider);

    const client = await this.requireAvailableClient({ provider: input.provider });
    if (!client.importSession) {
      throw new Error(`Provider '${input.provider}' does not support importing sessions`);
    }

    const { storedConfig, launchConfig, launchEnv } = await this.prepareSessionConfig(
      {
        provider: input.provider,
        cwd: input.cwd,
        ...(input.title ? { title: input.title } : {}),
      },
      resolvedAgentId,
    );
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      launchEnv,
      input.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const imported = await client.importSession(
      {
        providerHandleId: input.providerHandleId,
        cwd: input.cwd,
        ...(input.title ? { title: input.title } : {}),
      },
      { config: providerLaunchConfig, storedConfig, launchContext },
    );
    let handedToRegistration = false;
    try {
      const providerConfig = stripInternalPaseoMcpServer(imported.config);
      const importedConfig = await this.normalizeConfig(
        input.title && !providerConfig.title
          ? { ...providerConfig, title: input.title }
          : providerConfig,
      );
      const timelineRows = buildImportedTimelineRows(imported.timeline);
      const initialTitle = resolveImportedAgentTitle(importedConfig, timelineRows);

      handedToRegistration = true;
      const agent = await this.registerSession(imported.session, importedConfig, resolvedAgentId, {
        labels: input.labels,
        workspaceId: input.workspaceId,
        timelineRows,
        timelineNextSeq: timelineRows.length + 1,
        persistence: imported.persistence,
        historyPrimed: true,
        initialTitle,
        publishWhenReady: true,
      });
      for (const event of imported.providerSubagentEvents ?? []) {
        const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
        this.dispatch({ type: "provider_subagent", event: update });
      }
      return agent;
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(imported.session);
      }
    }
  }

  private async forkAgentInternal(input: {
    sourceAgentId: string;
    workspaceId: string;
    cwd: string;
    nativeTurnId?: string;
    messageIds?: readonly string[];
    turnIndex?: number;
    overrides?: Partial<AgentSessionConfig>;
    title?: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const { sourceConfig, sourcePersistence, sourceTitle } = await this.resolveForkSource(
      input.sourceAgentId,
    );
    const resolvedAgentId = validateAgentId(this.idFactory(), "forkAgent");
    this.requireEnabledProvider(sourceConfig.provider);
    const client = await this.requireAvailableClient({ provider: sourceConfig.provider });
    if (!client.forkSession) {
      throw new Error(`提供方 '${sourceConfig.provider}' 不支持原生分叉`);
    }

    const forkedTitle = input.title ?? formatForkedTitle(sourceTitle);
    const baseConfig: AgentSessionConfig = {
      ...sourceConfig,
      ...input.overrides,
      provider: sourceConfig.provider,
      cwd: input.cwd,
      ...(forkedTitle ? { title: forkedTitle } : {}),
    };
    const { storedConfig, launchConfig, launchEnv } = await this.prepareSessionConfig(
      baseConfig,
      resolvedAgentId,
    );
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.cwd,
      launchEnv,
      input.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const forkInput: ForkProviderSessionInput = {
      persistence: sourcePersistence,
      sourceConfig,
      cwd: input.cwd,
      ...(input.nativeTurnId ? { nativeTurnId: input.nativeTurnId } : {}),
      ...(input.messageIds ? { messageIds: input.messageIds } : {}),
      ...(input.turnIndex !== undefined ? { turnIndex: input.turnIndex } : {}),
      ...(forkedTitle ? { title: forkedTitle } : {}),
    };
    const forkContext: ForkProviderSessionContext = {
      config: providerLaunchConfig,
      storedConfig,
      launchContext,
    };
    const forked = await client.forkSession(forkInput, forkContext);
    return this.registerForkedAgent({
      client,
      forked,
      resolvedAgentId,
      workspaceId: input.workspaceId,
      forkedTitle,
      labels: input.labels,
    });
  }

  private async resolveForkSource(sourceAgentId: string): Promise<{
    sourceConfig: AgentSessionConfig;
    sourcePersistence: AgentPersistenceHandle;
    sourceTitle: string | null;
  }> {
    const sourceLive = this.agents.get(sourceAgentId);
    const sourceRecord = sourceLive ? null : await this.registry?.get(sourceAgentId);
    let sourceConfig: AgentSessionConfig | undefined;
    if (sourceLive) sourceConfig = sourceLive.config;
    else if (sourceRecord) sourceConfig = buildStoredAgentConfig(sourceRecord);
    if (!sourceConfig) {
      throw new Error(`找不到要分叉的源智能体：${sourceAgentId}`);
    }
    const sourcePersistence =
      sourceLive?.session?.describePersistence() ?? sourceRecord?.persistence ?? null;
    if (!sourcePersistence) {
      throw new Error("源智能体尚未建立原生会话，无法执行原生分叉");
    }
    return {
      sourceConfig,
      sourcePersistence,
      sourceTitle: sourceRecord?.title ?? sourceConfig.title ?? null,
    };
  }

  private async registerForkedAgent(input: {
    client: AgentClient;
    forked: ImportedProviderSession;
    resolvedAgentId: string;
    workspaceId: string;
    forkedTitle: string | undefined;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    const { client, forked, resolvedAgentId, forkedTitle } = input;

    let handedToRegistration = false;
    try {
      const providerConfig = stripInternalPaseoMcpServer(forked.config);
      const forkedConfig = await this.normalizeConfig(
        forkedTitle && !providerConfig.title
          ? { ...providerConfig, title: forkedTitle }
          : providerConfig,
      );
      const timelineRows = buildImportedTimelineRows(forked.timeline);
      const initialTitle = forkedTitle ?? resolveImportedAgentTitle(forkedConfig, timelineRows);

      if (forkedTitle && client.renameNativeSessionTitle && forked.persistence) {
        try {
          await client.renameNativeSessionTitle({ handle: forked.persistence, title: forkedTitle });
        } catch (error) {
          this.logger.warn(
            { err: error, agentId: resolvedAgentId },
            "Failed to sync native title for forked session",
          );
        }
      }

      handedToRegistration = true;
      const agent = await this.registerSession(forked.session, forkedConfig, resolvedAgentId, {
        labels: input.labels,
        workspaceId: input.workspaceId,
        timelineRows,
        timelineNextSeq: timelineRows.length + 1,
        persistence: forked.persistence,
        historyPrimed: true,
        initialTitle,
        publishWhenReady: true,
      });
      for (const event of forked.providerSubagentEvents ?? []) {
        const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
        this.dispatch({ type: "provider_subagent", event: update });
      }
      return agent;
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(forked.session);
      }
    }
  }

  // Hot-reload an active agent session with config overrides. By default the
  // in-memory timeline is preserved (used for voice-mode toggles and similar
  // config swaps). When `rehydrateFromDisk` is set, the timeline is wiped so a
  // new epoch is minted and provider history is re-streamed — this is what the
  // user-facing "Reload agent" action wants when the on-disk session was
  // mutated outside Paseo.
  reloadAgentSession(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    const previous = this.pendingAgentReloads.get(agentId);
    const rehydrateFromDisk = options?.rehydrateFromDisk === true;
    if (
      previous &&
      previous.rehydrateFromDisk === rehydrateFromDisk &&
      isDeepStrictEqual(previous.overrides, overrides)
    ) {
      return previous.promise;
    }
    const start = () =>
      this.runForegroundMutation(agentId, async () => {
        await waitForAgentInitialization(this, agentId);
        return this.reloadAgentSessionInternal(agentId, overrides, options);
      });
    // 不同配置变更按顺序执行；前一次失败不能禁止用户修正配置后重试。
    const operation = previous
      ? previous.promise.then(start, start)
      : Promise.resolve().then(start);
    const promise = this.trackAgentRegistrationOperation(operation);
    const pending: PendingAgentReload = { overrides, rehydrateFromDisk, promise };
    this.pendingAgentReloads.set(agentId, pending);
    const clear = () => {
      if (this.pendingAgentReloads.get(agentId) === pending)
        this.pendingAgentReloads.delete(agentId);
    };
    void promise.then(clear, clear);
    return promise;
  }

  async waitForAgentReload(agentId: string): Promise<void> {
    let pending = this.pendingAgentReloads.get(agentId);
    while (pending) {
      await pending.promise;
      const next = this.pendingAgentReloads.get(agentId);
      if (next === pending) return;
      pending = next;
    }
  }

  private async reloadAgentSessionInternal(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    let existing = this.requireSessionAgent(agentId);
    if (this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "reload");
      existing = this.requireSessionAgent(agentId);
    }
    const rehydrateFromDisk = options?.rehydrateFromDisk ?? false;
    const preservedHistoryPrimed = existing.historyPrimed;
    const preservedLastUsage = existing.lastUsage;
    const preservedLastError = existing.lastError;
    const preservedAttention = existing.attention;
    this.syncSessionPersistence(existing);
    const handle = existing.persistence;
    const provider = handle?.provider ?? existing.provider;
    const client = this.requireClient(provider);
    const refreshConfig = {
      ...existing.config,
      ...overrides,
      provider,
    } as AgentSessionConfig;
    const { storedConfig, launchConfig, launchEnv } = await this.prepareSessionConfig(
      refreshConfig,
      agentId,
    );
    const launchContext = await this.buildLaunchContext(
      agentId,
      client,
      storedConfig.cwd,
      launchEnv,
      existing.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);

    // Codex app-server 的持久化线程只允许一个活动写入者。启动新的 app-server
    // 前先释放旧运行时，避免 thread/resume 与旧进程退出竞争而触发活动写入者错误。
    const releasedCodexRuntime = provider === "codex" && handle !== null;
    if (releasedCodexRuntime) {
      await this.closeAgent(agentId, { retainTimelineForReload: true });
    }

    const session = handle
      ? await client.resumeSession(handle, providerLaunchConfig, launchContext)
      : await client.createSession(providerLaunchConfig, launchContext);

    let handedToRegistration = false;
    try {
      this.assertAcceptingAgentRegistrations();

      if (!releasedCodexRuntime) {
        const closedExisting = this.prepareAgentForClosure(existing, "agent reloaded");
        try {
          await this.persistSnapshot(closedExisting);
        } finally {
          await this.closeReloadedSession(existing.session, agentId);
        }
      }

      if (rehydrateFromDisk) {
        // Wipe both durable and in-memory timeline so registerSession mints a
        // new epoch and hydrateTimelineFromProvider re-streams the freshly read
        // provider history into an empty timeline.
        await this.deleteCommittedTimeline(agentId);
        this.timelineStore.delete(agentId);
        for (const event of this.providerSubagents.deleteParent(agentId)) {
          this.dispatch({ type: "provider_subagent", event });
        }
      }

      // Preserve existing labels and timeline during reload.
      handedToRegistration = true;
      const snapshot = await this.registerSession(session, storedConfig, agentId, {
        labels: existing.labels,
        workspaceId: existing.workspaceId,
        owner: existing.owner,
        createdAt: existing.createdAt,
        updatedAt: existing.updatedAt,
        lastUserMessageAt: existing.lastUserMessageAt,
        historyPrimed: rehydrateFromDisk ? false : preservedHistoryPrimed,
        lastUsage: preservedLastUsage,
        lastError: preservedLastError,
        attention: preservedAttention,
      });
      if (rehydrateFromDisk) {
        await this.hydrateTimelineFromProvider(agentId, {
          broadcast: true,
          broadcastTimeline: false,
          emitReplacement: true,
        });
        return { ...this.requireSessionAgent(agentId) };
      }
      return snapshot;
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(session);
      }
    }
  }

  private async closeReloadedSession(session: AgentSession, agentId: string): Promise<void> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.close(),
        timeoutMs: this.rescueTimeouts.reloadSessionCloseMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Previous session close failed after refresh timeout",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.reloadSessionCloseMs },
          "Timed out closing previous session during refresh",
        );
      }
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to close previous session during refresh");
    }
  }

  private async waitWithTimeout(options: TimeoutOptions): Promise<TimeoutResult> {
    let didTimeOut = false;
    let timer: NodeJS.Timeout | null = null;
    const operation = options.operation
      .then((): TimeoutResult => "completed")
      .catch((error) => {
        if (didTimeOut) {
          options.onLateError?.(error);
          return "timed_out" as const;
        }
        throw error;
      });

    try {
      return await Promise.race([
        operation,
        new Promise<TimeoutResult>((resolvePromise) => {
          timer = setTimeout(() => {
            didTimeOut = true;
            resolvePromise("timed_out");
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  closeAgent(agentId: string, options?: { retainTimelineForReload: true }): Promise<void> {
    const existing = this.inFlightAgentCloses.get(agentId);
    if (existing) {
      return existing;
    }

    if (!options?.retainTimelineForReload) {
      this.runtimeReleaseVersions.set(agentId, (this.runtimeReleaseVersions.get(agentId) ?? 0) + 1);
    }
    const close = this.closeAgentRuntime(agentId, options);
    this.inFlightAgentCloses.set(agentId, close);
    const clearClose = () => {
      if (this.inFlightAgentCloses.get(agentId) === close) {
        this.inFlightAgentCloses.delete(agentId);
      }
    };
    void close.then(clearClose, clearClose);
    return close;
  }

  /** 历史读取不能跨过一次释放再恢复进程；内部配置重载仍允许等待同一次恢复。 */
  createRuntimeReadGuard(agentId: string): () => void {
    const version = this.runtimeReleaseVersions.get(agentId) ?? 0;
    const assertCurrent = () => {
      if (
        this.inFlightRuntimeReleases.has(agentId) ||
        (this.inFlightAgentCloses.has(agentId) && !this.pendingAgentReloads.has(agentId)) ||
        (this.runtimeReleaseVersions.get(agentId) ?? 0) !== version
      ) {
        throw new Error("会话运行时已释放，旧历史请求已取消，请重新打开会话。");
      }
    };
    assertCurrent();
    return assertCurrent;
  }

  releaseAgentRuntime(agentId: string): Promise<void> {
    const existing = this.inFlightRuntimeReleases.get(agentId);
    if (existing) return existing;
    this.runtimeReleaseVersions.set(agentId, (this.runtimeReleaseVersions.get(agentId) ?? 0) + 1);
    const operation = this.releaseAgentRuntimeState(agentId);
    this.inFlightRuntimeReleases.set(agentId, operation);
    const clear = () => {
      this.inFlightRuntimeReleases.delete(agentId);
    };
    void operation.then(clear, clear);
    return operation;
  }

  private async releaseAgentRuntimeState(agentId: string): Promise<void> {
    await this.waitForAgentReload(agentId);
    try {
      await waitForAgentInitialization(this, agentId);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "初始化在运行时释放期间失败，继续关闭并清理该会话");
    }
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      await this.closeAgent(agentId);
      await this.releaseRetainedAgentState(agentId);
      return;
    }

    await this.waitForAgentClose(agentId);
    if (this.agents.has(agentId)) {
      await this.closeAgent(agentId);
      await this.releaseRetainedAgentState(agentId);
      return;
    }

    const record = await this.requireRegistry().get(agentId);
    if (!record) {
      throw new Error(`未找到智能体 ${agentId}`);
    }
    if (record.lastStatus === "closed") {
      await this.releaseRetainedAgentState(agentId);
      if (!record.internal) this.dispatchStoredAgentState(record);
      return;
    }

    const closedRecord: StoredAgentRecord = {
      ...record,
      lastStatus: "closed",
      updatedAt: new Date().toISOString(),
    };
    await this.requireRegistry().upsert(closedRecord);
    await this.releaseRetainedAgentState(agentId);
    if (!closedRecord.internal) {
      this.dispatchStoredAgentState(closedRecord);
    }
  }

  private async closeAgentRuntime(
    agentId: string,
    options?: { retainTimelineForReload: true },
  ): Promise<void> {
    const agent = this.requireAgent(agentId);
    this.logger.trace(
      {
        agentId,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
      },
      "agent.manager.close.start",
    );
    const historyLoad = this.progressiveHistoryLoads.get(agentId)?.promise;
    const nativeCommit = this.nativeHistoryCommits.get(agent.session);
    const nativeWrite = this.nativeTimelineWrites.get(agent.session);
    const closedAgent = this.prepareAgentForClosure(agent, "agent closed");
    this.touchUpdatedAt(closedAgent);
    let closeError: unknown;
    try {
      await agent.session.close();
      // 先关闭提供方以取消读请求，再等待已有完整提交退出，释放后不留后台写入者。
      await historyLoad;
      await nativeCommit?.catch((error) => {
        // 关闭会取消只读扫描；原操作仍向调用方报错，释放继续清理独立的待写队列。
        this.logger.error({ err: error, agentId }, "完整原生历史操作在关闭期间结束");
      });
      await nativeWrite?.catch((error) => {
        this.logger.error({ err: error, agentId }, "原生历史写入准备在关闭期间结束");
      });
    } catch (error) {
      closeError = error;
    }

    let persistError: unknown;
    try {
      await this.persistSnapshot(closedAgent);
    } catch (error) {
      persistError = error;
    }
    if (
      closeError === undefined &&
      persistError === undefined &&
      !options?.retainTimelineForReload
    ) {
      await this.releaseRetainedAgentState(agentId);
    }
    this.emitClosedAgent(closedAgent, { persist: false });
    this.previousStatuses.delete(agentId);
    this.logger.trace(
      {
        agentId,
        provider: closedAgent.provider,
        sessionId: closedAgent.persistence?.sessionId ?? undefined,
      },
      "agent.manager.close.complete",
    );

    if (closeError !== undefined) {
      throw closeError;
    }
    if (persistError !== undefined) {
      throw persistError;
    }
  }

  async collectIdleAgents(options: {
    cutoff: Date;
    protectedAgentIds: ReadonlySet<string>;
  }): Promise<IdleAgentCollectionResult> {
    const result: IdleAgentCollectionResult = { collected: [], failures: [] };

    for (const agent of Array.from(this.agents.values())) {
      const current = this.agents.get(agent.id);
      if (!current || !this.isIdleAgentCollectable(current, options)) {
        continue;
      }

      const entry: IdleAgentCollectionEntry = {
        agentId: current.id,
        provider: current.provider,
        ...(current.persistence?.sessionId ? { sessionId: current.persistence.sessionId } : {}),
      };
      try {
        await this.closeAgent(current.id);
        result.collected.push(entry);
      } catch (error) {
        result.failures.push({ ...entry, error });
      }
    }

    return result;
  }

  private isIdleAgentCollectable(
    agent: LiveManagedAgent,
    options: { cutoff: Date; protectedAgentIds: ReadonlySet<string> },
  ): agent is ManagedAgentIdle {
    return (
      agent.lifecycle === "idle" &&
      agent.updatedAt.getTime() <= options.cutoff.getTime() &&
      !agent.internal &&
      !options.protectedAgentIds.has(agent.id) &&
      agent.activeForegroundTurnId === null &&
      !this.runs.hasRun(agent.id) &&
      !this.hasLiveProviderBackgroundWork(agent) &&
      !agent.pendingReplacement &&
      agent.pendingPermissions.size === 0 &&
      agent.inFlightPermissionResponses.size === 0
    );
  }

  // 提供方在前台空闲时仍可能持有存活任务。Claude Code 会在前台回合返回后
  // 继续通过同一进程运行后台子代理；此时回收运行时会中断任务并丢失进程内状态。
  private hasLiveProviderBackgroundWork(agent: LiveManagedAgent): boolean {
    return agent.session.hasLiveBackgroundWork?.() ?? false;
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    const agent = this.requireAgent(agentId);
    if (!this.registry) {
      throw new Error("Agent storage is not configured");
    }

    await this.registry.applySnapshot(agent, {
      internal: agent.internal,
    });
    const snapshot = await this.registry.get(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found in storage after snapshot`);
    }

    // Codex 不允许归档仍被 app-server 加载的线程，必须先释放活动运行时。
    await this.closeAgent(agentId);
    this.discardRetainedAgentState(agentId);

    const stored = await this.registry.get(agentId);
    if (!stored) {
      throw new Error(`Agent ${agentId} not found in storage after runtime release`);
    }
    const { archivedAt } = await this.markRecordArchived(stored);

    await this.cascadeArchiveChildren(agentId);

    return { archivedAt };
  }

  // Children created via the MCP `create_agent` tool carry the parent-agent-id
  // label pointing back at the caller. Archiving the parent cascades to those
  // children so subagent fleets don't outlive their orchestrator. Detached
  // handoff agents omit this label, so they stand outside the cascade.
  private async cascadeArchiveChildren(parentAgentId: string): Promise<void> {
    const registry = this.registry;
    if (!registry) {
      return;
    }
    const records = await registry.list();
    for (const record of records) {
      if (record.archivedAt) {
        continue;
      }
      if (record.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
        continue;
      }
      if (this.agents.has(record.id)) {
        await this.archiveAgent(record.id);
      } else {
        await this.archiveSnapshot(record.id, new Date().toISOString());
      }
    }
  }

  private async markRecordArchived(record: StoredAgentRecord): Promise<ArchivedStoredAgentRecord> {
    const registry = this.requireRegistry();
    const archivedAt = new Date().toISOString();
    const archivedRecord = buildArchivedAgentRecord(record, { archivedAt, updatedAt: archivedAt });

    await this.archiveNativeSession(record.provider, record.persistence);
    await registry.upsert(archivedRecord);

    if (this.agents.has(record.id)) {
      this.notifyAgentState(record.id);
    } else if (!archivedRecord.internal) {
      this.dispatchStoredAgentState(archivedRecord);
    }

    await this.fireAgentArchived(record.id);

    return archivedRecord;
  }

  private async fireAgentArchived(agentId: string): Promise<void> {
    const callback = this.onAgentArchived;
    if (!callback) {
      return;
    }
    try {
      await callback(agentId);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "onAgentArchived callback failed");
    }
  }

  private dispatchStoredAgentState(record: StoredAgentRecord): void {
    const updatedAt = new Date(record.updatedAt);
    this.dispatch({
      type: "agent_state",
      agent: {
        id: record.id,
        provider: record.provider,
        cwd: record.cwd,
        workspaceId: record.workspaceId,
        owner: record.owner,
        session: null,
        capabilities: STORED_AGENT_CAPABILITIES,
        config: buildStoredAgentConfig(record),
        runtimeInfo: undefined,
        lifecycle: "closed",
        createdAt: new Date(record.createdAt),
        updatedAt,
        availableModes: [],
        features: record.features,
        currentModeId: record.lastModeId ?? null,
        pendingPermissions: new Map(),
        bufferedPermissionResolutions: new Map(),
        inFlightPermissionResponses: new Set(),
        pendingReplacement: false,
        activeForegroundTurnId: null,
        activeTurnId: null,
        activeTurnStartedAt: null,
        foregroundTurnWaiters: new Set(),
        finalizedForegroundTurnIds: new Set(),
        unsubscribeSession: null,
        persistence: record.persistence ?? null,
        historyPrimed: true,
        lastUserMessageAt: record.lastUserMessageAt ? new Date(record.lastUserMessageAt) : null,
        lastUsage: undefined,
        lastError: record.lastError ?? undefined,
        attention: resolveStoredAttention(record),
        internal: record.internal,
        labels: record.labels,
      },
    });
  }

  async setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null> {
    const agent = this.requireSessionAgent(agentId);
    const notice = (await agent.session.setMode(modeId)) ?? null;
    await this.drainSessionEvents(agentId);
    const currentMode = (await agent.session.getCurrentMode()) ?? modeId;
    agent.config.modeId = currentMode ?? undefined;
    agent.currentModeId = currentMode;
    // Update runtimeInfo to reflect the new mode
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, modeId: currentMode };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentModel(agentId: string, modelId: string | null): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    const normalizedModelId =
      typeof modelId === "string" && modelId.trim().length > 0 ? modelId : null;

    if (agent.session.setModel) {
      await agent.session.setModel(normalizedModelId);
    }
    await this.drainSessionEvents(agentId);

    agent.config.model = normalizedModelId ?? undefined;
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, model: normalizedModelId };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    const agent = this.requireSessionAgent(agentId);
    const normalizedThinkingOptionId =
      typeof thinkingOptionId === "string" && thinkingOptionId.trim().length > 0
        ? thinkingOptionId
        : null;

    let notice: AgentProviderNotice | null = null;
    if (agent.session.setThinkingOption) {
      notice = (await agent.session.setThinkingOption(normalizedThinkingOptionId)) ?? null;
    }
    await this.drainSessionEvents(agentId);

    agent.config.thinkingOptionId = normalizedThinkingOptionId ?? undefined;
    if (agent.runtimeInfo) {
      agent.runtimeInfo = {
        ...agent.runtimeInfo,
        thinkingOptionId: normalizedThinkingOptionId,
      };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void> {
    const agent = this.requireAgent(agentId);

    if (!agent.session.setFeature) {
      throw new Error("Agent session does not support setting features");
    }

    await agent.session.setFeature(featureId, value);
    await this.drainSessionEvents(agentId);
    agent.config.featureValues = { ...agent.config.featureValues, [featureId]: value };
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    const normalizedTitle = title.trim();
    if (!normalizedTitle) {
      return;
    }
    if (
      this.agentsAwaitingInitialSnapshotPersist.has(agent.id) &&
      this.registry &&
      (await this.registry.get(agent.id)) === null
    ) {
      return;
    }
    this.touchUpdatedAt(agent);
    await this.persistSnapshot(agent, { title: normalizedTitle });
    this.emitState(agent, { persist: false });
  }

  requireOrchestrationPreset(id: string): OrchestrationPreset {
    const preset = this.resolveOrchestrationPreset?.(id);
    if (!preset) throw new Error(`未找到编排配置：${id}`);
    return preset;
  }

  async setOrchestrationPreset(
    agentId: string,
    presetId: string | null,
  ): Promise<OrchestrationPreset | null> {
    const live = this.agents.get(agentId);
    const record = live ? null : await this.registry?.get(agentId);
    const provider = live?.provider ?? record?.provider;
    if (!provider) throw new Error(`未找到会话：${agentId}`);
    const preset = presetId === null ? null : this.requireOrchestrationPreset(presetId);
    if (preset) assertOrchestrationProvider(preset, provider);
    if (live) {
      Object.assign(live, switchOrchestrationConfig(live.config, live.labels, presetId));
      this.touchUpdatedAt(live);
      await this.persistSnapshot(live);
      this.emitState(live, { persist: false });
    } else if (record && this.registry) {
      await this.registry.upsert({
        ...record,
        updatedAt: new Date().toISOString(),
        ...switchOrchestrationConfig(record.config ?? {}, record.labels, presetId),
      });
    }
    return preset;
  }

  async setLabels(agentId: string, labels: Record<string, string>): Promise<void> {
    const agent = this.requireAgent(agentId);
    await this.writeLabels(agent.id, labels);
  }

  private async writeLabels(agentId: string, patch: AgentLabelPatch): Promise<WriteLabelsResult> {
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      liveAgent.labels = applyLabelPatch(liveAgent.labels, patch);
      this.touchUpdatedAt(liveAgent);
      await this.persistSnapshot(liveAgent);
      this.emitState(liveAgent, { persist: false });
      const record = this.registry ? await this.registry.get(agentId) : null;
      return { record, live: true };
    }

    const nextRecord = await this.writeStoredMetadata(agentId, { labels: patch });
    return { record: nextRecord, live: false };
  }

  private async writeStoredMetadata(
    agentId: string,
    patch: AgentMetadataPatch,
  ): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const nextRecord = {
      ...record,
      ...(patch.title ? { title: patch.title } : {}),
      ...(patch.labels ? { labels: applyLabelPatch(record.labels, patch.labels) } : {}),
      updatedAt: this.nextStoredUpdatedAt(record),
    };
    await registry.upsert(nextRecord);
    return nextRecord;
  }

  async detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    const registry = this.requireRegistry();
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      const previousParentAgentId = getParentAgentIdFromLabels(liveAgent.labels);
      if (!previousParentAgentId) {
        await this.persistSnapshot(liveAgent);
        const record = await registry.get(agentId);
        if (!record) {
          throw new Error(`Agent not found in storage after detach: ${agentId}`);
        }
        return { record, live: true, previousParentAgentId: null };
      }

      const { record } = await this.writeLabels(agentId, { [PARENT_AGENT_ID_LABEL]: null });
      if (!record) {
        throw new Error(`Agent not found in storage after detach: ${agentId}`);
      }
      return { record, live: true, previousParentAgentId };
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const previousParentAgentId = getParentAgentIdFromLabels(record.labels);
    if (!previousParentAgentId) {
      return { record, live: false, previousParentAgentId: null };
    }

    const result = await this.writeLabels(agentId, { [PARENT_AGENT_ID_LABEL]: null });
    if (!result.record) {
      throw new Error(`Agent not found in storage after detach: ${agentId}`);
    }
    return { record: result.record, live: false, previousParentAgentId };
  }

  notifyAgentState(agentId: string): void {
    const agent = this.agents.get(agentId);
    if (!agent || agent.internal) {
      return;
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async clearAgentAttention(agentId: string): Promise<void> {
    await this.waitForAgentClose(agentId);
    const agent = this.agents.get(agentId);
    if (!agent) {
      const registry = this.requireRegistry();
      const record = await registry.get(agentId);
      if (!record) throw new Error(`Agent not found: ${agentId}`);
      if (!record.requiresAttention) return;
      const updated = {
        ...record,
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
        updatedAt: this.nextStoredUpdatedAt(record),
      };
      await registry.upsert(updated);
      if (!updated.internal) this.dispatchStoredAgentState(updated);
      return;
    }
    if (agent.attention.requiresAttention) {
      agent.attention = { requiresAttention: false };
      await this.persistSnapshot(agent);
      this.emitState(agent, { persist: false });
    }
  }

  async archiveSnapshot(agentId: string, archivedAt: string): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) {
      await this.persistSnapshot(liveAgent, {
        internal: liveAgent.internal,
      });
      await this.closeAgent(agentId);
      this.discardRetainedAgentState(agentId);
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const nextRecord = buildArchivedAgentRecord(record, { archivedAt });
    await this.archiveNativeSession(record.provider, record.persistence);
    await registry.upsert(nextRecord);

    if (this.agents.has(agentId)) {
      this.notifyAgentState(agentId);
    } else {
      this.discardRetainedAgentState(agentId);
      if (!nextRecord.internal) {
        this.dispatchStoredAgentState(nextRecord);
      }
    }

    await this.fireAgentArchived(agentId);
    await this.cascadeArchiveChildren(agentId);

    return nextRecord;
  }

  async unarchiveSnapshot(
    agentId: string,
    updates?: { workspaceId?: string; title?: string; labels?: AgentLabelPatch },
  ): Promise<boolean> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record || !record.archivedAt) {
      return false;
    }

    await this.unarchiveNativeSession(record.provider, record.persistence);

    await registry.upsert({
      ...record,
      ...(updates?.workspaceId ? { workspaceId: updates.workspaceId } : {}),
      ...(updates?.title ? { title: updates.title } : {}),
      ...(updates?.labels ? { labels: applyLabelPatch(record.labels, updates.labels) } : {}),
      archivedAt: null,
      updatedAt: new Date().toISOString(),
    });

    if (this.getAgent(agentId)) {
      this.notifyAgentState(agentId);
    }
    return true;
  }

  async unarchiveSnapshotByHandle(handle: AgentPersistenceHandle): Promise<void> {
    const registry = this.requireRegistry();
    const records = await registry.list();
    const matched = records.find(
      (record) =>
        record.persistence?.provider === handle.provider &&
        record.persistence?.sessionId === handle.sessionId,
    );
    if (!matched) {
      return;
    }

    await this.unarchiveSnapshot(matched.id);
  }

  async updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
      nativeTitleOnly?: boolean;
      expectedNativeTitle?: string | null;
      expectedNativeSessionId?: string;
    },
  ): Promise<void> {
    if (updates.title)
      await this.getSessionTitles().rename({
        agentId,
        title: updates.title,
        nativeOnly: updates.nativeTitleOnly,
        expectedNativeTitle: updates.expectedNativeTitle,
        expectedSessionId: updates.expectedNativeSessionId,
      });
    if (updates.labels) await this.writeLabels(agentId, updates.labels);
  }

  async runAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AgentRunResult> {
    const events = this.streamAgent(agentId, prompt, options);
    const timeline: AgentTimelineItem[] = [];
    let finalText = "";
    let usage: AgentUsage | undefined;
    let canceled = false;

    for await (const event of events) {
      if (event.type === "timeline") {
        timeline.push(event.item);
      } else if (event.type === "turn_completed") {
        usage = event.usage;
      } else if (event.type === "turn_failed") {
        throw new Error(this.formatTurnFailedMessage(event));
      } else if (event.type === "turn_canceled") {
        canceled = true;
      }
    }

    finalText = this.getLastAssistantMessageFromTimeline(timeline) ?? "";

    const agent = this.requireAgent(agentId);
    const sessionId = agent.persistence?.sessionId;
    if (!sessionId) {
      throw new Error(`Agent ${agentId} has no persistence.sessionId after run completed`);
    }
    return {
      sessionId,
      finalText,
      usage,
      timeline,
      canceled,
    };
  }

  /**
   * Try to run a prompt out-of-band — i.e. without allocating a foreground turn
   * and without canceling any active turn. Returns true when the session
   * accepted the prompt as a side-effect command (e.g. /goal pause). Events
   * emitted by the handler flow through dispatchStream so they persist and
   * broadcast like normal timeline events.
   */
  tryRunOutOfBand(agentId: string, prompt: AgentPromptInput, options?: AgentRunOptions): boolean {
    const agent = this.requireSessionAgent(agentId);
    const handler = agent.session.tryHandleOutOfBand?.(prompt);
    if (!handler) {
      return false;
    }
    const recordPrompt = () => {
      if (options?.clientMessageId) {
        this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
          images: options.userMessageImages,
          turnRole: "start",
        });
        this.emitState(agent);
      }
    };
    const nativeWrite = agent.session.nativeHistory !== undefined;
    if (!nativeWrite) recordPrompt();
    const dispatch = (event: AgentStreamEvent): void => {
      // Persist timeline items so they show up in fetchAgentTimeline; broadcast
      // for live subscribers. Other event types are broadcast only.
      if (event.type === "timeline") {
        this.touchUpdatedAt(agent);
        const row = this.recordTimeline(agent.id, event.item);
        this.dispatchStream(agent.id, event, {
          seq: row.seq,
          epoch: this.timelineStore.getEpoch(agent.id),
          timestamp: row.timestamp,
        });
        return;
      }
      this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
    };
    void (async () => {
      let writesReady = !nativeWrite;
      try {
        await this.prepareNativeTimelineWrites(agent);
        writesReady = true;
        if (nativeWrite) recordPrompt();
        await handler.run({ emit: dispatch });
      } catch (error) {
        this.logger.error({ err: error, agentId }, "Out-of-band command failed");
        if (this.agents.get(agentId) !== agent) return;
        const text = error instanceof Error ? error.message : "Out-of-band command failed";
        const failure: AgentStreamEvent = {
          type: "timeline",
          provider: agent.provider,
          item: { type: "assistant_message", text: `[Error] ${text}` },
        };
        if (writesReady) dispatch(failure);
        else this.dispatchStream(agent.id, failure, { timestamp: new Date().toISOString() });
      }
    })();
    return true;
  }

  async appendTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.requireAgent(agentId);
    await this.prepareNativeTimelineWrites(agent);
    item = limitAgentTimelineItemContent(item);
    this.touchUpdatedAt(agent);
    const row = this.recordTimeline(agentId, item);
    this.dispatchStream(
      agentId,
      {
        type: "timeline",
        item,
        provider: agent.provider,
      },
      {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agentId),
        timestamp: row.timestamp,
      },
    );
    await this.persistSnapshot(agent);
  }

  async emitLiveTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.requireAgent(agentId);
    this.touchUpdatedAt(agent);
    this.dispatchStream(agentId, {
      type: "timeline",
      item,
      provider: agent.provider,
    });
  }

  private async startPendingForegroundTurn(params: {
    agent: ActiveManagedAgent;
    agentId: string;
    pendingRun: PendingForegroundRun;
    prompt: AgentPromptInput;
    options?: AgentRunOptions;
  }): Promise<string> {
    const { agent, agentId, pendingRun, prompt, options } = params;
    try {
      await this.prepareNativeTimelineWrites(agent);
      const result = await agent.session.startTurn(prompt, options);
      if (pendingRun.settled) {
        throw new Error(`Agent ${agentId} run was canceled before its turn started`);
      }
      return result.turnId;
    } catch (error) {
      if (pendingRun.settled) {
        throw error;
      }
      agent.pendingReplacement = false;
      const errorMsg = error instanceof Error ? error.message : "Failed to start turn";
      pendingRun.start = { status: "failed", error: errorMsg };
      await this.handleStreamEvent(agent, {
        type: "turn_failed",
        provider: agent.provider,
        error: errorMsg,
      });
      this.finalizeForegroundTurn(agent);
      this.runs.settleForegroundRun(agentId, pendingRun.token);
      throw error;
    }
  }

  streamAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): AsyncGenerator<AgentStreamEvent> {
    const existingAgent = this.requireSessionAgent(agentId);
    this.logger.trace(
      {
        agentId,
        provider: existingAgent.provider,
        sessionId: existingAgent.persistence?.sessionId ?? undefined,
        turnId: existingAgent.activeForegroundTurnId ?? undefined,
        lifecycle: existingAgent.lifecycle,
        activeForegroundTurnId: existingAgent.activeForegroundTurnId,
        hasTrackedRun: this.runs.hasRun(agentId),
        promptType: typeof prompt === "string" ? "string" : "structured",
        hasRunOptions: Boolean(options),
      },
      "agent.manager.stream.request",
    );
    const hasPendingReload = this.pendingAgentReloads.has(agentId);
    if (existingAgent.activeForegroundTurnId || this.runs.hasRun(agentId) || hasPendingReload) {
      this.logger.trace(
        {
          agentId,
          provider: existingAgent.provider,
          sessionId: existingAgent.persistence?.sessionId ?? undefined,
          turnId: existingAgent.activeForegroundTurnId ?? undefined,
          lifecycle: existingAgent.lifecycle,
          hasTrackedRun: this.runs.hasRun(agentId),
          hasPendingReload,
        },
        "agent.manager.stream.reject",
      );
      throw new Error(`Agent ${agentId} already has an active run`);
    }

    const agent = existingAgent;
    const isReplacement = agent.pendingReplacement;
    const nextLifecycle = agent.lifecycle === "error" ? "idle" : agent.lifecycle;
    agent.lifecycle = nextLifecycle;
    agent.lastError = undefined;

    const pendingRun = this.runs.createPendingRun(agentId);

    const streamForwarder = async function* streamForwarder(this: AgentManager) {
      let turnId: string;
      let turnStream: ReturnType<AgentRunState["createTurnStream"]> | null = null;
      turnId = await this.startPendingForegroundTurn({
        agent,
        agentId,
        pendingRun,
        prompt,
        options,
      });

      if (isReplacement) {
        agent.pendingReplacement = false;
      }
      const turnStartedAt = new Date();
      pendingRun.start = { status: "started", turnId };
      agent.activeForegroundTurnId = turnId;
      this.openActiveTurn(agent, turnId, turnStartedAt);
      agent.lifecycle = "running";
      this.touchUpdatedAt(agent);
      // AgentManager owns the accepted-turn boundary. Publish liveness before the canonical
      // prompt so clients can retire optimistic activity without painting an idle frame.
      // The provider's duplicate start for this turn is suppressed at the ingestion boundary.
      this.dispatchStream(
        agent.id,
        { type: "turn_started", provider: agent.provider, turnId },
        { timestamp: turnStartedAt.toISOString() },
      );
      const stagedSubmittedPromptEcho = options?.clientMessageId
        ? pendingRun.stagedEvents.find(
            (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
              event.type === "timeline" &&
              event.item.type === "user_message" &&
              event.item.clientMessageId === options.clientMessageId,
          )
        : undefined;
      if (options?.clientMessageId) {
        this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
          messageId: options.clientMessageId,
          images: options.userMessageImages,
          turnId,
          turnRole: "start",
          providerMessageId:
            stagedSubmittedPromptEcho?.item.type === "user_message"
              ? stagedSubmittedPromptEcho.item.messageId
              : undefined,
        });
      }
      for (const stagedEvent of pendingRun.stagedEvents.splice(0)) {
        const isAcceptedTurnStart =
          stagedEvent.type === "turn_started" && getAgentStreamEventTurnId(stagedEvent) === turnId;
        if (isAcceptedTurnStart || stagedEvent === stagedSubmittedPromptEcho) {
          continue;
        }
        this.enqueueSessionEvent(agent.id, stagedEvent);
      }
      this.emitState(agent);
      this.logger.trace(
        {
          agentId,
          provider: agent.provider,
          sessionId: agent.persistence?.sessionId ?? undefined,
          turnId,
          lifecycle: agent.lifecycle,
          activeForegroundTurnId: agent.activeForegroundTurnId,
        },
        "agent.manager.stream.start",
      );

      turnStream = this.runs.createTurnStream(turnId);
      this.runs.addWaiter(agent, turnStream.waiter);

      try {
        const acceptedTurnStartedEvent: AgentStreamEvent = {
          type: "turn_started",
          provider: agent.provider,
          turnId,
        };
        yield acceptedTurnStartedEvent;
        for await (const event of turnStream.events(isTurnTerminalEvent)) {
          yield event;
        }
      } finally {
        if (turnStream) {
          this.runs.deleteWaiter(agent, turnStream.waiter);
        }
        this.runs.settleForegroundRun(agentId, pendingRun.token);
        if (!agent.activeForegroundTurnId) {
          await this.refreshRuntimeInfo(agent);
        }
      }
    }.call(this);

    return streamForwarder;
  }

  private finalizeForegroundTurn(agent: ActiveManagedAgent, turnId?: string): void {
    const mutableAgent = agent;
    if (turnId) {
      this.runs.rememberFinalizedTurn(mutableAgent, turnId);
    }
    mutableAgent.activeForegroundTurnId = null;
    this.applyActiveTurnTerminal(mutableAgent, turnId);
    const terminalError = mutableAgent.lastError;
    const shouldHoldBusyForReplacement = mutableAgent.pendingReplacement && !terminalError;
    let nextLifecycle: "running" | "error" | "idle";
    if (shouldHoldBusyForReplacement) {
      nextLifecycle = "running";
    } else if (terminalError) {
      nextLifecycle = "error";
    } else {
      nextLifecycle = "idle";
    }
    mutableAgent.lifecycle = nextLifecycle;
    this.syncSessionPersistence(mutableAgent);
    if (!mutableAgent.persistence && mutableAgent.runtimeInfo?.sessionId) {
      mutableAgent.persistence = attachPersistenceCwd(
        { provider: mutableAgent.provider, sessionId: mutableAgent.runtimeInfo.sessionId },
        mutableAgent.cwd,
      );
    }
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: mutableAgent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: mutableAgent.lifecycle,
        terminalError,
        pendingReplacement: mutableAgent.pendingReplacement,
      },
      "agent.manager.finalize",
    );
    if (!shouldHoldBusyForReplacement) {
      this.touchUpdatedAt(mutableAgent);
      this.emitState(mutableAgent);
    }
  }

  private openActiveTurn(agent: ActiveManagedAgent, turnId: string, startedAt: Date): void {
    agent.activeTurnId = turnId;
    agent.activeTurnStartedAt = startedAt;
  }

  private applyActiveTurnTerminal(
    agent: ActiveManagedAgent,
    turnId?: string,
    fromHistory = false,
  ): ActiveTurnTerminalDisposition {
    if (fromHistory) return "stale";
    if (!agent.activeTurnId) return "untracked";
    if (turnId && agent.activeTurnId !== turnId) return "stale";
    agent.activeTurnId = null;
    agent.activeTurnStartedAt = null;
    return "closed_current";
  }

  replaceAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    return this.runForegroundMutation(agentId, () =>
      this.replaceAgentRunInternal(agentId, prompt, options),
    );
  }

  private async replaceAgentRunInternal(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    const snapshot = this.requireAgent(agentId);
    if (
      snapshot.lifecycle !== "running" &&
      !snapshot.activeForegroundTurnId &&
      !this.runs.hasRun(agentId)
    ) {
      return this.streamAgent(agentId, prompt, options);
    }

    const agent = this.requireSessionAgent(agentId);
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    try {
      await this.cancelAgentRunBefore(agentId, "replace");
      return this.streamAgent(agentId, prompt, options);
    } catch (error) {
      const latest = this.agents.get(agentId);
      if (latest) {
        latest.pendingReplacement = false;
      }
      throw error;
    }
  }

  async steerAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<SteerResult> {
    const agent = this.requireSessionAgent(agentId);
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId || !agent.session.steerActiveTurn) {
      return { status: "unavailable" };
    }
    const result = await this.runSteerAdmission(agent, expectedTurnId, async () => {
      const admission = await agent.session.steerActiveTurn!(prompt, {
        ...options,
        expectedTurnId,
      });
      if (admission.status === "accepted") {
        await this.recordAcceptedSteer(agent, prompt, options?.clientMessageId, expectedTurnId);
      }
      return admission;
    });
    // An unavailable answer is only safe to fall back from while this admission
    // still owns the active turn. Never let an A admission replace a later B.
    if (result.status === "unavailable" && agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
    return result;
  }

  async steerOrReplaceActiveTurn(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<ActiveTurnSteerDispatchResult> {
    const agent = this.requireSessionAgent(agentId);
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId) {
      return { status: "inactive" };
    }

    const result = agent.session.steerActiveTurn
      ? await this.runSteerAdmission(agent, expectedTurnId, async () => {
          const admission = await agent.session.steerActiveTurn!(prompt, {
            ...options,
            expectedTurnId,
          });
          if (admission.status === "accepted") {
            await this.recordAcceptedSteer(agent, prompt, options?.clientMessageId, expectedTurnId);
          }
          return admission;
        })
      : { status: "unavailable" as const };
    if (result.status === "accepted") {
      return { status: "steered" };
    }

    // Providers without autonomous steering keep their existing dispatch behavior. The shared
    // admission may recognize the turn, but only an accepted steer can own it without replacement.
    if (agent.activeForegroundTurnId === null && agent.activeTurnId === expectedTurnId) {
      return { status: "inactive" };
    }

    await this.beforeSteerUnavailableFallback?.({ agentId, expectedTurnId });
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    return {
      status: "replaced",
      iterator: await this.replaceAdmittedForegroundTurn(
        agent,
        expectedTurnId,
        prompt,
        stripSteerOptions(options),
      ),
    };
  }

  private assertSteerAdmissionOwnsTurn(agent: ActiveManagedAgent, expectedTurnId: string): void {
    if (agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
  }

  private async runSteerAdmission<T>(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.runForegroundMutation(agent.id, async () => {
      await this.drainSessionEvents(agent.id);
      this.agentStreamCoalescer.flushFor(agent.id);
      this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
      const barrier: SteerEventBarrier = { events: [] };
      this.steerEventBarriers.set(agent.id, barrier);
      try {
        return await operation();
      } finally {
        if (this.steerEventBarriers.get(agent.id) === barrier) {
          this.steerEventBarriers.delete(agent.id);
        }
        for (const event of barrier.events) {
          this.enqueueSessionEvent(agent.id, event);
        }
        await this.drainSessionEvents(agent.id);
      }
    });
  }

  private async runForegroundMutation<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.foregroundMutationTails.get(agentId);
    const run = previous ? previous.then(operation) : operation();
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.foregroundMutationTails.set(agentId, tail);
    try {
      return await run;
    } finally {
      if (this.foregroundMutationTails.get(agentId) === tail) {
        this.foregroundMutationTails.delete(agentId);
      }
    }
  }

  private async replaceAdmittedForegroundTurn(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    try {
      await this.cancelAgentRunBefore(agent.id, "replace");
      return this.streamAgent(agent.id, prompt, options);
    } catch (error) {
      const latest = this.agents.get(agent.id);
      if (latest) {
        latest.pendingReplacement = false;
      }
      throw error;
    }
  }

  private async recordAcceptedSteer(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string | undefined,
    expectedTurnId: string,
  ): Promise<void> {
    if (!clientMessageId) {
      return;
    }
    this.recordSubmittedPrompt(agent, prompt, clientMessageId, {
      messageId: clientMessageId,
      turnId: expectedTurnId,
      turnRole: "steer",
    });
    if (this.durableTimelineBuffer) {
      try {
        await this.durableTimelineBuffer.flush(agent.id);
      } catch (error) {
        throw new Error("Steering was accepted but its canonical message could not be persisted", {
          cause: error,
        });
      }
    }
    this.emitState(agent);
  }

  async waitForAgentRunStart(agentId: string, options?: WaitForAgentStartOptions): Promise<void> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingRun = this.runs.getPendingRun(agentId);
    if (
      (snapshot.lifecycle === "running" || pendingRun?.start.status === "started") &&
      !snapshot.pendingReplacement
    ) {
      return;
    }

    if (!snapshot.activeForegroundTurnId && !pendingRun && !snapshot.pendingReplacement) {
      throw new Error(`Agent ${agentId} has no pending run`);
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent_start aborted");
    }

    await new Promise<void>((resolvePromise, reject) => {
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent_start aborted"));
        return;
      }

      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finishOk = () => {
        cleanup();
        resolvePromise();
      };

      const finishErr = (error: unknown) => {
        cleanup();
        reject(error);
      };

      if (options?.signal) {
        abortHandler = () =>
          finishErr(createAbortError(options.signal, "wait_for_agent_start aborted"));
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      const checkCurrentState = () => {
        const current = this.getAgent(agentId);
        if (!current) {
          finishErr(new Error(`Agent ${agentId} not found`));
          return true;
        }

        const currentPendingRun = this.runs.getPendingRun(agentId);
        if (
          (current.lifecycle === "running" || currentPendingRun?.start.status === "started") &&
          !current.pendingReplacement
        ) {
          finishOk();
          return true;
        }

        if (currentPendingRun?.start.status === "failed") {
          finishErr(new Error(currentPendingRun.start.error));
          return true;
        }

        if (current.lifecycle === "error" && !currentPendingRun) {
          finishErr(new Error(current.lastError ?? `Agent ${agentId} failed to start`));
          return true;
        }

        if (!currentPendingRun && !current.activeForegroundTurnId && !current.pendingReplacement) {
          finishErr(new Error(`Agent ${agentId} run finished before starting`));
          return true;
        }

        return false;
      };

      unsubscribe = this.subscribe(
        (event) => {
          if (event.type !== "agent_state" || event.agent.id !== agentId) {
            return;
          }
          checkCurrentState();
        },
        { agentId, replayState: false },
      );

      checkCurrentState();
    });
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    const agent = this.requireAgent(agentId);
    agent.inFlightPermissionResponses.add(requestId);

    try {
      const result = await agent.session.respondToPermission(requestId, response);
      agent.pendingPermissions.delete(requestId);

      try {
        await this.refreshSessionState(agent);
      } catch (error) {
        this.logger.error({ err: error, agentId, requestId }, "权限响应后刷新智能体会话状态失败");
      }

      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent);

      const resolution = agent.bufferedPermissionResolutions.get(requestId) ?? {
        type: "permission_resolved" as const,
        provider: agent.provider,
        requestId,
        resolution: response,
      };
      agent.bufferedPermissionResolutions.delete(requestId);
      this.dispatchStream(agent.id, resolution, { timestamp: new Date().toISOString() });

      return result;
    } finally {
      agent.inFlightPermissionResponses.delete(requestId);
      agent.bufferedPermissionResolutions.delete(requestId);
    }
  }

  async cancelAgentRun(agentId: string): Promise<AgentRunCancellationResult> {
    return this.runForegroundMutation(agentId, () => this.cancelAgentRunNow(agentId));
  }

  private async cancelAgentRunNow(agentId: string): Promise<AgentRunCancellationResult> {
    const agent = this.requireSessionAgent(agentId);
    const run =
      this.runs.getRun(agentId) ??
      (agent.lifecycle === "running" ? this.runs.trackAutonomousRun(agentId, null) : null);
    if (!run) {
      return { status: "not_running" };
    }

    const interruptAcknowledged = await this.interruptSession(agent.session, agentId);
    const settlement = await this.waitWithTimeout({
      operation: run.settledPromise,
      timeoutMs: interruptAcknowledged
        ? INTERRUPT_SESSION_TIMEOUT_MS
        : this.rescueTimeouts.interruptSessionMs,
    });

    if (!interruptAcknowledged) {
      return { status: settlement === "completed" ? "settled" : "refused" };
    }

    const runTurnId = this.runs.getTurnId(agentId);
    if (settlement === "timed_out" && runTurnId) {
      this.logger.warn(
        { agentId, turnId: runTurnId, kind: run.kind },
        "cancelAgentRun: acknowledged turn still active after timeout, force-canceling",
      );
      await this.dispatchSessionEvent(agent, {
        type: "turn_canceled",
        provider: agent.provider,
        reason: "interrupted",
        turnId: runTurnId,
      });
      await run.settledPromise;
    } else if (settlement === "timed_out" && run.kind === "foreground") {
      this.logger.warn(
        { agentId, kind: run.kind },
        "cancelAgentRun: acknowledged pending turn still active after timeout, clearing it",
      );
      this.runs.settleForegroundRun(agentId, run.token);
      if (!agent.pendingReplacement) {
        agent.lifecycle = "idle";
        this.touchUpdatedAt(agent);
        this.emitState(agent);
      }
    } else if (settlement === "timed_out" && run.kind === "autonomous") {
      this.logger.warn(
        { agentId, kind: run.kind },
        "cancelAgentRun: acknowledged turn still active after timeout, force-canceling",
      );
      await this.dispatchSessionEvent(agent, {
        type: "turn_canceled",
        provider: agent.provider,
        reason: "interrupted",
      });
    }

    if (agent.pendingPermissions.size > 0) {
      this.resolvePendingPermissionsForAgent(agent, agent.provider, undefined, "Interrupted");
      this.touchUpdatedAt(agent);
      this.emitState(agent);
    }
    return { status: "settled" };
  }

  private async cancelAgentRunBefore(
    agentId: string,
    action: "reload" | "replace" | "rewind",
  ): Promise<void> {
    const result = await this.cancelAgentRunNow(agentId);
    if (result.status === "refused") {
      throw new AgentRunCancellationError(agentId, action);
    }
  }

  private async interruptSession(session: AgentSession, agentId: string): Promise<boolean> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.interrupt(),
        timeoutMs: this.rescueTimeouts.interruptSessionMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Session interrupt failed after timeout during cancel",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.interruptSessionMs },
          "Timed out interrupting session during cancel",
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error({ err: error, agentId }, "Failed to interrupt session");
      return false;
    }
  }

  getPendingPermissions(agentId: string): AgentPermissionRequest[] {
    const agent = this.requireSessionAgent(agentId);
    return Array.from(agent.pendingPermissions.values());
  }

  private peekPendingPermission(agent: ManagedAgent): AgentPermissionRequest | null {
    const iterator = agent.pendingPermissions.values().next();
    return iterator.done ? null : iterator.value;
  }

  /**
   * Hydrates the timeline from provider history if the agent's durable
   * timeline is empty (e.g., imported agents that have provider history
   * on disk but no persisted timeline rows). No-ops if already hydrated.
   */
  async hydrateTimelineFromProvider(
    agentId: string,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    if (agent.session.nativeHistory) {
      await this.hydrateNativeCanonicalHistory(agent, options);
      return;
    }
    if (options?.force && this.progressiveHistoryLoads.has(agentId))
      await this.waitForBackgroundHistory(agentId);
    const continuation = agent.session.historyContinuation;
    if (continuation && options?.force) {
      await continuation();
      agent.session.historyContinuation = undefined;
    }
    if (continuation && !options?.force && !this.progressiveHistoryLoads.has(agentId)) {
      await this.primeProgressiveHistory(agent, continuation);
      return;
    }
    try {
      await this.hydrateTimelineFromLegacyProviderHistory(agent, options);
    } catch (error) {
      if (options?.emitReplacement) {
        this.logger.error({ err: error, agentId }, "Reloaded agent history could not be committed");
        try {
          await this.closeAgent(agentId);
        } catch (closeError) {
          this.logger.error(
            { err: closeError, agentId },
            "Failed to release runtime after history reload failed",
          );
          const reloadFailure = new AggregateError(
            [error, closeError],
            "重新加载历史失败，运行时释放也未完成，请重试释放运行时。",
            { cause: error },
          );
          throw reloadFailure;
        }
      }
      throw error;
    }
    if (options?.emitReplacement) {
      this.dispatch({
        type: "timeline_replacement",
        agentId,
        epoch: this.timelineStore.getEpoch(agentId),
      });
    }
  }

  private async hydrateNativeCanonicalHistory(
    agent: ActiveManagedAgent,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    const history = agent.session.nativeHistory;
    if (!history) throw new Error("原生浏览连接已关闭。");
    await history.complete();
    const events: AgentStreamEvent[] = [];
    for await (const raw of agent.session.streamHistory())
      events.push(limitAgentStreamEventContent(raw));
    if (this.agents.get(agent.id) !== agent) throw new Error("原生历史读取期间会话已释放。");
    const seed = this.durableTimelineStore
      ? await this.durableTimelineStore.getCommittedRows(agent.id)
      : this.timelineStore.getRows(agent.id);
    const timeline = events.filter(
      (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
        event.type === "timeline" &&
        !(event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)),
    );
    const rows = reconcileProviderHistory(
      seed,
      timeline.map((event) => ({
        item: event.item,
        timestamp: event.timestamp,
        turnId: event.turnId,
      })),
      { mode: "force" },
    );
    if (this.agents.get(agent.id) !== agent) throw new Error("原生历史提交前会话已释放。");
    await this.commitCompleteHistorySnapshot(agent.id, rows);
    if (this.agents.get(agent.id) !== agent) throw new Error("原生历史提交期间会话已释放。");
    this.timelineStore.initialize(agent.id, { rows });
    this.completeNativeHistories.add(agent.session);
    agent.historyPrimed = true;
    for (const update of this.providerSubagents.deleteParent(agent.id))
      this.dispatch({ type: "provider_subagent", event: update });
    for (const event of events)
      if (event.type === "provider_subagent")
        this.dispatch({
          type: "provider_subagent",
          event: this.providerSubagents.apply(agent.id, event.provider, event.event),
        });
    if (options?.emitReplacement)
      this.dispatch({
        type: "timeline_replacement",
        agentId: agent.id,
        epoch: this.timelineStore.getEpoch(agent.id),
      });
  }

  rewind(agentId: string, messageId: string, mode: RewindMode): Promise<void> {
    return this.runForegroundMutation(agentId, () => this.rewindInternal(agentId, messageId, mode));
  }

  private async rewindInternal(
    agentId: string,
    messageId: string,
    mode: RewindMode,
  ): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    if (this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "rewind");
    }

    const lock = this.runs.createPendingRun(agentId);
    try {
      const providerMessageId = this.timelineStore.resolveProviderMessageId(agentId, messageId);
      this.logger.info(
        { agentId, provider: agent.provider, messageId, providerMessageId, mode },
        "agent.rewind.start",
      );
      await invokeRewindCapability(agent.session, { messageId: providerMessageId, mode });
      // 撤回锁会暂存 thread_started，不能靠该事件保存替换后的原生会话。
      const persistenceChanged = this.syncSessionPersistence(agent);
      await this.refreshRuntimeInfo(agent, { emit: false });
      if (mode !== "files") {
        await this.hydrateTimelineFromProvider(agentId, {
          force: true,
          broadcast: true,
          broadcastTimeline: false,
        });
        this.dispatch({
          type: "timeline_replacement",
          agentId,
          epoch: this.timelineStore.getEpoch(agentId),
        });
      } else if (persistenceChanged) {
        this.emitState(agent);
      }
      await this.persistSnapshot(agent);
      this.logger.info(
        { agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.complete",
      );
    } catch (error) {
      this.logger.error(
        { err: error, agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.failed",
      );
      throw error;
    } finally {
      this.runs.settleForegroundRun(agentId, lock.token);
    }
  }

  async deleteCommittedTimeline(agentId: string): Promise<void> {
    if (!this.durableTimelineStore) {
      return;
    }
    await this.durableTimelineBuffer?.discard(agentId);
    await this.durableTimelineStore.deleteAgent(agentId);
  }

  async deleteAgentState(agentId: string): Promise<void> {
    this.discardRetainedAgentState(agentId);
    await this.deleteCommittedTimeline(agentId);
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    const agent = this.agents.get(agentId);
    if (!agent) {
      return null;
    }

    return await this.getLastAssistantMessageFromStores(agentId);
  }

  private getLastAssistantMessageFromTimeline(
    timeline: readonly AgentTimelineItem[],
  ): string | null {
    return this.getLastAssistantMessageSegmentFromTimeline(timeline)?.text ?? null;
  }

  private getLastAssistantMessageSegmentFromTimeline(
    timeline: readonly AgentTimelineItem[],
  ): { text: string; startsAtBeginning: boolean } | null {
    // Collect the last contiguous assistant messages (Claude streams chunks)
    const chunks: string[] = [];
    let startsAtBeginning = false;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const item = timeline[i];
      if (item.type !== "assistant_message") {
        if (chunks.length) {
          break;
        }
        continue;
      }
      chunks.push(item.text);
      startsAtBeginning = i === 0;
    }

    if (!chunks.length) {
      return null;
    }

    return {
      text: chunks.toReversed().join(""),
      startsAtBeginning,
    };
  }

  private async getLastAssistantMessageFromStores(agentId: string): Promise<string | null> {
    const liveTimeline = this.timelineStore.getItems(agentId);
    const liveSegment = this.getLastAssistantMessageSegmentFromTimeline(liveTimeline);
    if (!this.durableTimelineStore) {
      return liveSegment?.text ?? null;
    }

    if (!liveSegment) {
      return await this.durableTimelineStore.getLastAssistantMessage(agentId);
    }

    if (!liveSegment.startsAtBeginning) {
      return liveSegment.text;
    }

    const lastDurableItem = await this.durableTimelineStore.getLastItem(agentId);
    if (lastDurableItem?.type !== "assistant_message") {
      return liveSegment.text;
    }

    const durableMessage = await this.durableTimelineStore.getLastAssistantMessage(agentId);
    return durableMessage ? `${durableMessage}${liveSegment.text}` : liveSegment.text;
  }

  private async getLastItemFromStores(agentId: string): Promise<AgentTimelineItem | null> {
    const lastLiveItem = this.timelineStore.getLastItem(agentId);
    if (lastLiveItem) {
      return lastLiveItem;
    }
    if (!this.durableTimelineStore) {
      return null;
    }
    return await this.durableTimelineStore.getLastItem(agentId);
  }

  async waitForAgentEvent(
    agentId: string,
    options?: WaitForAgentOptions,
  ): Promise<WaitForAgentResult> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingForegroundRun = this.runs.getPendingRun(agentId);
    const hasForegroundTurn =
      Boolean(snapshot.activeForegroundTurnId) || Boolean(pendingForegroundRun);

    const immediatePermission = this.peekPendingPermission(snapshot);
    if (immediatePermission) {
      return {
        status: snapshot.lifecycle,
        permission: immediatePermission,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }

    const initialStatus = snapshot.lifecycle;
    const initialBusy = isAgentBusy(initialStatus) || hasForegroundTurn;
    const waitForActive = options?.waitForActive ?? false;
    if (!waitForActive && !initialBusy) {
      return {
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }
    if (waitForActive && !initialBusy && !hasForegroundTurn) {
      return {
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent aborted");
    }

    return await new Promise<WaitForAgentResult>((resolvePromise, reject) => {
      // Bug #1 Fix: Check abort signal AGAIN inside Promise constructor
      // to avoid race condition between pre-Promise check and abort listener registration
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent aborted"));
        return;
      }

      let currentStatus: AgentLifecycleStatus = initialStatus;
      let hasStarted =
        isAgentBusy(initialStatus) ||
        Boolean(snapshot.activeForegroundTurnId) ||
        pendingForegroundRun?.start.status === "started";
      let terminalStatusOverride: AgentLifecycleStatus | null = null;
      let finished = false;

      // Bug #3 Fix: Declare unsubscribe and abortHandler upfront so cleanup can reference them
      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        // Clean up subscription
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }

        // Clean up abort listener
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finish = (permission: AgentPermissionRequest | null) => {
        if (finished) {
          return;
        }
        finished = true;
        cleanup();
        void this.getLastAssistantMessage(agentId)
          .then((lastMessage) => {
            resolvePromise({
              status: currentStatus,
              permission,
              lastMessage,
            });
            return;
          })
          .catch(reject);
      };

      // Bug #3 Fix: Set up abort handler BEFORE subscription
      // to ensure cleanup handlers exist before callback can fire
      if (options?.signal) {
        abortHandler = () => {
          cleanup();
          reject(createAbortError(options.signal, "wait_for_agent aborted"));
        };
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      // Bug #3 Fix: Now subscribe with cleanup handlers already in place
      // This prevents race condition if callback fires synchronously with replayState: true
      unsubscribe = this.subscribe(
        (event) => {
          if (event.type === "agent_state") {
            currentStatus = event.agent.lifecycle;
            const pending = this.peekPendingPermission(event.agent);
            if (pending) {
              finish(pending);
              return;
            }
            if (isAgentBusy(event.agent.lifecycle)) {
              hasStarted = true;
              return;
            }
            if (!waitForActive || hasStarted) {
              if (terminalStatusOverride) {
                currentStatus = terminalStatusOverride;
              }
              finish(null);
            }
            return;
          }

          if (event.type === "agent_stream") {
            if (event.event.type === "permission_requested") {
              finish(event.event.request);
              return;
            }
            if (event.event.type === "turn_failed") {
              hasStarted = true;
              terminalStatusOverride = "error";
              return;
            }
            if (event.event.type === "turn_completed") {
              hasStarted = true;
            }
            if (event.event.type === "turn_canceled") {
              hasStarted = true;
            }
          }
        },
        { agentId, replayState: true },
      );
    });
  }

  private async registerSession(
    session: AgentSession,
    config: AgentSessionConfig,
    agentId: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      timeline?: AgentTimelineItem[];
      timelineRows?: AgentTimelineRow[];
      timelineNextSeq?: number;
      persistence?: AgentPersistenceHandle;
      historyPrimed?: boolean;
      lastUsage?: AgentUsage;
      lastError?: string;
      attention?: AttentionState;
      initialTitle?: string | null;
      publishWhenReady?: boolean;
      workspaceId?: string;
      owner?: AgentOwner;
    },
  ): Promise<ManagedAgent> {
    let registered = false;
    try {
      this.assertAcceptingAgentRegistrations();
      const resolvedAgentId = validateAgentId(agentId, "registerSession");
      if (this.agents.has(resolvedAgentId)) {
        throw new Error(`Agent with id ${resolvedAgentId} already exists`);
      }
      const initialPersistedTitle = await this.resolveInitialPersistedTitle(
        resolvedAgentId,
        config,
        options?.initialTitle ?? null,
      );

      const now = new Date();
      const { durableHistoryComplete } = await this.initializeAgentTimelineForRegister({
        agentId: resolvedAgentId,
        now,
        options,
        nativeBrowse: session.nativeHistory !== undefined,
      });

      const managed = this.buildManagedAgentForRegister({
        resolvedAgentId,
        session,
        config,
        now,
        options,
      });

      if (managed.historyPrimed && !durableHistoryComplete) {
        await this.commitCompleteHistorySnapshot(resolvedAgentId);
      }
      this.assertAcceptingAgentRegistrations();
      this.agents.set(resolvedAgentId, managed);
      registered = true;
      // Initialize previousStatus to track transitions
      this.previousStatuses.set(resolvedAgentId, managed.lifecycle);
      await this.refreshRuntimeInfo(managed, { emit: false });
      this.assertAgentRegistrationActive(managed);
      await this.persistSnapshot(managed, {
        title: initialPersistedTitle,
      });
      this.assertAgentRegistrationActive(managed);
      if (!options?.publishWhenReady) {
        this.emitState(managed, { persist: false });
      }

      await this.refreshSessionState(managed, { emit: false });
      if (options?.persistence) {
        await this.refreshUsage(managed, { emit: false });
      }
      this.assertAgentRegistrationActive(managed);
      managed.lifecycle = "idle";
      this.touchUpdatedAt(managed);
      await this.persistSnapshot(managed);
      this.assertAgentRegistrationActive(managed);
      this.emitState(managed, { persist: false });
      this.subscribeToSession(managed);
      if (session.prepareMetadata) {
        const prepareMetadata = session
          .prepareMetadata()
          .then(async () => {
            if (this.agents.get(managed.id) !== managed) return;
            await this.refreshRuntimeInfo(managed, { emit: false });
            if (this.agents.get(managed.id) !== managed) return;
            this.syncFeaturesFromSession(managed);
            this.touchUpdatedAt(managed);
            // 即使模型未改变，也要推送新增的菜单能力；不能等下一次对话才刷新。
            this.emitState(managed);
            return undefined;
          })
          .catch((error) => {
            this.logger.error(
              { err: error, agentId: managed.id },
              "Failed to prepare session metadata",
            );
          });
        this.trackBackgroundTask(prepareMetadata);
      }
      const refreshTitle = this.refreshAgentSessionTitle(managed.id).catch((error) => {
        this.logger.error(
          { err: error, agentId: managed.id },
          "Failed to read native session title",
        );
      });
      this.trackBackgroundTask(refreshTitle);
      return { ...managed };
    } catch (error) {
      if (!registered) {
        await this.closeUnregisteredSession(session);
      }
      throw error;
    }
  }

  private assertAcceptingAgentRegistrations(): void {
    if (!this.acceptingAgentRegistrations) {
      throw new AgentManagerShuttingDownError();
    }
  }

  private assertAgentRegistrationActive(agent: ActiveManagedAgent): void {
    if (!this.acceptingAgentRegistrations || this.agents.get(agent.id) !== agent) {
      throw new AgentManagerShuttingDownError();
    }
  }

  private async closeUnregisteredSession(session: AgentSession): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to close unregistered agent session");
    }
  }

  private async initializeAgentTimelineForRegister(params: {
    agentId: string;
    nativeBrowse: boolean;
    now: Date;
    options:
      | {
          timeline?: AgentTimelineItem[];
          timelineRows?: AgentTimelineRow[];
          timelineNextSeq?: number;
          persistence?: AgentPersistenceHandle;
          createdAt?: Date;
          updatedAt?: Date;
        }
      | undefined;
  }): Promise<{ durableHistoryComplete: boolean }> {
    const { agentId, now, options } = params;
    const timelineAlreadyPrimed = this.timelineStore.has(agentId);
    const explicitTimelineSeed = buildExplicitTimelineSeedForRegister(now, options);
    const shouldSeedFromDurable =
      !params.nativeBrowse &&
      !explicitTimelineSeed &&
      !this.timelineStore.has(agentId) &&
      this.durableTimelineStore !== undefined;
    const durableTimelineSeed = shouldSeedFromDurable
      ? await this.loadCommittedTimelineSeed(agentId, now)
      : null;
    const durableHistoryComplete =
      timelineAlreadyPrimed || durableTimelineSeed?.historyComplete === true;
    const timelineSeed = explicitTimelineSeed ?? durableTimelineSeed;
    if (timelineSeed || !this.timelineStore.has(agentId)) {
      this.timelineStore.initialize(agentId, timelineSeed ?? { timestamp: now.toISOString() });
    }
    if (options?.timelineRows?.length) {
      this.enqueueDurableTimelineBulkInsert(agentId, options.timelineRows);
    }
    return { durableHistoryComplete };
  }

  private buildManagedAgentForRegister(params: {
    resolvedAgentId: string;
    session: AgentSession;
    config: AgentSessionConfig;
    now: Date;
    options:
      | {
          createdAt?: Date;
          updatedAt?: Date;
          lastUserMessageAt?: Date | null;
          labels?: Record<string, string>;
          historyPrimed?: boolean;
          lastUsage?: AgentUsage;
          lastError?: string;
          attention?: AttentionState;
          persistence?: AgentPersistenceHandle;
          workspaceId?: string;
          owner?: AgentOwner;
        }
      | undefined;
  }): ActiveManagedAgent {
    const { resolvedAgentId, session, config, now, options } = params;
    return {
      id: resolvedAgentId,
      provider: config.provider,
      cwd: config.cwd,
      workspaceId: options?.workspaceId,
      owner: options?.owner,
      session,
      capabilities: session.capabilities,
      config,
      runtimeInfo: undefined,
      lifecycle: "initializing",
      createdAt: options?.createdAt ?? now,
      updatedAt: options?.updatedAt ?? now,
      availableModes: [],
      currentModeId: null,
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      foregroundTurnWaiters: new Set<ForegroundTurnWaiter>(),
      finalizedForegroundTurnIds: new Set<string>(),
      unsubscribeSession: null,
      persistence: attachPersistenceCwd(
        options?.persistence ?? session.describePersistence(),
        config.cwd,
      ),
      historyPrimed: options?.historyPrimed ?? false,
      lastUserMessageAt: options?.lastUserMessageAt ?? null,
      lastUsage: options?.lastUsage,
      lastError: options?.lastError,
      attention: resolveInitialAttention(options?.attention),
      internal: config.internal ?? false,
      labels: options?.labels ?? {},
    } as ActiveManagedAgent;
  }

  private async loadCommittedTimelineSeed(
    agentId: string,
    now: Date,
  ): Promise<SeedAgentTimelineOptions & { historyComplete?: boolean }> {
    if (!this.durableTimelineStore) {
      return { timestamp: now.toISOString() };
    }

    const snapshot = await this.durableTimelineStore.getCommittedSnapshot(agentId);
    const rows = snapshot.rows;
    return {
      rows,
      nextSeq: rows.length > 0 ? rows[rows.length - 1]!.seq + 1 : 1,
      timestamp: now.toISOString(),
      historyComplete: snapshot.historyComplete,
    };
  }

  private prepareAgentForClosure(
    agent: LiveManagedAgent,
    cancelReason: string,
  ): ManagedAgentClosed {
    if (agent.session != null) this.syncSessionPersistence(agent);
    this.progressiveHistoryLoads.delete(agent.id);
    this.historyPreviewRebases.delete(agent.id);
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    this.agents.delete(agent.id);
    this.previousStatuses.delete(agent.id);
    if (agent.unsubscribeSession) {
      agent.unsubscribeSession();
      agent.unsubscribeSession = null;
    }
    this.runs.cancelWaiters(agent, (turnId) => ({
      type: "turn_canceled",
      provider: agent.provider,
      reason: cancelReason,
      turnId,
    }));
    this.runs.clearAgentRun(agent.id);
    return {
      ...agent,
      lifecycle: "closed",
      session: null,
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      pendingPermissions: new Map(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      foregroundTurnWaiters: new Set(),
      finalizedForegroundTurnIds: new Set(),
      unsubscribeSession: null,
    };
  }

  private discardRetainedAgentState(agentId: string): void {
    this.progressiveHistoryLoads.delete(agentId);
    this.historyPreviewRebases.delete(agentId);
    this.timelineStore.delete(agentId);
    for (const event of this.providerSubagents.deleteParent(agentId)) {
      this.dispatch({ type: "provider_subagent", event });
    }
  }

  private async releaseRetainedAgentState(agentId: string): Promise<void> {
    await this.sessionEventTails.get(agentId);
    await this.durableTimelineBuffer?.flush(agentId);
    const updates = this.durableTimelineUpdates.get(agentId);
    if (updates) await Promise.all(updates);
    await this.durableTimelineStore?.release(agentId);
    this.discardRetainedAgentState(agentId);
  }

  private emitClosedAgent(agent: ManagedAgentClosed, options?: { persist?: boolean }): void {
    this.emitState(agent, options);
  }
  private subscribeToSession(agent: ActiveManagedAgent): void {
    if (agent.unsubscribeSession) {
      return;
    }
    const agentId = agent.id;
    const unsubscribe = agent.session.subscribe((event: AgentStreamEvent) => {
      this.enqueueSessionEvent(agentId, event);
    });
    agent.unsubscribeSession = unsubscribe;
  }

  private enqueueSessionEvent(agentId: string, event: AgentStreamEvent): void {
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: this.agents.get(agentId)?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        event,
      },
      "agent.manager.enqueue",
    );
    const steerBarrier = this.steerEventBarriers.get(agentId);
    if (steerBarrier) {
      steerBarrier.events.push(event);
      return;
    }
    const pendingRun = this.runs.getPendingRun(agentId);
    if (pendingRun?.start.status === "pending") {
      pendingRun.stagedEvents.push(event);
      return;
    }
    const previous = this.sessionEventTails.get(agentId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const current = this.agents.get(agentId);
        if (!current) {
          return;
        }
        if (current.session == null) {
          return;
        }
        this.logger.trace(
          {
            agentId,
            provider: event.provider,
            sessionId: current.persistence?.sessionId ?? undefined,
            turnId: getAgentStreamEventTurnId(event),
            event,
          },
          "agent.manager.dequeue",
        );
        await this.dispatchSessionEvent(current, event);
        return;
      })
      .catch((err) => {
        this.logger.error(
          { err, agentId, eventType: event.type },
          "Failed to process session event",
        );
      });

    this.sessionEventTails.set(agentId, next);
    this.trackBackgroundTask(next);
    void next.finally(() => {
      if (this.sessionEventTails.get(agentId) === next) {
        this.sessionEventTails.delete(agentId);
      }
    });
  }

  /**
   * Provider mutations may synchronously emit config events that are processed through the
   * asynchronous session queue. Apply those events before committing the mutation's explicit
   * manager state so call order remains authoritative.
   */
  private async drainSessionEvents(agentId: string): Promise<void> {
    while (true) {
      const tail = this.sessionEventTails.get(agentId);
      if (!tail) {
        return;
      }
      await tail;
      if (this.sessionEventTails.get(agentId) === tail) {
        return;
      }
    }
  }

  private async dispatchSessionEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
  ): Promise<void> {
    if (event.type === "provider_subagent") {
      const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
      this.dispatch({ type: "provider_subagent", event: update });
      return;
    }
    const turnId = getAgentStreamEventTurnId(event);
    const matchingWaiters = this.runs.getMatchingWaiters(agent, turnId);
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        matchingWaiterCount: matchingWaiters.length,
        event,
      },
      "agent.manager.dispatch_session_event",
    );

    const shouldNotifyWaiters = await this.handleStreamEvent(agent, event);

    if (!shouldNotifyWaiters) {
      return;
    }

    this.runs.notifyWaiters(matchingWaiters, event, {
      terminal: isTurnTerminalEvent(event),
    });
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        notifiedWaiterCount: matchingWaiters.length,
        terminal: isTurnTerminalEvent(event),
        event,
      },
      "agent.manager.notify_waiters",
    );
  }

  private async resolveInitialPersistedTitle(
    agentId: string,
    config: AgentSessionConfig,
    fallbackTitle: string | null,
  ): Promise<string | null> {
    const existing = await this.registry?.get(agentId);
    if (existing) {
      return existing.title ?? null;
    }
    const explicitTitle =
      typeof config.title === "string" && config.title.trim().length > 0
        ? config.title.trim()
        : null;
    return explicitTitle ?? fallbackTitle;
  }

  private async persistSnapshot(
    agent: ManagedAgent,
    options?: { title?: string | null; internal?: boolean },
  ): Promise<void> {
    if (!this.registry) {
      return;
    }
    // Don't persist internal agents - they're ephemeral system tasks
    if (agent.internal) {
      return;
    }
    await this.registry.applySnapshot(agent, options);
  }

  private requireRegistry(): AgentStorage {
    if (!this.registry) {
      throw new Error("Agent storage unavailable");
    }
    return this.registry;
  }

  private async refreshSessionState(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const modes = await agent.session.getAvailableModes();
      agent.availableModes = modes;
    } catch {
      agent.availableModes = [];
    }

    try {
      agent.currentModeId = await agent.session.getCurrentMode();
    } catch {
      agent.currentModeId = null;
    }

    try {
      const pending = agent.session.getPendingPermissions();
      agent.pendingPermissions = new Map(pending.map((request) => [request.id, request]));
    } catch {
      agent.pendingPermissions.clear();
    }

    this.syncFeaturesFromSession(agent);
    await this.refreshRuntimeInfo(agent, options);
  }

  private syncSessionPersistence(agent: ActiveManagedAgent): boolean {
    const handle = attachPersistenceCwd(agent.session.describePersistence(), agent.cwd);
    if (handle === null || isDeepStrictEqual(handle, agent.persistence)) return false;
    agent.persistence = handle;
    return true;
  }

  private async refreshRuntimeInfo(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const newInfo = await agent.session.getRuntimeInfo();
      const changed =
        newInfo.model !== agent.runtimeInfo?.model ||
        newInfo.thinkingOptionId !== agent.runtimeInfo?.thinkingOptionId ||
        newInfo.sessionId !== agent.runtimeInfo?.sessionId ||
        newInfo.modeId !== agent.runtimeInfo?.modeId;
      agent.runtimeInfo = newInfo;
      if (!agent.persistence && newInfo.sessionId) {
        agent.persistence = attachPersistenceCwd(
          { provider: agent.provider, sessionId: newInfo.sessionId },
          agent.cwd,
        );
      }
      // Emit state if runtimeInfo changed so clients get the updated model
      if (changed && options?.emit !== false) {
        this.emitState(agent);
      }
    } catch {
      // Keep existing runtimeInfo if refresh fails.
    }
  }

  private async refreshUsage(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    if (!agent.session.getUsage) {
      return;
    }
    try {
      const usage = await agent.session.getUsage();
      if (!usage) {
        return;
      }
      agent.lastUsage = { ...agent.lastUsage, ...usage };
      if (options?.emit !== false) {
        this.emitState(agent);
      }
    } catch (error) {
      this.logger.error(
        {
          err: error,
          agentId: agent.id,
          provider: agent.provider,
          sessionId: agent.persistence?.sessionId ?? undefined,
        },
        "刷新智能体上下文用量失败",
      );
    }
  }

  private async hydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    if (agent.historyPrimed && !options?.force) {
      return;
    }

    const broadcast = options?.broadcast ?? false;
    const broadcastTimeline = options?.broadcastTimeline ?? broadcast;

    if (options?.force) {
      await this.forceHydrateTimelineFromLegacyProviderHistory(
        agent,
        typeof broadcast === "function" ? broadcast() : broadcast,
        typeof broadcastTimeline === "function" ? broadcastTimeline() : broadcastTimeline,
      );
      return;
    }

    await this.primeTimelineFromLegacyProviderHistory(agent, broadcast, broadcastTimeline);
  }

  private async forceHydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean,
    broadcastTimeline: boolean,
  ): Promise<void> {
    const historyEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    const providerSubagentEvents: Extract<AgentStreamEvent, { type: "provider_subagent" }>[] = [];
    for await (const rawEvent of agent.session.streamHistory()) {
      const event = limitAgentStreamEventContent(rawEvent);
      if (event.type === "timeline") {
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        historyEvents.push(event);
      } else if (event.type === "provider_subagent") {
        providerSubagentEvents.push(event);
      }
    }

    const reconciledRows = reconcileProviderHistory(
      this.timelineStore.getRows(agent.id),
      historyEvents.map((event) => ({ item: event.item, timestamp: event.timestamp })),
      { mode: "force" },
    );
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    await this.durableTimelineBuffer?.flush(agent.id);
    await this.deleteCommittedTimeline(agent.id);
    this.timelineStore.delete(agent.id);
    this.timelineStore.initialize(agent.id, { rows: reconciledRows });
    agent.historyPrimed = false;

    for (const event of this.providerSubagents.deleteParent(agent.id)) {
      if (broadcast) {
        this.dispatch({ type: "provider_subagent", event });
      }
    }
    for (const event of providerSubagentEvents) {
      const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
      if (broadcast) {
        this.dispatch({ type: "provider_subagent", event: update });
      }
    }
    if (broadcastTimeline) {
      this.dispatchReconciledTimelineRows(agent, reconciledRows);
    }
    await this.commitCompleteHistorySnapshot(agent.id);
    agent.historyPrimed = true;
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  private async primeProgressiveHistory(
    agent: ActiveManagedAgent,
    continuation: () => Promise<void>,
  ): Promise<void> {
    const seed = this.timelineStore.getRows(agent.id);
    const previewEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    for await (const raw of agent.session.streamHistory()) {
      const event = limitAgentStreamEventContent(raw);
      if (
        event.type === "timeline" &&
        !(event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text))
      )
        previewEvents.push(event);
    }
    if (this.agents.get(agent.id) !== agent)
      throw new Error(`Agent ${agent.id} closed while reading native preview history`);
    // 首屏只来自本次原生读取；持久副本仅用于后台完整核对时保留提交身份等元数据。
    const previewRows = reconcileProviderHistory(
      [],
      previewEvents.map((event) => ({ item: event.item, timestamp: event.timestamp })),
    );
    this.timelineStore.initialize(agent.id, { rows: previewRows });
    const previousEpoch = this.timelineStore.getEpoch(agent.id);
    let fullEvents: AgentStreamEvent[] | null = null;
    const load: ProgressiveHistoryLoad = {
      promise: null,
      error: null,
      run: async () => {
        if (fullEvents === null) {
          await continuation();
          const events: AgentStreamEvent[] = [];
          for await (const event of agent.session.streamHistory())
            events.push(limitAgentStreamEventContent(event));
          fullEvents = events;
        }
        if (
          this.agents.get(agent.id) !== agent ||
          this.progressiveHistoryLoads.get(agent.id) !== load
        )
          return;
        const history = fullEvents.filter(
          (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
            event.type === "timeline" &&
            !(event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)),
        );
        const rows = reconcileProviderHistory(
          seed,
          history.map((event) => ({ item: event.item, timestamp: event.timestamp })),
          { mode: "force" },
        );
        const rebase = {
          previousEpoch,
          minSeq: rows[0]?.seq ?? 0,
          positions: locateHistoryPreviewRows(rows, previewRows),
        };
        // 写入确认前保留原生首屏；失败时不把部分历史持久化成完整快照。
        await this.commitCompleteHistorySnapshot(agent.id, rows);
        if (
          this.agents.get(agent.id) !== agent ||
          this.progressiveHistoryLoads.get(agent.id) !== load
        )
          return;
        this.timelineStore.initialize(agent.id, { rows });
        const epoch = this.timelineStore.getEpoch(agent.id);
        this.historyPreviewRebases.set(agent.id, { ...rebase, epoch });
        this.progressiveHistoryLoads.delete(agent.id);
        agent.session.historyContinuation = undefined;
        agent.historyPrimed = true;
        for (const event of this.providerSubagents.deleteParent(agent.id))
          this.dispatch({ type: "provider_subagent", event });
        for (const event of fullEvents) {
          if (event.type === "provider_subagent") {
            const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
            this.dispatch({ type: "provider_subagent", event: update });
          }
        }
        this.dispatch({ type: "timeline_replacement", agentId: agent.id, epoch, rebase });
      },
    };
    this.progressiveHistoryLoads.set(agent.id, load);
    this.startProgressiveHistoryLoad(agent.id, load);
  }

  private async primeTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean | (() => boolean),
    broadcastTimeline: boolean | (() => boolean),
  ): Promise<void> {
    const deferredBroadcast = typeof broadcast === "function";
    let timelineRows: AgentTimelineRow[] = [];
    const providerSubagentEvents: AgentManagerEvent[] = [];
    const providerSubagentHistoryEvents: Extract<
      AgentStreamEvent,
      { type: "provider_subagent" }
    >[] = [];
    const historyEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    agent.historyPrimed = false;
    try {
      for await (const rawEvent of agent.session.streamHistory()) {
        const event = limitAgentStreamEventContent(rawEvent);
        if (event.type === "provider_subagent") {
          providerSubagentHistoryEvents.push(event);
          continue;
        }
        if (event.type !== "timeline") {
          continue;
        }
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        historyEvents.push(event);
      }

      const publishProviderSubagentEvent = (managerEvent: AgentManagerEvent): void => {
        if (deferredBroadcast) {
          providerSubagentEvents.push(managerEvent);
        } else if (broadcast) {
          this.dispatch(managerEvent);
        }
      };
      if (providerSubagentHistoryEvents.length > 0) {
        for (const event of this.providerSubagents.deleteParent(agent.id)) {
          publishProviderSubagentEvent({ type: "provider_subagent", event });
        }
        for (const event of providerSubagentHistoryEvents) {
          const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
          publishProviderSubagentEvent({ type: "provider_subagent", event: update });
        }
      }

      const reconciledRows = reconcileProviderHistory(
        this.timelineStore.getRows(agent.id),
        historyEvents.map((event) => ({ item: event.item, timestamp: event.timestamp })),
      );
      this.timelineStore.initialize(agent.id, { rows: reconciledRows });
      if (deferredBroadcast) {
        timelineRows = reconciledRows;
      } else if (broadcastTimeline) {
        this.dispatchReconciledTimelineRows(agent, reconciledRows);
      }
      await this.commitCompleteHistorySnapshot(agent.id);
      agent.historyPrimed = true;
    } catch (error) {
      this.logger.warn(
        { err: error, agentId: agent.id },
        "Failed to commit provider history snapshot",
      );
      throw error;
    }

    if (typeof broadcast !== "function" || !broadcast()) {
      return;
    }
    for (const event of providerSubagentEvents) {
      this.dispatch(event);
    }
    if (typeof broadcastTimeline === "function" ? broadcastTimeline() : broadcastTimeline) {
      this.dispatchReconciledTimelineRows(agent, timelineRows);
    }
  }

  private dispatchReconciledTimelineRows(
    agent: ActiveManagedAgent,
    rows: readonly AgentTimelineRow[],
  ): void {
    const epoch = this.timelineStore.getEpoch(agent.id);
    for (const row of rows) {
      this.dispatchStream(
        agent.id,
        {
          type: "timeline",
          provider: agent.provider,
          item: row.item,
          ...(row.turnId ? { turnId: row.turnId } : {}),
          timestamp: row.timestamp,
        },
        {
          seq: row.seq,
          epoch,
          timestamp: row.timestamp,
        },
      );
    }
  }

  private async commitCompleteHistorySnapshot(
    agentId: string,
    rows?: AgentTimelineRow[],
  ): Promise<void> {
    if (!this.durableTimelineStore) return;
    await this.durableTimelineBuffer?.flush(agentId);
    await this.durableTimelineStore.replaceCommittedSnapshot(agentId, {
      rows: rows ?? this.timelineStore.getRows(agentId),
      historyComplete: true,
    });
  }

  private notifyForegroundTurnWaiters(agentId: string, event: AgentStreamEvent): void {
    const turnId = getAgentStreamEventTurnId(event);
    if (turnId == null) {
      return;
    }

    const agent = this.agents.get(agentId);
    if (!agent) {
      return;
    }

    this.runs.notifyAgentWaiters(agent, event);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.notify_waiters.coalesced",
    );
  }

  private async handleStreamEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    options?: HandleStreamEventOptions,
  ): Promise<boolean> {
    if (event.type === "timeline" || event.type === "turn_failed")
      await this.prepareNativeTimelineWrites(agent);
    event = limitAgentStreamEventContent(event);
    const identified = attachManagedTurnIdentity(agent, event, options?.fromHistory === true);
    event = identified.event;
    const eventTurnId = identified.turnId;
    const isForegroundEvent = agent.activeForegroundTurnId === eventTurnId;
    this.traceHandleStreamEventStart(agent, event, eventTurnId, isForegroundEvent);
    if (
      eventTurnId &&
      isTurnTerminalEvent(event) &&
      this.runs.hasFinalizedTurn(agent, eventTurnId)
    ) {
      return false;
    }

    // Only update timestamp for live events, not history replay
    if (!options?.fromHistory) {
      this.touchUpdatedAt(agent);
      if (this.agentStreamCoalescer.handle(agent.id, event)) {
        this.traceCoalescerBuffered(agent, event, eventTurnId);
        return false;
      }
      this.agentStreamCoalescer.flushFor(agent.id);
    }

    let terminalDisposition: ActiveTurnTerminalDisposition = "untracked";
    if (isTurnTerminalEvent(event)) {
      terminalDisposition = this.applyActiveTurnTerminal(
        agent,
        eventTurnId,
        options?.fromHistory === true,
      );
    }

    const flags: StreamEventFlags = { shouldDispatchEvent: true, shouldNotifyWaiters: true };

    const dispatchPromise = this.dispatchStreamEventByType({
      agent,
      event,
      options,
      isForegroundEvent,
      eventTurnId,
      terminalDisposition,
      flags,
    });
    if (dispatchPromise) {
      await dispatchPromise;
    }

    if (!options?.fromHistory && isTurnTerminalEvent(event)) {
      this.runs.settleTerminalRun(agent.id, eventTurnId);
      if (isForegroundEvent) {
        this.finalizeForegroundTurn(agent, eventTurnId);
      }
    }

    if (!options?.fromHistory && flags.shouldDispatchEvent) {
      this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
    }

    this.traceHandleStreamEventEnd(agent, event, eventTurnId, flags);

    return flags.shouldNotifyWaiters;
  }

  private traceHandleStreamEventStart(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    isForegroundEvent: boolean,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        isForegroundEvent,
        event,
      },
      "agent.manager.handle_stream_event.start",
    );
  }

  private traceCoalescerBuffered(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.coalescer.buffer",
    );
  }

  private traceHandleStreamEventEnd(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    flags: StreamEventFlags,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        shouldDispatchEvent: flags.shouldDispatchEvent,
        shouldNotifyWaiters: flags.shouldNotifyWaiters,
        event,
      },
      "agent.manager.handle_stream_event.end",
    );
  }

  private dispatchStreamEventByType(params: {
    agent: ActiveManagedAgent;
    event: AgentStreamEvent;
    options: HandleStreamEventOptions | undefined;
    isForegroundEvent: boolean;
    eventTurnId: string | undefined;
    terminalDisposition: ActiveTurnTerminalDisposition;
    flags: StreamEventFlags;
  }): Promise<void> | undefined {
    const { agent, event, options, isForegroundEvent, eventTurnId, terminalDisposition, flags } =
      params;
    switch (event.type) {
      case "thread_started":
        this.onStreamThreadStarted(agent);
        return undefined;
      case "usage_updated":
        agent.lastUsage = event.usage;
        this.emitState(agent);
        return undefined;
      case "mode_changed":
        agent.currentModeId = event.currentModeId;
        agent.availableModes = event.availableModes;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = { ...agent.runtimeInfo, modeId: event.currentModeId };
        }
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "model_changed":
        agent.runtimeInfo = event.runtimeInfo;
        if (!agent.persistence && event.runtimeInfo.sessionId) {
          agent.persistence = attachPersistenceCwd(
            { provider: agent.provider, sessionId: event.runtimeInfo.sessionId },
            agent.cwd,
          );
        }
        agent.currentModeId = event.runtimeInfo.modeId ?? agent.currentModeId;
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "thinking_option_changed":
        agent.config.thinkingOptionId = event.thinkingOptionId ?? undefined;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = {
            ...agent.runtimeInfo,
            thinkingOptionId: event.thinkingOptionId,
          };
        }
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "timeline":
        return this.onStreamTimelineEvent({ agent, event, options, isForegroundEvent, flags });
      case "turn_completed":
        this.onStreamTurnCompleted({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
        });
        return undefined;
      case "turn_failed":
        return this.onStreamTurnFailed({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
      case "turn_canceled":
        this.onStreamTurnCanceled({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
        return undefined;
      case "turn_started":
        this.onStreamTurnStarted({ agent, eventTurnId, isForegroundEvent, flags });
        return undefined;
      case "permission_requested":
        this.onStreamPermissionRequested(agent, event);
        return undefined;
      case "permission_resolved":
        this.onStreamPermissionResolved({ agent, event, options, flags });
        return undefined;
      default:
        return undefined;
    }
  }

  private onStreamThreadStarted(agent: ActiveManagedAgent): void {
    if (this.syncSessionPersistence(agent)) this.emitState(agent);
    void this.refreshRuntimeInfo(agent);
  }

  private async onStreamTimelineEvent(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "timeline" }>;
    options: { fromHistory?: boolean } | undefined;
    isForegroundEvent: boolean;
    flags: StreamEventFlags;
  }): Promise<void> {
    const { agent, event, options, flags } = params;

    if (event.item.type === "user_message") {
      if (isSystemInjectedEnvelope(event.item.text)) {
        flags.shouldDispatchEvent = false;
        flags.shouldNotifyWaiters = false;
        return;
      }
      const persistenceChanged = !options?.fromHistory && this.syncSessionPersistence(agent);
      if (
        event.item.clientMessageId &&
        this.reconcileSubmittedPromptEcho(agent, event.item, event.turnId)
      ) {
        if (persistenceChanged) this.emitState(agent);
        flags.shouldDispatchEvent = false;
        flags.shouldNotifyWaiters = false;
        return;
      }
    }
    if (options?.fromHistory) {
      this.recordTimeline(
        agent.id,
        event.item,
        event.timestamp ? { timestamp: event.timestamp } : undefined,
      );
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    this.recordAndDispatchTimelineItem(agent.id, event.item, event.provider, event.turnId);
    if (event.item.type === "user_message") {
      agent.lastUserMessageAt = new Date();
      this.emitState(agent);
    }
    flags.shouldDispatchEvent = false;
    flags.shouldNotifyWaiters = true;
  }

  private onStreamTurnCompleted(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_completed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.completed",
    );
    if (terminalDisposition === "stale") return;
    if (event.usage) {
      agent.lastUsage = { ...agent.lastUsage, ...event.usage };
    }
    // If no usage on turn_completed, keep lastUsage as-is so context window
    // data accumulated during streaming isn't lost when the provider omits
    // it from the completion event.
    agent.lastError = undefined;
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      const persistenceChanged = this.syncSessionPersistence(agent);
      const previousLifecycle = agent.lifecycle;
      if (!agent.pendingReplacement) agent.lifecycle = "idle";
      if (agent.lifecycle !== previousLifecycle || persistenceChanged) this.emitState(agent);
    }
    void this.refreshRuntimeInfo(agent);
  }

  private async onStreamTurnFailed(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options: { fromHistory?: boolean } | undefined;
  }): Promise<void> {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.warn(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
        error: event.error,
        code: event.code,
        diagnostic: event.diagnostic,
      },
      "handleStreamEvent: turn_failed",
    );
    if (terminalDisposition === "stale") return;
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      agent.lifecycle = "error";
    }
    agent.lastError = event.error;
    await this.appendFailureTimelineItem(
      agent,
      event.provider,
      this.formatTurnFailedMessage(event),
      options,
    );
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Turn failed");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.syncSessionPersistence(agent);
      this.emitState(agent);
    }
  }

  private onStreamTurnCanceled(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_canceled" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options:
      | {
          fromHistory?: boolean;
        }
      | undefined;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
      },
      "agent.manager.turn.canceled",
    );
    if (terminalDisposition === "stale") return;
    if (!isForegroundEvent && !agent.activeForegroundTurnId && !agent.pendingReplacement) {
      agent.lifecycle = "idle";
    }
    agent.lastError = undefined;
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Interrupted");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.syncSessionPersistence(agent);
      this.emitState(agent);
    }
  }

  private onStreamTurnStarted(params: {
    agent: ActiveManagedAgent;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    flags: StreamEventFlags;
  }): void {
    const { agent, eventTurnId, isForegroundEvent, flags } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.started",
    );
    if (isForegroundEvent || agent.activeForegroundTurnId) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    this.runs.trackAutonomousRun(agent.id, eventTurnId ?? null);
    if (eventTurnId) {
      this.openActiveTurn(agent, eventTurnId, new Date());
    }
    agent.lifecycle = "running";
    this.emitState(agent);
  }

  private onStreamPermissionRequested(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "permission_requested" }>,
  ): void {
    const hadPendingPermissions = agent.pendingPermissions.size > 0;
    agent.pendingPermissions.set(event.request.id, event.request);
    if (!hadPendingPermissions && !agent.internal) {
      this.broadcastAgentAttention(agent, "permission");
    }
    this.emitState(agent);
  }

  private onStreamPermissionResolved(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "permission_resolved" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): void {
    const { agent, event, options, flags } = params;
    agent.pendingPermissions.delete(event.requestId);
    if (!options?.fromHistory && agent.inFlightPermissionResponses.has(event.requestId)) {
      agent.bufferedPermissionResolutions.set(event.requestId, event);
      flags.shouldDispatchEvent = false;
      return;
    }
    this.emitState(agent);
  }

  private resolvePendingPermissionsForAgent(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    options: { fromHistory?: boolean } | undefined,
    message: string,
  ): void {
    for (const [requestId] of agent.pendingPermissions) {
      agent.pendingPermissions.delete(requestId);
      if (!options?.fromHistory) {
        this.dispatchStream(agent.id, {
          type: "permission_resolved",
          provider,
          requestId,
          resolution: { behavior: "deny", message },
        });
      }
    }
  }

  private recordAndDispatchTimelineItem(
    agentId: string,
    item: AgentTimelineItem,
    provider: AgentProvider,
    turnId?: string,
    options?: { providerMessageId?: string },
  ): AgentStreamEvent {
    const row = this.recordTimeline(agentId, item, { ...options, turnId });
    const event: AgentStreamEvent = {
      type: "timeline",
      item,
      provider,
      ...(turnId !== undefined ? { turnId } : {}),
    };
    this.dispatchStream(agentId, event, {
      seq: row.seq,
      epoch: this.timelineStore.getEpoch(agentId),
      timestamp: row.timestamp,
    });

    if (
      item.type === "tool_call" &&
      item.status === "completed" &&
      item.detail?.type === "shell" &&
      commandMayHaveChangedExternalState(item.detail.command)
    ) {
      const agent = this.agents.get(agentId);
      if (agent) {
        this.onWorkspaceStateMayHaveChanged?.({ cwd: agent.cwd });
      }
    }

    return event;
  }

  private recordSubmittedPrompt(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string,
    options?: {
      messageId?: string;
      providerMessageId?: string;
      turnId?: string;
      turnRole?: "start" | "steer";
      images?: import("./agent-sdk-types.js").AgentUserMessageImage[];
    },
  ): void {
    if (this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId)) {
      return;
    }
    this.touchUpdatedAt(agent);
    agent.lastUserMessageAt = new Date();
    const item: AgentTimelineItem = {
      type: "user_message",
      text: submittedPromptText(prompt),
      ...(options?.images && options.images.length > 0 ? { images: options.images } : {}),
      clientMessageId,
      ...(options?.messageId ? { messageId: options.messageId } : {}),
      ...(options?.turnRole ? { turnRole: options.turnRole } : {}),
    };
    this.recordAndDispatchTimelineItem(agent.id, item, agent.provider, options?.turnId, options);
  }

  private reconcileSubmittedPromptEcho(
    agent: ActiveManagedAgent,
    item: Extract<AgentTimelineItem, { type: "user_message" }>,
    turnId?: string,
  ): AgentTimelineRow | null {
    const { clientMessageId, messageId } = item;
    if (!clientMessageId) return null;
    let existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    if (!existing) {
      this.recordSubmittedPrompt(agent, item.text, clientMessageId, {
        messageId: clientMessageId,
        ...(messageId ? { providerMessageId: messageId } : {}),
        ...(turnId ? { turnId } : {}),
        ...(item.turnRole ? { turnRole: item.turnRole } : {}),
      });
      existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    }
    if (!existing || existing.item.type !== "user_message") return null;
    if (messageId) {
      const enriched = this.timelineStore.enrichSubmittedUserMessage(
        agent.id,
        clientMessageId,
        messageId,
      );
      if (enriched) this.enqueueDurableTimelineUpdate(agent.id, enriched);
    }
    return existing;
  }
  private async appendFailureTimelineItem(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    message: string,
    options?: { fromHistory?: boolean },
  ): Promise<void> {
    if (options?.fromHistory) {
      return;
    }

    const normalized = message.trim();
    if (!normalized) {
      return;
    }

    const lastItem = await this.getLastItemFromStores(agent.id);
    if (lastItem?.type === "error" && lastItem.message === normalized) {
      return;
    }

    const item: AgentTimelineItem = { type: "error", message: normalized };
    const row = this.recordTimeline(agent.id, item);
    this.dispatchStream(
      agent.id,
      {
        type: "timeline",
        item,
        provider,
      },
      {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agent.id),
        timestamp: row.timestamp,
      },
    );
  }

  private formatTurnFailedMessage(
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>,
  ): string {
    const base = event.error.trim();
    const parts = [base.length > 0 ? base : "Provider run failed"];
    const code = event.code?.trim();
    if (code) {
      parts.push(`code: ${code}`);
    }
    const diagnostic = event.diagnostic?.trim();
    if (diagnostic && diagnostic !== base) {
      parts.push(diagnostic);
    }
    return parts.join("\n\n");
  }

  private recordTimeline(
    agentId: string,
    item: AgentTimelineItem,
    options?: {
      timestamp?: string;
      providerMessageId?: string;
      turnId?: string;
      persist?: boolean;
    },
  ): AgentTimelineRow {
    item = limitAgentTimelineItemContent(item);
    const row = this.timelineStore.append(agentId, item, options);
    if (options?.persist !== false) {
      this.enqueueDurableTimelineAppend(agentId, row);
    }
    return row;
  }

  private emitState(agent: ManagedAgent, options?: { persist?: boolean }): void {
    // Keep attention as an edge-triggered unread signal, not a level signal.
    this.checkAndSetAttention(agent);
    if (options?.persist !== false) {
      this.enqueueBackgroundPersist(agent);
    }

    this.syncFeaturesFromSession(agent);

    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
        persist: options?.persist !== false,
      },
      "agent.manager.emit_state",
    );

    this.dispatch({
      type: "agent_state",
      agent: { ...agent },
    });
  }

  private syncFeaturesFromSession(agent: ManagedAgent): void {
    if ("session" in agent && agent.session?.features) {
      agent.features = agent.session.features;
    }
  }

  private checkAndSetAttention(agent: ManagedAgent): void {
    const previousStatus = this.previousStatuses.get(agent.id);
    const currentStatus = agent.lifecycle;

    // Track the new status
    this.previousStatuses.set(agent.id, currentStatus);

    // Skip attention tracking for internal agents
    if (agent.internal) {
      return;
    }

    // Skip if already requires attention
    if (agent.attention.requiresAttention) {
      return;
    }

    // Check if agent transitioned from running to idle (finished)
    if (previousStatus === "running" && currentStatus === "idle") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: new Date(),
      };
      this.broadcastAgentAttention(agent, "finished");
      return;
    }

    // Check if agent entered error state
    if (previousStatus !== "error" && currentStatus === "error") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "error",
        attentionTimestamp: new Date(),
      };
      this.broadcastAgentAttention(agent, "error");
      return;
    }
  }

  private enqueueBackgroundPersist(agent: ManagedAgent): void {
    const task = this.persistSnapshot(agent).catch((err) => {
      this.logger.error({ err, agentId: agent.id }, "Failed to persist agent snapshot");
    });
    this.trackBackgroundTask(task);
  }

  private enqueueDurableTimelineAppend(agentId: string, row: AgentTimelineRow): void {
    if (!this.durableTimelineBuffer) {
      return;
    }
    this.durableTimelineBuffer.enqueue(agentId, row);
  }

  private enqueueDurableTimelineBulkInsert(
    agentId: string,
    rows: readonly AgentTimelineRow[],
  ): void {
    if (!this.durableTimelineStore || rows.length === 0) {
      return;
    }
    for (const row of rows) this.durableTimelineBuffer?.enqueue(agentId, row);
  }

  private enqueueDurableTimelineUpdate(agentId: string, row: AgentTimelineRow): void {
    if (!this.durableTimelineStore) return;
    const task = (async () => {
      await this.durableTimelineBuffer?.flush(agentId);
      await this.durableTimelineStore?.updateCommittedRow(agentId, row);
    })().catch((err) => {
      this.logger.error(
        { err, agentId, seq: row.seq, itemType: row.item.type },
        "Failed to enrich durable timeline row",
      );
    });
    let updates = this.durableTimelineUpdates.get(agentId);
    if (!updates) {
      updates = new Set();
      this.durableTimelineUpdates.set(agentId, updates);
    }
    updates.add(task);
    const pendingUpdates = updates;
    void task.then(() => {
      pendingUpdates.delete(task);
      if (pendingUpdates.size === 0) this.durableTimelineUpdates.delete(agentId);
      return undefined;
    });
    this.trackBackgroundTask(task);
  }
  private trackBackgroundTask(task: Promise<void>): void {
    this.backgroundTasks.add(task);
    void task.finally(() => {
      this.backgroundTasks.delete(task);
    });
  }

  private trackAgentRegistrationOperation<T>(result: Promise<T>): Promise<T> {
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.agentRegistrationTasks.add(settled);
    void settled.then(() => {
      this.agentRegistrationTasks.delete(settled);
      return undefined;
    });
    return result;
  }

  /**
   * Flush any background persistence work (best-effort).
   */
  async flush(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: false });
  }

  /**
   * Flush persistence and agent registrations that crossed the synchronous
   * shutdown barrier. Those registrations own provider sessions until they
   * either install them or close them.
   */
  async flushForShutdown(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: true });
  }

  private async flushTasks(options: { includeAgentRegistrations: boolean }): Promise<void> {
    this.agentStreamCoalescer.flushAll();
    await this.durableTimelineBuffer?.flushAll();
    // Drain tasks, including tasks spawned while awaiting.
    while (
      this.backgroundTasks.size > 0 ||
      (options.includeAgentRegistrations && this.agentRegistrationTasks.size > 0)
    ) {
      const pending = options.includeAgentRegistrations
        ? [...this.backgroundTasks, ...this.agentRegistrationTasks]
        : [...this.backgroundTasks];
      await Promise.allSettled(pending);
    }
  }

  private broadcastAgentAttention(
    agent: ManagedAgent,
    reason: "finished" | "error" | "permission",
  ): void {
    if (isDelegatedAgent(agent)) {
      return;
    }

    this.onAgentAttention?.({
      agentId: agent.id,
      provider: agent.provider,
      reason,
    });
  }

  private dispatchStream(
    agentId: string,
    event: AgentStreamEvent,
    metadata?: { seq?: number; epoch?: string; timestamp?: string },
  ): void {
    if (event.type === "timeline") {
      event = {
        ...event,
        item: limitAgentTimelineItemContent(event.item),
      };
    }
    const agent = this.agents.get(agentId);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        metadata,
        event,
      },
      "agent.manager.dispatch_stream",
    );
    this.dispatch({ type: "agent_stream", agentId, event, ...metadata });
  }

  private dispatch(event: AgentManagerEvent): void {
    for (const subscriber of this.subscribers) {
      if (
        subscriber.agentId &&
        event.type === "agent_metadata" &&
        subscriber.agentId !== event.agentId
      )
        continue;
      if (
        subscriber.agentId &&
        event.type === "agent_stream" &&
        subscriber.agentId !== event.agentId
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "agent_state" &&
        subscriber.agentId !== event.agent.id
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "provider_subagent" &&
        subscriber.agentId !==
          (event.event.type === "upsert"
            ? event.event.subagent.parentAgentId
            : event.event.parentAgentId)
      ) {
        continue;
      }
      // Skip internal agents for global subscribers (those without a specific agentId)
      if (!subscriber.agentId && this.eventBelongsToInternalAgent(event)) {
        continue;
      }
      subscriber.callback(event);
    }
  }

  private eventBelongsToInternalAgent(event: AgentManagerEvent): boolean {
    if (event.type === "agent_state") return event.agent.internal === true;
    if (event.type === "agent_stream") return this.agents.get(event.agentId)?.internal === true;
    if (event.type !== "provider_subagent") return false;
    const parentAgentId =
      event.event.type === "upsert"
        ? event.event.subagent.parentAgentId
        : event.event.parentAgentId;
    return this.agents.get(parentAgentId)?.internal === true;
  }

  private async normalizeConfig(
    config: AgentSessionConfig,
    options: NormalizeConfigOptions = {},
  ): Promise<AgentSessionConfig> {
    const normalized: AgentSessionConfig = { ...config };

    // Always resolve cwd to absolute path for consistent history file lookup
    if (normalized.cwd) {
      normalized.cwd = resolve(normalized.cwd);
      try {
        const cwdStats = await stat(normalized.cwd);
        if (!cwdStats.isDirectory()) {
          throw new Error(`Working directory is not a directory: ${normalized.cwd}`);
        }
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          throw new Error(`Working directory does not exist: ${normalized.cwd}`, { cause: error });
        }
        if (error instanceof Error) {
          throw error;
        }
        throw new Error(`Failed to access working directory: ${normalized.cwd}`, { cause: error });
      }
    }

    if (typeof normalized.model === "string") {
      const trimmed = normalized.model.trim();
      normalized.model = trimmed.length > 0 && trimmed !== "default" ? trimmed : undefined;
    }

    const shouldResolveDefaultModel = options.resolveDefaultModel ?? true;
    if (shouldResolveDefaultModel && !normalized.model) {
      const defaultModelId = await this.resolveDefaultModelId(normalized);
      if (defaultModelId) {
        normalized.model = defaultModelId;
      }
    }

    if (!normalized.modeId) {
      normalized.modeId = await this.resolveDefaultModeId(normalized, options.env);
    }

    return normalized;
  }

  private async resolveDefaultModeId(
    config: AgentSessionConfig,
    env?: Record<string, string>,
  ): Promise<string | undefined> {
    const providerDefault = await this.clients
      .get(config.provider)
      ?.resolveDefaultModeId?.({ config, env });
    if (providerDefault) return providerDefault;
    try {
      return getAgentProviderDefinition(config.provider).defaultModeId ?? undefined;
    } catch {
      return undefined;
    }
  }

  private async resolveDefaultModelId(config: AgentSessionConfig): Promise<string | undefined> {
    const client = this.clients.get(config.provider);
    if (!client) {
      return undefined;
    }
    try {
      const catalog = await client.fetchCatalog({
        scope: "workspace",
        cwd: config.cwd,
        force: false,
      });
      return (catalog.models.find((model) => model.isDefault) ?? catalog.models[0])?.id;
    } catch {
      // Provider may not support model listing — leave model undefined.
      return undefined;
    }
  }

  private async prepareSessionConfig(
    config: AgentSessionConfig,
    agentId: string,
    env?: Record<string, string>,
  ): Promise<PreparedSessionConfig> {
    const storedConfig = await this.normalizeConfig(stripInternalPaseoMcpServer(config), { env });
    let launchConfig = this.applyDaemonAppendSystemPrompt(
      withRuntimePaseoMcpServer({
        config: storedConfig,
        agentId,
        mcpBaseUrl: this.mcpBaseUrl,
        mcpAuthToken: this.mcpAuthToken,
      }),
    );
    if (storedConfig.orchestrationPresetId && !storedConfig.orchestrationRoleId) {
      const preset = this.requireOrchestrationPreset(storedConfig.orchestrationPresetId);
      assertOrchestrationProvider(preset, storedConfig.provider);
      launchConfig.systemPrompt = composeSystemPromptParts(
        launchConfig.systemPrompt,
        buildPrimaryOrchestrationPrompt(preset),
      );
    }
    let launchEnv = env;
    if (storedConfig.codexProviderInjectionId) {
      if (!this.resolveCodexProviderInjection) {
        throw new Error("当前守护进程未配置 Codex 服务商注入解析器");
      }
      const injection = this.resolveCodexProviderInjection(storedConfig.codexProviderInjectionId);
      if (!injection) {
        throw new Error(`未找到 Codex 服务商注入配置：${storedConfig.codexProviderInjectionId}`);
      }
      launchConfig = applyCodexProviderInjection(launchConfig, injection);
      launchEnv = { ...env, ...injection.env };
    }
    return {
      storedConfig,
      launchConfig,
      ...(launchEnv ? { launchEnv } : {}),
    };
  }

  private applyDaemonAppendSystemPrompt(config: AgentSessionConfig): AgentSessionConfig {
    const daemonAppendSystemPrompt = this.appendSystemPrompt.trim();
    const next = { ...config };
    delete next.daemonAppendSystemPrompt;

    return daemonAppendSystemPrompt
      ? {
          ...next,
          daemonAppendSystemPrompt,
        }
      : next;
  }

  private async buildLaunchContext(
    agentId: string,
    client: AgentClient,
    cwd: string,
    env?: Record<string, string>,
    workspaceId?: string,
  ): Promise<AgentLaunchContext> {
    const context: AgentLaunchContext = {
      agentId,
      env: {
        ...env,
        PASEO_AGENT_ID: agentId,
        PASEO_AGENT_CWD: cwd,
        ...(workspaceId ? { PASEO_WORKSPACE_ID: workspaceId } : {}),
      },
    };
    if (
      this.paseoToolsEnabled &&
      client.capabilities.supportsNativePaseoTools &&
      this.paseoToolCatalogFactory
    ) {
      context.paseoTools = await this.paseoToolCatalogFactory({ callerAgentId: agentId });
    }
    return context;
  }

  private resolveProviderLaunchConfig(
    launchConfig: AgentSessionConfig,
    launchContext: AgentLaunchContext,
  ): AgentSessionConfig {
    return launchContext.paseoTools ? stripInternalPaseoMcpServer(launchConfig) : launchConfig;
  }

  private async requireAvailableClient(options: { provider: AgentProvider }): Promise<AgentClient> {
    const client = this.clients.get(options.provider);
    if (!client) {
      const configuredProviders = this.getConfiguredProviderIds();
      throw new Error(
        `Unknown provider '${options.provider}'. Configured providers: ${formatProviderList(
          configuredProviders,
        )}.`,
      );
    }

    let unavailableReason: string | null = null;
    try {
      const available = await client.isAvailable();
      if (available) {
        return client;
      }
    } catch (error) {
      unavailableReason = error instanceof Error ? error.message : String(error);
    }

    const availableProviders = (await this.listProviderAvailability())
      .filter((entry) => entry.available)
      .map((entry) => entry.provider);
    const providerList = formatProviderList(availableProviders);
    const reason = unavailableReason ? ` Reason: ${unavailableReason}.` : "";
    throw new Error(
      `Provider '${options.provider}' is not available.${reason} Available providers: ${providerList}. Use one of those providers, or install/configure '${options.provider}'.`,
    );
  }

  private requireEnabledProvider(provider: AgentProvider): void {
    if (this.providerEnabled.get(provider) === false) {
      throw new Error(`Provider '${provider}' is disabled`);
    }
  }

  private getConfiguredProviderIds(): AgentProvider[] {
    return Array.from(new Set([...this.providerEnabled.keys(), ...this.clients.keys()]));
  }

  private requireClient(provider: AgentProvider): AgentClient {
    const client = this.clients.get(provider);
    if (!client) {
      throw new Error(`No client registered for provider '${provider}'`);
    }
    return client;
  }

  async archiveNativeSessionBestEffort(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    try {
      await this.archiveNativeSession(provider, persistence);
    } catch (error) {
      this.logger.warn(
        { error, provider, sessionId: persistence?.sessionId },
        "Failed to archive native session (best-effort)",
      );
    }
  }

  private async archiveNativeSession(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    if (!client?.archiveNativeSession) return;
    await client.archiveNativeSession(persistence);
  }

  private async unarchiveNativeSession(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    if (!client?.unarchiveNativeSession) return;
    await client.unarchiveNativeSession(persistence);
  }

  private requireAgent(id: string): LiveManagedAgent {
    const normalizedId = validateAgentId(id, "requireAgent");
    const agent = this.agents.get(normalizedId);
    if (!agent) {
      throw new Error(`Unknown agent '${normalizedId}'`);
    }
    return agent;
  }

  private requireSessionAgent(id: string): ActiveManagedAgent {
    const agent = this.requireAgent(id);
    if (agent.session === null) {
      throw new Error(`Agent '${agent.id}' has no managed session`);
    }
    return agent;
  }

  private requirePublicAgent(id: string): LiveManagedAgent {
    const agent = this.requireAgent(id);
    if (agent.internal) {
      throw new Error(`Unknown agent '${agent.id}'`);
    }
    return agent;
  }
}

export function commandMayHaveChangedExternalState(command: string): boolean {
  const normalized = command.toLowerCase();
  // Commands that operate on remote state and do NOT trigger local file
  // watchers. Local git mutations (commit, checkout, merge, rebase, reset,
  // pull) are already caught by watchers on .git/HEAD and refs/heads/.
  return (
    // GitHub PR operations (merge, close, create, edit, comment, review)
    /\bgh\s+pr\s+(merge|close|create|edit|comment|review)\b/.test(normalized) ||
    // Pushes to remote — local refs unchanged, but remote state (PR checks,
    // mergeable status) may shift immediately after.
    /\bgit\s+push\b/.test(normalized) ||
    // Fetches update refs/remotes/ which our watchers do not watch, so
    // ahead/behind counts can drift stale until the next refresh.
    /\bgit\s+fetch\b/.test(normalized)
  );
}
