import type { AgentPermissionRequest, AgentUsage } from "@getpaseo/protocol/agent-types";
import type { Agent, SessionState, WorkspaceDescriptor } from "@/stores/session-store";
import { deriveSidebarStateBucket, type SidebarStateBucket } from "@/utils/sidebar-agent-state";
import {
  normalizeWorkspaceOpaqueId,
  normalizeWorkspacePath,
  resolveWorkspaceMapKeyByIdentity,
} from "@/utils/workspace-identity";
import { extractBaseName, formatProviderDisplayName, simplifyModelLabel } from "./format";

export type TaskBoardLaneId = "waiting" | "running" | "review" | "done" | "archived";
export type TaskCompletedWindow = "24h" | "7d" | "all";
export type TaskBoardSortKey =
  | "default"
  | "updated"
  | "created"
  | "duration"
  | "context"
  | "project"
  | "title";

export const TASK_BOARD_LANE_ORDER: readonly TaskBoardLaneId[] = [
  "waiting",
  "running",
  "review",
  "done",
  "archived",
];

export const TASK_BOARD_PAGE_SIZE = 50;

export interface TaskBoardFilters {
  hostId: string;
  provider: string | null;
  projectKey: string | null;
  query: string;
  completedWindow: TaskCompletedWindow;
  showSubtasks: boolean;
  showArchived: boolean;
  hideEmptyLanes: boolean;
  sortBy: TaskBoardSortKey;
}

export const DEFAULT_TASK_BOARD_FILTERS: TaskBoardFilters = {
  hostId: "__all__",
  provider: null,
  projectKey: null,
  query: "",
  completedWindow: "7d",
  showSubtasks: true,
  showArchived: false,
  hideEmptyLanes: false,
  sortBy: "default",
};

export interface TaskBoardSubtaskSummary {
  key: string;
  serverId: string;
  agentId: string;
  title: string;
  provider: string;
  providerLabel: string;
  lane: TaskBoardLaneId;
  isFailed: boolean;
  isArchived: boolean;
  modelLabel: string | null;
  thinkingOptionId: string | null;
  modeLabel: string | null;
  contextPct: number | null;
  lastActivityMs: number;
}

export interface TaskBoardSubtaskCounts {
  waiting: number;
  running: number;
  review: number;
  done: number;
  archived: number;
  total: number;
}

export interface TaskBoardItem {
  key: string;
  serverId: string;
  serverLabel: string;
  agentId: string;
  agent: Agent;
  workspace: WorkspaceDescriptor | null;
  lane: TaskBoardLaneId;
  rawBucket: SidebarStateBucket;
  isFailed: boolean;
  isArchived: boolean;
  isSubtask: boolean;
  parentKey: string | null;
  parentAgentId: string | null;
  parentTitle: string | null;
  parentArchived: boolean;
  title: string;
  provider: string;
  providerLabel: string;
  modelId: string | null;
  modelLabel: string | null;
  supplierLabel: string | null;
  thinkingOptionId: string | null;
  modeLabel: string | null;
  projectKey: string;
  projectName: string;
  projectInitial: string;
  projectIconCwd: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  workspaceKind: WorkspaceDescriptor["workspaceKind"] | null;
  cwd: string;
  branch: string | null;
  ahead: number;
  behind: number;
  hasUncommittedChanges: boolean;
  diffStat: { additions: number; deletions: number } | null;
  prNumber: number | null;
  prState: string | null;
  prUrl: string | null;
  prTitle: string | null;
  pendingPermissions: AgentPermissionRequest[];
  primaryPermission: AgentPermissionRequest | null;
  isQuestionPermission: boolean;
  lastError: string | null;
  labels: Record<string, string>;
  contextMaxTokens: number | null;
  contextUsedTokens: number | null;
  contextPct: number | null;
  usage: AgentUsage | null;
  createdAtMs: number;
  updatedAtMs: number;
  lastActivityMs: number;
  lastUserMessageMs: number | null;
  activeTurnStartedAtMs: number | null;
  attentionTimestampMs: number | null;
  effectiveRunningStartMs: number | null;
  subtasks: TaskBoardSubtaskSummary[];
  subtaskCounts: TaskBoardSubtaskCounts;
}

