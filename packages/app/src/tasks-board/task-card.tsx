import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Filter,
  GitBranch,
  GitPullRequest,
  Layers,
  Pencil,
  Power,
  ShieldCheck,
  X,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type {
  AgentPermissionAction,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ModelProviderGlyph } from "@/components/model-provider-glyph";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import {
  describePermissionRequest,
  formatTaskClockTime,
  formatTaskDuration,
  formatTaskRelativeTime,
} from "./format";
import type { TaskBoardItem, TaskBoardSubtaskSummary } from "./model";
import { TaskContextRing, TaskProjectBadge, TaskStatusIndicator } from "./task-status-indicator";

const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedArrowUpRight = withUnistyles(ArrowUpRight);
const ThemedPower = withUnistyles(Power);
const ThemedCheck = withUnistyles(Check);
const ThemedArchive = withUnistyles(Archive);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedLayers = withUnistyles(Layers);
const ThemedCornerDownRight = withUnistyles(CornerDownRight);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedX = withUnistyles(X);
const ThemedCopy = withUnistyles(Copy);
const ThemedPencil = withUnistyles(Pencil);
const ThemedFilter = withUnistyles(Filter);

const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const extraMutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });
const foregroundIconMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const successIconMapping = (theme: Theme) => ({ color: theme.colors.statusSuccess });
const dangerIconMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });
const warningIconMapping = (theme: Theme) => ({ color: theme.colors.statusWarning });

export interface TaskCardProps {
  item: TaskBoardItem;
  nowMs: number;
  selected: boolean;
  highlighted: boolean;
  compact: boolean;
  showHostLabel: boolean;
  pendingActions: ReadonlySet<string>;
  onSelect: (item: TaskBoardItem) => void;
  onOpen: (item: TaskBoardItem) => void;
  onOpenParent: (item: TaskBoardItem) => void;
  onLocateTask: (key: string) => void;
  onStop: (item: TaskBoardItem, includeSubtasks?: boolean) => void;
  onMarkRead: (item: TaskBoardItem) => void;
  onArchive: (item: TaskBoardItem) => void;
  onRequestRename: (item: TaskBoardItem) => void;
  onRespondPermission: (
    item: TaskBoardItem,
    requestId: string,
    response: AgentPermissionResponse,
  ) => void;
  onFilterByProject: (projectKey: string) => void;
  onFilterByProvider: (provider: string) => void;
}

function stopEvent(event: GestureResponderEvent): void {
  event.stopPropagation?.();
}

function SubtaskInlineRow({
  subtask,
  onLocateTask,
}: {
  subtask: TaskBoardSubtaskSummary;
  onLocateTask: (key: string) => void;
}) {
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      onLocateTask(subtask.key);
    },
    [onLocateTask, subtask.key],
  );
  const rowStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.subtaskRow,
      (hovered || pressed) && styles.subtaskRowHovered,
    ],
    [],
  );

  return (
    <Pressable
      onPress={handlePress}
      style={rowStyle}
      testID={`task-subtask-row-${subtask.agentId}`}
    >
      <TaskStatusIndicator lane={subtask.lane} isFailed={subtask.isFailed} size={12} />
      <ModelProviderGlyph provider={subtask.provider} size={11} />
      <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.subtaskTitle}>
        {subtask.title}
      </Text>
      {subtask.modelLabel ? (
        <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.subtaskMeta}>
          {subtask.modelLabel}
        </Text>
      ) : null}
    </Pressable>
  );
}

