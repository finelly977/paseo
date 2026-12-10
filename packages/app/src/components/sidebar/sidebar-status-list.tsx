import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableStateCallbackType,
} from "react-native";
import { NestableScrollContainer } from "react-native-draggable-flatlist";
import {
  navigateToWorkspace,
  useActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { type SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type { StatusGroup } from "@/hooks/sidebar-status-view-model";
import { isWeb as platformIsWeb, isNative as platformIsNative } from "@/constants/platform";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DisclosureChevron, DisclosureContent } from "@/components/ui/disclosure";
import type { Theme } from "@/styles/theme";
import { ChevronRight, CircleAlert, CircleCheck, CircleDot, CircleX } from "lucide-react-native";
import { useToast } from "@/contexts/toast-context";
import { useMutation } from "@tanstack/react-query";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { requireWorkspaceDirectory } from "@/utils/workspace-directory";
import { redirectIfArchivingActiveWorkspace } from "@/utils/sidebar-workspace-archive-redirect";
import { useWorkspaceArchive } from "@/workspace/use-workspace-archive";
import { toWorktreeArchiveRisk } from "@/git/worktree-archive-warning";
import * as Clipboard from "expo-clipboard";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import { useClearWorkspaceAttention } from "@/hooks/use-clear-workspace-attention";
import {
  SidebarWorkspaceRowFrame,
  SidebarWorkspaceRowContent,
  SidebarWorkspaceTrailingActionOverlay,
  SidebarWorkspaceTrailingActionSlot,
} from "@/components/sidebar/sidebar-workspace-row-content";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import {
  SidebarWorkspaceMenu,
  type CodexProviderInjectionMenuItem,
} from "@/components/sidebar/sidebar-workspace-menu";
import { SidebarGroupToggleRow } from "@/components/sidebar/sidebar-group-toggle-row";
import { useLimitedSidebarGroup } from "@/components/sidebar/use-limited-sidebar-group";
import { PinnedSectionHeader } from "@/components/sidebar/pinned-section-header";
import {
  useSidebarWorkspacePinController,
  type ToggleSidebarWorkspacePin,
} from "@/hooks/use-sidebar-workspace-pin";
import { useSidebarWorkspacePinStore } from "@/stores/sidebar-workspace-pin-store";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useSidebarListSpacing } from "@/components/sidebar/sidebar-list-spacing";
import { resolveSidebarHostLabel } from "@/hooks/use-sidebar-workspaces-list";
import { useSessionStore } from "@/stores/session-store";
import { useCodexProviderInjections } from "@/codex-provider-injections/use-codex-provider-injections";
import { SIDEBAR_TYPOGRAPHY_DATASET } from "@/styles/sidebar-typography";

// Themed icon wrappers
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const blueColorMapping = (theme: Theme) => ({
  color: theme.colors.palette.blue[500],
});
const amberColorMapping = (theme: Theme) => ({
  color: theme.colors.palette.amber[500],
});
const redColorMapping = (theme: Theme) => ({
  color: theme.colors.palette.red[500],
});
const greenColorMapping = (theme: Theme) => ({
  color: theme.colors.palette.green[500],
});

const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedCircleCheck = withUnistyles(CircleCheck);
const ThemedCircleDot = withUnistyles(CircleDot);
const ThemedCircleX = withUnistyles(CircleX);
interface StatusWorkspaceListProps {
  groups: StatusGroup[];
  pinnedWorkspaces: SidebarWorkspaceEntry[];
  projectNamesByKey: Map<string, string>;
  shortcutIndexByWorkspaceKey: Map<string, number>;
  showShortcutBadges: boolean;
  onWorkspacePress?: () => void;
  hostLabelByServerId: ReadonlyMap<string, string>;
  localDaemonServerId: string | null;
  showHostLabels: boolean;
  supportsPinningByServerId: ReadonlyMap<string, boolean>;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
  listHeaderComponent?: ReactNode;
}

