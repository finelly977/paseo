import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { DisclosureChevron } from "@/components/ui/disclosure";
import {
  View,
  Text,
  Pressable,
  Platform,
  ActivityIndicator,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { MAX_CHAT_CONTENT_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { MOTION_DURATION } from "@/styles/motion";
import { useMutation } from "@tanstack/react-query";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { ArrowDown, Check, ChevronDown, Layers, X } from "lucide-react-native";
import { usePanelStore } from "@/stores/panel-store";
import {
  AssistantMessage,
  SpeakMessage,
  UserMessage,
  ActivityLog,
  ToolCall,
  TodoListCard,
  CompactionMarker,
  MessageOuterSpacingProvider,
  type AssistantForkTarget,
  type InlinePathTarget,
} from "@/components/message";
import { PlanCard } from "@/components/plan-card";
import { activeToolCallIds } from "@/tool-calls/execution";
import type { StreamItem } from "@/types/stream";
import type { PendingPermission } from "@/types/shared";
import type {
  AgentCapabilityFlags,
  AgentPermissionAction,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import { useSessionStore } from "@/stores/session-store";
import { useRevealedText } from "@/hooks/use-revealed-text";
import { useNativeHistoryActiveTurn } from "@/timeline/use-native-history-active-turn";
import { useNativeHistoryProcesses } from "@/timeline/use-native-history-processes";
import { useFileExplorerActions } from "@/hooks/use-file-explorer-actions";
import { useLoadOlderAgentHistory } from "@/hooks/use-load-older-agent-history";
import { useSettings } from "@/hooks/use-settings";
import type { ToastApi } from "@/components/toast-host";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { QuestionFormCard } from "@/components/question-form-card";
import { ToolCallSheetProvider } from "@/components/tool-call-sheet";
import {
  prepareToolCallHistory,
  projectToolCallDetailLevel,
  type ToolCallDetailGroup,
} from "@/tool-calls/detail-level/projection";
import type { ProcessRunItem } from "@/tool-calls/detail-level/grouping";
import {
  isSingleThoughtOverviewGroup,
  resolveOverviewGroupExpanded,
} from "@/tool-calls/detail-level/overview/model";
import {
  OverviewToolCallGroupView,
  TOOL_CALL_GROUP_MAX_HEIGHT,
} from "@/tool-calls/detail-level/overview/view";
import { formatThoughtSecondaryLabel, resolveThoughtDurationMs } from "@/tool-calls/reasoning";
import {
  type AgentStreamRenderModel,
  buildAgentStreamRenderModel,
  visibleModelItems,
} from "./model";
import { resolveStreamRenderStrategy } from "./strategy-resolver";
import { type StreamSegmentRenderers, type StreamViewportHandle } from "./strategy";
import {
  CompletedTurnFooterRow,
  TurnFooter,
  type AssistantTurnForkHandler,
  type TurnContentStrategy,
} from "./turn-footer";
import type { AssistantTurnForkBoundary } from "./turn-boundary";
import { layoutStream, type StreamLayoutItem } from "./layout";
import {
  type BottomAnchorLocalRequest,
  type BottomAnchorRouteRequest,
} from "./bottom-anchor-controller";
import {
  AssistantFileLinkResolverProvider,
  normalizeInlinePathTarget,
} from "@/assistant-file-links";
import {
  createWorkspaceFileTabTarget,
  normalizeWorkspaceFileLocation,
  resolveWorkspaceFilePaths,
  type OpenFileDisposition,
  type WorkspaceFileOpenRequest,
} from "@/workspace/file-open";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { useStableEvent } from "@/hooks/use-stable-event";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { recordRenderProfileReasons } from "@/utils/render-profiler";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { generateDraftId } from "@/stores/draft-keys";
import {
  buildDraftWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import type { WorkspaceDraftTabSetup, WorkspaceTabTarget } from "@/workspace-tabs/model";
import { toErrorMessage } from "@/utils/error-messages";
import { AgentFailure } from "@/components/agent-failure";
import { NativeHistoryProcess } from "./native-history-process";
import { ConversationDivider } from "@/components/conversation-divider";
import { ProcessDisclosure } from "./process-disclosure";
import { useLiveProcessExit, useProcessExpansion } from "./process-expansion";
import {
  estimateStreamItemHeight,
  DEFAULT_WEB_PARTIAL_VIRTUALIZATION_THRESHOLD,
} from "./web-virtualization";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import {
  buildCompletedTurnProcessModel,
  formatCompletedTurnDuration,
  type CompletedTurnProcessToggleModel,
} from "./completed-turn-process";
import { ConversationHistoryIndex } from "./history-index";
import {
  buildConversationHistoryIndex,
  buildHistoryIndexItemOwners,
  buildConversationHistoryIndexFromSummaries,
  matchesHistoryIndexEntry,
  getStreamItemDomId,
  mergeConversationHistoryIndexEntries,
  type ConversationHistoryIndexEntry,
} from "./history-index-model";
import type { AgentConversationIndexEntry } from "@/stores/session-store";
import { ProviderImageMessage } from "./provider-image-message";
import { renderCompletedProcessRow } from "./completed-process-row";
import { placeCompletedTurnToolsBeforeFinalReply } from "./completed-turn-tool-order";
import {
  getStandaloneMarkdownImages,
  groupProviderImageSegments,
} from "./provider-image-message-model";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { useOpenInFileManager } from "@/workspace/open-in-file-manager/use-open-in-file-manager";
import { PluginTimelineItemView } from "@/plugins/timeline";

function renderLiveAuxiliaryNode(input: {
  pendingPermissions: ReactNode;
  turnFooter: ReactNode;
}): ReactNode {
  if (!input.pendingPermissions && !input.turnFooter) {
    return null;
  }
  return (
    <>
      {input.turnFooter}
      {input.pendingPermissions ? (
        <View style={stylesheet.contentWrapper}>
          <View style={stylesheet.listHeaderContent}>{input.pendingPermissions}</View>
        </View>
      ) : null}
    </>
  );
}

function renderPendingPermissionsNode(input: {
  pendingPermissions: PendingPermission[];
  client: DaemonClient | null;
}): ReactNode {
  if (input.pendingPermissions.length === 0) {
    return null;
  }
  return (
    <View style={stylesheet.permissionsContainer}>
      {input.pendingPermissions.map((permission) => (
        <PermissionRequestCard key={permission.key} permission={permission} client={input.client} />
      ))}
    </View>
  );
}

function renderStreamItemWithTurnFooter(input: {
  content: ReactNode | null;
  layoutItem: StreamLayoutItem;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  supportsNativeTurn: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}): ReactNode {
  const footerHost = input.layoutItem.completedFooter;
  if (!input.content && !footerHost) {
    return null;
  }

  const footer = footerHost ? (
    <CompletedTurnFooterRow
      strategy={input.strategy}
      items={footerHost.items}
      timing={footerHost.timing}
      startIndex={footerHost.startIndex}
      supportsTimelineCursor={input.supportsTimelineCursor}
      supportsNativeTurn={input.supportsNativeTurn}
      onForkAssistantTurn={input.onForkAssistantTurn}
    />
  ) : null;
  const content = input.content ? (
    <StreamItemWrapper
      itemId={input.layoutItem.item.id}
      gapAbove={input.layoutItem.gapAbove}
      gapBelow={input.layoutItem.gapBelow}
    >
      {input.content}
    </StreamItemWrapper>
  ) : null;

  if (input.layoutItem.frameOrder === "footer-then-content") {
    return (
      <>
        {footer}
        {content}
      </>
    );
  }

  return (
    <>
      {content}
      {footer}
    </>
  );
}

function renderListEmptyComponent(input: {
  renderModel: AgentStreamRenderModel;
  emptyStateStyle: StyleProp<ViewStyle>;
  emptyText: string;
}): ReactNode {
  if (
    input.renderModel.boundary.hasVirtualizedHistory ||
    input.renderModel.boundary.hasMountedHistory ||
    input.renderModel.boundary.hasLiveHead ||
    input.renderModel.auxiliary.pendingPermissions ||
    input.renderModel.auxiliary.turnFooter
  ) {
    return null;
  }

  return (
    <View style={input.emptyStateStyle}>
      <Text style={stylesheet.emptyStateText}>{input.emptyText}</Text>
    </View>
  );
}

function renderHistoryStreamItem(input: {
  item: StreamItem;
  layoutItemById: Map<string, StreamLayoutItem>;
  renderStreamItem: (layoutItem: StreamLayoutItem) => ReactNode;
}): ReactNode {
  const layoutItem = input.layoutItemById.get(input.item.id);
  if (!layoutItem) {
    return null;
  }
  return input.renderStreamItem(layoutItem);
}

function renderLiveHeadStreamItem(input: {
  item: StreamItem;
  layoutItemById: Map<string, StreamLayoutItem>;
  renderStreamItem: (layoutItem: StreamLayoutItem) => ReactNode;
}): ReactNode {
  const layoutItem = input.layoutItemById.get(input.item.id);
  if (!layoutItem) {
    return null;
  }
  return input.renderStreamItem(layoutItem);
}

export interface AgentStreamViewHandle {
  scrollToBottom(reason?: BottomAnchorLocalRequest["reason"]): void;
  prepareForViewportChange(): void;
  prepareForHistoryPrepend(): void;
}

export interface AgentStreamViewProps {
  agentId: string;
  serverId?: string;
  context: AgentScreenAgent;
  streamItems: StreamItem[];
  streamHead?: StreamItem[];
  pendingPermissions: Map<string, PendingPermission>;
  routeBottomAnchorRequest?: BottomAnchorRouteRequest | null;
  isAuthoritativeHistoryReady?: boolean;
  toast?: ToastApi | null;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
  readOnly?: boolean;
  historyPagination?: {
    hasOlder: boolean;
    isLoadingOlder: boolean;
    onLoadOlder: () => void;
  };
}

const AGENT_CAPABILITY_FLAG_KEYS: (keyof AgentCapabilityFlags)[] = [
  "supportsStreaming",
  "supportsSessionPersistence",
  "supportsDynamicModes",
  "supportsMcpServers",
  "supportsReasoningStream",
  "supportsToolInvocations",
  "supportsRewindConversation",
  "supportsRewindFiles",
  "supportsRewindBoth",
];

const EMPTY_STREAM_HEAD: StreamItem[] = [];
const EMPTY_CONVERSATION_INDEX: AgentConversationIndexEntry[] = [];
const COLLAPSED_PROCESS_TOGGLE_HEIGHT_ESTIMATE = 25;
const processToggleIconColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const ThemedProcessToggleChevron = withUnistyles(ChevronDown);
const ThemedProcessToggleLayers = withUnistyles(Layers);

function CompletedTurnProcessToggle({
  model,
  expanded,
  onToggle,
  registerAnchor,
  anchorItemId,
  dividerSpacing,
}: {
  model: CompletedTurnProcessToggleModel;
  expanded: boolean;
  onToggle: (input: { turnId: string; itemId: string }) => void;
  registerAnchor: (input: { turnId: string; node: View }) => () => void;
  anchorItemId: string;
  dividerSpacing: number;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(
    () => onToggle({ turnId: model.turnId, itemId: anchorItemId }),
    [anchorItemId, model.turnId, onToggle],
  );
  const anchorRef = useCallback(
    (node: View | null) => {
      if (node) return registerAnchor({ turnId: model.turnId, node });
    },
    [model.turnId, registerAnchor],
  );
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const accessibilityLabel = expanded
    ? t("agentStream.completedTurn.collapse")
    : t("agentStream.completedTurn.expand");
  const label = useMemo(() => {
    if (model.durationMs === undefined) {
      return t("agentStream.completedTurn.processed");
    }
    const duration = formatCompletedTurnDuration(model.durationMs);
    return t("agentStream.completedTurn.processedFor", { duration });
  }, [model.durationMs, t]);
  return (
    <View
      ref={anchorRef}
      collapsable={false}
      style={stylesheet.completedTurnProcessToggleRow}
      testID={`completed-process-${model.turnId}`}
    >
      <ConversationDivider spacing={dividerSpacing} labelPosition="above">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityState={accessibilityState}
          aria-expanded={expanded}
          onPress={handlePress}
          style={stylesheet.completedTurnProcessToggle}
        >
          <ThemedProcessToggleLayers
            size={12}
            aria-hidden
            uniProps={processToggleIconColorMapping}
          />
          <Text style={stylesheet.completedTurnProcessToggleText}>{label}</Text>
          <DisclosureChevron
            expanded={expanded}
            collapsedRotation={-90}
            expandedRotation={0}
            style={stylesheet.completedTurnProcessToggleIcon}
          >
            <ThemedProcessToggleChevron size={12} uniProps={processToggleIconColorMapping} />
          </DisclosureChevron>
        </Pressable>
      </ConversationDivider>
    </View>
  );
}
const GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT = 200;

function buildChatHistoryAttachment(input: {
  draftId: string;
  serverId: string;
  agentId: string;
  payload: Awaited<ReturnType<DaemonClient["buildAgentForkContext"]>>;
  missingAttachmentMessage: string;
}): WorkspaceComposerAttachment {
  if (!input.payload.attachment) {
    throw new Error(input.missingAttachmentMessage);
  }
  return {
    kind: "chat_history",
    id: `chat_history:${input.draftId}`,
    attachment: input.payload.attachment,
    source: {
      serverId: input.serverId,
      agentId: input.agentId,
      boundaryMessageId: input.payload.boundaryMessageId,
      boundaryCursor: input.payload.boundaryCursor,
      itemCount: input.payload.itemCount,
    },
  };
}

function buildNativeForkAttachment(input: {
  draftId: string;
  serverId: string;
  agentId: string;
  provider: string;
  title: string | null | undefined;
  boundary: AssistantTurnForkBoundary;
}): WorkspaceComposerAttachment {
  const boundaryTurnId =
    "boundaryTurnId" in input.boundary ? input.boundary.boundaryTurnId : undefined;
  const boundaryCursor =
    "boundaryCursor" in input.boundary ? input.boundary.boundaryCursor : undefined;
  const boundaryMessageId =
    "boundaryMessageId" in input.boundary ? input.boundary.boundaryMessageId : undefined;
  return {
    kind: "native_fork",
    id: `native_fork:${input.draftId}`,
    title: input.title?.trim() || "Codex 会话",
    source: {
      serverId: input.serverId,
      agentId: input.agentId,
      provider: input.provider,
      ...(boundaryTurnId ? { boundaryTurnId } : {}),
      ...(boundaryCursor ? { boundaryCursor } : {}),
      ...(boundaryMessageId ? { boundaryMessageId } : {}),
    },
  };
}

function resolveStreamModel(agent: AgentScreenAgent): string | undefined | null {
  return agent.model ?? agent.runtimeInfo?.model;
}

function buildForkDraftSetup(agent: AgentScreenAgent): WorkspaceDraftTabSetup | undefined {
  if (!agent.provider) {
    return undefined;
  }

  const featureValues: Record<string, unknown> = {};
  for (const feature of agent.features ?? []) {
    featureValues[feature.id] = feature.value;
  }

  return {
    provider: agent.provider,
    cwd: agent.cwd,
    modeId: agent.currentModeId ?? agent.runtimeInfo?.modeId ?? null,
    model: resolveStreamModel(agent) ?? null,
    codexProviderInjectionId: null,
    thinkingOptionId: agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    orchestrationPresetId: agent.orchestrationPresetId ?? null,
    featureValues,
  };
}

function buildForkDraftTabTarget(
  setup: WorkspaceDraftTabSetup | undefined,
  draftId: string,
): WorkspaceTabTarget {
  return setup ? { kind: "draft", draftId, setup } : { kind: "draft", draftId };
}

function openForkedNewWorkspaceRoute(input: {
  serverId: string;
  context: AgentScreenAgent;
  draftId: string;
  draftSetup: WorkspaceDraftTabSetup | undefined;
  pushRoute: ReturnType<typeof useRouter>["push"];
}): void {
  const sourceDirectory =
    input.context.projectPlacement?.checkout?.cwd?.trim() || input.context.cwd.trim() || undefined;
  if (input.draftSetup) {
    useWorkspaceDraftSubmissionStore.getState().setDraftSetup({
      draftId: input.draftId,
      setup: input.draftSetup,
      sourceDirectory,
    });
  }
  input.pushRoute(
    buildNewWorkspaceRoute({
      serverId: input.serverId,
      sourceDirectory,
      displayName: input.context.projectPlacement?.projectName,
      projectId: input.context.projectPlacement?.projectKey,
      draftId: input.draftId,
    }),
  );
}

function extractForkBoundaryFields(boundary: AssistantTurnForkBoundary) {
  return {
    boundaryTurnId: "boundaryTurnId" in boundary ? boundary.boundaryTurnId : undefined,
    boundaryCursor: "boundaryCursor" in boundary ? boundary.boundaryCursor : undefined,
    boundaryMessageId: "boundaryMessageId" in boundary ? boundary.boundaryMessageId : undefined,
  };
}

async function executeNativeAssistantFork(input: {
  target: AssistantForkTarget;
  boundary: AssistantTurnForkBoundary;
  client: DaemonClient;
  agentId: string;
  serverId: string;
  context: AgentScreenAgent;
  draftSetup: WorkspaceDraftTabSetup | undefined;
  pushRoute: ReturnType<typeof useRouter>["push"];
  missingWorkspaceMessage: string;
}): Promise<void> {
  const { boundaryTurnId, boundaryCursor, boundaryMessageId } = extractForkBoundaryFields(
    input.boundary,
  );
  if (input.target === "tab") {
    const workspaceId = input.context.workspaceId;
    if (!workspaceId) throw new Error(input.missingWorkspaceMessage);
    const forked = await input.client.forkAgent({
      agentId: input.agentId,
      workspaceId,
      ...(boundaryTurnId ? { boundaryTurnId } : {}),
      ...(boundaryCursor ? { boundaryCursor } : {}),
      ...(boundaryMessageId ? { boundaryMessageId } : {}),
    });
    navigateToWorkspace({
      serverId: input.serverId,
      workspaceId,
      target: { kind: "agent", agentId: forked.id },
    });
    return;
  }
  const draftId = generateDraftId();
  const agentTitle =
    useSessionStore.getState().sessions[input.serverId]?.agents.get(input.agentId)?.title ?? null;
  const attachment = buildNativeForkAttachment({
    draftId,
    serverId: input.serverId,
    agentId: input.agentId,
    provider: input.context.provider ?? "codex",
    title: agentTitle,
    boundary: input.boundary,
  });
  useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
    scopeKey: buildDraftWorkspaceAttachmentScopeKey(draftId),
    attachments: [attachment],
  });
  openForkedNewWorkspaceRoute({
    serverId: input.serverId,
    context: input.context,
    draftId,
    draftSetup: input.draftSetup,
    pushRoute: input.pushRoute,
  });
}

async function executeContextAssistantFork(input: {
  target: AssistantForkTarget;
  boundary: AssistantTurnForkBoundary;
  client: DaemonClient;
  agentId: string;
  serverId: string;
  context: AgentScreenAgent;
  draftSetup: WorkspaceDraftTabSetup | undefined;
  pushRoute: ReturnType<typeof useRouter>["push"];
  missingAttachmentMessage: string;
  missingWorkspaceMessage: string;
}): Promise<void> {
  const draftId = generateDraftId();
  const payload = await input.client.buildAgentForkContext(input.agentId, input.boundary);
  const attachment = buildChatHistoryAttachment({
    draftId,
    serverId: input.serverId,
    agentId: input.agentId,
    payload,
    missingAttachmentMessage: input.missingAttachmentMessage,
  });
  useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
    scopeKey: buildDraftWorkspaceAttachmentScopeKey(draftId),
    attachments: [attachment],
  });
  if (input.target === "tab") {
    const workspaceId = input.context.workspaceId;
    if (!workspaceId) throw new Error(input.missingWorkspaceMessage);
    navigateToWorkspace({
      serverId: input.serverId,
      workspaceId,
      target: buildForkDraftTabTarget(input.draftSetup, draftId),
    });
    return;
  }
  openForkedNewWorkspaceRoute({
    serverId: input.serverId,
    context: input.context,
    draftId,
    draftSetup: input.draftSetup,
    pushRoute: input.pushRoute,
  });
}

const AgentStreamViewComponent = forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(
  function AgentStreamView(
    {
      agentId,
      serverId,
      context,
      streamItems,
      streamHead: providedStreamHead,
      pendingPermissions,
      routeBottomAnchorRequest = null,
      isAuthoritativeHistoryReady = true,
      toast,
      onOpenWorkspaceFile,
      readOnly = false,
      historyPagination,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const router = useRouter();
    const {
      autoExpandReasoning,
      toolCallDetailLevel,
      messageParagraphSpacing,
      conversationMessageSpacing,
      conversationDividerSpacing,
      conversationVerticalPadding,
      conversationHorizontalPadding,
    } = useSettings((settings) => ({
      autoExpandReasoning: settings.autoExpandReasoning,
      toolCallDetailLevel: settings.toolCallDetailLevel,
      messageParagraphSpacing: settings.messageParagraphSpacing,
      conversationMessageSpacing: settings.conversationMessageSpacing,
      conversationDividerSpacing: settings.conversationDividerSpacing,
      conversationVerticalPadding: settings.conversationVerticalPadding,
      conversationHorizontalPadding: settings.conversationHorizontalPadding,
    }));
    const viewportRef = useRef<StreamViewportHandle | null>(null);
    const isMobile = useIsCompactFormFactor();
    const streamRenderStrategy = useMemo(
      () =>
        resolveStreamRenderStrategy({
          platform: Platform.OS,
          isMobileBreakpoint: isMobile,
        }),
      [isMobile],
    );
    const [isNearBottom, setIsNearBottom] = useState(true);
    const [expandedInlineToolCallIds, setExpandedInlineToolCallIds] = useState<Set<string>>(
      new Set(),
    );
    const [toolCallGroupExpansionOverrides, setToolCallGroupExpansionOverrides] = useState<
      Map<string, boolean>
    >(() => new Map());
    const {
      expandedTurnIds: expandedCompletedTurnIds,
      retainedTurnIds: retainedCompletedTurnIds,
      transitioningTurnIds: transitioningCompletedTurnIds,
      toggle: toggleCompletedProcess,
    } = useProcessExpansion(agentId);
    const [pendingHistoryNavigation, setPendingHistoryNavigation] =
      useState<ConversationHistoryIndexEntry | null>(null);
    const openFileExplorerForCheckout = usePanelStore((state) => state.openFileExplorerForCheckout);
    const setExplorerTabForCheckout = usePanelStore((state) => state.setExplorerTabForCheckout);

    // Get serverId (fallback to agent's serverId if not provided)
    const resolvedServerId = serverId ?? context.serverId ?? "";

    const client = useSessionStore((state) => state.sessions[resolvedServerId]?.client ?? null);
    const sessionStreamHead = useSessionStore((state) =>
      state.sessions[resolvedServerId]?.agentStreamHead?.get(agentId),
    );
    const streamHead = providedStreamHead ?? sessionStreamHead;
    const activeTurnId = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agents.get(agentId)?.activeTurn?.turnId ?? null,
    );
    const conversationIndexSummaries = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.agentConversationIndex.get(agentId) ??
        EMPTY_CONVERSATION_INDEX,
    );
    const supportsAgentForkContext = useSessionStore(
      (state) =>
        !readOnly &&
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContext === true,
    );
    const supportsAgentForkContextCursor = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContextCursor === true,
    );
    // COMPAT(agentForkContextNativeTurn): 2026-11-08 新增，2027-05-08 后移除门控。
    const supportsAgentForkContextNativeTurn = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContextNativeTurn === true,
    );
    // COMPAT(agentNativeFork): 2026-11-14 新增，2027-05-14 后移除门控。
    const supportsAgentNativeFork = useSessionStore(
      (state) =>
        !readOnly &&
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentNativeFork === true,
    );

    const workspaceRoot = context.cwd?.trim() || "";
    const isLocalDaemon = useIsLocalDaemon(resolvedServerId);
    const { canOpenInFileManager, openInFileManager } = useOpenInFileManager({
      workspacePath: workspaceRoot,
      isLocalExecution: isLocalDaemon,
    });
    const { requestDirectoryListing } = useFileExplorerActions({
      serverId: resolvedServerId,
      workspaceId: context.workspaceId,
      workspaceRoot,
    });
    const agentHistoryPagination = useLoadOlderAgentHistory({
      serverId: resolvedServerId,
      agentId,
      toast,
    });
    const { isLoadingOlder, hasOlder, loadOlder } = historyPagination
      ? {
          isLoadingOlder: historyPagination.isLoadingOlder,
          hasOlder: historyPagination.hasOlder,
          loadOlder: historyPagination.onLoadOlder,
        }
      : agentHistoryPagination;
    // Keep entry/exit animations off on Android due to RN dispatchDraw crashes
    // tracked in react-native-reanimated#8422.
    const shouldDisableEntryExitAnimations = Platform.OS === "android";
    const scrollIndicatorFadeIn = shouldDisableEntryExitAnimations
      ? undefined
      : FadeIn.duration(MOTION_DURATION.base);
    const scrollIndicatorFadeOut = shouldDisableEntryExitAnimations
      ? undefined
      : FadeOut.duration(MOTION_DURATION.base);

    useEffect(() => {
      setIsNearBottom(true);
      setExpandedInlineToolCallIds(new Set());
      setToolCallGroupExpansionOverrides(new Map());
      setPendingHistoryNavigation(null);
    }, [agentId]);

    const handleInlinePathPress = useStableEvent(
      (target: InlinePathTarget, disposition: OpenFileDisposition) => {
        if (!target.path) {
          return;
        }

        const normalized = normalizeInlinePathTarget(target.path, context.cwd);
        if (!normalized) {
          return;
        }

        if (normalized.file) {
          const location = normalizeWorkspaceFileLocation({
            path: normalized.file,
            lineStart: target.lineStart,
            lineEnd: target.lineEnd,
          });
          if (!location) {
            return;
          }

          if (onOpenWorkspaceFile) {
            onOpenWorkspaceFile({
              location,
              disposition,
            });
            return;
          }

          if (context.workspaceId) {
            navigateToWorkspace({
              serverId: resolvedServerId,
              workspaceId: context.workspaceId,
              target: createWorkspaceFileTabTarget(location),
            });
          }
          return;
        }

        void requestDirectoryListing(normalized.directory, {
          recordHistory: false,
          setCurrentPath: false,
        });

        const checkout = {
          serverId: resolvedServerId,
          cwd: context.cwd,
          isGit: context.projectPlacement?.checkout?.isGit ?? true,
        };
        setExplorerTabForCheckout({ ...checkout, tab: "files" });
        openFileExplorerForCheckout({
          isCompact: isMobile,
          checkout,
        });
      },
    );
    const handleInlinePathOpenInFileManager = useStableEvent((target: InlinePathTarget) => {
      const resolvedPath = resolveWorkspaceFilePaths({
        path: target.path,
        workspaceRoot,
      });
      if (!resolvedPath) {
        const error = new Error("无法解析对话文件链接的本地绝对路径");
        console.error("[对话文件链接] 无法在文件管理器中打开", error);
        toast?.error(t("workspace.fileActions.openInFileManagerFailed"));
        return;
      }
      void openInFileManager(resolvedPath.absolutePath);
    });

    const handleToolCallOpenFile = useStableEvent((filePath: string) => {
      handleInlinePathPress({ raw: filePath, path: filePath }, "main");
    });

    const handleForkAssistantTurn: AssistantTurnForkHandler = useStableEvent(
      async ({ target, boundary }) => {
        try {
          const useNativeFork =
            (context.provider === "codex" || context.capabilities?.supportsNativeFork === true) &&
            supportsAgentNativeFork;
          if (!useNativeFork && !supportsAgentForkContext) {
            toast?.error(t("message.actions.forkUnavailable"));
            return;
          }
          if (!client) {
            throw new Error(t("workspace.terminal.hostDisconnected"));
          }
          const draftSetup = buildForkDraftSetup(context);
          if (useNativeFork) {
            await executeNativeAssistantFork({
              target,
              boundary,
              client,
              agentId,
              serverId: resolvedServerId,
              context,
              draftSetup,
              pushRoute: router.push,
              missingWorkspaceMessage: t("message.actions.forkMissingWorkspace"),
            });
            return;
          }
          await executeContextAssistantFork({
            target,
            boundary,
            client,
            agentId,
            serverId: resolvedServerId,
            context,
            draftSetup,
            pushRoute: router.push,
            missingAttachmentMessage: t("message.actions.forkFailed"),
            missingWorkspaceMessage: t("message.actions.forkMissingWorkspace"),
          });
        } catch (error) {
          toast?.error(toErrorMessage(error) || t("message.actions.forkFailed"));
        }
      },
    );

    // Freeze stream data while this tab slot is hidden to prevent offscreen FlatList
    // cell-window renders on every 48ms flush from background agents.
    // When isActive flips back to true, the context change triggers a re-render and
    // the component reads the current (fresh) streamItems/streamHead from props.
    const isActive = useRetainedPanelActive();
    const frozenStreamItemsRef = useRef(streamItems);
    const frozenStreamHeadRef = useRef(streamHead);
    if (isActive) {
      frozenStreamItemsRef.current = streamItems;
      frozenStreamHeadRef.current = streamHead;
    }
    const retainedStreamItems = isActive ? streamItems : frozenStreamItemsRef.current;
    const retainedStreamHead = isActive ? streamHead : frozenStreamHeadRef.current;
    const nativePresentation = useNativeHistoryActiveTurn({
      serverId: resolvedServerId,
      agentId,
      tail: retainedStreamItems,
      head: retainedStreamHead,
      activeTurnId,
    });
    const nativeProcesses = useNativeHistoryProcesses({
      serverId: resolvedServerId,
      agentId,
      tail: nativePresentation.tail,
    });
    const effectiveStreamItems = nativeProcesses.tail;
    const effectiveStreamHead = nativePresentation.head;
    const selectedModel = resolveStreamModel(context);
    const visibleTail = useMemo(
      () => visibleModelItems(effectiveStreamItems, selectedModel),
      [effectiveStreamItems, selectedModel],
    );
    const visibleHead = useMemo(
      () => visibleModelItems(effectiveStreamHead ?? EMPTY_STREAM_HEAD, selectedModel),
      [effectiveStreamHead, selectedModel],
    );
    const previousExecutingToolIdsRef = useRef<Set<string>>(new Set());
    const executingToolIds = useMemo(() => {
      const next = activeToolCallIds({
        tail: effectiveStreamItems,
        head: effectiveStreamHead ?? EMPTY_STREAM_HEAD,
        running: context.status === "running",
        turnId: activeTurnId,
      });
      const previous = previousExecutingToolIdsRef.current;
      if (previous.size === next.size) {
        let same = true;
        for (const id of next) {
          if (!previous.has(id)) {
            same = false;
            break;
          }
        }
        if (same) {
          return previous;
        }
      }
      previousExecutingToolIdsRef.current = next;
      return next;
    }, [effectiveStreamItems, effectiveStreamHead, context.status, activeTurnId]);
    // Keep retained history outside the 48ms live-head flush path.
    const preparedToolCallHistory = useMemo(
      () => prepareToolCallHistory(toolCallDetailLevel, visibleTail),
      [visibleTail, toolCallDetailLevel],
    );
    const projectedToolCalls = useMemo(
      () =>
        projectToolCallDetailLevel({
          level: toolCallDetailLevel,
          tail: visibleTail,
          head: visibleHead,
          preparedHistory: preparedToolCallHistory,
          isTurnActive: context.status === "running",
        }),
      [context.status, visibleHead, visibleTail, preparedToolCallHistory, toolCallDetailLevel],
    );
    const orderedToolCalls = useMemo(
      () => ({
        ...projectedToolCalls,
        tail: placeCompletedTurnToolsBeforeFinalReply({
          items: projectedToolCalls.tail,
          isTurnActive: context.status === "running",
        }),
        head: placeCompletedTurnToolsBeforeFinalReply({
          items: projectedToolCalls.head,
          isTurnActive: context.status === "running",
        }),
      }),
      [context.status, projectedToolCalls],
    );

    const imageSegments = useMemo(
      () =>
        context.provider === "codex"
          ? groupProviderImageSegments(orderedToolCalls.tail, orderedToolCalls.head)
          : { tail: orderedToolCalls.tail, head: orderedToolCalls.head },
      [context.provider, orderedToolCalls.tail, orderedToolCalls.head],
    );
    const baseRenderModel = useMemo(() => {
      return buildAgentStreamRenderModel({
        agentStatus: context.status,
        timingSource: {
          tail: effectiveStreamItems,
          head: effectiveStreamHead ?? EMPTY_STREAM_HEAD,
        },
        tail: imageSegments.tail,
        head: imageSegments.head,
        platform: isWeb ? "web" : "native",
        isMobileBreakpoint: isMobile,
      });
    }, [
      context.status,
      effectiveStreamItems,
      effectiveStreamHead,
      isMobile,
      imageSegments.head,
      imageSegments.tail,
    ]);
    const streamLayout = useMemo(
      () =>
        layoutStream({
          strategy: streamRenderStrategy,
          agentStatus: context.status,
          isTurnActive: context.status === "running",
          history: baseRenderModel.history,
          liveHead: baseRenderModel.segments.liveHead,
          timingByAssistantId: baseRenderModel.turnTiming.byAssistantId,
          messageSpacing: conversationMessageSpacing,
        }),
      [
        context.status,
        baseRenderModel.history,
        baseRenderModel.segments.liveHead,
        baseRenderModel.turnTiming.byAssistantId,
        conversationMessageSpacing,
        streamRenderStrategy,
      ],
    );
    const previousFinishedProcessesRef = useRef<ReturnType<
      typeof buildCompletedTurnProcessModel
    > | null>(null);
    const finishedProcesses = useMemo(() => {
      const hosts = [
        ...streamLayout.history.flatMap((item) =>
          item.completedFooter ? [item.completedFooter] : [],
        ),
        ...streamLayout.liveHead.flatMap((item) =>
          item.completedFooter ? [item.completedFooter] : [],
        ),
        ...(streamLayout.auxiliaryTurnFooter ? [streamLayout.auxiliaryTurnFooter] : []),
      ];
      const next = buildCompletedTurnProcessModel({
        hosts,
        chronologicalItems: [...orderedToolCalls.tail, ...orderedToolCalls.head],
      });
      const previous = previousFinishedProcessesRef.current;
      if (
        previous &&
        previous.turnIdByProcessItemId.size === next.turnIdByProcessItemId.size &&
        previous.toggleByItemId.size === next.toggleByItemId.size
      ) {
        let same = true;
        for (const [id, turnId] of next.turnIdByProcessItemId) {
          if (previous.turnIdByProcessItemId.get(id) !== turnId) {
            same = false;
            break;
          }
        }
        if (same) {
          for (const [id, toggle] of next.toggleByItemId) {
            const prevToggle = previous.toggleByItemId.get(id);
            if (
              !prevToggle ||
              prevToggle.turnId !== toggle.turnId ||
              prevToggle.durationMs !== toggle.durationMs
            ) {
              same = false;
              break;
            }
          }
        }
        if (same) {
          return previous;
        }
      }
      previousFinishedProcessesRef.current = next;
      return next;
    }, [
      streamLayout.auxiliaryTurnFooter,
      streamLayout.history,
      streamLayout.liveHead,
      orderedToolCalls.tail,
      orderedToolCalls.head,
    ]);

    const { model: completedTurnProcess, exit: processExit } = useLiveProcessExit({
      agentId,
      activeTurnId,
      isRunning: context.status === "running",
      isActive,
      model: finishedProcesses,
      head: orderedToolCalls.head,
      tail: orderedToolCalls.tail,
    });

    const completedProcessAnchors = useRef(new Map<string, View>());
    const registerCompletedProcessAnchor = useCallback(
      ({ turnId, node }: { turnId: string; node: View }) => {
        completedProcessAnchors.current.set(turnId, node);
        return () => {
          if (completedProcessAnchors.current.get(turnId) === node)
            completedProcessAnchors.current.delete(turnId);
        };
      },
      [],
    );
    const preserveProcessAnchor = useCallback(
      ({
        turnId,
        itemId,
        expanded,
        applyChange,
      }: {
        turnId: string;
        itemId: string;
        expanded: boolean;
        applyChange(): void;
      }) => {
        viewportRef.current?.preserveScrollAnchor({
          itemId,
          process: { turnId, expanded },
          measure: (callback) => {
            const node = completedProcessAnchors.current.get(turnId);
            if (!node) {
              callback(null);
              return;
            }
            if (isWeb && node instanceof HTMLElement) {
              const bounds = node.getBoundingClientRect();
              callback(bounds.height > 0 ? bounds.top : null);
              return;
            }
            node.measureInWindow((_x, top, _width, height) => callback(height > 0 ? top : null));
          },
          applyChange,
        });
      },
      [],
    );
    const toggleCompletedTurnProcess = useStableEvent(
      (input: { turnId: string; itemId: string }) => {
        preserveProcessAnchor({
          ...input,
          expanded: !expandedCompletedTurnIds.has(input.turnId),
          applyChange: () => toggleCompletedProcess(input.turnId),
        });
      },
    );
    const toggleNativeHistoryProcess = useStableEvent(
      (input: { turnId: string; itemId: string }) => {
        preserveProcessAnchor({
          ...input,
          expanded: !nativeProcesses.expandedTurnIds.has(input.turnId),
          applyChange: () => nativeProcesses.toggle(input.turnId),
        });
      },
    );
    const loadedHistoryIndexEntries = useMemo(() => {
      const items: StreamItem[] = [];
      const seen = new Set<string>();
      for (const item of [...retainedStreamItems, ...(retainedStreamHead ?? EMPTY_STREAM_HEAD)]) {
        if (seen.has(item.id)) {
          continue;
        }
        seen.add(item.id);
        items.push(item);
      }
      return buildConversationHistoryIndex(items);
    }, [retainedStreamItems, retainedStreamHead]);
    const historyIndexSummaries = useMemo(
      () => buildConversationHistoryIndexFromSummaries(conversationIndexSummaries),
      [conversationIndexSummaries],
    );
    const historyIndexEntries = useMemo(() => {
      return mergeConversationHistoryIndexEntries({
        summaries: historyIndexSummaries,
        loaded: loadedHistoryIndexEntries,
      });
    }, [historyIndexSummaries, loadedHistoryIndexEntries]);
    const historyIndexItemOwners = useMemo(
      () =>
        buildHistoryIndexItemOwners(
          [...effectiveStreamItems, ...(effectiveStreamHead ?? EMPTY_STREAM_HEAD)],
          historyIndexEntries,
        ),
      [effectiveStreamItems, effectiveStreamHead, historyIndexEntries],
    );

    const findLoadedHistoryAnchorId = useCallback(
      (entry: ConversationHistoryIndexEntry): string | null => {
        const session = useSessionStore.getState().sessions[resolvedServerId];
        const items = [
          ...(session?.agentStreamTail.get(agentId) ?? []),
          ...(session?.agentStreamHead.get(agentId) ?? []),
        ];
        const match = items.find(
          (item) =>
            item.kind === "user_message" &&
            (entry.seqStart === undefined
              ? item.id === entry.id
              : item.timelineCursor?.seq === entry.seqStart),
        );
        return match?.id ?? null;
      },
      [agentId, resolvedServerId],
    );

    useEffect(() => {
      if (!pendingHistoryNavigation) {
        return;
      }
      const loaded = loadedHistoryIndexEntries.find((entry) =>
        matchesHistoryIndexEntry(entry, pendingHistoryNavigation),
      );
      if (!loaded) {
        return;
      }
      viewportRef.current?.scrollToItem(loaded.id);
      setPendingHistoryNavigation(null);
    }, [loadedHistoryIndexEntries, pendingHistoryNavigation]);

    const navigateHistoryIndex = useCallback(
      async (entry: ConversationHistoryIndexEntry) => {
        const loaded = loadedHistoryIndexEntries.find((candidate) =>
          matchesHistoryIndexEntry(candidate, entry),
        );
        if (loaded) {
          setPendingHistoryNavigation(null);
          viewportRef.current?.scrollToItem(loaded.id);
          return;
        }
        if (entry.seqStart === undefined || historyPagination) {
          return;
        }

        setPendingHistoryNavigation(entry);
        for (;;) {
          const before = useSessionStore
            .getState()
            .sessions[resolvedServerId]?.agentTimelineCursor.get(agentId)?.startSeq;
          await agentHistoryPagination.loadOlder();
          const anchorId = findLoadedHistoryAnchorId(entry);
          if (anchorId) {
            return;
          }
          const session = useSessionStore.getState().sessions[resolvedServerId];
          const after = session?.agentTimelineCursor.get(agentId)?.startSeq;
          if (session?.agentTimelineHasOlder.get(agentId) !== true || after === before) {
            setPendingHistoryNavigation(null);
            return;
          }
        }
      },
      [
        agentHistoryPagination,
        agentId,
        findLoadedHistoryAnchorId,
        historyPagination,
        loadedHistoryIndexEntries,
        resolvedServerId,
      ],
    );
    useImperativeHandle(
      ref,
      () => ({
        scrollToBottom(reason = "jump-to-bottom") {
          viewportRef.current?.scrollToBottom(reason);
        },
        prepareForViewportChange() {
          viewportRef.current?.prepareForViewportChange();
        },
        prepareForHistoryPrepend() {
          viewportRef.current?.prepareForHistoryPrepend?.();
        },
      }),
      [],
    );

    const scrollToBottom = useCallback(() => {
      viewportRef.current?.scrollToBottom("jump-to-bottom");
    }, []);

    const setInlineDetailsExpanded = useCallback(
      (itemId: string, expanded: boolean) => {
        if (!streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion()) {
          return;
        }
        setExpandedInlineToolCallIds((previous) => {
          const next = new Set(previous);
          if (expanded) {
            next.add(itemId);
          } else {
            next.delete(itemId);
          }
          return next;
        });
      },
      [streamRenderStrategy],
    );

    const setToolCallGroupExpanded = useCallback((groupId: string, expanded: boolean) => {
      setToolCallGroupExpansionOverrides((previous) => {
        if (previous.get(groupId) === expanded) {
          return previous;
        }
        const next = new Map(previous);
        next.set(groupId, expanded);
        return next;
      });
    }, []);

    const renderUserMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "user_message" }>) => {
        return (
          <UserMessage
            serverId={resolvedServerId}
            agentId={agentId}
            messageId={item.id}
            message={item.text}
            images={item.images}
            providerImages={item.providerImages}
            attachments={item.attachments}
            timestamp={item.timestampUnknown ? null : item.timestamp.getTime()}
            capabilities={context.capabilities}
            client={client}
            isFirstInGroup={layoutItem.isFirstInUserGroup}
            isLastInGroup={layoutItem.isLastInUserGroup}
          />
        );
      },
      [context.capabilities, agentId, client, resolvedServerId],
    );

    const renderAssistantMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "assistant_message" }>) => {
        if (item.text.trimStart().startsWith("[System Error]")) {
          return <AgentFailure message={item.text} />;
        }
        const messageProps = {
          message: item.text,
          timestamp: item.timestamp.getTime(),
          workspaceRoot,
          serverId: resolvedServerId,
          client,
          spacing: layoutItem.assistantSpacing,
          phase: layoutItem.phase,
          revealOwnerKey: `${agentId}:${item.id}`,
        } as const;
        const providerImages =
          context.provider === "codex" ? getStandaloneMarkdownImages(item.text) : null;

        return (
          <AssistantFileLinkResolverProvider
            workspaceId={context.workspaceId}
            client={client}
            serverId={resolvedServerId}
            workspaceRoot={workspaceRoot}
            onOpenWorkspaceFile={handleInlinePathPress}
            onOpenInFileManager={
              canOpenInFileManager ? handleInlinePathOpenInFileManager : undefined
            }
            toast={toast}
          >
            {providerImages ? (
              <ProviderImageMessage
                images={providerImages}
                client={client}
                workspaceRoot={workspaceRoot}
                serverId={resolvedServerId}
              />
            ) : (
              <AssistantMessage {...messageProps} />
            )}
          </AssistantFileLinkResolverProvider>
        );
      },
      [
        agentId,
        canOpenInFileManager,
        client,
        context.provider,
        context.workspaceId,
        handleInlinePathOpenInFileManager,
        handleInlinePathPress,
        resolvedServerId,
        toast,
        workspaceRoot,
      ],
    );

    const renderSingleThoughtItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "thought" }>,
        isLastInSequence: boolean,
        options: { defaultExpanded: boolean; maxDetailHeight?: number },
      ) => {
        return (
          <ThoughtSlot
            itemId={item.id}
            revealOwnerKey={`${agentId}:${item.id}`}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            text={item.text}
            status={item.status}
            startedAt={item.startedAt}
            timestamp={item.timestamp}
            timestampUnknown={item.timestampUnknown}
            executionActive={context.status === "running"}
            isLastInSequence={isLastInSequence}
            defaultExpanded={options.defaultExpanded}
            maxDetailHeight={options.maxDetailHeight}
          />
        );
      },
      [agentId, context.status, setInlineDetailsExpanded],
    );

    const renderSingleToolCallItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "tool_call" }>,
        isLastInSequence: boolean,
        maxDetailHeight?: number,
      ) => {
        const { payload } = item;

        if (payload.source === "agent") {
          const data = payload.data;

          if (
            data.name === "speak" &&
            data.detail.type === "unknown" &&
            typeof data.detail.input === "string" &&
            data.detail.input.trim()
          ) {
            return (
              <SpeakMessage message={data.detail.input} timestamp={item.timestamp.getTime()} />
            );
          }

          return (
            <ToolCallSlot
              itemId={item.id}
              onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
              toolName={data.name}
              error={data.error}
              status={data.status}
              executionActive={executingToolIds.has(item.id)}
              detail={data.detail}
              cwd={context.cwd}
              metadata={data.metadata}
              isLastInSequence={isLastInSequence}
              onOpenFilePath={handleToolCallOpenFile}
              maxDetailHeight={maxDetailHeight}
            />
          );
        }

        const data = payload.data;
        return (
          <ToolCallSlot
            itemId={item.id}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName={data.toolName}
            args={data.arguments}
            result={data.result}
            status={data.status}
            executionActive={executingToolIds.has(item.id)}
            isLastInSequence={isLastInSequence}
            onOpenFilePath={handleToolCallOpenFile}
            maxDetailHeight={maxDetailHeight}
          />
        );
      },
      [context.cwd, executingToolIds, setInlineDetailsExpanded, handleToolCallOpenFile],
    );

    const renderProcessGroupEntry = useCallback(
      (entry: ProcessRunItem, isLast: boolean) => {
        if (entry.kind === "thought") {
          return renderSingleThoughtItem(entry, isLast, {
            defaultExpanded: false,
            maxDetailHeight: GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT,
          });
        }
        return renderSingleToolCallItem(entry, isLast, GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT);
      },
      [renderSingleThoughtItem, renderSingleToolCallItem],
    );

    const renderProcessGroup = useCallback(
      (layoutItem: StreamLayoutItem, group: ToolCallDetailGroup) => {
        if (isSingleThoughtOverviewGroup(group)) {
          const single = group.run.calls[0];
          if (single?.kind === "thought") {
            return renderSingleThoughtItem(single, layoutItem.isLastInToolSequence, {
              defaultExpanded: autoExpandReasoning,
              maxDetailHeight: TOOL_CALL_GROUP_MAX_HEIGHT,
            });
          }
          if (single?.kind === "tool_call") {
            return renderSingleToolCallItem(
              single,
              layoutItem.isLastInToolSequence,
              TOOL_CALL_GROUP_MAX_HEIGHT,
            );
          }
        }
        const expanded = resolveOverviewGroupExpanded({
          groupId: group.run.id,
          isSealed: group.run.isSealed,
          isCompact: isMobile,
          overrides: toolCallGroupExpansionOverrides,
        });
        const executionActive =
          (context.status === "running" &&
            group.run.calls.some(
              (entry) => entry.kind === "thought" && entry.status === "loading",
            )) ||
          group.run.calls.some(
            (entry) => entry.kind === "tool_call" && executingToolIds.has(entry.id),
          );
        return (
          <OverviewToolCallGroupView
            group={group}
            executionActive={executionActive}
            expanded={expanded}
            isLastInSequence={layoutItem.isLastInToolSequence}
            onExpandedChange={setToolCallGroupExpanded}
            renderItem={renderProcessGroupEntry}
          />
        );
      },
      [
        autoExpandReasoning,
        context.status,
        executingToolIds,
        isMobile,
        renderProcessGroupEntry,
        renderSingleThoughtItem,
        renderSingleToolCallItem,
        setToolCallGroupExpanded,
        toolCallGroupExpansionOverrides,
      ],
    );

    const renderThoughtItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "thought" }>) => {
        const group = projectedToolCalls.groupsByHostId.get(item.id);
        if (group) {
          return renderProcessGroup(layoutItem, group);
        }
        return renderSingleThoughtItem(item, layoutItem.isLastInToolSequence, {
          defaultExpanded: autoExpandReasoning,
        });
      },
      [
        autoExpandReasoning,
        projectedToolCalls.groupsByHostId,
        renderProcessGroup,
        renderSingleThoughtItem,
      ],
    );

    const renderToolCallItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "tool_call" }>) => {
        const group = projectedToolCalls.groupsByHostId.get(item.id);
        if (group) {
          return renderProcessGroup(layoutItem, group);
        }
        return renderSingleToolCallItem(item, layoutItem.isLastInToolSequence);
      },
      [projectedToolCalls.groupsByHostId, renderProcessGroup, renderSingleToolCallItem],
    );

    const renderStreamItemContent = useCallback(
      (layoutItem: StreamLayoutItem) => {
        const item = layoutItem.item;
        switch (item.kind) {
          case "user_message":
            return renderUserMessageItem(layoutItem, item);

          case "assistant_message":
            return renderAssistantMessageItem(layoutItem, item);

          case "thought":
            return renderThoughtItem(layoutItem, item);

          case "tool_call":
            return renderToolCallItem(layoutItem, item);

          case "activity_log":
            if (item.activityType === "error") return <AgentFailure message={item.message} />;
            return (
              <ActivityLog
                type={item.activityType}
                message={item.message}
                timestamp={item.timestamp.getTime()}
                metadata={item.metadata}
              />
            );

          case "todo_list":
            return <TodoListCard items={item.items} activity={item.activity} />;

          case "compaction":
            return (
              <CompactionMarker
                status={item.status}
                trigger={item.trigger}
                preTokens={item.preTokens}
                verticalSpacing={conversationDividerSpacing}
              />
            );

          case "plugin":
            return (
              <PluginTimelineItemView agentId={agentId} item={item} serverId={resolvedServerId} />
            );

          default:
            return null;
        }
      },
      [
        agentId,
        conversationDividerSpacing,
        renderUserMessageItem,
        renderAssistantMessageItem,
        renderThoughtItem,
        renderToolCallItem,
        resolvedServerId,
      ],
    );

    const bottomTurnFooterHost = streamLayout.auxiliaryTurnFooter;

    const renderStreamItem = useCallback(
      (layoutItem: StreamLayoutItem) => {
        if (layoutItem.item.kind === "native_history_process") {
          const native = resolvedServerId
            ? useSessionStore.getState().sessions[resolvedServerId]?.agentNativeHistory.get(agentId)
            : undefined;
          if (!native || !resolvedServerId) return null;
          const host = layoutItem.completedFooter;
          return (
            <>
              <NativeHistoryProcess
                key={`${native.readId}:${layoutItem.item.turnId}`}
                item={layoutItem.item}
                gapAbove={layoutItem.gapAbove}
                gapBelow={layoutItem.gapBelow}
                dividerSpacing={conversationDividerSpacing}
                agentId={agentId}
                serverId={resolvedServerId}
                readId={native.readId}
                client={client}
                viewport={viewportRef}
                expanded={nativeProcesses.expandedTurnIds.has(layoutItem.item.turnId)}
                onToggle={toggleNativeHistoryProcess}
                registerAnchor={registerCompletedProcessAnchor}
              />
              {host ? (
                <CompletedTurnFooterRow
                  strategy={streamRenderStrategy}
                  items={host.items}
                  timing={host.timing}
                  startIndex={host.startIndex}
                  supportsTimelineCursor={supportsAgentForkContextCursor}
                  supportsNativeTurn={supportsAgentForkContextNativeTurn}
                  onForkAssistantTurn={readOnly ? undefined : handleForkAssistantTurn}
                />
              ) : null}
            </>
          );
        }
        const processTurnId = completedTurnProcess.turnIdByProcessItemId.get(layoutItem.item.id);
        const processExpanded = processTurnId ? retainedCompletedTurnIds.has(processTurnId) : false;
        const content =
          processTurnId && !processExpanded ? null : renderStreamItemContent(layoutItem);
        const itemContent = renderStreamItemWithTurnFooter({
          content,
          layoutItem,
          strategy: streamRenderStrategy,
          supportsTimelineCursor: supportsAgentForkContextCursor,
          supportsNativeTurn: supportsAgentForkContextNativeTurn,
          onForkAssistantTurn: readOnly ? undefined : handleForkAssistantTurn,
        });
        const nativeTurnId = layoutItem.item.nativeProcessDetail
          ? layoutItem.item.nativeTurnId
          : undefined;
        const disclosureTurnId = processTurnId ?? nativeTurnId;
        const renderedItem = disclosureTurnId ? (
          <ProcessDisclosure
            turnId={disclosureTurnId}
            estimatedHeight={estimateStreamItemHeight(layoutItem.item, messageParagraphSpacing)}
            expanded={
              processTurnId
                ? expandedCompletedTurnIds.has(processTurnId)
                : nativeProcesses.expandedTurnIds.has(disclosureTurnId)
            }
            transitioning={
              processTurnId
                ? transitioningCompletedTurnIds.has(processTurnId)
                : nativeProcesses.transitioningTurnIds.has(disclosureTurnId)
            }
          >
            {() => itemContent}
          </ProcessDisclosure>
        ) : (
          itemContent
        );
        const toggle = completedTurnProcess.toggleByItemId.get(layoutItem.item.id);
        if (!toggle) {
          return renderedItem;
        }
        return renderCompletedProcessRow({
          order: layoutItem.frameOrder,
          content: renderedItem,
          toggle: (
            <CompletedTurnProcessToggle
              model={toggle}
              expanded={expandedCompletedTurnIds.has(toggle.turnId)}
              onToggle={toggleCompletedTurnProcess}
              registerAnchor={registerCompletedProcessAnchor}
              anchorItemId={layoutItem.item.id}
              dividerSpacing={conversationDividerSpacing}
            />
          ),
        });
      },
      [
        completedTurnProcess,
        client,
        agentId,
        resolvedServerId,
        expandedCompletedTurnIds,
        retainedCompletedTurnIds,
        transitioningCompletedTurnIds,
        messageParagraphSpacing,
        conversationDividerSpacing,
        handleForkAssistantTurn,
        readOnly,
        nativeProcesses.expandedTurnIds,
        nativeProcesses.transitioningTurnIds,
        toggleNativeHistoryProcess,
        renderStreamItemContent,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
        supportsAgentForkContextNativeTurn,
        toggleCompletedTurnProcess,
        registerCompletedProcessAnchor,
      ],
    );

    const pendingPermissionItems = useMemo(
      () => Array.from(pendingPermissions.values()).filter((perm) => perm.agentId === agentId),
      [pendingPermissions, agentId],
    );

    const showRunningTurnFooter = baseRenderModel.turnTiming.isActive;
    const pendingPermissionsNode = useMemo(
      () =>
        renderPendingPermissionsNode({
          pendingPermissions: pendingPermissionItems,
          client,
        }),
      [client, pendingPermissionItems],
    );
    const turnFooterNode = useMemo(
      () =>
        showRunningTurnFooter || bottomTurnFooterHost ? (
          <TurnFooter
            isRunning={showRunningTurnFooter}
            inFlightTurnStartedAt={baseRenderModel.turnTiming.runningStartedAt}
            host={bottomTurnFooterHost}
            strategy={streamRenderStrategy}
            supportsTimelineCursor={supportsAgentForkContextCursor}
            supportsNativeTurn={supportsAgentForkContextNativeTurn}
            onForkAssistantTurn={readOnly ? undefined : handleForkAssistantTurn}
          />
        ) : null,
      [
        handleForkAssistantTurn,
        readOnly,
        showRunningTurnFooter,
        baseRenderModel.turnTiming.runningStartedAt,
        bottomTurnFooterHost,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
        supportsAgentForkContextNativeTurn,
      ],
    );
    const renderModel = useMemo<AgentStreamRenderModel>(() => {
      return {
        ...baseRenderModel,
        boundary: baseRenderModel.boundary,
        auxiliary: {
          pendingPermissions: pendingPermissionsNode,
          turnFooter: turnFooterNode,
        },
      };
    }, [baseRenderModel, pendingPermissionsNode, turnFooterNode]);

    const emptyStateStyle = useMemo(() => [stylesheet.emptyState, stylesheet.contentWrapper], []);
    const listEmptyComponent = useMemo(
      () =>
        renderListEmptyComponent({
          renderModel,
          emptyStateStyle,
          emptyText: t("agentStream.empty"),
        }),
      [renderModel, emptyStateStyle, t],
    );

    const { boundary, auxiliary } = renderModel;
    const listContentContainerStyle = useMemo(
      () => [
        stylesheet.listContentContainer,
        {
          paddingVertical: conversationVerticalPadding,
          paddingHorizontal: conversationHorizontalPadding,
        },
      ],
      [conversationHorizontalPadding, conversationVerticalPadding],
    );
    const forwardListContentContainerStyle = useMemo(
      () => [
        stylesheet.forwardListContentContainer,
        {
          paddingVertical: conversationVerticalPadding,
          paddingHorizontal: conversationHorizontalPadding,
        },
      ],
      [conversationHorizontalPadding, conversationVerticalPadding],
    );

    const layoutHistoryItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.history) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.history]);

    const layoutLiveHeadItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.liveHead) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.liveHead]);

    // useStableEvent 保持历史行渲染器引用跨流式刷新稳定；各行仅在自身条目、内容更新、
    // 折叠状态或全局共享展示输入变化时重新渲染，避免 48ms 流式刷新或点击单个过程组时整页重排。
    const renderHistoryRow = useStableEvent((item: StreamItem) =>
      renderHistoryStreamItem({
        item,
        layoutItemById: layoutHistoryItemById,
        renderStreamItem,
      }),
    );

    const renderHistoryVirtualizedRow = useCallback<
      StreamSegmentRenderers["renderHistoryVirtualizedRow"]
    >((item) => renderHistoryRow(item), [renderHistoryRow]);
    const renderHistoryMountedRow = useCallback<StreamSegmentRenderers["renderHistoryMountedRow"]>(
      (item) => renderHistoryRow(item),
      [renderHistoryRow],
    );
    // useStableEvent keeps the function reference stable across flushes.
    // layoutLiveHeadItemById and renderStreamItem are read from the ref at call time,
    // so the live-head render always uses the latest layout without causing renderers
    // to be a new object on every text-chunk flush.
    const renderLiveHeadRow: StreamSegmentRenderers["renderLiveHeadRow"] = useStableEvent(
      (item: StreamItem) =>
        renderLiveHeadStreamItem({
          item,
          layoutItemById: layoutLiveHeadItemById,
          renderStreamItem,
        }),
    );
    const renderLiveAuxiliary = useCallback<StreamSegmentRenderers["renderLiveAuxiliary"]>(() => {
      return renderLiveAuxiliaryNode({
        pendingPermissions: auxiliary.pendingPermissions,
        turnFooter: auxiliary.turnFooter,
      });
    }, [auxiliary.pendingPermissions, auxiliary.turnFooter]);

    const renderers = useMemo<StreamSegmentRenderers>(
      () => ({
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      }),
      [
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      ],
    );

    const streamScrollEnabled =
      !streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion() ||
      expandedInlineToolCallIds.size === 0;
    const processMembershipRef = useRef(completedTurnProcess.turnIdByProcessItemId);
    processMembershipRef.current = completedTurnProcess.turnIdByProcessItemId;
    const historyDisplayStateById = useMemo(() => {
      // 按位编码同一行上的多维展开态（过程折叠、已完成回合正文、回合保留态、用时入口、原生过程），
      // 避免“用时”已展开后布尔命中恒为 true，导致点击组内过程折叠块被行级 memo 吞掉。
      const masks = new Map<string, number>();
      const addBit = (id: string, bit: number) => {
        masks.set(id, (masks.get(id) ?? 0) | bit);
      };
      for (const turnId of expandedCompletedTurnIds) {
        addBit(turnId, 1);
      }
      for (const itemId of nativeProcesses.expandedItemIds) {
        addBit(itemId, 2);
      }
      for (const [groupId, group] of projectedToolCalls.groupsByHostId) {
        if (
          resolveOverviewGroupExpanded({
            groupId,
            isSealed: group.run.isSealed,
            isCompact: isMobile,
            overrides: toolCallGroupExpansionOverrides,
          })
        ) {
          addBit(groupId, 4);
        }
      }
      // 原生单元按条目身份缓存；只有一个过程项时下标不会改变，也需要刷新入口和正文。
      for (const [itemId, turnId] of processMembershipRef.current) {
        if (expandedCompletedTurnIds.has(turnId)) addBit(itemId, 8);
        if (retainedCompletedTurnIds.has(turnId)) addBit(itemId, 16);
      }
      for (const [itemId, toggle] of completedTurnProcess.toggleByItemId) {
        if (expandedCompletedTurnIds.has(toggle.turnId)) addBit(itemId, 32);
      }
      return masks;
    }, [
      completedTurnProcess.toggleByItemId,
      expandedCompletedTurnIds,
      isMobile,
      nativeProcesses.expandedItemIds,
      projectedToolCalls.groupsByHostId,
      retainedCompletedTurnIds,
      toolCallGroupExpansionOverrides,
    ]);
    const estimatedCollapsedProcessHeightById = useMemo(() => {
      const heights = new Map<string, number>();
      for (const [itemId, turnId] of completedTurnProcess.turnIdByProcessItemId) {
        if (!retainedCompletedTurnIds.has(turnId)) heights.set(itemId, 0);
      }
      for (const [itemId] of completedTurnProcess.toggleByItemId) {
        // 入口也可能承载最终正文，不能把整条正文的高度误估为单独一个按钮。
        if (heights.has(itemId)) {
          heights.set(
            itemId,
            COLLAPSED_PROCESS_TOGGLE_HEIGHT_ESTIMATE + conversationDividerSpacing * 3,
          );
        }
      }
      return heights;
    }, [completedTurnProcess, conversationDividerSpacing, retainedCompletedTurnIds]);
    const virtualizeExpandedProcess = useMemo(() => {
      if (!isWeb || !isMobile) return false;
      let count = 0;
      for (const item of baseRenderModel.history) {
        const turnId = completedTurnProcess.turnIdByProcessItemId.get(item.id);
        if ((turnId && retainedCompletedTurnIds.has(turnId)) || item.nativeProcessDetail) {
          count += 1;
          if (count > DEFAULT_WEB_PARTIAL_VIRTUALIZATION_THRESHOLD) return true;
        }
      }
      return false;
    }, [
      baseRenderModel.history,
      completedTurnProcess.turnIdByProcessItemId,
      isMobile,
      retainedCompletedTurnIds,
    ]);
    const historyGlobalContentRevision = useMemo(
      () => ({
        isMobile,
        autoExpandReasoning,
        status: context.status,
        cwd: context.cwd,
        readOnly,
        conversationDividerSpacing,
        messageParagraphSpacing,
        executingToolIds,
        completedTurnProcess,
        historyLayout: streamLayout.history,
        transitioningCompletedTurnIds,
        nativeTransitioningTurnIds: nativeProcesses.transitioningTurnIds,
        supportsAgentForkContextCursor,
        supportsAgentForkContextNativeTurn,
        toolCallDetailLevel,
      }),
      [
        autoExpandReasoning,
        completedTurnProcess,
        context.cwd,
        context.status,
        conversationDividerSpacing,
        executingToolIds,
        isMobile,
        messageParagraphSpacing,
        nativeProcesses.transitioningTurnIds,
        readOnly,
        streamLayout.history,
        supportsAgentForkContextCursor,
        supportsAgentForkContextNativeTurn,
        toolCallDetailLevel,
        transitioningCompletedTurnIds,
      ],
    );
    const historyRowRevision = useMemo(
      () => ({
        contentById: projectedToolCalls.historyGroupUpdatesByHostId,
        displayStateById: historyDisplayStateById,
        estimatedHeightById: estimatedCollapsedProcessHeightById,
        processAnchorIdByItemId: new Map(
          Array.from(completedTurnProcess.toggleByItemId, ([itemId, toggle]) => [
            itemId,
            `completed-process-${toggle.turnId}`,
          ]),
        ),
        virtualizeExpandedProcess,
        globalDisplayState: isMobile,
        globalContentRevision: historyGlobalContentRevision,
      }),
      [
        completedTurnProcess.toggleByItemId,
        estimatedCollapsedProcessHeightById,
        historyDisplayStateById,
        historyGlobalContentRevision,
        isMobile,
        projectedToolCalls.historyGroupUpdatesByHostId,
        virtualizeExpandedProcess,
      ],
    );

    const liveHeadRowRevision = useMemo(
      () => ({
        displayStateById: historyDisplayStateById,
        groupsByHostId: projectedToolCalls.groupsByHostId,
        executingToolIds,
        status: context.status,
        toolCallDetailLevel,
        autoExpandReasoning,
        conversationDividerSpacing,
        messageParagraphSpacing,
        isMobile,
      }),
      [
        autoExpandReasoning,
        context.status,
        conversationDividerSpacing,
        executingToolIds,
        historyDisplayStateById,
        isMobile,
        messageParagraphSpacing,
        projectedToolCalls.groupsByHostId,
        toolCallDetailLevel,
      ],
    );

    return (
      <ToolCallSheetProvider>
        <View style={stylesheet.container}>
          {isWeb && !isMobile ? (
            <ConversationHistoryIndex
              key={agentId}
              entries={historyIndexEntries}
              itemOwners={historyIndexItemOwners}
              viewportRef={viewportRef}
              onNavigate={navigateHistoryIndex}
            />
          ) : null}
          <MessageOuterSpacingProvider disableOuterSpacing>
            {streamRenderStrategy.render({
              agentId,
              segments: renderModel.segments,
              isRunning: context.status === "running",
              processExit,
              historyRowRevision,
              liveHeadRowRevision,
              boundary,
              renderers,
              listEmptyComponent,
              viewportRef,
              routeBottomAnchorRequest,
              isAuthoritativeHistoryReady,
              onNearBottomChange: setIsNearBottom,
              onNearHistoryStart: loadOlder,
              isLoadingOlderHistory: isLoadingOlder,
              hasOlderHistory: hasOlder,
              historyStartCursor: historyPagination ? null : agentHistoryPagination.startCursor,
              scrollEnabled: streamScrollEnabled,
              messageParagraphSpacing,
              conversationVerticalPadding,
              conversationHorizontalPadding,
              listStyle: stylesheet.list,
              baseListContentContainerStyle: listContentContainerStyle,
              forwardListContentContainerStyle,
            })}
          </MessageOuterSpacingProvider>
          {!isNearBottom && (
            <View style={stylesheet.scrollToBottomContainer} pointerEvents="box-none">
              <Animated.View entering={scrollIndicatorFadeIn} exiting={scrollIndicatorFadeOut}>
                <Pressable
                  style={stylesheet.scrollToBottomButton}
                  hitSlop={8}
                  onPress={scrollToBottom}
                  accessibilityRole="button"
                  accessibilityLabel={t("agentStream.scrollToBottom")}
                  testID="scroll-to-bottom-button"
                >
                  <ArrowDown
                    size={20}
                    strokeWidth={1.7}
                    color={stylesheet.scrollToBottomIcon.color}
                  />
                </Pressable>
              </Animated.View>
            </View>
          )}
        </View>
      </ToolCallSheetProvider>
    );
  },
);