function PermissionActionButton({
  label,
  behavior,
  actionId,
  disabled,
  onTrigger,
}: {
  label: string;
  behavior: "allow" | "deny";
  actionId?: string;
  disabled: boolean;
  onTrigger: (behavior: "allow" | "deny", actionId?: string) => void;
}) {
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      onTrigger(behavior, actionId);
    },
    [actionId, behavior, onTrigger],
  );
  const buttonStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.permButton,
      behavior === "allow" ? styles.permAllowButton : styles.permDenyButton,
      (hovered || pressed) && styles.permButtonHover,
      disabled && styles.buttonDisabled,
    ],
    [behavior, disabled],
  );

  return (
    <Pressable
      disabled={disabled}
      onPress={handlePress}
      style={buttonStyle}
      testID={`task-perm-${behavior}`}
    >
      {behavior === "allow" ? (
        <ThemedCheck size={11} uniProps={successIconMapping} />
      ) : (
        <ThemedX size={11} uniProps={dangerIconMapping} />
      )}
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        style={behavior === "allow" ? styles.permAllowText : styles.permDenyText}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function formatSubtaskSummaryLabel(item: TaskBoardItem, isZh: boolean): string {
  const parts: string[] = [];
  if (item.subtaskCounts.waiting > 0) {
    parts.push(
      isZh ? `${item.subtaskCounts.waiting} 待输入` : `${item.subtaskCounts.waiting} waiting`,
    );
  }
  if (item.subtaskCounts.running > 0) {
    parts.push(
      isZh ? `${item.subtaskCounts.running} 运行中` : `${item.subtaskCounts.running} running`,
    );
  }
  if (item.subtaskCounts.review > 0) {
    parts.push(
      isZh ? `${item.subtaskCounts.review} 待查看` : `${item.subtaskCounts.review} review`,
    );
  }
  if (parts.length === 0) {
    return isZh ? `${item.subtaskCounts.total} 个子任务` : `${item.subtaskCounts.total} subtasks`;
  }
  if (item.subtaskCounts.done > 0) {
    parts.push(isZh ? `${item.subtaskCounts.done} 完成` : `${item.subtaskCounts.done} done`);
  }
  return parts.join(" · ");
}

function resolvePermissionButtons(
  actions: readonly AgentPermissionAction[] | undefined,
  allowLabel: string,
  denyLabel: string,
): Array<{ id?: string; label: string; behavior: "allow" | "deny" }> {
  if (actions && actions.length > 0) {
    const allow = actions.find((action) => action.behavior === "allow");
    const deny = actions.find((action) => action.behavior === "deny");
    const list: Array<{ id?: string; label: string; behavior: "allow" | "deny" }> = [];
    if (allow) list.push({ id: allow.id, label: allow.label, behavior: "allow" });
    if (deny) list.push({ id: deny.id, label: deny.label, behavior: "deny" });
    if (list.length > 0) return list;
  }
  return [
    { label: allowLabel, behavior: "allow" },
    { label: denyLabel, behavior: "deny" },
  ];
}

function TaskCardBreadcrumb({
  item,
  compact,
  showHostLabel,
  onLocateParent,
}: {
  item: TaskBoardItem;
  compact: boolean;
  showHostLabel: boolean;
  onLocateParent: (event: GestureResponderEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <View style={styles.breadcrumbRow}>
        <View style={styles.breadcrumbLeft}>
          {!compact ? (
            <TaskProjectBadge
              serverId={item.serverId}
              cwd={item.projectIconCwd}
              projectKey={item.projectKey}
              initial={item.projectInitial}
              size={15}
            />
          ) : null}
          <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.projectText}>
            {item.projectName}
          </Text>
          {item.workspaceName ? (
            <>
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.breadcrumbSep}>
                ›
              </Text>
              <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.workspaceText}>
                {item.workspaceName}
              </Text>
            </>
          ) : null}
        </View>
        {showHostLabel ? (
          <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.hostTag}>
            {item.serverLabel}
          </Text>
        ) : null}
      </View>

      {item.isSubtask && item.parentTitle ? (
        <Pressable
          onPress={onLocateParent}
          style={styles.parentLinkRow}
          testID={`task-parent-link-${item.agentId}`}
        >
          <ThemedCornerDownRight size={11} uniProps={extraMutedIconMapping} />
          <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.parentLinkText}>
            {item.parentTitle}
          </Text>
          {item.parentArchived ? (
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.parentArchivedTag}>
              {t("tasksBoard.lanes.archived")}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </>
  );
}