export function SidebarStatusWorkspaceList({
  groups,
  pinnedWorkspaces,
  projectNamesByKey,
  shortcutIndexByWorkspaceKey,
  showShortcutBadges,
  onWorkspacePress,
  hostLabelByServerId,
  localDaemonServerId,
  showHostLabels,
  supportsPinningByServerId,
  onToggleWorkspacePin,
  listHeaderComponent,
}: StatusWorkspaceListProps) {
  const { horizontalPadding } = useSidebarListSpacing();
  const listContentStyle = useMemo(
    () => [styles.listContent, { paddingHorizontal: horizontalPadding }],
    [horizontalPadding],
  );
  const [isListScrolled, setIsListScrolled] = useState(false);
  const stickyHeaderStyle = useMemo(
    () => [
      styles.stickyHeader,
      { paddingHorizontal: horizontalPadding },
      isListScrolled && styles.stickyHeaderScrolled,
    ],
    [horizontalPadding, isListScrolled],
  );
  const handleListScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextScrolled = event.nativeEvent.contentOffset.y > 2;
    setIsListScrolled((current) => (current === nextScrolled ? current : nextScrolled));
  }, []);
  const collapsedStatusGroupKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedStatusGroupKeys,
  );
  const pinnedCollapsed = useSidebarCollapsedSectionsStore((state) => state.collapsedPinned);
  const togglePinnedCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.togglePinnedCollapsed,
  );
  const {
    visibleItems: visiblePinnedWorkspaces,
    expanded: pinnedWorkspacesExpanded,
    canToggle: canTogglePinnedWorkspaces,
    toggleExpanded: togglePinnedWorkspacesExpanded,
  } = useLimitedSidebarGroup(pinnedWorkspaces);
  const statusShortcutIndex = showShortcutBadges ? shortcutIndexByWorkspaceKey : new Map();
  const content = (
    <>
      {pinnedWorkspaces.length > 0 ? (
        <View style={styles.pinnedSection} testID="sidebar-pinned-section">
          <PinnedSectionHeader collapsed={pinnedCollapsed} onToggle={togglePinnedCollapsed} />
          <DisclosureContent expanded={!pinnedCollapsed}>
            {() => (
              <>
                {visiblePinnedWorkspaces.map((workspace) => (
                  <StatusWorkspaceRow
                    key={workspace.workspaceKey}
                    workspace={workspace}
                    subtitle={buildStatusRowSubtitle({
                      projectName: projectNamesByKey.get(workspace.projectKey) ?? "",
                      hostLabel: resolveSidebarHostLabel({
                        serverId: workspace.serverId,
                        localDaemonServerId,
                        showHostLabels,
                        hostLabelByServerId,
                      }),
                    })}
                    shortcutNumber={statusShortcutIndex.get(workspace.workspaceKey) ?? null}
                    showShortcutBadge={showShortcutBadges}
                    canPin={supportsPinningByServerId.get(workspace.serverId) === true}
                    onToggleWorkspacePin={onToggleWorkspacePin}
                    onWorkspacePress={onWorkspacePress}
                  />
                ))}
                {canTogglePinnedWorkspaces ? (
                  <SidebarGroupToggleRow
                    expanded={pinnedWorkspacesExpanded}
                    onPress={togglePinnedWorkspacesExpanded}
                    testID="sidebar-pinned-show-more"
                  />
                ) : null}
              </>
            )}
          </DisclosureContent>
        </View>
      ) : null}
      <StatusGroupList
        groups={groups}
        collapsedStatusGroupKeys={collapsedStatusGroupKeys}
        projectNamesByKey={projectNamesByKey}
        shortcutIndex={statusShortcutIndex}
        showShortcutBadges={showShortcutBadges}
        onWorkspacePress={onWorkspacePress}
        hostLabelByServerId={hostLabelByServerId}
        localDaemonServerId={localDaemonServerId}
        showHostLabels={showHostLabels}
        supportsPinningByServerId={supportsPinningByServerId}
        onToggleWorkspacePin={onToggleWorkspacePin}
      />
    </>
  );

  return (
    <View style={styles.container} dataSet={SIDEBAR_TYPOGRAPHY_DATASET}>
      {listHeaderComponent ? <View style={stickyHeaderStyle}>{listHeaderComponent}</View> : null}
      {platformIsNative ? (
        <NestableScrollContainer
          style={styles.list}
          contentContainerStyle={listContentStyle}
          showsVerticalScrollIndicator={false}
          onScroll={handleListScroll}
          scrollEventThrottle={16}
          testID="sidebar-status-list-scroll"
        >
          {content}
        </NestableScrollContainer>
      ) : (
        <ScrollView
          style={styles.list}
          contentContainerStyle={listContentStyle}
          showsVerticalScrollIndicator={false}
          onScroll={handleListScroll}
          scrollEventThrottle={16}
          testID="sidebar-status-list-scroll"
        >
          {content}
        </ScrollView>
      )}
    </View>
  );
}