function agentCapabilityFlagsEqual(
  left: AgentCapabilityFlags | undefined,
  right: AgentCapabilityFlags | undefined,
): boolean {
  return AGENT_CAPABILITY_FLAG_KEYS.every((key) => left?.[key] === right?.[key]);
}

function collectAgentProjectPlacementDiffs(
  left: AgentScreenAgent["projectPlacement"],
  right: AgentScreenAgent["projectPlacement"],
): string[] {
  const reasons: string[] = [];
  if (left?.checkout?.cwd !== right?.checkout?.cwd) {
    reasons.push("agent.projectPlacement.checkout.cwd");
  }
  if (left?.checkout?.isGit !== right?.checkout?.isGit) {
    reasons.push("agent.projectPlacement.checkout.isGit");
  }
  if (left?.projectName !== right?.projectName) {
    reasons.push("agent.projectPlacement.projectName");
  }
  if (left?.projectKey !== right?.projectKey) {
    reasons.push("agent.projectPlacement.projectKey");
  }
  return reasons;
}

function collectAgentSetupDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.provider !== right.provider) reasons.push("agent.provider");
  if (left.currentModeId !== right.currentModeId) reasons.push("agent.currentModeId");
  if (left.model !== right.model) reasons.push("agent.model");
  if (left.thinkingOptionId !== right.thinkingOptionId) {
    reasons.push("agent.thinkingOptionId");
  }
  if (left.orchestrationPresetId !== right.orchestrationPresetId) {
    reasons.push("agent.orchestrationPresetId");
  }
  if (left.runtimeInfo?.modeId !== right.runtimeInfo?.modeId) {
    reasons.push("agent.runtimeInfo.modeId");
  }
  if (left.runtimeInfo?.model !== right.runtimeInfo?.model) {
    reasons.push("agent.runtimeInfo.model");
  }
  if (left.runtimeInfo?.thinkingOptionId !== right.runtimeInfo?.thinkingOptionId) {
    reasons.push("agent.runtimeInfo.thinkingOptionId");
  }
  if (left.features !== right.features) reasons.push("agent.features");
  return reasons;
}

function collectAgentScreenAgentDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.serverId !== right.serverId) reasons.push("agent.serverId");
  if (left.id !== right.id) reasons.push("agent.id");
  if (left.workspaceId !== right.workspaceId) reasons.push("agent.workspaceId");
  if (left.status !== right.status) reasons.push("agent.status");
  if (left.cwd !== right.cwd) reasons.push("agent.cwd");
  if (!agentCapabilityFlagsEqual(left.capabilities, right.capabilities)) {
    reasons.push("agent.capabilities");
  }
  if (left.lastError !== right.lastError) reasons.push("agent.lastError");
  reasons.push(...collectAgentSetupDiffs(left, right));
  reasons.push(...collectAgentProjectPlacementDiffs(left.projectPlacement, right.projectPlacement));
  return reasons;
}

function bottomAnchorRouteRequestsEqual(
  left: BottomAnchorRouteRequest | null | undefined,
  right: BottomAnchorRouteRequest | null | undefined,
): boolean {
  return (
    left?.agentId === right?.agentId &&
    left?.reason === right?.reason &&
    left?.requestKey === right?.requestKey
  );
}

function historyPaginationPropsEqual(
  left: AgentStreamViewProps["historyPagination"],
  right: AgentStreamViewProps["historyPagination"],
): boolean {
  return (
    left?.hasOlder === right?.hasOlder &&
    left?.isLoadingOlder === right?.isLoadingOlder &&
    left?.onLoadOlder === right?.onLoadOlder
  );
}