function TaskCardMetaRow({
  item,
  compact,
  copiedField,
  onCopyModel,
  onCopyBranch,
}: {
  item: TaskBoardItem;
  compact: boolean;
  copiedField: string | null;
  onCopyModel: (event: GestureResponderEvent) => void;
  onCopyBranch: (event: GestureResponderEvent) => void;
}) {
  const { t } = useTranslation();
  const hasDiff = Boolean(
    !compact && item.diffStat && (item.diffStat.additions > 0 || item.diffStat.deletions > 0),
  );

  return (
    <View style={styles.metaRow}>
      <Pressable onPress={onCopyModel} style={styles.metaChip}>
        <ModelProviderGlyph provider={item.provider} size={11} />
        <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.metaText}>
          {copiedField === "model"
            ? t("tasksBoard.copied")
            : (item.modelLabel ?? item.providerLabel)}
        </Text>
        {item.thinkingOptionId && copiedField !== "model" ? (
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.metaSubText}>
            · {item.thinkingOptionId}
          </Text>
        ) : null}
      </Pressable>

      {item.branch ? (
        <Pressable onPress={onCopyBranch} style={styles.metaChip}>
          <ThemedGitBranch size={11} uniProps={extraMutedIconMapping} />
          <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.branchText}>
            {copiedField === "branch" ? t("tasksBoard.copied") : item.branch}
          </Text>
          {item.ahead > 0 ? (
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.aheadText}>
              ↑{item.ahead}
            </Text>
          ) : null}
          {item.behind > 0 ? (
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.behindText}>
              ↓{item.behind}
            </Text>
          ) : null}
          {item.hasUncommittedChanges ? <View style={styles.dirtyDot} /> : null}
        </Pressable>
      ) : null}

      {hasDiff && item.diffStat ? (
        <View style={styles.metaChipStatic}>
          {item.diffStat.additions > 0 ? (
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.diffAddText}>
              +{item.diffStat.additions}
            </Text>
          ) : null}
          {item.diffStat.deletions > 0 ? (
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.diffDelText}>
              -{item.diffStat.deletions}
            </Text>
          ) : null}
        </View>
      ) : null}

      {!compact && item.prNumber ? (
        <View style={styles.metaChipStatic}>
          <ThemedGitPullRequest size={11} uniProps={extraMutedIconMapping} />
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.metaText}>
            #{item.prNumber}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function TaskCardPermissionBox({
  item,
  isZh,
  isPermPending,
  onOpenPress,
  onPermissionTrigger,
}: {
  item: TaskBoardItem;
  isZh: boolean;
  isPermPending: boolean;
  onOpenPress: (event: GestureResponderEvent) => void;
  onPermissionTrigger: (behavior: "allow" | "deny", actionId?: string) => void;
}) {
  const { t } = useTranslation();
  const permissionInfo = useMemo(
    () => (item.primaryPermission ? describePermissionRequest(item.primaryPermission, isZh) : null),
    [isZh, item.primaryPermission],
  );
  const permissionButtons = useMemo(
    () =>
      resolvePermissionButtons(
        item.primaryPermission?.actions,
        t("tasksBoard.actions.allow"),
        t("tasksBoard.actions.deny"),
      ),
    [item.primaryPermission?.actions, t],
  );

  if (item.lane !== "waiting" || !permissionInfo) return null;

  return (
    <View style={styles.permissionBox} testID={`task-permission-box-${item.agentId}`}>
      <View style={styles.permissionHeader}>
        <ThemedShieldCheck size={12} uniProps={warningIconMapping} />
        <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.permissionTitle}>
          {permissionInfo.title}
        </Text>
        {item.pendingPermissions.length > 1 ? (
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.permissionCount}>
            +{item.pendingPermissions.length - 1}
          </Text>
        ) : null}
      </View>
      {permissionInfo.summary ? (
        <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={2} style={styles.permissionSummary}>
          {permissionInfo.summary}
        </Text>
      ) : null}
      <View style={styles.permissionActions}>
        {item.isQuestionPermission ? (
          <Pressable
            onPress={onOpenPress}
            style={styles.permOpenButton}
            testID={`task-perm-open-${item.agentId}`}
          >
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.permOpenText}>
              {t("tasksBoard.actions.openToAnswer")}
            </Text>
            <ThemedArrowUpRight size={11} uniProps={foregroundIconMapping} />
          </Pressable>
        ) : (
          permissionButtons.map((btn) => (
            <PermissionActionButton
              key={`${btn.behavior}-${btn.id ?? btn.label}`}
              label={btn.label}
              behavior={btn.behavior}
              actionId={btn.id}
              disabled={isPermPending}
              onTrigger={onPermissionTrigger}
            />
          ))
        )}
      </View>
    </View>
  );
}