function StatusGroupList({
  groups,
  collapsedStatusGroupKeys,
  projectNamesByKey,
  shortcutIndex,
  showShortcutBadges,
  onWorkspacePress,
  hostLabelByServerId,
  localDaemonServerId,
  showHostLabels,
  supportsPinningByServerId,
  onToggleWorkspacePin,
}: {
  groups: StatusGroup[];
  collapsedStatusGroupKeys: ReadonlySet<string>;
  projectNamesByKey: Map<string, string>;
  shortcutIndex: Map<string, number>;
  showShortcutBadges: boolean;
  onWorkspacePress?: () => void;
  hostLabelByServerId: ReadonlyMap<string, string>;
  localDaemonServerId: string | null;
  showHostLabels: boolean;
  supportsPinningByServerId: ReadonlyMap<string, boolean>;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
}) {
  return (
    <>
      {groups.map((group) => (
        <StatusGroupRows
          key={group.bucket}
          group={group}
          collapsed={collapsedStatusGroupKeys.has(group.bucket)}
          projectNamesByKey={projectNamesByKey}
          shortcutIndex={shortcutIndex}
          showShortcutBadges={showShortcutBadges}
          onWorkspacePress={onWorkspacePress}
          hostLabelByServerId={hostLabelByServerId}
          localDaemonServerId={localDaemonServerId}
          showHostLabels={showHostLabels}
          supportsPinningByServerId={supportsPinningByServerId}
          onToggleWorkspacePin={onToggleWorkspacePin}
        />
      ))}
    </>
  );
}

function StatusGroupRows({
  group,
  collapsed,
  projectNamesByKey,
  shortcutIndex,
  showShortcutBadges,
  onWorkspacePress,
  hostLabelByServerId,
  localDaemonServerId,
  showHostLabels,
  supportsPinningByServerId,
  onToggleWorkspacePin,
}: {
  group: StatusGroup;
  collapsed: boolean;
  projectNamesByKey: Map<string, string>;
  shortcutIndex: Map<string, number>;
  showShortcutBadges: boolean;
  onWorkspacePress?: () => void;
  hostLabelByServerId: ReadonlyMap<string, string>;
  localDaemonServerId: string | null;
  showHostLabels: boolean;
  supportsPinningByServerId: ReadonlyMap<string, boolean>;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
}) {
  const { projectSpacing } = useSidebarListSpacing();
  const statusGroupBlockStyle = useMemo(
    () => [styles.statusGroupBlock, { marginBottom: projectSpacing }],
    [projectSpacing],
  );
  const {
    visibleItems: visibleWorkspaces,
    expanded: workspacesExpanded,
    canToggle: canToggleWorkspaces,
    toggleExpanded: toggleWorkspacesExpanded,
  } = useLimitedSidebarGroup(group.rows);

  return (
    <View style={statusGroupBlockStyle}>
      <StatusGroupHeader group={group} collapsed={collapsed} />
      <DisclosureContent expanded={!collapsed}>
        {() => (
          <View
            style={styles.statusWorkspaceListContainer}
            testID={`sidebar-status-group-rows-${group.bucket}`}
          >
            {visibleWorkspaces.map((workspace) => (
              <StatusWorkspaceRow
                key={workspace.workspaceKey}
                workspace={workspace}
                subtitle={buildStatusRowSubtitle({
                  projectName: projectNamesByKey.get(workspace.projectKey) ?? "",
                  hostLabel: resolveSidebarHostLabel({
                    serverId: workspace.serverId,
                    localDaemonServerId,
                    showHostLabels,
                    hostLabelByServerId,
                  }),
                })}
                shortcutNumber={shortcutIndex.get(workspace.workspaceKey) ?? null}
                showShortcutBadge={showShortcutBadges}
                canPin={supportsPinningByServerId.get(workspace.serverId) === true}
                onToggleWorkspacePin={onToggleWorkspacePin}
                onWorkspacePress={onWorkspacePress}
              />
            ))}
            {canToggleWorkspaces ? (
              <SidebarGroupToggleRow
                expanded={workspacesExpanded}
                onPress={toggleWorkspacesExpanded}
                testID={`sidebar-status-show-more-${group.bucket}`}
              />
            ) : null}
          </View>
        )}
      </DisclosureContent>
    </View>
  );
}

// Status mode breaks the project grouping, so the row needs the project name to stay
// legible; the host is appended after a middle dot once labels are active.
export function buildStatusRowSubtitle({
  projectName,
  hostLabel,
}: {
  projectName: string;
  hostLabel: string | null;
}): string {
  if (!hostLabel) {
    return projectName;
  }
  return projectName ? `${projectName} · ${hostLabel}` : hostLabel;
}