export interface TaskBoardLane {
  id: TaskBoardLaneId;
  items: TaskBoardItem[];
  totalUnfiltered: number;
  hiddenByFilterCount: number;
  hiddenByWindowCount: number;
}

export interface TaskBoardSummary {
  waiting: number;
  running: number;
  review: number;
  done: number;
  archived: number;
  visibleTotal: number;
  activeTotal: number;
}

export interface TaskBoardFacetOption {
  id: string;
  label: string;
  count: number;
}

export interface TaskBoardFacets {
  hosts: TaskBoardFacetOption[];
  providers: TaskBoardFacetOption[];
  projects: TaskBoardFacetOption[];
}

export interface TaskBoardModel {
  lanes: TaskBoardLane[];
  visibleLanes: TaskBoardLane[];
  allItemsByKey: Map<string, TaskBoardItem>;
  visibleItemsByKey: Map<string, TaskBoardItem>;
  summary: TaskBoardSummary;
  facets: TaskBoardFacets;
  hasActiveFilters: boolean;
}

export interface TaskBoardSessionInput {
  serverId: string;
  serverLabel: string;
  agents: ReadonlyMap<string, Agent>;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
  providerLabels?: ReadonlyMap<string, string>;
}

export interface BuildTaskBoardInput {
  sessions: readonly TaskBoardSessionInput[];
  filters: TaskBoardFilters;
  nowMs: number;
}