function TaskCardSubtasks({
  item,
  isZh,
  onLocateTask,
}: {
  item: TaskBoardItem;
  isZh: boolean;
  onLocateTask: (key: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const handleToggle = useCallback((event: GestureResponderEvent) => {
    stopEvent(event);
    setExpanded((prev) => !prev);
  }, []);

  if (item.subtasks.length === 0) return null;

  return (
    <View style={styles.subtaskSection}>
      <Pressable
        onPress={handleToggle}
        style={styles.subtaskToggle}
        testID={`task-subtasks-toggle-${item.agentId}`}
      >
        <ThemedLayers size={11} uniProps={mutedIconMapping} />
        <Text dataSet={COMPACT_LABEL_DATASET} style={styles.subtaskToggleText}>
          {formatSubtaskSummaryLabel(item, isZh)}
        </Text>
        {expanded ? (
          <ThemedChevronDown size={12} uniProps={extraMutedIconMapping} />
        ) : (
          <ThemedChevronRight size={12} uniProps={extraMutedIconMapping} />
        )}
      </Pressable>
      {expanded ? (
        <View style={styles.subtaskList}>
          {item.subtasks.map((sub) => (
            <SubtaskInlineRow key={sub.key} subtask={sub} onLocateTask={onLocateTask} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function TaskCardFooter({
  item,
  footerTimeLabel,
  showQuickActions,
  confirmingStop,
  openLabel,
  isStopping,
  isMarkingRead,
  isArchiving,
  onStopClick,
  onMarkReadClick,
  onArchiveClick,
  onOpenPress,
}: {
  item: TaskBoardItem;
  footerTimeLabel: string;
  showQuickActions: boolean;
  confirmingStop: boolean;
  openLabel: string;
  isStopping: boolean;
  isMarkingRead: boolean;
  isArchiving: boolean;
  onStopClick: (event: GestureResponderEvent) => void;
  onMarkReadClick: (event: GestureResponderEvent) => void;
  onArchiveClick: (event: GestureResponderEvent) => void;
  onOpenPress: (event: GestureResponderEvent) => void;
}) {
  const { t } = useTranslation();
  const showStop = item.lane === "running";
  const showMarkRead = item.lane === "review" && !item.isArchived;
  const showArchive = !item.isArchived && (item.lane === "review" || item.lane === "done");

  return (
    <View style={styles.footerRow}>
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        numberOfLines={1}
        style={[
          styles.footerTime,
          item.lane === "running" && styles.footerTimeRunning,
          item.lane === "waiting" && styles.footerTimeWaiting,
        ]}
      >
        {footerTimeLabel}
      </Text>

      <View style={[styles.footerActions, !showQuickActions && styles.footerActionsHidden]}>
        {showStop ? (
          <Pressable
            disabled={isStopping}
            onPress={onStopClick}
            style={[
              styles.actionBtn,
              confirmingStop && styles.actionBtnDanger,
              isStopping && styles.buttonDisabled,
            ]}
            testID={`task-stop-${item.agentId}`}
          >
            <ThemedPower
              size={11}
              uniProps={confirmingStop ? dangerIconMapping : mutedIconMapping}
            />
            {confirmingStop ? (
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.actionBtnDangerText}>
                {t("tasksBoard.actions.confirmStop")}
              </Text>
            ) : null}
          </Pressable>
        ) : null}

        {showMarkRead ? (
          <Pressable
            disabled={isMarkingRead}
            onPress={onMarkReadClick}
            style={[
              styles.actionBtn,
              styles.actionBtnSuccess,
              isMarkingRead && styles.buttonDisabled,
            ]}
            testID={`task-mark-read-${item.agentId}`}
          >
            <ThemedCheck size={11} uniProps={successIconMapping} />
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.actionBtnSuccessText}>
              {t("tasksBoard.actions.markRead")}
            </Text>
          </Pressable>
        ) : null}

        {showArchive ? (
          <Pressable
            disabled={isArchiving}
            onPress={onArchiveClick}
            style={[styles.actionBtn, isArchiving && styles.buttonDisabled]}
            testID={`task-archive-${item.agentId}`}
          >
            <ThemedArchive size={11} uniProps={mutedIconMapping} />
          </Pressable>
        ) : null}

        {!item.isArchived ? (
          <Pressable
            onPress={onOpenPress}
            style={[styles.actionBtn, styles.actionBtnOpen]}
            testID={`task-open-${item.agentId}`}
          >
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.actionBtnOpenText}>
              {openLabel}
            </Text>
            <ThemedArrowUpRight size={11} uniProps={foregroundIconMapping} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function TaskCardContextMenuContent({
  item,
  openLabel,
  onOpen,
  onOpenParent,
  onLocateTask,
  onRequestRename,
  onFilterByProject,
  onFilterByProvider,
  onStop,
  onMarkRead,
  onArchive,
}: {
  item: TaskBoardItem;
  openLabel: string;
  onOpen: (item: TaskBoardItem) => void;
  onOpenParent: (item: TaskBoardItem) => void;
  onLocateTask: (key: string) => void;
  onRequestRename: (item: TaskBoardItem) => void;
  onFilterByProject: (projectKey: string) => void;
  onFilterByProvider: (provider: string) => void;
  onStop: (item: TaskBoardItem, includeSubtasks?: boolean) => void;
  onMarkRead: (item: TaskBoardItem) => void;
  onArchive: (item: TaskBoardItem) => void;
}) {
  const { t } = useTranslation();
  const handleMenuOpen = useCallback(() => onOpen(item), [item, onOpen]);
  const handleMenuOpenParent = useCallback(() => onOpenParent(item), [item, onOpenParent]);
  const handleMenuLocateParent = useCallback(() => {
    if (item.parentKey) onLocateTask(item.parentKey);
  }, [item.parentKey, onLocateTask]);
  const handleMenuRename = useCallback(() => onRequestRename(item), [item, onRequestRename]);
  const handleMenuCopyTitle = useCallback(() => {
    void copyToClipboard(item.title);
  }, [item.title]);
  const handleMenuCopyId = useCallback(() => {
    void copyToClipboard(item.agentId);
  }, [item.agentId]);
  const handleMenuCopyCwd = useCallback(() => {
    void copyToClipboard(item.cwd);
  }, [item.cwd]);
  const handleMenuFilterProject = useCallback(
    () => onFilterByProject(item.projectKey),
    [item.projectKey, onFilterByProject],
  );
  const handleMenuFilterProvider = useCallback(
    () => onFilterByProvider(item.provider),
    [item.provider, onFilterByProvider],
  );
  const handleMenuStop = useCallback(() => onStop(item, false), [item, onStop]);
  const handleMenuStopAll = useCallback(() => onStop(item, true), [item, onStop]);
  const handleMenuMarkRead = useCallback(() => onMarkRead(item), [item, onMarkRead]);
  const handleMenuArchive = useCallback(() => onArchive(item), [item, onArchive]);

  const icons = useMemo(
    () => ({
      open: <ThemedArrowUpRight size={14} uniProps={mutedIconMapping} />,
      parent: <ThemedCornerDownRight size={14} uniProps={mutedIconMapping} />,
      rename: <ThemedPencil size={14} uniProps={mutedIconMapping} />,
      copy: <ThemedCopy size={14} uniProps={mutedIconMapping} />,
      filter: <ThemedFilter size={14} uniProps={mutedIconMapping} />,
      stop: <ThemedPower size={14} uniProps={dangerIconMapping} />,
      read: <ThemedCheck size={14} uniProps={successIconMapping} />,
      archive: <ThemedArchive size={14} uniProps={dangerIconMapping} />,
    }),
    [],
  );

  const canStop = item.lane === "running" || item.lane === "waiting";
  const canMarkRead = item.lane === "review" && !item.isArchived;
  const canArchive = !item.isArchived && (item.lane === "review" || item.lane === "done");

  return (
    <ContextMenuContent width={210}>
      {!item.isArchived ? (
        <ContextMenuItem leading={icons.open} onSelect={handleMenuOpen}>
          {openLabel}
        </ContextMenuItem>
      ) : null}
      {item.isSubtask && item.parentKey ? (
        <>
          <ContextMenuItem leading={icons.parent} onSelect={handleMenuLocateParent}>
            {t("tasksBoard.actions.locateParent")}
          </ContextMenuItem>
          {!item.parentArchived ? (
            <ContextMenuItem leading={icons.open} onSelect={handleMenuOpenParent}>
              {t("tasksBoard.actions.openParent")}
            </ContextMenuItem>
          ) : null}
        </>
      ) : null}
      {!item.isArchived ? (
        <ContextMenuItem leading={icons.rename} onSelect={handleMenuRename}>
          {t("tasksBoard.actions.rename")}
        </ContextMenuItem>
      ) : null}

      <ContextMenuSeparator />

      <ContextMenuItem leading={icons.copy} onSelect={handleMenuCopyTitle}>
        {t("tasksBoard.actions.copyTitle")}
      </ContextMenuItem>
      <ContextMenuItem leading={icons.copy} onSelect={handleMenuCopyId}>
        {t("tasksBoard.actions.copyId")}
      </ContextMenuItem>
      <ContextMenuItem leading={icons.copy} onSelect={handleMenuCopyCwd}>
        {t("tasksBoard.actions.copyPath")}
      </ContextMenuItem>

      <ContextMenuSeparator />

      <ContextMenuItem leading={icons.filter} onSelect={handleMenuFilterProject}>
        {t("tasksBoard.actions.filterByProject")}
      </ContextMenuItem>
      <ContextMenuItem leading={icons.filter} onSelect={handleMenuFilterProvider}>
        {t("tasksBoard.actions.filterByProvider")}
      </ContextMenuItem>

      {canStop || canMarkRead || canArchive ? <ContextMenuSeparator /> : null}

      {canStop ? (
        <ContextMenuItem destructive leading={icons.stop} onSelect={handleMenuStop}>
          {t("tasksBoard.actions.stop")}
        </ContextMenuItem>
      ) : null}
      {canStop && item.subtaskCounts.running > 0 ? (
        <ContextMenuItem destructive leading={icons.stop} onSelect={handleMenuStopAll}>
          {t("tasksBoard.actions.stopWithSubtasks")}
        </ContextMenuItem>
      ) : null}
      {canMarkRead ? (
        <ContextMenuItem leading={icons.read} onSelect={handleMenuMarkRead}>
          {t("tasksBoard.actions.markRead")}
        </ContextMenuItem>
      ) : null}
      {canArchive ? (
        <ContextMenuItem destructive leading={icons.archive} onSelect={handleMenuArchive}>
          {t("tasksBoard.actions.archive")}
        </ContextMenuItem>
      ) : null}
    </ContextMenuContent>
  );
}

function formatCardFooterTime(item: TaskBoardItem, nowMs: number, isZh: boolean): string {
  if (item.lane === "running") {
    const startMs =
      item.effectiveRunningStartMs ?? item.activeTurnStartedAtMs ?? item.lastActivityMs;
    return `${formatTaskClockTime(startMs)} · ${formatTaskDuration(nowMs - startMs)}`;
  }
  if (item.lane === "waiting") {
    const waitMs = item.attentionTimestampMs ?? item.lastActivityMs;
    const elapsed = formatTaskDuration(nowMs - waitMs);
    return isZh ? `等待 ${elapsed}` : `Waiting ${elapsed}`;
  }
  return formatTaskRelativeTime(item.lastActivityMs, nowMs, isZh);
}

export const TaskCard = memo(function TaskCard(props: TaskCardProps) {
  const {
    item,
    nowMs,
    selected,
    highlighted,
    compact,
    showHostLabel,
    pendingActions,
    onSelect,
    onOpen,
    onOpenParent,
    onLocateTask,
    onStop,
    onMarkRead,
    onArchive,
    onRequestRename,
    onRespondPermission,
    onFilterByProject,
    onFilterByProvider,
  } = props;
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.toLowerCase().startsWith("zh");
  const [hovered, setHovered] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const lastClickMsRef = useRef(0);
  const stopConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (stopConfirmTimerRef.current) clearTimeout(stopConfirmTimerRef.current);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const flashCopied = useCallback((field: string, text: string) => {
    void copyToClipboard(text);
    setCopiedField(field);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedField(null), 1200);
  }, []);

  const handleCardPress = useCallback(() => {
    const now = Date.now();
    if (isWeb && now - lastClickMsRef.current < 320 && !item.isArchived) {
      lastClickMsRef.current = 0;
      onOpen(item);
      return;
    }
    lastClickMsRef.current = now;
    onSelect(item);
  }, [item, onOpen, onSelect]);

  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);
  const handleOpenPress = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      onOpen(item);
    },
    [item, onOpen],
  );
  const handleLocateParent = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      if (item.parentKey) onLocateTask(item.parentKey);
    },
    [item.parentKey, onLocateTask],
  );
  const handleStopClick = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      if (!confirmingStop) {
        setConfirmingStop(true);
        if (stopConfirmTimerRef.current) clearTimeout(stopConfirmTimerRef.current);
        stopConfirmTimerRef.current = setTimeout(() => setConfirmingStop(false), 3200);
        return;
      }
      setConfirmingStop(false);
      onStop(item, item.subtaskCounts.running > 0);
    },
    [confirmingStop, item, onStop],
  );
  const handleMarkReadClick = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      onMarkRead(item);
    },
    [item, onMarkRead],
  );
  const handleArchiveClick = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      onArchive(item);
    },
    [item, onArchive],
  );
  const handleCopyModel = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      if (item.modelId) flashCopied("model", item.modelId);
    },
    [flashCopied, item.modelId],
  );
  const handleCopyBranch = useCallback(
    (event: GestureResponderEvent) => {
      stopEvent(event);
      if (item.branch) flashCopied("branch", item.branch);
    },
    [flashCopied, item.branch],
  );
  const handlePermissionTrigger = useCallback(
    (behavior: "allow" | "deny", actionId?: string) => {
      if (!item.primaryPermission) return;
      const response: AgentPermissionResponse =
        behavior === "allow"
          ? { behavior: "allow", ...(actionId ? { selectedActionId: actionId } : {}) }
          : {
              behavior: "deny",
              ...(actionId ? { selectedActionId: actionId } : {}),
              message: "Denied from Tasks board",
            };
      onRespondPermission(item, item.primaryPermission.id, response);
    },
    [item, onRespondPermission],
  );

  const isPermPending = Boolean(
    item.primaryPermission && pendingActions.has(`perm:${item.key}:${item.primaryPermission.id}`),
  );
  const showContextRing = item.contextPct !== null && (!compact || item.contextPct >= 80);
  const showQuickActions =
    compact || selected || hovered || confirmingStop || item.lane === "waiting";
  const openLabel = item.isQuestionPermission
    ? t("tasksBoard.actions.openToAnswer")
    : t("tasksBoard.actions.open");
  const footerTimeLabel = formatCardFooterTime(item, nowMs, isZh);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        onPress={handleCardPress}
        onHoverIn={handleHoverIn}
        onHoverOut={handleHoverOut}
        style={[
          styles.card,
          item.isFailed && styles.cardFailed,
          hovered && styles.cardHovered,
          selected && styles.cardSelected,
          highlighted && styles.cardHighlighted,
        ]}
        testID={`task-card-${item.agentId}`}
      >
        <TaskCardBreadcrumb
          item={item}
          compact={compact}
          showHostLabel={showHostLabel}
          onLocateParent={handleLocateParent}
        />

        <View style={styles.titleRow}>
          <View style={styles.titleStatusWrap}>
            <TaskStatusIndicator lane={item.lane} isFailed={item.isFailed} size={14} />
          </View>
          <Text numberOfLines={2} style={styles.titleText}>
            {item.title}
          </Text>
          {showContextRing ? (
            <View style={styles.contextRingSlot}>
              <TaskContextRing
                pct={item.contextPct}
                size={14}
                showLabel={item.contextPct !== null && item.contextPct >= 70}
              />
            </View>
          ) : null}
        </View>

        <TaskCardMetaRow
          item={item}
          compact={compact}
          copiedField={copiedField}
          onCopyModel={handleCopyModel}
          onCopyBranch={handleCopyBranch}
        />

        <TaskCardPermissionBox
          item={item}
          isZh={isZh}
          isPermPending={isPermPending}
          onOpenPress={handleOpenPress}
          onPermissionTrigger={handlePermissionTrigger}
        />

        {item.isFailed && item.lastError ? (
          <View style={styles.errorBox}>
            <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={2} style={styles.errorText}>
              {item.lastError}
            </Text>
          </View>
        ) : null}

        <TaskCardSubtasks item={item} isZh={isZh} onLocateTask={onLocateTask} />

        <TaskCardFooter
          item={item}
          footerTimeLabel={footerTimeLabel}
          showQuickActions={showQuickActions}
          confirmingStop={confirmingStop}
          openLabel={openLabel}
          isStopping={pendingActions.has(`stop:${item.key}`)}
          isMarkingRead={pendingActions.has(`read:${item.key}`)}
          isArchiving={pendingActions.has(`archive:${item.key}`)}
          onStopClick={handleStopClick}
          onMarkReadClick={handleMarkReadClick}
          onArchiveClick={handleArchiveClick}
          onOpenPress={handleOpenPress}
        />
      </ContextMenuTrigger>

      <TaskCardContextMenuContent
        item={item}
        openLabel={openLabel}
        onOpen={onOpen}
        onOpenParent={onOpenParent}
        onLocateTask={onLocateTask}
        onRequestRename={onRequestRename}
        onFilterByProject={onFilterByProject}
        onFilterByProvider={onFilterByProvider}
        onStop={onStop}
        onMarkRead={onMarkRead}
        onArchive={onArchive}
      />
    </ContextMenu>
  );
});