function StatusGroupHeader({ group, collapsed }: { group: StatusGroup; collapsed: boolean }) {
  const [isHovered, setIsHovered] = useState(false);
  const isCompact = useIsCompactFormFactor();
  const { rowVerticalPadding, sessionSpacing } = useSidebarListSpacing();
  const effectiveVerticalPadding = isCompact ? Math.max(8, rowVerticalPadding) : rowVerticalPadding;
  const toggleStatusGroupCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.toggleStatusGroupCollapsed,
  );
  const handlePress = useCallback(() => {
    toggleStatusGroupCollapsed(group.bucket);
  }, [group.bucket, toggleStatusGroupCollapsed]);
  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);
  const rowStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      styles.statusGroupRow,
      {
        minHeight: isCompact ? 36 : 20 + effectiveVerticalPadding * 2,
        marginBottom: sessionSpacing,
        paddingVertical: effectiveVerticalPadding,
      },
      isHovered && styles.statusGroupRowHovered,
      pressed && styles.statusGroupRowPressed,
    ],
    [effectiveVerticalPadding, isCompact, isHovered, sessionSpacing],
  );
  const accessibilityState = useMemo(() => ({ expanded: !collapsed }), [collapsed]);

  return (
    <View onPointerEnter={handleHoverIn} onPointerLeave={handleHoverOut}>
      <Pressable
        accessibilityRole={platformIsWeb ? undefined : "button"}
        accessibilityLabel={`${group.label} status group`}
        accessibilityState={accessibilityState}
        style={rowStyle}
        onPress={handlePress}
        testID={`sidebar-status-group-${group.bucket}`}
      >
        <View style={styles.statusGroupRowLeft}>
          <View style={styles.statusGroupLeadingVisualSlot}>
            <StatusGroupLeadingVisual
              bucket={group.bucket}
              collapsed={collapsed}
              showChevron={isHovered}
            />
          </View>
          <View style={styles.statusGroupTitleGroup}>
            <Text style={styles.statusGroupTitle} numberOfLines={1}>
              {group.label}
            </Text>
          </View>
        </View>
      </Pressable>
    </View>
  );
}

function StatusGroupLeadingVisual({
  bucket,
  collapsed,
  showChevron,
}: {
  bucket: StatusGroup["bucket"];
  collapsed: boolean;
  showChevron: boolean;
}) {
  if (!showChevron) {
    return <StatusGroupIcon bucket={bucket} />;
  }
  return (
    <DisclosureChevron expanded={!collapsed}>
      <ThemedChevronRight size={14} uniProps={foregroundMutedColorMapping} />
    </DisclosureChevron>
  );
}

function StatusGroupIcon({ bucket }: { bucket: StatusGroup["bucket"] }) {
  switch (bucket) {
    case "needs_input":
      return <ThemedCircleAlert size={14} uniProps={amberColorMapping} />;
    case "failed":
      return <ThemedCircleX size={14} uniProps={redColorMapping} />;
    case "attention":
      return <ThemedCircleCheck size={14} uniProps={greenColorMapping} />;
    case "running":
      return <ThemedCircleDot size={14} uniProps={blueColorMapping} />;
    case "done":
      return <ThemedCircleCheck size={14} uniProps={foregroundMutedColorMapping} />;
  }
}

export const StatusWorkspaceRow = memo(function StatusWorkspaceRow({
  workspace,
  subtitle,
  shortcutNumber,
  showShortcutBadge,
  canPin,
  onToggleWorkspacePin,
  reserveIdleStatusIndicatorSpace = true,
  onWorkspacePress,
}: {
  workspace: SidebarWorkspaceEntry;
  subtitle: string;
  shortcutNumber: number | null;
  showShortcutBadge: boolean;
  canPin: boolean;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
  reserveIdleStatusIndicatorSpace?: boolean;
  onWorkspacePress?: () => void;
}) {
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const selected =
    activeWorkspaceSelection?.serverId === workspace.serverId &&
    activeWorkspaceSelection?.workspaceId === workspace.workspaceId;

  const handlePress = useCallback(() => {
    if (!workspace.serverId) return;
    onWorkspacePress?.();
    navigateToWorkspace({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
    });
  }, [onWorkspacePress, workspace.serverId, workspace.workspaceId]);

  return (
    <StatusWorkspaceRowWithMenu
      workspace={workspace}
      subtitle={subtitle}
      selected={selected}
      shortcutNumber={shortcutNumber}
      showShortcutBadge={showShortcutBadge}
      canPin={canPin}
      onToggleWorkspacePin={onToggleWorkspacePin}
      reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
      onPress={handlePress}
    />
  );
});