export interface TaskBoardBadgeCounts {
  waiting: number;
  running: number;
  review: number;
  activeTotal: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function getWindowCutoffMs(window: TaskCompletedWindow, nowMs: number): number | null {
  if (window === "24h") return nowMs - 24 * HOUR_MS;
  if (window === "7d") return nowMs - 7 * DAY_MS;
  return null;
}

function getNativeCodexSessionId(agent: Agent): string | null {
  if (agent.provider !== "codex") return null;
  return (
    agent.persistence?.nativeHandle ??
    agent.persistence?.sessionId ??
    agent.runtimeInfo?.sessionId ??
    null
  );
}

function deduplicateAgents(agents: ReadonlyMap<string, Agent>): Agent[] {
  const result: Agent[] = [];
  const codexIndex = new Map<string, number>();

  for (const agent of agents.values()) {
    const nativeId = getNativeCodexSessionId(agent);
    if (!nativeId) {
      result.push(agent);
      continue;
    }
    const existingIdx = codexIndex.get(nativeId);
    if (existingIdx === undefined) {
      codexIndex.set(nativeId, result.length);
      result.push(agent);
      continue;
    }
    const prev = result[existingIdx];
    if (!prev || prev.lastActivityAt.getTime() < agent.lastActivityAt.getTime()) {
      result[existingIdx] = agent;
    }
  }

  return result;
}

function buildWorkspaceDirectoryIndex(
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>,
): Map<string, WorkspaceDescriptor> {
  const byDir = new Map<string, WorkspaceDescriptor>();
  for (const workspace of workspaces.values()) {
    const normalizedDir = normalizeWorkspacePath(workspace.workspaceDirectory);
    if (normalizedDir && !byDir.has(normalizedDir)) {
      byDir.set(normalizedDir, workspace);
    }
  }
  return byDir;
}

function resolveAgentWorkspace(
  agent: Agent,
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>,
  workspacesByDir: ReadonlyMap<string, WorkspaceDescriptor>,
): WorkspaceDescriptor | null {
  if (agent.workspaceId) {
    const mapKey = resolveWorkspaceMapKeyByIdentity({
      workspaces: workspaces as Map<string, WorkspaceDescriptor>,
      workspaceId: agent.workspaceId,
    });
    if (mapKey) {
      return workspaces.get(mapKey) ?? null;
    }
  }
  const normalizedCwd = normalizeWorkspacePath(agent.cwd);
  if (normalizedCwd) {
    return workspacesByDir.get(normalizedCwd) ?? null;
  }
  return null;
}

function resolveParentAgentId(agent: Agent): string | null {
  const direct = agent.parentAgentId?.trim();
  if (direct) return direct;
  const fromLabel = agent.labels?.["paseo.parent-agent-id"]?.trim();
  return fromLabel || null;
}

function resolveBaseLane(
  agent: Agent,
  workspace: WorkspaceDescriptor | null,
): {
  lane: TaskBoardLaneId;
  rawBucket: SidebarStateBucket;
  isFailed: boolean;
  isArchived: boolean;
} {
  const rawBucket = deriveSidebarStateBucket({
    status: agent.status,
    pendingPermissionCount: agent.pendingPermissions.length,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
  });
  const isArchived = Boolean(agent.archivedAt) || Boolean(workspace?.archivingAt);
  if (isArchived) {
    return { lane: "archived", rawBucket, isFailed: rawBucket === "failed", isArchived: true };
  }
  if (rawBucket === "needs_input") {
    return { lane: "waiting", rawBucket, isFailed: false, isArchived: false };
  }
  if (rawBucket === "failed") {
    return { lane: "review", rawBucket, isFailed: true, isArchived: false };
  }
  if (rawBucket === "running" || agent.status === "initializing") {
    return { lane: "running", rawBucket: "running", isFailed: false, isArchived: false };
  }
  if (rawBucket === "attention") {
    return { lane: "review", rawBucket, isFailed: false, isArchived: false };
  }
  return { lane: "done", rawBucket: "done", isFailed: false, isArchived: false };
}

function firstNonEmpty(values: readonly (string | null | undefined)[]): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function resolveProjectInfo(
  agent: Agent,
  workspace: WorkspaceDescriptor | null,
): {
  projectKey: string;
  projectName: string;
  projectInitial: string;
  projectIconCwd: string | null;
  workspaceName: string | null;
} {
  const placement = agent.projectPlacement ?? workspace?.project ?? null;
  const projectName =
    firstNonEmpty([
      workspace?.projectCustomName,
      workspace?.projectDisplayName,
      placement?.projectName,
      extractBaseName(workspace?.projectRootPath),
      extractBaseName(agent.cwd),
    ]) ?? "Workspace";
  const projectKey =
    firstNonEmpty([
      workspace?.projectId,
      placement?.projectKey,
      normalizeWorkspacePath(workspace?.projectRootPath ?? agent.cwd),
    ]) ?? projectName.toLowerCase();
  const projectIconCwd = firstNonEmpty([workspace?.projectRootPath, agent.cwd]);
  const rawWorkspaceName = firstNonEmpty([workspace?.title, workspace?.name]);
  const workspaceName =
    rawWorkspaceName && rawWorkspaceName !== projectName ? rawWorkspaceName : null;

  return {
    projectKey,
    projectName,
    projectInitial: (projectName.slice(0, 1) || "P").toUpperCase(),
    projectIconCwd,
    workspaceName,
  };
}

function positiveIntOrZero(value: number | null | undefined): number {
  return typeof value === "number" && value > 0 ? value : 0;
}

function resolveAheadBehind(git: WorkspaceDescriptor["gitRuntime"]): {
  ahead: number;
  behind: number;
} {
  const ahead = positiveIntOrZero(git?.aheadBehind?.ahead ?? git?.aheadOfOrigin);
  const behind = positiveIntOrZero(git?.aheadBehind?.behind ?? git?.behindOfOrigin);
  return { ahead, behind };
}

function resolveGitAndPrInfo(workspace: WorkspaceDescriptor | null) {
  const git = workspace?.gitRuntime;
  const pr = workspace?.githubRuntime?.pullRequest ?? null;
  const diffStat = workspace?.diffStat ?? null;
  const hasDiff = Boolean(diffStat && (diffStat.additions > 0 || diffStat.deletions > 0));
  const { ahead, behind } = resolveAheadBehind(git);

  return {
    branch: firstNonEmpty([git?.currentBranch]),
    ahead,
    behind,
    hasUncommittedChanges: Boolean(git?.isDirty) || hasDiff,
    diffStat,
    prNumber: pr?.number ?? null,
    prState: pr?.state ?? null,
    prUrl: pr?.url ?? null,
    prTitle: pr?.title ?? null,
  };
}

function resolveContextMetrics(usage: AgentUsage | undefined): {
  maxTokens: number | null;
  usedTokens: number | null;
  pct: number | null;
} {
  const maxTokens =
    typeof usage?.contextWindowMaxTokens === "number" && usage.contextWindowMaxTokens > 0
      ? usage.contextWindowMaxTokens
      : null;
  const usedTokens =
    typeof usage?.contextWindowUsedTokens === "number" && usage.contextWindowUsedTokens >= 0
      ? usage.contextWindowUsedTokens
      : null;
  if (maxTokens === null || usedTokens === null) {
    return { maxTokens, usedTokens, pct: null };
  }
  return {
    maxTokens,
    usedTokens,
    pct: Math.min(100, Math.max(0, Math.round((usedTokens / maxTokens) * 100))),
  };
}

function resolveModeLabel(agent: Agent): string | null {
  const modeId = agent.currentModeId ?? agent.runtimeInfo?.modeId ?? null;
  if (!modeId) return null;
  const matched = agent.availableModes.find((mode) => mode.id === modeId);
  return matched?.label ?? modeId;
}

function createEmptySubtaskCounts(): TaskBoardSubtaskCounts {
  return { waiting: 0, running: 0, review: 0, done: 0, archived: 0, total: 0 };
}

function dateToMsOrNull(date: Date | null | undefined): number | null {
  return date ? date.getTime() : null;
}

function resolveTaskTitle(agent: Agent): string {
  const trimmed = agent.title?.trim();
  if (trimmed) return trimmed;
  return agent.id ? `Task ${agent.id.slice(0, 8)}` : "Untitled";
}

function buildRawTaskItem(
  agent: Agent,
  session: TaskBoardSessionInput,
  workspace: WorkspaceDescriptor | null,
): TaskBoardItem {
  const baseLane = resolveBaseLane(agent, workspace);
  const project = resolveProjectInfo(agent, workspace);
  const git = resolveGitAndPrInfo(workspace);
  const context = resolveContextMetrics(agent.lastUsage);
  const modelId = agent.model ?? agent.runtimeInfo?.model ?? null;
  const { modelLabel, supplierLabel } = simplifyModelLabel(modelId);
  const parentAgentId = resolveParentAgentId(agent);
  const primaryPermission = agent.pendingPermissions[0] ?? null;
  const activeTurnStartedAtMs = dateToMsOrNull(agent.activeTurn?.startedAt);
  const lastActivityMs = agent.lastActivityAt.getTime();

  return {
    key: `${session.serverId}:${agent.id}`,
    serverId: session.serverId,
    serverLabel: session.serverLabel,
    agentId: agent.id,
    agent,
    workspace,
    ...baseLane,
    isSubtask: Boolean(parentAgentId),
    parentKey: parentAgentId ? `${session.serverId}:${parentAgentId}` : null,
    parentAgentId,
    parentTitle: null,
    parentArchived: false,
    title: resolveTaskTitle(agent),
    provider: agent.provider,
    providerLabel: formatProviderDisplayName(
      agent.provider,
      session.providerLabels?.get(agent.provider),
    ),
    modelId,
    modelLabel,
    supplierLabel,
    thinkingOptionId: agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    modeLabel: resolveModeLabel(agent),
    ...project,
    workspaceId: normalizeWorkspaceOpaqueId(agent.workspaceId ?? workspace?.id),
    workspaceKind: workspace?.workspaceKind ?? null,
    cwd: agent.cwd,
    ...git,
    pendingPermissions: agent.pendingPermissions,
    primaryPermission,
    isQuestionPermission: primaryPermission?.kind === "question",
    lastError: firstNonEmpty([agent.lastError]),
    labels: agent.labels ?? {},
    contextMaxTokens: context.maxTokens,
    contextUsedTokens: context.usedTokens,
    contextPct: context.pct,
    usage: agent.lastUsage ?? null,
    createdAtMs: agent.createdAt.getTime(),
    updatedAtMs: agent.updatedAt.getTime(),
    lastActivityMs,
    lastUserMessageMs: dateToMsOrNull(agent.lastUserMessageAt),
    activeTurnStartedAtMs,
    attentionTimestampMs: dateToMsOrNull(agent.attentionTimestamp),
    effectiveRunningStartMs:
      baseLane.lane === "running" ? (activeTurnStartedAtMs ?? lastActivityMs) : null,
    subtasks: [],
    subtaskCounts: createEmptySubtaskCounts(),
  };
}

function toSubtaskSummary(child: TaskBoardItem): TaskBoardSubtaskSummary {
  return {
    key: child.key,
    serverId: child.serverId,
    agentId: child.agentId,
    title: child.title,
    provider: child.provider,
    providerLabel: child.providerLabel,
    lane: child.lane,
    isFailed: child.isFailed,
    isArchived: child.isArchived,
    modelLabel: child.modelLabel,
    thinkingOptionId: child.thinkingOptionId,
    modeLabel: child.modeLabel,
    contextPct: child.contextPct,
    lastActivityMs: child.lastActivityMs,
  };
}

function earliestActiveTimestamp(child: TaskBoardItem): number {
  return (
    child.effectiveRunningStartMs ??
    child.activeTurnStartedAtMs ??
    child.attentionTimestampMs ??
    child.lastActivityMs
  );
}

function reconcileParentLaneWithChildren(
  parent: TaskBoardItem,
  counts: TaskBoardSubtaskCounts,
  earliestActiveChildStartMs: number | null,
  hasRecentFailedChild: boolean,
): void {
  if (parent.isArchived) return;
  const hasActiveChild = counts.running > 0 || counts.waiting > 0;
  if (!parent.isFailed && parent.lane !== "waiting" && hasActiveChild) {
    parent.lane = "running";
    const baseStart = parent.effectiveRunningStartMs ?? parent.activeTurnStartedAtMs;
    parent.effectiveRunningStartMs =
      baseStart !== null && earliestActiveChildStartMs !== null
        ? Math.min(baseStart, earliestActiveChildStartMs)
        : (baseStart ?? earliestActiveChildStartMs ?? parent.lastActivityMs);
    return;
  }
  if (parent.lane === "done" && hasRecentFailedChild) {
    parent.lane = "review";
  }
}

function attachChildrenToParent(parent: TaskBoardItem, children: TaskBoardItem[]): void {
  children.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  const counts = createEmptySubtaskCounts();
  let earliestActiveChildStartMs: number | null = null;
  let hasRecentFailedChild = false;

  for (const child of children) {
    counts[child.lane] += 1;
    counts.total += 1;

    if (child.lane === "running" || child.lane === "waiting") {
      const candidate = earliestActiveTimestamp(child);
      if (earliestActiveChildStartMs === null || candidate < earliestActiveChildStartMs) {
        earliestActiveChildStartMs = candidate;
      }
    }
    if (
      child.isFailed &&
      parent.lastUserMessageMs !== null &&
      child.lastActivityMs >= parent.lastUserMessageMs
    ) {
      hasRecentFailedChild = true;
    }
    parent.subtasks.push(toSubtaskSummary(child));
  }

  parent.subtaskCounts = counts;
  reconcileParentLaneWithChildren(parent, counts, earliestActiveChildStartMs, hasRecentFailedChild);
}

function linkParentsAndSubtasks(itemsByKey: Map<string, TaskBoardItem>): void {
  const childrenByParentKey = new Map<string, TaskBoardItem[]>();

  for (const item of itemsByKey.values()) {
    if (!item.parentKey) continue;
    const parent = itemsByKey.get(item.parentKey);
    if (!parent) continue;
    item.parentTitle = parent.title;
    item.parentArchived = parent.isArchived;
    const list = childrenByParentKey.get(item.parentKey);
    if (list) list.push(item);
    else childrenByParentKey.set(item.parentKey, [item]);
  }

  for (const [parentKey, children] of childrenByParentKey) {
    const parent = itemsByKey.get(parentKey);
    if (parent) attachChildrenToParent(parent, children);
  }
}

function matchesQuery(item: TaskBoardItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const haystacks = [
    item.title,
    item.projectName,
    item.workspaceName,
    item.branch,
    item.cwd,
    item.provider,
    item.providerLabel,
    item.modelId,
    item.modelLabel,
    item.serverLabel,
    item.agentId,
    item.parentTitle,
    item.primaryPermission?.title,
    item.primaryPermission?.description,
    ...Object.values(item.labels),
  ];
  for (const field of haystacks) {
    if (field && field.toLowerCase().includes(normalizedQuery)) {
      return true;
    }
  }
  return false;
}

function shouldFoldSubtask(
  item: TaskBoardItem,
  filters: TaskBoardFilters,
  itemsByKey: ReadonlyMap<string, TaskBoardItem>,
): boolean {
  if (filters.showSubtasks || !item.isSubtask) {
    return false;
  }
  const parent = item.parentKey ? itemsByKey.get(item.parentKey) : undefined;
  if (!parent) {
    return false;
  }
  const isUrgent = item.lane === "waiting" || item.lane === "running" || item.isFailed;
  if (isUrgent && parent.lane !== item.lane) {
    return false;
  }
  return true;
}

function getDurationMetricMs(item: TaskBoardItem, nowMs: number): number {
  if (item.lane === "running") {
    const start = item.effectiveRunningStartMs ?? item.activeTurnStartedAtMs ?? item.lastActivityMs;
    return Math.max(0, nowMs - start);
  }
  if (item.lane === "waiting") {
    const start = item.attentionTimestampMs ?? item.lastActivityMs;
    return Math.max(0, nowMs - start);
  }
  return Math.max(0, item.updatedAtMs - item.createdAtMs);
}

function compareDefaultLaneOrder(
  a: TaskBoardItem,
  b: TaskBoardItem,
  laneId: TaskBoardLaneId,
): number {
  if (laneId === "waiting") {
    return (
      (a.attentionTimestampMs ?? a.lastActivityMs) - (b.attentionTimestampMs ?? b.lastActivityMs)
    );
  }
  if (laneId === "running") {
    const aStart = a.effectiveRunningStartMs ?? a.activeTurnStartedAtMs ?? a.lastActivityMs;
    const bStart = b.effectiveRunningStartMs ?? b.activeTurnStartedAtMs ?? b.lastActivityMs;
    return aStart - bStart;
  }
  if (laneId === "review" && a.isFailed !== b.isFailed) {
    return a.isFailed ? -1 : 1;
  }
  return b.lastActivityMs - a.lastActivityMs;
}

function compareLaneItems(
  a: TaskBoardItem,
  b: TaskBoardItem,
  laneId: TaskBoardLaneId,
  sortBy: TaskBoardSortKey,
  nowMs: number,
): number {
  if (sortBy === "default") {
    return compareDefaultLaneOrder(a, b, laneId);
  }
  switch (sortBy) {
    case "updated":
      return b.lastActivityMs - a.lastActivityMs;
    case "created":
      return b.createdAtMs - a.createdAtMs;
    case "duration":
      return getDurationMetricMs(b, nowMs) - getDurationMetricMs(a, nowMs);
    case "context":
      return (b.contextPct ?? -1) - (a.contextPct ?? -1);
    case "project":
      return a.projectName.localeCompare(b.projectName) || b.lastActivityMs - a.lastActivityMs;
    case "title":
      return a.title.localeCompare(b.title) || b.lastActivityMs - a.lastActivityMs;
  }
}

function buildFacets(items: readonly TaskBoardItem[]): TaskBoardFacets {
  const hostCounts = new Map<string, TaskBoardFacetOption>();
  const providerCounts = new Map<string, TaskBoardFacetOption>();
  const projectCounts = new Map<string, TaskBoardFacetOption>();

  for (const item of items) {
    const hostEntry = hostCounts.get(item.serverId);
    if (hostEntry) hostEntry.count += 1;
    else hostCounts.set(item.serverId, { id: item.serverId, label: item.serverLabel, count: 1 });

    const providerEntry = providerCounts.get(item.provider);
    if (providerEntry) providerEntry.count += 1;
    else {
      providerCounts.set(item.provider, {
        id: item.provider,
        label: item.providerLabel,
        count: 1,
      });
    }

    const projectEntry = projectCounts.get(item.projectKey);
    if (projectEntry) projectEntry.count += 1;
    else {
      projectCounts.set(item.projectKey, {
        id: item.projectKey,
        label: item.projectName,
        count: 1,
      });
    }
  }

  const byCountDesc = (a: TaskBoardFacetOption, b: TaskBoardFacetOption) =>
    b.count - a.count || a.label.localeCompare(b.label);

  return {
    hosts: [...hostCounts.values()].sort(byCountDesc),
    providers: [...providerCounts.values()].sort(byCountDesc),
    projects: [...projectCounts.values()].sort(byCountDesc),
  };
}

export function isTaskBoardFilterActive(filters: TaskBoardFilters): boolean {
  return (
    filters.hostId !== "__all__" ||
    filters.provider !== null ||
    filters.projectKey !== null ||
    filters.query.trim().length > 0
  );
}

export function buildTaskBoardModel(input: BuildTaskBoardInput): TaskBoardModel {
  const { sessions, filters, nowMs } = input;
  const allItemsByKey = new Map<string, TaskBoardItem>();

  for (const session of sessions) {
    const workspacesByDir = buildWorkspaceDirectoryIndex(session.workspaces);
    const dedupedAgents = deduplicateAgents(session.agents);
    for (const agent of dedupedAgents) {
      const workspace = resolveAgentWorkspace(agent, session.workspaces, workspacesByDir);
      const item = buildRawTaskItem(agent, session, workspace);
      allItemsByKey.set(item.key, item);
    }
  }

  linkParentsAndSubtasks(allItemsByKey);

  const normalizedQuery = filters.query.trim().toLowerCase();
  const windowCutoffMs = getWindowCutoffMs(filters.completedWindow, nowMs);

  const laneBuckets: Record<TaskBoardLaneId, TaskBoardItem[]> = {
    waiting: [],
    running: [],
    review: [],
    done: [],
    archived: [],
  };
  const totalUnfiltered: Record<TaskBoardLaneId, number> = {
    waiting: 0,
    running: 0,
    review: 0,
    done: 0,
    archived: 0,
  };
  const hiddenByFilterCount: Record<TaskBoardLaneId, number> = {
    waiting: 0,
    running: 0,
    review: 0,
    done: 0,
    archived: 0,
  };
  const hiddenByWindowCount: Record<TaskBoardLaneId, number> = {
    waiting: 0,
    running: 0,
    review: 0,
    done: 0,
    archived: 0,
  };

  const facetSourceItems: TaskBoardItem[] = [];
  const visibleItemsByKey = new Map<string, TaskBoardItem>();

  for (const item of allItemsByKey.values()) {
    if (shouldFoldSubtask(item, filters, allItemsByKey)) {
      continue;
    }

    if (item.lane === "archived" && !filters.showArchived) {
      totalUnfiltered.archived += 1;
      continue;
    }

    totalUnfiltered[item.lane] += 1;

    if (
      (item.lane === "done" || item.lane === "archived") &&
      windowCutoffMs !== null &&
      item.lastActivityMs < windowCutoffMs
    ) {
      hiddenByWindowCount[item.lane] += 1;
      continue;
    }

    facetSourceItems.push(item);

    const matchesHost = filters.hostId === "__all__" || item.serverId === filters.hostId;
    const matchesProvider = !filters.provider || item.provider === filters.provider;
    const matchesProject = !filters.projectKey || item.projectKey === filters.projectKey;
    const matchesSearch = matchesQuery(item, normalizedQuery);

    if (!matchesHost || !matchesProvider || !matchesProject || !matchesSearch) {
      hiddenByFilterCount[item.lane] += 1;
      continue;
    }

    laneBuckets[item.lane].push(item);
    visibleItemsByKey.set(item.key, item);
  }

  const lanes: TaskBoardLane[] = TASK_BOARD_LANE_ORDER.map((laneId) => {
    const sorted = [...laneBuckets[laneId]].sort((a, b) =>
      compareLaneItems(a, b, laneId, filters.sortBy, nowMs),
    );
    return {
      id: laneId,
      items: sorted,
      totalUnfiltered: totalUnfiltered[laneId],
      hiddenByFilterCount: hiddenByFilterCount[laneId],
      hiddenByWindowCount: hiddenByWindowCount[laneId],
    };
  });

  const visibleLanes = lanes.filter((lane) => {
    if (lane.id === "archived" && !filters.showArchived) {
      return false;
    }
    if (filters.hideEmptyLanes && lane.items.length === 0) {
      return false;
    }
    return true;
  });

  const summary: TaskBoardSummary = {
    waiting: laneBuckets.waiting.length,
    running: laneBuckets.running.length,
    review: laneBuckets.review.length,
    done: laneBuckets.done.length,
    archived: laneBuckets.archived.length,
    visibleTotal:
      laneBuckets.waiting.length +
      laneBuckets.running.length +
      laneBuckets.review.length +
      laneBuckets.done.length +
      (filters.showArchived ? laneBuckets.archived.length : 0),
    activeTotal:
      laneBuckets.waiting.length + laneBuckets.running.length + laneBuckets.review.length,
  };

  return {
    lanes,
    visibleLanes: visibleLanes.length > 0 ? visibleLanes : lanes.filter((l) => l.id !== "archived"),
    allItemsByKey,
    visibleItemsByKey,
    summary,
    facets: buildFacets(facetSourceItems),
    hasActiveFilters: isTaskBoardFilterActive(filters),
  };
}

export function deriveTaskBoardBadgeCounts(
  sessions: Record<string, SessionState | undefined>,
): TaskBoardBadgeCounts {
  let waiting = 0;
  let running = 0;
  let review = 0;

  for (const session of Object.values(sessions)) {
    if (!session) continue;
    const deduped = deduplicateAgents(session.agents);
    for (const agent of deduped) {
      if (agent.archivedAt) continue;
      const bucket = deriveSidebarStateBucket({
        status: agent.status,
        pendingPermissionCount: agent.pendingPermissions.length,
        requiresAttention: agent.requiresAttention,
        attentionReason: agent.attentionReason,
      });
      if (bucket === "needs_input") waiting += 1;
      else if (bucket === "running" || agent.status === "initializing") running += 1;
      else if (bucket === "failed" || bucket === "attention") review += 1;
    }
  }

  return {
    waiting,
    running,
    review,
    activeTotal: waiting + running + review,
  };
}