function agentStreamViewPropsEqual(
  left: AgentStreamViewProps,
  right: AgentStreamViewProps,
): boolean {
  const reasons: string[] = [];
  if (left.agentId !== right.agentId) reasons.push("agentId");
  if (left.serverId !== right.serverId) reasons.push("serverId");
  reasons.push(...collectAgentScreenAgentDiffs(left.context, right.context));
  if (left.streamItems !== right.streamItems) reasons.push("streamItems");
  if (left.streamHead !== right.streamHead) reasons.push("streamHead");
  if (left.pendingPermissions !== right.pendingPermissions) reasons.push("pendingPermissions");
  if (
    !bottomAnchorRouteRequestsEqual(left.routeBottomAnchorRequest, right.routeBottomAnchorRequest)
  ) {
    reasons.push("routeBottomAnchorRequest");
  }
  if (left.isAuthoritativeHistoryReady !== right.isAuthoritativeHistoryReady) {
    reasons.push("isAuthoritativeHistoryReady");
  }
  if (left.toast !== right.toast) reasons.push("toast");
  if (left.onOpenWorkspaceFile !== right.onOpenWorkspaceFile) reasons.push("onOpenWorkspaceFile");
  if (left.readOnly !== right.readOnly) reasons.push("readOnly");
  if (!historyPaginationPropsEqual(left.historyPagination, right.historyPagination)) {
    reasons.push("historyPagination");
  }
  recordRenderProfileReasons(`AgentStreamView:${right.agentId}`, reasons);
  return reasons.length === 0;
}