function StatusWorkspaceRowWithMenu({
  workspace,
  subtitle,
  selected,
  shortcutNumber,
  showShortcutBadge,
  canPin,
  onToggleWorkspacePin,
  reserveIdleStatusIndicatorSpace = true,
  onPress,
}: {
  workspace: SidebarWorkspaceEntry;
  subtitle: string;
  selected: boolean;
  shortcutNumber: number | null;
  showShortcutBadge: boolean;
  canPin: boolean;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
  reserveIdleStatusIndicatorSpace?: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [isHidingWorkspace, setIsHidingWorkspace] = useState(false);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [applyingCodexProviderInjectionId, setApplyingCodexProviderInjectionId] = useState<
    string | null
  >(null);
  const workspaceAgent = useSessionStore((state) => {
    const session = state.sessions[workspace.serverId];
    if (!session) return null;
    const agents = Array.from(session.agents.values()).filter(
      (agent) =>
        agent.workspaceId === workspace.workspaceId &&
        agent.parentAgentId === null &&
        !agent.archivedAt,
    );
    return agents.length === 1 ? agents[0] : null;
  });
  const supportsCodexProviderInjection = useSessionStore(
    (state) =>
      state.sessions[workspace.serverId]?.serverInfo?.features?.codexProviderInjection === true,
  );
  const { injections: codexProviderInjections } = useCodexProviderInjections(workspace.serverId);
  const isArchiving = workspace.archivingAt !== null || isHidingWorkspace;

  const redirectAfterArchive = useCallback(() => {
    redirectIfArchivingActiveWorkspace({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
      activeWorkspaceSelection: selected
        ? { serverId: workspace.serverId, workspaceId: workspace.workspaceId }
        : null,
    });
  }, [selected, workspace]);

  const archiveController = useWorkspaceArchive({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
    workspaceKind: workspace.workspaceKind,
    name: workspace.name,
    ...toWorktreeArchiveRisk(workspace),
    onArchiveStarted: redirectAfterArchive,
    onSetHiding: setIsHidingWorkspace,
  });

  const handleArchive = useCallback(() => {
    if (isArchiving) return;
    archiveController.archive();
  }, [archiveController, isArchiving]);

  const handleCopyPath = useCallback(() => {
    let copyTargetDirectory: string;
    try {
      copyTargetDirectory = requireWorkspaceDirectory({
        workspaceId: workspace.workspaceId,
        workspaceDirectory: workspace.workspaceDirectory,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Workspace path not available");
      return;
    }
    void Clipboard.setStringAsync(copyTargetDirectory);
    toast.copied("Path copied");
  }, [toast, workspace.workspaceDirectory, workspace.workspaceId]);

  const handleCopyBranchName = useCallback(() => {
    void Clipboard.setStringAsync(workspace.name);
    toast.copied("Branch name copied");
  }, [toast, workspace.name]);

  const renameMutation = useMutation({
    mutationFn: async (title: string) => {
      const client = getHostRuntimeStore().getClient(workspace.serverId);
      if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
      await client.setWorkspaceTitle(workspace.workspaceId, title.length === 0 ? null : title);
    },
  });

  const handleOpenRename = useCallback(() => setIsRenameOpen(true), []);
  const handleCloseRename = useCallback(() => setIsRenameOpen(false), []);
  const handleSubmitRename = useCallback(
    async (value: string) => {
      await renameMutation.mutateAsync(value.trim());
    },
    [renameMutation],
  );
  const isPinned = workspace.pinnedAt != null;
  const isProjectPinned = useSidebarWorkspacePinStore(
    (state) => state.projectPinnedAtByWorkspaceKey[workspace.workspaceKey] != null,
  );
  const toggleProjectWorkspacePin = useSidebarWorkspacePinController("project");
  const handleTogglePin = useCallback(() => {
    onToggleWorkspacePin(workspace);
  }, [onToggleWorkspacePin, workspace]);
  const onTogglePin = canPin ? handleTogglePin : undefined;
  const handleToggleProjectPin = useCallback(() => {
    toggleProjectWorkspacePin(workspace);
  }, [toggleProjectWorkspacePin, workspace]);
  const onToggleProjectPin = canPin ? handleToggleProjectPin : undefined;

  const archiveShortcutKeys = useShortcutKeys("archive-workspace");
  const { hasClearableAttention, clearAttention } = useClearWorkspaceAttention({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
  });
  const handleMarkAsRead = useCallback(() => {
    void clearAttention().catch((error) => {
      toast.error(error instanceof Error ? error.message : "Failed to mark workspace as read");
    });
  }, [clearAttention, toast]);
  const handleApplyCodexProviderInjection = useCallback(
    async (injectionId: string, model?: string) => {
      if (applyingCodexProviderInjectionId) return;
      const client = getHostRuntimeStore().getClient(workspace.serverId);
      if (!workspaceAgent || !client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return;
      }
      setApplyingCodexProviderInjectionId(injectionId);
      try {
        const result = await client.applyCodexProviderInjection(
          workspaceAgent.id,
          injectionId,
          model,
        );
        toast.show(
          t(
            result.action === "started"
              ? "sidebar.workspace.codexProviderInjections.started"
              : "sidebar.workspace.codexProviderInjections.reloaded",
          ),
          { variant: "success" },
        );
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t("sidebar.workspace.codexProviderInjections.failed"),
        );
      } finally {
        setApplyingCodexProviderInjectionId(null);
      }
    },
    [applyingCodexProviderInjectionId, t, toast, workspace.serverId, workspaceAgent],
  );

  useKeyboardActionHandler({
    handlerId: `workspace-archive-${workspace.workspaceKey}`,
    actions: ["workspace.archive"],
    enabled: selected && !isArchiving,
    priority: 0,
    handle: () => {
      handleArchive();
      return true;
    },
  });

  useKeyboardActionHandler({
    handlerId: `workspace-pin-${workspace.workspaceKey}`,
    actions: ["workspace.pin"],
    enabled: selected && canPin,
    priority: 0,
    handle: () => {
      onTogglePin?.();
      return true;
    },
  });

  return (
    <>
      <StatusWorkspaceRowInner
        workspace={workspace}
        subtitle={subtitle}
        selected={selected}
        shortcutNumber={shortcutNumber}
        showShortcutBadge={showShortcutBadge}
        onPress={onPress}
        isArchiving={isArchiving}
        archiveLabel={t("sidebar.workspace.actions.archive")}
        archiveStatus={isArchiving ? "pending" : "idle"}
        archivePendingLabel={t("sidebar.workspace.actions.archiving")}
        onArchive={handleArchive}
        onCopyBranchName={workspace.projectKind === "git" ? handleCopyBranchName : undefined}
        onCopyPath={handleCopyPath}
        onRename={handleOpenRename}
        onMarkAsRead={hasClearableAttention ? handleMarkAsRead : undefined}
        archiveShortcutKeys={selected ? archiveShortcutKeys : null}
        isPinned={isPinned}
        onTogglePin={onTogglePin}
        isProjectPinned={isProjectPinned}
        onToggleProjectPin={onToggleProjectPin}
        codexProviderInjections={
          workspaceAgent?.provider === "codex" && supportsCodexProviderInjection
            ? (codexProviderInjections ?? [])
            : undefined
        }
        applyingCodexProviderInjectionId={applyingCodexProviderInjectionId}
        onApplyCodexProviderInjection={
          workspaceAgent?.provider === "codex" ? handleApplyCodexProviderInjection : undefined
        }
        reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
      />
      <AdaptiveRenameModal
        visible={isRenameOpen}
        title="Rename workspace"
        initialValue={workspace.title ?? workspace.name}
        placeholder={workspace.name}
        submitLabel="Rename"
        onClose={handleCloseRename}
        onSubmit={handleSubmitRename}
        testID={`sidebar-workspace-rename-modal-${workspace.workspaceKey}`}
      />
    </>
  );
}

function StatusWorkspaceRowInner({
  workspace,
  subtitle,
  selected,
  shortcutNumber,
  showShortcutBadge,
  onPress,
  isArchiving,
  archiveLabel,
  archiveStatus = "idle",
  archivePendingLabel,
  onArchive,
  onCopyBranchName,
  onCopyPath,
  onRename,
  onMarkAsRead,
  archiveShortcutKeys,
  isPinned,
  onTogglePin,
  isProjectPinned,
  onToggleProjectPin,
  codexProviderInjections,
  applyingCodexProviderInjectionId,
  onApplyCodexProviderInjection,
  reserveIdleStatusIndicatorSpace = true,
}: {
  workspace: SidebarWorkspaceEntry;
  subtitle: string;
  selected: boolean;
  shortcutNumber: number | null;
  showShortcutBadge: boolean;
  onPress: () => void;
  isArchiving: boolean;
  archiveLabel?: string;
  archiveStatus?: "idle" | "pending" | "success";
  archivePendingLabel?: string;
  onArchive?: () => void;
  onCopyBranchName?: () => void;
  onCopyPath?: () => void;
  onRename?: () => void;
  onMarkAsRead?: () => void;
  archiveShortcutKeys?: ShortcutKey[][] | null;
  isPinned?: boolean;
  onTogglePin?: () => void;
  isProjectPinned?: boolean;
  onToggleProjectPin?: () => void;
  codexProviderInjections?: readonly CodexProviderInjectionMenuItem[];
  applyingCodexProviderInjectionId?: string | null;
  onApplyCodexProviderInjection?: (injectionId: string, model?: string) => void;
  reserveIdleStatusIndicatorSpace?: boolean;
}) {
  const isTouchPlatform = platformIsNative;
  const isCompact = useIsCompactFormFactor();
  const { rowVerticalPadding, sessionSpacing } = useSidebarListSpacing();
  const effectiveVerticalPadding = isCompact ? Math.max(8, rowVerticalPadding) : rowVerticalPadding;

  const isDesktop = !isTouchPlatform;
  const showScriptsIcon = isDesktop && workspace.hasRunningScripts;
  const hasRunningService = workspace.scripts.some(
    (s) => s.lifecycle === "running" && (s.type ?? "service") === "service",
  );
  let scriptIconKind: "service" | "command" | null = null;
  if (showScriptsIcon) {
    scriptIconKind = hasRunningService ? "service" : "command";
  }

  const accessibilityState = useMemo(() => ({ selected }), [selected]);

  return (
    <SidebarWorkspaceRowFrame workspace={workspace}>
      {({ isHovered, hoverHandlers, revalidateHover }) => {
        const showShortcut = showShortcutBadge && shortcutNumber !== null;
        const showKebab = Boolean(onArchive && (isHovered || isTouchPlatform));
        const showKebabInSlot = showKebab && !showShortcut;
        const shouldRenderActionSlot = Boolean(onArchive);
        const workspaceRowStyle = getStatusWorkspaceRowStyle({
          selected,
          isHovered,
        });
        const resolvedWorkspaceRowStyle = [
          ...workspaceRowStyle,
          {
            minHeight: isCompact ? 36 : 20 + effectiveVerticalPadding * 2,
            marginBottom: sessionSpacing,
            paddingVertical: effectiveVerticalPadding,
          },
        ];
        return (
          <View style={styles.workspaceRowContainer} {...hoverHandlers}>
            <Pressable
              disabled={isArchiving}
              accessibilityRole="button"
              accessibilityState={accessibilityState}
              style={resolvedWorkspaceRowStyle}
              onPress={onPress}
              testID={`sidebar-workspace-row-${workspace.workspaceKey}`}
            >
              <SidebarWorkspaceRowContent
                workspace={workspace}
                selected={selected}
                subtitle={subtitle}
                scriptIconKind={scriptIconKind}
                isLoading={isArchiving}
                shortcutNumber={shortcutNumber}
                showShortcutBadge={showShortcutBadge}
                reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
              >
                {shouldRenderActionSlot ? (
                  <StatusWorkspaceActionSlot
                    workspace={workspace}
                    sessionId={workspace.providerSessionId}
                    showKebab={showKebabInSlot}
                    onMenuOpenChange={revalidateHover}
                    isPinned={isPinned}
                    onTogglePin={onTogglePin}
                    isProjectPinned={isProjectPinned}
                    onToggleProjectPin={onToggleProjectPin}
                    codexProviderInjections={codexProviderInjections}
                    applyingCodexProviderInjectionId={applyingCodexProviderInjectionId}
                    onApplyCodexProviderInjection={onApplyCodexProviderInjection}
                    onCopyPath={onCopyPath}
                    onCopyBranchName={onCopyBranchName}
                    onRename={onRename}
                    onMarkAsRead={onMarkAsRead}
                    onArchive={onArchive}
                    archiveLabel={archiveLabel}
                    archiveStatus={archiveStatus}
                    archivePendingLabel={archivePendingLabel}
                    archiveShortcutKeys={archiveShortcutKeys}
                  />
                ) : null}
              </SidebarWorkspaceRowContent>
            </Pressable>
          </View>
        );
      }}
    </SidebarWorkspaceRowFrame>
  );
}

function StatusWorkspaceActionSlot({
  workspace,
  sessionId,
  showKebab,
  onMenuOpenChange,
  isPinned,
  onTogglePin,
  isProjectPinned,
  onToggleProjectPin,
  onCopyPath,
  onCopyBranchName,
  onRename,
  onMarkAsRead,
  onArchive,
  archiveLabel,
  archiveStatus,
  archivePendingLabel,
  archiveShortcutKeys,
  codexProviderInjections,
  applyingCodexProviderInjectionId,
  onApplyCodexProviderInjection,
}: {
  workspace: SidebarWorkspaceEntry;
  sessionId: string | null;
  showKebab: boolean;
  onMenuOpenChange: () => void;
  isPinned?: boolean;
  onTogglePin?: () => void;
  isProjectPinned?: boolean;
  onToggleProjectPin?: () => void;
  onCopyPath?: () => void;
  onCopyBranchName?: () => void;
  onRename?: () => void;
  onMarkAsRead?: () => void;
  onArchive?: () => void;
  archiveLabel?: string;
  archiveStatus?: "idle" | "pending" | "success";
  archivePendingLabel?: string;
  archiveShortcutKeys?: ShortcutKey[][] | null;
  codexProviderInjections?: readonly CodexProviderInjectionMenuItem[];
  applyingCodexProviderInjectionId?: string | null;
  onApplyCodexProviderInjection?: (injectionId: string, model?: string) => void;
}) {
  return (
    <SidebarWorkspaceTrailingActionSlot>
      <SidebarWorkspaceTrailingActionOverlay visible={showKebab}>
        {showKebab && onArchive ? (
          <SidebarWorkspaceMenu
            workspaceKey={workspace.workspaceKey}
            sessionId={sessionId}
            onOpenChange={onMenuOpenChange}
            onCopyPath={onCopyPath}
            onCopyBranchName={onCopyBranchName}
            onRename={onRename}
            onMarkAsRead={onMarkAsRead}
            onArchive={onArchive}
            archiveLabel={archiveLabel}
            archiveStatus={archiveStatus}
            archivePendingLabel={archivePendingLabel}
            archiveShortcutKeys={archiveShortcutKeys}
            isPinned={isPinned}
            onTogglePin={onTogglePin}
            isProjectPinned={isProjectPinned}
            onToggleProjectPin={onToggleProjectPin}
            codexProviderInjections={codexProviderInjections}
            applyingCodexProviderInjectionId={applyingCodexProviderInjectionId}
            onApplyCodexProviderInjection={onApplyCodexProviderInjection}
          />
        ) : null}
      </SidebarWorkspaceTrailingActionOverlay>
    </SidebarWorkspaceTrailingActionSlot>
  );
}

function getStatusWorkspaceRowStyle({
  selected,
  isHovered,
}: {
  selected: boolean;
  isHovered: boolean;
}) {
  return [
    styles.workspaceRow,
    isHovered && styles.workspaceRowHovered,
    selected && styles.sidebarRowSelected,
  ];
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
  },
  stickyHeader: {
    flexShrink: 0,
    backgroundColor: theme.colors.surfaceSidebar,
    borderBottomWidth: 1,
    borderBottomColor: "transparent",
  },
  stickyHeaderScrolled: {
    borderBottomColor: theme.colors.border,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: theme.spacing[2],
    // Keep status mode's Pinned/Workspaces boundary identical to project mode.
    paddingTop: 2,
    paddingBottom: theme.spacing[4],
  },
  pinnedSection: {
    marginBottom: theme.spacing[1],
  },
  statusGroupBlock: {
    marginBottom: theme.spacing[1],
  },
  statusWorkspaceListContainer: {},
  statusGroupRow: {
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    marginBottom: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    userSelect: "none",
  },
  statusGroupRowHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  statusGroupRowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  statusGroupRowLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
  },
  statusGroupLeadingVisualSlot: {
    position: "relative",
    width: theme.iconSize.md,
    height: theme.iconSize.md,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  statusGroupTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flex: 1,
    minWidth: 0,
  },
  statusGroupTitle: {
    color: theme.colors.foregroundSidebar,
    fontSize: theme.fontSize.sidebar,
    fontWeight: "400",
    minWidth: 0,
    flexShrink: 1,
  },
  workspaceRowContainer: {
    position: "relative",
  },
  workspaceRow: {
    minHeight: 36,
    marginBottom: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    paddingLeft: theme.spacing[2],
    paddingRight: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "flex-start",
    gap: theme.spacing[1],
    userSelect: "none",
  },
  workspaceRowHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  workspaceRowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  sidebarRowSelected: {
    backgroundColor: theme.colors.surface2,
  },
}));