const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: 11,
    gap: 8,
  },
  cardFailed: {
    borderColor: "rgba(239, 68, 68, 0.38)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(127, 29, 29, 0.16)" : "rgba(254, 226, 226, 0.42)",
  },
  cardHovered: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  cardSelected: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  cardHighlighted: {
    borderColor: theme.colors.statusWarning,
  },
  breadcrumbRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  breadcrumbLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  projectText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "500",
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  breadcrumbSep: {
    fontSize: 11,
    lineHeight: 15,
    color: theme.colors.foregroundExtraMuted,
  },
  workspaceText: {
    fontSize: 11,
    lineHeight: 15,
    color: theme.colors.foregroundExtraMuted,
    flexShrink: 2,
  },
  hostTag: {
    fontSize: 10,
    lineHeight: 14,
    color: theme.colors.foregroundExtraMuted,
    backgroundColor: theme.colors.surface2,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    maxWidth: 96,
    flexShrink: 0,
  },
  parentLinkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: -3,
  },
  parentLinkText: {
    fontSize: 11,
    lineHeight: 14,
    color: theme.colors.foregroundExtraMuted,
    flex: 1,
  },
  parentArchivedTag: {
    fontSize: 10,
    lineHeight: 13,
    color: theme.colors.foregroundExtraMuted,
    backgroundColor: theme.colors.surface3,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
  },
  titleStatusWrap: {
    marginTop: 2,
  },
  titleText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  contextRingSlot: {
    marginTop: 2,
    flexShrink: 0,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: theme.colors.surface2,
  },
  metaChipStatic: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: theme.colors.surface2,
  },
  metaText: {
    fontSize: 11,
    lineHeight: 14,
    color: theme.colors.foregroundMuted,
    maxWidth: 132,
  },
  metaSubText: {
    fontSize: 11,
    lineHeight: 14,
    color: theme.colors.foregroundExtraMuted,
  },
  branchText: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
    maxWidth: 120,
  },
  aheadText: {
    fontSize: 10,
    lineHeight: 13,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.statusSuccess,
  },
  behindText: {
    fontSize: 10,
    lineHeight: 13,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.statusWarning,
  },
  dirtyDot: {
    width: 5,
    height: 5,
    borderRadius: 9999,
    backgroundColor: theme.colors.statusWarning,
  },
  diffAddText: {
    fontSize: 10.5,
    lineHeight: 13,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.statusSuccess,
  },
  diffDelText: {
    fontSize: 10.5,
    lineHeight: 13,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.statusDanger,
  },
  permissionBox: {
    borderRadius: 6,
    borderWidth: theme.borderWidth[1],
    borderColor: "rgba(245, 158, 11, 0.35)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(245, 158, 11, 0.08)" : "rgba(245, 158, 11, 0.09)",
    padding: 8,
    gap: 6,
  },
  permissionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  permissionTitle: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  permissionCount: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: "600",
    color: theme.colors.statusWarning,
  },
  permissionSummary: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  permissionActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 1,
  },
  permButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    borderWidth: theme.borderWidth[1],
  },
  permAllowButton: {
    borderColor: "rgba(34, 197, 94, 0.35)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(34, 197, 94, 0.14)" : "rgba(34, 197, 94, 0.1)",
  },
  permDenyButton: {
    borderColor: "rgba(239, 68, 68, 0.32)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(239, 68, 68, 0.12)" : "rgba(239, 68, 68, 0.08)",
  },
  permButtonHover: {
    opacity: 0.88,
  },
  permAllowText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    color: theme.colors.statusSuccess,
  },
  permDenyText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    color: theme.colors.statusDanger,
  },
  permOpenButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: theme.colors.surface3,
  },
  permOpenText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  errorBox: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(239, 68, 68, 0.14)" : "rgba(239, 68, 68, 0.08)",
  },
  errorText: {
    fontSize: 11,
    lineHeight: 15,
    color: theme.colors.statusDanger,
  },
  subtaskSection: {
    gap: 4,
  },
  subtaskToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: theme.colors.surface2,
    alignSelf: "flex-start",
  },
  subtaskToggleText: {
    fontSize: 11,
    lineHeight: 14,
    color: theme.colors.foregroundMuted,
  },
  subtaskList: {
    gap: 3,
    paddingLeft: 4,
  },
  subtaskRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 5,
  },
  subtaskRowHovered: {
    backgroundColor: theme.colors.surface3,
  },
  subtaskTitle: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.colors.foreground,
  },
  subtaskMeta: {
    fontSize: 10.5,
    lineHeight: 14,
    color: theme.colors.foregroundExtraMuted,
    maxWidth: 84,
  },
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 2,
  },
  footerTime: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundExtraMuted,
    flexShrink: 1,
  },
  footerTimeRunning: {
    color: theme.colors.foregroundMuted,
  },
  footerTimeWaiting: {
    color: theme.colors.statusWarning,
  },
  footerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  footerActionsHidden: {
    opacity: 0,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: theme.colors.surface2,
  },
  actionBtnOpen: {
    backgroundColor: theme.colors.surface3,
  },
  actionBtnOpenText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "500",
    color: theme.colors.foreground,
  },
  actionBtnSuccess: {
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(34, 197, 94, 0.14)" : "rgba(34, 197, 94, 0.1)",
  },
  actionBtnSuccessText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "500",
    color: theme.colors.statusSuccess,
  },
  actionBtnDanger: {
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(239, 68, 68, 0.16)" : "rgba(239, 68, 68, 0.12)",
  },
  actionBtnDangerText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    color: theme.colors.statusDanger,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
}));