export const AgentStreamView = memo(AgentStreamViewComponent, agentStreamViewPropsEqual);
AgentStreamView.displayName = "AgentStreamView";

interface ToolCallSlotProps extends Omit<
  ComponentProps<typeof ToolCall>,
  "onInlineDetailsExpandedChange"
> {
  itemId: string;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
}

interface ThoughtSlotProps {
  itemId: string;
  revealOwnerKey?: string;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
  text: string;
  status: Extract<StreamItem, { kind: "thought" }>["status"];
  startedAt?: Date;
  timestamp?: Date;
  timestampUnknown?: boolean;
  executionActive?: boolean;
  isLastInSequence: boolean;
  defaultExpanded: boolean;
  maxDetailHeight?: number;
}

// 推理文字与助手正文使用同一套稳定显示节奏；折叠态不驱动 30fps 逐帧揭示。
const ThoughtSlot = memo(function ThoughtSlot({
  itemId,
  revealOwnerKey,
  onInlineDetailsExpandedChangeByItemId,
  text,
  status,
  startedAt,
  timestamp,
  timestampUnknown,
  executionActive = true,
  isLastInSequence,
  defaultExpanded,
  maxDetailHeight,
}: ThoughtSlotProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const handleExpandedChange = useCallback(
    (id: string, expanded: boolean) => {
      setIsExpanded(expanded);
      onInlineDetailsExpandedChangeByItemId(id, expanded);
    },
    [onInlineDetailsExpandedChangeByItemId],
  );
  const revealedText = useRevealedText(
    text,
    status === "ready" || !isExpanded ? "complete" : "streaming",
    revealOwnerKey ? { ownerKey: revealOwnerKey } : undefined,
  );
  const durationMs = resolveThoughtDurationMs({ startedAt, timestamp, timestampUnknown });
  const secondaryLabel = useMemo(
    () => formatThoughtSecondaryLabel({ text: revealedText, durationMs }),
    [durationMs, revealedText],
  );
  const detail = useMemo(
    () =>
      ({
        type: "plain_text",
        icon: "brain",
        ...(secondaryLabel ? { label: secondaryLabel } : {}),
        ...(revealedText ? { text: revealedText } : {}),
      }) as const,
    [revealedText, secondaryLabel],
  );
  return (
    <ToolCallSlot
      itemId={itemId}
      onInlineDetailsExpandedChangeByItemId={handleExpandedChange}
      toolName="thinking"
      detail={detail}
      status={status === "ready" ? "completed" : "executing"}
      executionActive={executionActive}
      isLastInSequence={isLastInSequence}
      defaultExpanded={defaultExpanded}
      forceInline={defaultExpanded}
      maxDetailHeight={maxDetailHeight}
    />
  );
});

const ToolCallSlot = memo(function ToolCallSlot({
  itemId,
  onInlineDetailsExpandedChangeByItemId,
  ...rest
}: ToolCallSlotProps) {
  const handleExpandedChange = useCallback(
    (expanded: boolean) => onInlineDetailsExpandedChangeByItemId(itemId, expanded),
    [onInlineDetailsExpandedChangeByItemId, itemId],
  );
  return <ToolCall {...rest} onInlineDetailsExpandedChange={handleExpandedChange} />;
});

const ThemedActivityIndicator = withUnistyles(ActivityIndicator);
const ThemedCheckIcon = withUnistyles(Check);
const ThemedXIcon = withUnistyles(X);

const primaryColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});
const mutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const pressableStyle = ({
  pressed,
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) => [
  permissionStyles.optionButton,
  hovered ? permissionStyles.optionButtonHovered : null,
  pressed ? permissionStyles.optionButtonPressed : null,
];

interface PermissionActionButtonProps {
  action: AgentPermissionAction;
  isRespondingAction: boolean;
  isResponding: boolean;
  isPrimary: boolean;
  Icon: typeof ThemedCheckIcon;
  testID: string;
  onPress: (action: AgentPermissionAction) => void;
}

function PermissionActionButton({
  action,
  isRespondingAction,
  isResponding,
  isPrimary,
  Icon,
  testID,
  onPress,
}: PermissionActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  const optionTextStyle = isPrimary
    ? [permissionStyles.optionText, permissionStyles.optionTextPrimary]
    : permissionStyles.optionText;
  const colorMapping = isPrimary ? primaryColorMapping : mutedColorMapping;
  return (
    <Pressable testID={testID} style={pressableStyle} onPress={handlePress} disabled={isResponding}>
      {isRespondingAction ? (
        <ThemedActivityIndicator size="small" uniProps={colorMapping} />
      ) : (
        <View style={permissionStyles.optionContent}>
          <Icon size={14} uniProps={colorMapping} />
          <Text style={optionTextStyle}>{action.label}</Text>
        </View>
      )}
    </Pressable>
  );
}

function PermissionRequestCard({
  permission,
  client,
}: {
  permission: PendingPermission;
  client: DaemonClient | null;
}) {
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();

  const { request } = permission;
  const isPlanRequest = request.kind === "plan";
  const title = isPlanRequest
    ? t("agentStream.permission.plan")
    : (request.title ?? request.name ?? t("agentStream.permission.required"));
  const description = request.description ?? "";
  const resolvedToolCallDetail = useMemo(
    () =>
      request.detail ?? {
        type: "unknown" as const,
        input: request.input ?? null,
        output: null,
      },
    [request.detail, request.input],
  );
  const resolvedActions = useMemo((): AgentPermissionAction[] => {
    if (request.kind === "question") {
      return [];
    }
    if (Array.isArray(request.actions) && request.actions.length > 0) {
      return request.actions;
    }
    return [
      {
        id: "reject",
        label: t("agentStream.permission.deny"),
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: "accept",
        label: isPlanRequest
          ? t("agentStream.permission.implement")
          : t("agentStream.permission.accept"),
        behavior: "allow",
        variant: "primary",
      },
    ];
  }, [isPlanRequest, request, t]);

  const planMarkdown = useMemo(() => {
    if (!request) {
      return undefined;
    }
    const planFromMetadata =
      typeof request.metadata?.planText === "string" ? request.metadata.planText : undefined;
    if (planFromMetadata) {
      return planFromMetadata;
    }
    const candidate = request.input?.["plan"];
    if (typeof candidate === "string") {
      return candidate;
    }
    return undefined;
  }, [request]);

  const permissionMutation = useMutation({
    mutationFn: async (input: {
      agentId: string;
      requestId: string;
      response: AgentPermissionResponse;
    }) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      return client.respondToPermissionAndWait(
        input.agentId,
        input.requestId,
        input.response,
        15000,
      );
    },
  });
  const {
    reset: resetPermissionMutation,
    mutateAsync: respondToPermission,
    isPending: isResponding,
  } = permissionMutation;

  const [respondingActionId, setRespondingActionId] = useState<string | null>(null);

  useEffect(() => {
    resetPermissionMutation();
    setRespondingActionId(null);
  }, [permission.request.id, resetPermissionMutation]);
  const handleResponse = useCallback(
    (response: AgentPermissionResponse) => {
      respondToPermission({
        agentId: permission.agentId,
        requestId: permission.request.id,
        response,
      }).catch((error) => {
        console.error("[PermissionRequestCard] Failed to respond to permission:", error);
      });
    },
    [permission.agentId, permission.request.id, respondToPermission],
  );
  const handleActionPress = useCallback(
    (action: AgentPermissionAction) => {
      setRespondingActionId(action.id);
      if (action.behavior === "allow") {
        handleResponse({
          behavior: "allow",
          selectedActionId: action.id,
        });
        return;
      }
      handleResponse({
        behavior: "deny",
        selectedActionId: action.id,
        message: "Denied by user",
      });
    },
    [handleResponse],
  );

  const optionsContainerStyle = useMemo(
    () => [
      permissionStyles.optionsContainer,
      !isMobile && permissionStyles.optionsContainerDesktop,
    ],
    [isMobile],
  );

  if (request.kind === "question") {
    return (
      <QuestionFormCard
        permission={permission}
        onRespond={handleResponse}
        isResponding={isResponding}
      />
    );
  }

  const footer = (
    <>
      <Text testID="permission-request-question" style={permissionStyles.question}>
        {t("agentStream.permission.question")}
      </Text>

      <View style={optionsContainerStyle}>
        {resolvedActions.map((action) => {
          const isPrimary = action.variant === "primary";
          const isRespondingAction = respondingActionId === action.id;
          const Icon = action.behavior === "allow" ? ThemedCheckIcon : ThemedXIcon;
          let testID: string;
          if (action.behavior === "deny") testID = "permission-request-deny";
          else if (action.id === "accept" || action.id === "implement")
            testID = "permission-request-accept";
          else testID = `permission-request-action-${action.id}`;

          return (
            <PermissionActionButton
              key={action.id}
              action={action}
              isRespondingAction={isRespondingAction}
              isResponding={isResponding}
              isPrimary={isPrimary}
              Icon={Icon}
              testID={testID}
              onPress={handleActionPress}
            />
          );
        })}
      </View>
    </>
  );

  if (isPlanRequest && planMarkdown) {
    return (
      <PlanCard
        title={title}
        description={description}
        text={planMarkdown}
        footer={footer}
        testID="permission-plan-card"
        disableOuterSpacing
      />
    );
  }

  return (
    <View style={permissionStyles.container}>
      <Text style={permissionStyles.title}>{title}</Text>

      {description ? <Text style={permissionStyles.description}>{description}</Text> : null}

      {planMarkdown ? (
        <PlanCard
          title={t("agentStream.permission.proposedPlan")}
          text={planMarkdown}
          testID="permission-plan-card"
          disableOuterSpacing
        />
      ) : null}

      {!isPlanRequest ? (
        <ToolCallDetailsContent
          toolName={request.name}
          detail={resolvedToolCallDetail}
          maxHeight={200}
        />
      ) : null}

      {footer}
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    position: "relative",
    backgroundColor: theme.colors.surface0,
  },
  contentWrapper: {
    width: "100%",
    maxWidth: MAX_CHAT_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  listContentContainer: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[4],
    },
  },
  forwardListContentContainer: {
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[3],
  },
  list: {
    flex: 1,
  },
  streamItemWrapper: {
    width: "100%",
    maxWidth: MAX_CHAT_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[12],
  },
  permissionsContainer: {
    gap: theme.spacing[2],
  },
  listHeaderContent: {
    gap: theme.spacing[3],
  },
  syncingIndicator: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
  },
  syncingIndicatorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  completedTurnProcessToggleRow: {
    width: "100%",
    maxWidth: MAX_CHAT_CONTENT_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  completedTurnProcessToggle: {
    minHeight: 20,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  completedTurnProcessToggleIcon: {
    width: 12,
    height: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  completedTurnProcessToggleText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.5,
  },
  invertedWrapper: {
    transform: [{ scaleY: -1 }],
    width: "100%",
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  scrollToBottomContainer: {
    position: "absolute",
    bottom: 16,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  scrollToBottomButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: theme.colors.surface3,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollToBottomIcon: {
    color: theme.colors.foregroundMuted,
  },
}));

const permissionStyles = StyleSheet.create((theme) => ({
  container: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  title: {
    fontSize: theme.fontSize.base,
    lineHeight: 22,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.xs,
  },
  question: {
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
    color: theme.colors.foregroundMuted,
  },
  optionsContainer: {
    gap: theme.spacing[2],
  },
  optionsContainerDesktop: {
    flexDirection: "row",
    justifyContent: "flex-start",
    alignItems: "center",
    width: "100%",
  },
  optionButton: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    borderWidth: theme.borderWidth[1],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.borderAccent,
  },
  optionButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  optionButtonPressed: {
    opacity: 0.9,
  },
  optionContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  optionText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  optionTextPrimary: {
    color: theme.colors.foreground,
  },
}));

interface StreamItemWrapperProps {
  itemId: string;
  gapAbove: number;
  gapBelow: number;
  children: ReactNode;
}

function StreamItemWrapper({ itemId, gapAbove, gapBelow, children }: StreamItemWrapperProps) {
  const wrapperStyle = useMemo(
    () => [stylesheet.streamItemWrapper, { paddingTop: gapAbove, marginBottom: gapBelow }],
    [gapAbove, gapBelow],
  );
  return (
    <View nativeID={getStreamItemDomId(itemId)} style={wrapperStyle}>
      {children}
    </View>
  );
}
