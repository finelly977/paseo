import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  Text,
  View,
  type PressableStateCallbackType,
} from "react-native";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  CornerDownRight,
  ExternalLink,
  GitBranch,
  GitPullRequest,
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
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { ModelProviderGlyph } from "@/components/model-provider-glyph";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import type { Theme } from "@/styles/theme";
import {
  describePermissionRequest,
  formatMiddleEllipsisPath,
  formatTaskClockTime,
  formatTaskCostUsd,
  formatTaskDateTime,
  formatTaskDuration,
  formatTaskTokens,
} from "./format";
import {
  TASK_BOARD_LANE_ORDER,
  type TaskBoardFacetOption,
  type TaskBoardFilters,
  type TaskBoardItem,
  type TaskBoardLaneId,
  type TaskBoardModel,
  type TaskBoardSubtaskSummary,
} from "./model";
import { TaskContextRing, TaskProjectBadge, TaskStatusIndicator } from "./task-status-indicator";
import { useTaskTimelinePreview } from "./use-tasks-board";

const ThemedArrowUpRight = withUnistyles(ArrowUpRight);
const ThemedPower = withUnistyles(Power);
const ThemedCheck = withUnistyles(Check);
const ThemedArchive = withUnistyles(Archive);
const ThemedPencil = withUnistyles(Pencil);
const ThemedX = withUnistyles(X);
const ThemedCopy = withUnistyles(Copy);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronUp = withUnistyles(ChevronUp);
const ThemedChevronLeft = withUnistyles(ChevronLeft);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedCornerDownRight = withUnistyles(CornerDownRight);
const ThemedShieldCheck = withUnistyles(ShieldCheck);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const extraMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });
const accentForegroundMapping = (theme: Theme) => ({ color: theme.colors.accentForeground });
const successColorMapping = (theme: Theme) => ({ color: theme.colors.statusSuccess });
const dangerColorMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });
const warningColorMapping = (theme: Theme) => ({ color: theme.colors.statusWarning });

export interface TaskDetailPanelProps {
  item: TaskBoardItem | null;
  model: TaskBoardModel;
  filters: TaskBoardFilters;
  nowMs: number;
  showHostInfo: boolean;
  isOverlay: boolean;
  pendingActions: ReadonlySet<string>;
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepPrev: () => void;
  onStepNext: () => void;
  onClose: () => void;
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
  onToggleHostFilter: (hostId: string) => void;
  onToggleProviderFilter: (provider: string) => void;
  onToggleProjectFilter: (projectKey: string) => void;
  onSelectLane?: (lane: TaskBoardLaneId) => void;
}

function getLaneLabelKey(lane: TaskBoardLaneId): string {
  switch (lane) {
    case "waiting":
      return "tasksBoard.lanes.waiting";
    case "running":
      return "tasksBoard.lanes.running";
    case "review":
      return "tasksBoard.lanes.review";
    case "done":
      return "tasksBoard.lanes.done";
    case "archived":
      return "tasksBoard.lanes.archived";
  }
}

function FacetRow({
  option,
  selected,
  providerId,
  onPressOption,
}: {
  option: TaskBoardFacetOption;
  selected: boolean;
  providerId?: string;
  onPressOption: (id: string) => void;
}) {
  const handlePress = useCallback(() => onPressOption(option.id), [onPressOption, option.id]);
  const rowStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.facetRow,
      selected && styles.facetRowSelected,
      (hovered || pressed) && styles.facetRowHovered,
    ],
    [selected],
  );

  return (
    <Pressable onPress={handlePress} style={rowStyle}>
      <View style={styles.facetLeft}>
        {providerId ? <ModelProviderGlyph provider={providerId} size={13} /> : null}
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.facetLabel, selected && styles.facetLabelSelected]}
        >
          {option.label}
        </Text>
      </View>
      <Text dataSet={COMPACT_LABEL_DATASET} style={styles.facetCount}>
        {option.count}
      </Text>
    </Pressable>
  );
}

function LaneOverviewTile({
  lane,
  count,
  onSelectLane,
}: {
  lane: TaskBoardLaneId;
  count: number;
  onSelectLane?: (lane: TaskBoardLaneId) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onSelectLane?.(lane), [lane, onSelectLane]);
  return (
    <Pressable onPress={handlePress} style={styles.overviewTile}>
      <View style={styles.overviewTileTop}>
        <TaskStatusIndicator lane={lane} isFailed={false} size={13} />
        <Text dataSet={COMPACT_LABEL_DATASET} style={styles.overviewTileCount}>
          {count}
        </Text>
      </View>
      <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.overviewTileLabel}>
        {t(getLaneLabelKey(lane))}
      </Text>
    </Pressable>
  );
}

function BoardOverviewPanel({
  model,
  filters,
  showHostInfo,
  onToggleHostFilter,
  onToggleProviderFilter,
  onToggleProjectFilter,
  onSelectLane,
}: {
  model: TaskBoardModel;
  filters: TaskBoardFilters;
  showHostInfo: boolean;
  onToggleHostFilter: (hostId: string) => void;
  onToggleProviderFilter: (provider: string) => void;
  onToggleProjectFilter: (projectKey: string) => void;
  onSelectLane?: (lane: TaskBoardLaneId) => void;
}) {
  const { t } = useTranslation();
  const visibleSummaryLanes = filters.showArchived
    ? TASK_BOARD_LANE_ORDER
    : TASK_BOARD_LANE_ORDER.filter((lane) => lane !== "archived");

  return (
    <ScrollView
      style={styles.panelScroll}
      contentContainerStyle={styles.panelContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.overviewHeader}>
        <Text style={styles.overviewTitle}>{t("tasksBoard.detail.overviewTitle")}</Text>
        <Text dataSet={COMPACT_LABEL_DATASET} style={styles.overviewSubtitle}>
          {t("tasksBoard.detail.overviewHint")}
        </Text>
      </View>

      <View style={styles.overviewGrid}>
        {visibleSummaryLanes.map((lane) => (
          <LaneOverviewTile
            key={lane}
            lane={lane}
            count={model.summary[lane]}
            onSelectLane={onSelectLane}
          />
        ))}
      </View>

      {showHostInfo && model.facets.hosts.length > 1 ? (
        <View style={styles.sectionBlock}>
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
            {t("tasksBoard.detail.byHost")}
          </Text>
          <View style={styles.facetList}>
            {model.facets.hosts.map((opt) => (
              <FacetRow
                key={opt.id}
                option={opt}
                selected={filters.hostId === opt.id}
                onPressOption={onToggleHostFilter}
              />
            ))}
          </View>
        </View>
      ) : null}

      {model.facets.providers.length > 0 ? (
        <View style={styles.sectionBlock}>
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
            {t("tasksBoard.detail.byProvider")}
          </Text>
          <View style={styles.facetList}>
            {model.facets.providers.map((opt) => (
              <FacetRow
                key={opt.id}
                option={opt}
                providerId={opt.id}
                selected={filters.provider === opt.id}
                onPressOption={onToggleProviderFilter}
              />
            ))}
          </View>
        </View>
      ) : null}

      {model.facets.projects.length > 0 ? (
        <View style={styles.sectionBlock}>
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
            {t("tasksBoard.detail.byProject")}
          </Text>
          <View style={styles.facetList}>
            {model.facets.projects.slice(0, 12).map((opt) => (
              <FacetRow
                key={opt.id}
                option={opt}
                selected={filters.projectKey === opt.id}
                onPressOption={onToggleProjectFilter}
              />
            ))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}

function DetailPermButton({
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
    () => onTrigger(behavior, actionId),
    [actionId, behavior, onTrigger],
  );
  return (
    <Pressable
      disabled={disabled}
      onPress={handlePress}
      style={[
        styles.detailPermBtn,
        behavior === "allow" ? styles.detailPermAllow : styles.detailPermDeny,
        disabled && styles.disabledBtn,
      ]}
      testID={`detail-perm-${behavior}`}
    >
      {behavior === "allow" ? (
        <ThemedCheck size={13} uniProps={successColorMapping} />
      ) : (
        <ThemedX size={13} uniProps={dangerColorMapping} />
      )}
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        style={behavior === "allow" ? styles.detailPermAllowText : styles.detailPermDenyText}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function resolveDetailPermButtons(
  actions: readonly AgentPermissionAction[] | undefined,
  allowLabel: string,
  denyLabel: string,
): Array<{ id?: string; label: string; behavior: "allow" | "deny" }> {
  if (actions && actions.length > 0) {
    return actions.slice(0, 3).map((action) => ({
      id: action.id,
      label: action.label,
      behavior: action.behavior,
    }));
  }
  return [
    { label: allowLabel, behavior: "allow" },
    { label: denyLabel, behavior: "deny" },
  ];
}

function DetailFocusCard({
  item,
  nowMs,
  isZh,
  isPermPending,
  onOpen,
  onRespondPermission,
}: {
  item: TaskBoardItem;
  nowMs: number;
  isZh: boolean;
  isPermPending: boolean;
  onOpen: (item: TaskBoardItem) => void;
  onRespondPermission: (
    item: TaskBoardItem,
    requestId: string,
    response: AgentPermissionResponse,
  ) => void;
}) {
  const { t } = useTranslation();
  const [copiedError, setCopiedError] = useState(false);

  const handleOpen = useCallback(() => onOpen(item), [item, onOpen]);
  const handleCopyError = useCallback(() => {
    if (!item.lastError) return;
    void copyToClipboard(item.lastError);
    setCopiedError(true);
    setTimeout(() => setCopiedError(false), 1200);
  }, [item.lastError]);

  const handlePermTrigger = useCallback(
    (behavior: "allow" | "deny", actionId?: string) => {
      if (!item.primaryPermission) return;
      if (behavior === "allow") {
        onRespondPermission(item, item.primaryPermission.id, {
          behavior: "allow",
          ...(actionId ? { selectedActionId: actionId } : {}),
        });
        return;
      }
      onRespondPermission(item, item.primaryPermission.id, {
        behavior: "deny",
        ...(actionId ? { selectedActionId: actionId } : {}),
        message: "Denied from Tasks board",
      });
    },
    [item, onRespondPermission],
  );

  if (item.lane === "waiting" && item.primaryPermission) {
    const info = describePermissionRequest(item.primaryPermission, isZh);
    const buttons = resolveDetailPermButtons(
      item.primaryPermission.actions,
      t("tasksBoard.actions.allow"),
      t("tasksBoard.actions.deny"),
    );

    return (
      <View style={styles.focusCardWarning} testID="detail-permission-card">
        <View style={styles.focusCardHeader}>
          <ThemedShieldCheck size={14} uniProps={warningColorMapping} />
          <Text style={styles.focusCardTitle}>{info.title}</Text>
        </View>
        {info.summary ? (
          <Text dataSet={COMPACT_LABEL_DATASET} selectable style={styles.focusCardMono}>
            {info.summary}
          </Text>
        ) : null}
        <View style={styles.focusActionsRow}>
          {item.isQuestionPermission ? (
            <Pressable onPress={handleOpen} style={styles.primaryActionBtn}>
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.primaryActionText}>
                {t("tasksBoard.actions.openToAnswer")}
              </Text>
              <ThemedArrowUpRight size={13} uniProps={accentForegroundMapping} />
            </Pressable>
          ) : (
            buttons.map((btn) => (
              <DetailPermButton
                key={`${btn.behavior}-${btn.id ?? btn.label}`}
                label={btn.label}
                behavior={btn.behavior}
                actionId={btn.id}
                disabled={isPermPending}
                onTrigger={handlePermTrigger}
              />
            ))
          )}
        </View>
      </View>
    );
  }

  if (item.isFailed && item.lastError) {
    return (
      <View style={styles.focusCardDanger} testID="detail-error-card">
        <View style={styles.focusCardHeaderBetween}>
          <Text style={styles.focusCardDangerTitle}>{t("tasksBoard.detail.errorTitle")}</Text>
          <Pressable onPress={handleCopyError} style={styles.tinyCopyBtn}>
            <ThemedCopy size={11} uniProps={mutedColorMapping} />
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tinyCopyText}>
              {copiedError ? t("tasksBoard.copied") : t("tasksBoard.actions.copy")}
            </Text>
          </Pressable>
        </View>
        <Text dataSet={COMPACT_LABEL_DATASET} selectable style={styles.focusCardDangerBody}>
          {item.lastError}
        </Text>
      </View>
    );
  }

  if (item.lane === "running") {
    const startMs =
      item.effectiveRunningStartMs ?? item.activeTurnStartedAtMs ?? item.lastActivityMs;
    const elapsed = formatTaskDuration(nowMs - startMs);
    return (
      <View style={styles.focusCardNeutral} testID="detail-running-card">
        <View style={styles.focusCardHeaderBetween}>
          <View style={styles.focusCardHeader}>
            <TaskStatusIndicator lane="running" isFailed={false} size={14} />
            <Text style={styles.focusCardTitle}>{t("tasksBoard.detail.runningNow")}</Text>
          </View>
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.runningClockValue}>
            {elapsed}
          </Text>
        </View>
        <Text dataSet={COMPACT_LABEL_DATASET} style={styles.focusCardSubtle}>
          {t("tasksBoard.detail.startedAt", { time: formatTaskClockTime(startMs) })}
        </Text>
      </View>
    );
  }

  return null;
}

function DetailMarkdownSection({
  title,
  text,
  loading,
  emptyLabel,
}: {
  title: string;
  text: string | null;
  loading: boolean;
  emptyLabel: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [text]);

  const isLong = Boolean(text && (text.length > 220 || text.split("\n").length > 5));
  const toggleExpand = useCallback(() => setExpanded((prev) => !prev), []);
  const handleCopy = useCallback(() => {
    if (!text) return;
    void copyToClipboard(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }, [text]);

  return (
    <View style={styles.sectionBlock}>
      <View style={styles.sectionHeaderRow}>
        <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
          {title}
        </Text>
        <View style={styles.sectionHeaderActions}>
          {text ? (
            <Pressable onPress={handleCopy} style={styles.tinyCopyBtn}>
              <ThemedCopy size={11} uniProps={mutedColorMapping} />
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tinyCopyText}>
                {copied ? t("tasksBoard.copied") : t("tasksBoard.actions.copy")}
              </Text>
            </Pressable>
          ) : null}
          {isLong ? (
            <Pressable onPress={toggleExpand} style={styles.tinyCopyBtn}>
              {expanded ? (
                <ThemedChevronUp size={12} uniProps={mutedColorMapping} />
              ) : (
                <ThemedChevronDown size={12} uniProps={mutedColorMapping} />
              )}
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tinyCopyText}>
                {expanded ? t("tasksBoard.detail.collapse") : t("tasksBoard.detail.expand")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={styles.markdownCard} dataSet={COMPACT_LABEL_DATASET}>
        {loading && !text ? (
          <View style={styles.previewLoadingRow}>
            <ThemedLoadingSpinner size={14} uniProps={mutedColorMapping} />
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.emptySectionText}>
              {t("tasksBoard.detail.loadingPreview")}
            </Text>
          </View>
        ) : null}
        {!loading && !text ? (
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.emptySectionText}>
            {emptyLabel}
          </Text>
        ) : null}
        {text ? (
          <View style={[styles.markdownViewport, !expanded && isLong && styles.markdownCollapsed]}>
            <View style={styles.markdownContent} testID="detail-markdown-content">
              <MarkdownRenderer text={text} compact trimTopMargin />
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function DetailSubtaskRow({
  subtask,
  onLocateTask,
}: {
  subtask: TaskBoardSubtaskSummary;
  onLocateTask: (key: string) => void;
}) {
  const handlePress = useCallback(() => onLocateTask(subtask.key), [onLocateTask, subtask.key]);
  return (
    <Pressable onPress={handlePress} style={styles.detailSubtaskRow}>
      <TaskStatusIndicator lane={subtask.lane} isFailed={subtask.isFailed} size={13} />
      <View style={styles.detailSubtaskInfo}>
        <Text numberOfLines={1} style={styles.detailSubtaskTitle}>
          {subtask.title}
        </Text>
        <View style={styles.detailSubtaskMetaRow}>
          <ModelProviderGlyph provider={subtask.provider} size={11} />
          <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.detailSubtaskMeta}>
            {subtask.modelLabel ?? subtask.providerLabel}
            {subtask.thinkingOptionId ? ` · ${subtask.thinkingOptionId}` : ""}
            {subtask.modeLabel ? ` · ${subtask.modeLabel}` : ""}
          </Text>
        </View>
      </View>
      {subtask.contextPct !== null ? <TaskContextRing pct={subtask.contextPct} size={13} /> : null}
    </Pressable>
  );
}

function DetailSubtasksSection({
  subtasks,
  onLocateTask,
}: {
  subtasks: readonly TaskBoardSubtaskSummary[];
  onLocateTask: (key: string) => void;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const toggleShowAll = useCallback(() => setShowAll((prev) => !prev), []);

  if (subtasks.length === 0) return null;
  const visible = showAll ? subtasks : subtasks.slice(0, 10);

  return (
    <View style={styles.sectionBlock}>
      <View style={styles.sectionHeaderRow}>
        <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
          {t("tasksBoard.detail.subtasksTitle", { count: subtasks.length })}
        </Text>
        {subtasks.length > 10 ? (
          <Pressable onPress={toggleShowAll} style={styles.tinyCopyBtn}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tinyCopyText}>
              {showAll
                ? t("tasksBoard.detail.collapse")
                : t("tasksBoard.detail.showAllSubtasks", { count: subtasks.length })}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.detailSubtaskList}>
        {visible.map((sub) => (
          <DetailSubtaskRow key={sub.key} subtask={sub} onLocateTask={onLocateTask} />
        ))}
      </View>
    </View>
  );
}

type PropertyTrailingKind = "copy" | "branch" | "pr" | "external" | "parent";

function PropertyTrailingIcon({ kind }: { kind: PropertyTrailingKind }) {
  switch (kind) {
    case "copy":
      return <ThemedCopy size={11} uniProps={extraMutedColorMapping} />;
    case "branch":
      return <ThemedGitBranch size={11} uniProps={extraMutedColorMapping} />;
    case "pr":
      return <ThemedGitPullRequest size={11} uniProps={extraMutedColorMapping} />;
    case "external":
      return <ThemedExternalLink size={11} uniProps={extraMutedColorMapping} />;
    case "parent":
      return <ThemedCornerDownRight size={11} uniProps={extraMutedColorMapping} />;
  }
}

function DetailPropertyRow({
  label,
  value,
  mono = false,
  copyValue,
  onPress,
  trailingKind,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copyValue?: string;
  onPress?: () => void;
  trailingKind?: PropertyTrailingKind;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handlePress = useCallback(() => {
    if (onPress) {
      onPress();
      return;
    }
    if (copyValue) {
      void copyToClipboard(copyValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }
  }, [copyValue, onPress]);

  const interactive = Boolean(onPress || copyValue);
  const resolvedTrailing = trailingKind ?? (copyValue ? "copy" : undefined);

  return (
    <View style={styles.propRow}>
      <Text dataSet={COMPACT_LABEL_DATASET} style={styles.propLabel}>
        {label}
      </Text>
      {interactive ? (
        <Pressable onPress={handlePress} style={styles.propValueBtn}>
          <Text
            dataSet={COMPACT_LABEL_DATASET}
            numberOfLines={1}
            style={[styles.propValue, mono && styles.propValueMono]}
          >
            {copied ? t("tasksBoard.copied") : value}
          </Text>
          {resolvedTrailing ? <PropertyTrailingIcon kind={resolvedTrailing} /> : null}
        </Pressable>
      ) : (
        <View style={styles.propValueBtn}>
          <Text
            dataSet={COMPACT_LABEL_DATASET}
            numberOfLines={1}
            style={[styles.propValue, mono && styles.propValueMono]}
          >
            {value}
          </Text>
          {resolvedTrailing ? <PropertyTrailingIcon kind={resolvedTrailing} /> : null}
        </View>
      )}
    </View>
  );
}

function DetailUsageSection({ item, isZh }: { item: TaskBoardItem; isZh: boolean }) {
  const { t } = useTranslation();
  const usage = item.usage;
  const inputStr = formatTaskTokens(usage?.inputTokens);
  const cachedStr = formatTaskTokens(usage?.cachedInputTokens);
  const outputStr = formatTaskTokens(usage?.outputTokens);
  const costStr = formatTaskCostUsd(usage?.totalCostUsd);
  const contextUsedStr = formatTaskTokens(item.contextUsedTokens);
  const contextMaxStr = formatTaskTokens(item.contextMaxTokens);
  const barWidthStyle = useMemo(
    () => ({ width: `${Math.min(100, Math.max(0, item.contextPct ?? 0))}%` as const }),
    [item.contextPct],
  );

  return (
    <View style={styles.sectionBlock}>
      <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
        {t("tasksBoard.detail.usageAndActivity")}
      </Text>

      <View style={styles.propsCard}>
        {item.contextPct !== null ? (
          <View style={styles.contextBarBlock}>
            <View style={styles.sectionHeaderRow}>
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.propLabel}>
                {t("tasksBoard.detail.contextWindow")}
              </Text>
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.propValueMono}>
                {contextUsedStr && contextMaxStr
                  ? `${contextUsedStr} / ${contextMaxStr} (${item.contextPct}%)`
                  : `${item.contextPct}%`}
              </Text>
            </View>
            <View style={styles.contextTrack}>
              <View
                style={[
                  styles.contextFill,
                  barWidthStyle,
                  item.contextPct >= 90 && styles.contextFillDanger,
                  item.contextPct >= 70 && item.contextPct < 90 && styles.contextFillWarning,
                ]}
              />
            </View>
          </View>
        ) : null}

        {inputStr || outputStr || cachedStr ? (
          <View style={styles.tokenChipsRow}>
            {inputStr ? (
              <View style={styles.tokenChip}>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipLabel}>
                  {t("tasksBoard.detail.inputTokens")}
                </Text>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipVal}>
                  {inputStr}
                </Text>
              </View>
            ) : null}
            {cachedStr ? (
              <View style={styles.tokenChip}>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipLabel}>
                  {t("tasksBoard.detail.cachedTokens")}
                </Text>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipVal}>
                  {cachedStr}
                </Text>
              </View>
            ) : null}
            {outputStr ? (
              <View style={styles.tokenChip}>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipLabel}>
                  {t("tasksBoard.detail.outputTokens")}
                </Text>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipVal}>
                  {outputStr}
                </Text>
              </View>
            ) : null}
            {costStr ? (
              <View style={styles.tokenChip}>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipLabel}>
                  {t("tasksBoard.detail.cost")}
                </Text>
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.tokenChipVal}>
                  {costStr}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <DetailPropertyRow
          label={t("tasksBoard.detail.createdAt")}
          value={formatTaskDateTime(item.createdAtMs, isZh)}
          mono
        />
        {item.lastUserMessageMs ? (
          <DetailPropertyRow
            label={t("tasksBoard.detail.lastUserMessage")}
            value={formatTaskDateTime(item.lastUserMessageMs, isZh)}
            mono
          />
        ) : null}
        <DetailPropertyRow
          label={t("tasksBoard.detail.lastActivity")}
          value={formatTaskDateTime(item.lastActivityMs, isZh)}
          mono
        />
      </View>
    </View>
  );
}

function DetailHeader({
  item,
  isOverlay,
  openLabel,
  canStop,
  canMarkRead,
  canArchive,
  isStopping,
  isMarkingRead,
  isArchiving,
  canStepPrev,
  canStepNext,
  onStepPrev,
  onStepNext,
  onClose,
  onOpen,
  onStop,
  onMarkRead,
  onArchive,
  onRename,
}: {
  item: TaskBoardItem;
  isOverlay: boolean;
  openLabel: string;
  canStop: boolean;
  canMarkRead: boolean;
  canArchive: boolean;
  isStopping: boolean;
  isMarkingRead: boolean;
  isArchiving: boolean;
  canStepPrev: boolean;
  canStepNext: boolean;
  onStepPrev: () => void;
  onStepNext: () => void;
  onClose: () => void;
  onOpen: () => void;
  onStop: () => void;
  onMarkRead: () => void;
  onArchive: () => void;
  onRename: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.detailHeader}>
      <View style={styles.detailHeaderTop}>
        <View style={styles.detailLaneTag}>
          <TaskStatusIndicator lane={item.lane} isFailed={item.isFailed} size={13} />
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.detailLaneTagText}>
            {item.isFailed ? t("tasksBoard.status.failed") : t(getLaneLabelKey(item.lane))}
          </Text>
        </View>

        <View style={styles.detailHeaderNav}>
          {isOverlay ? (
            <>
              <Pressable
                disabled={!canStepPrev}
                onPress={onStepPrev}
                style={[styles.iconBtn, !canStepPrev && styles.disabledBtn]}
              >
                <ThemedChevronLeft size={15} uniProps={mutedColorMapping} />
              </Pressable>
              <Pressable
                disabled={!canStepNext}
                onPress={onStepNext}
                style={[styles.iconBtn, !canStepNext && styles.disabledBtn]}
              >
                <ThemedChevronRight size={15} uniProps={mutedColorMapping} />
              </Pressable>
            </>
          ) : null}
          <Pressable
            onPress={onClose}
            style={styles.iconBtn}
            testID="task-detail-close"
            accessibilityLabel={t("common.actions.close")}
          >
            <ThemedX size={15} uniProps={mutedColorMapping} />
          </Pressable>
        </View>
      </View>

      <Text selectable style={styles.detailTitle}>
        {item.title}
      </Text>

      <View style={styles.detailMetaChips}>
        <View style={styles.detailChip}>
          <ModelProviderGlyph provider={item.provider} size={12} />
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.detailChipText}>
            {item.modelLabel ?? item.providerLabel}
          </Text>
        </View>
        {item.thinkingOptionId ? (
          <View style={styles.detailChip}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.detailChipText}>
              {item.thinkingOptionId}
            </Text>
          </View>
        ) : null}
        {item.modeLabel ? (
          <View style={styles.detailChip}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.detailChipText}>
              {item.modeLabel}
            </Text>
          </View>
        ) : null}
      </View>

      {!isOverlay ? (
        <View style={styles.detailActionBar}>
          {!item.isArchived ? (
            <Pressable onPress={onOpen} style={styles.primaryActionBtn} testID="detail-action-open">
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.primaryActionText}>
                {openLabel}
              </Text>
              <ThemedArrowUpRight size={13} uniProps={accentForegroundMapping} />
            </Pressable>
          ) : null}
          {canStop ? (
            <Pressable
              disabled={isStopping}
              onPress={onStop}
              style={[
                styles.secondaryActionBtn,
                styles.dangerOutlineBtn,
                isStopping && styles.disabledBtn,
              ]}
              testID="detail-action-stop"
            >
              <ThemedPower size={12} uniProps={dangerColorMapping} />
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.dangerActionText}>
                {t("tasksBoard.actions.stop")}
              </Text>
            </Pressable>
          ) : null}
          {canMarkRead ? (
            <Pressable
              disabled={isMarkingRead}
              onPress={onMarkRead}
              style={[
                styles.secondaryActionBtn,
                styles.successOutlineBtn,
                isMarkingRead && styles.disabledBtn,
              ]}
              testID="detail-action-mark-read"
            >
              <ThemedCheck size={12} uniProps={successColorMapping} />
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.successActionText}>
                {t("tasksBoard.actions.markRead")}
              </Text>
            </Pressable>
          ) : null}
          {!item.isArchived ? (
            <Pressable onPress={onRename} style={styles.secondaryActionBtn}>
              <ThemedPencil size={12} uniProps={mutedColorMapping} />
            </Pressable>
          ) : null}
          {canArchive ? (
            <Pressable
              disabled={isArchiving}
              onPress={onArchive}
              style={[styles.secondaryActionBtn, isArchiving && styles.disabledBtn]}
              testID="detail-action-archive"
            >
              <ThemedArchive size={12} uniProps={mutedColorMapping} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function formatBranchProperty(item: TaskBoardItem): string | null {
  if (!item.branch) return null;
  const suffix = [
    item.ahead > 0 ? `↑${item.ahead}` : "",
    item.behind > 0 ? `↓${item.behind}` : "",
    item.hasUncommittedChanges ? "•" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return suffix ? `${item.branch} ${suffix}` : item.branch;
}

function formatPrProperty(item: TaskBoardItem): string | null {
  if (!item.prNumber) return null;
  return item.prTitle ? `#${item.prNumber} ${item.prTitle}` : `#${item.prNumber}`;
}

function DetailPropertiesSection({
  item,
  showHostInfo,
  onOpenPr,
  onLocateParent,
  onOpenParent,
}: {
  item: TaskBoardItem;
  showHostInfo: boolean;
  onOpenPr: () => void;
  onLocateParent: () => void;
  onOpenParent: () => void;
}) {
  const { t } = useTranslation();
  const branchDisplay = formatBranchProperty(item);
  const diffDisplay =
    item.diffStat && (item.diffStat.additions > 0 || item.diffStat.deletions > 0)
      ? `+${item.diffStat.additions} / -${item.diffStat.deletions}`
      : null;
  const projectDisplay = item.workspaceName
    ? `${item.projectName} › ${item.workspaceName}`
    : item.projectName;
  const prDisplay = formatPrProperty(item);

  return (
    <View style={styles.sectionBlock}>
      <Text dataSet={COMPACT_LABEL_DATASET} style={styles.sectionHeading}>
        {t("tasksBoard.detail.properties")}
      </Text>
      <View style={styles.propsCard}>
        {showHostInfo ? (
          <DetailPropertyRow label={t("tasksBoard.detail.host")} value={item.serverLabel} />
        ) : null}

        <View style={styles.propRow}>
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.propLabel}>
            {t("tasksBoard.detail.project")}
          </Text>
          <View style={styles.propProjectVal}>
            <TaskProjectBadge
              serverId={item.serverId}
              cwd={item.projectIconCwd}
              projectKey={item.projectKey}
              initial={item.projectInitial}
              size={15}
            />
            <Text dataSet={COMPACT_LABEL_DATASET} numberOfLines={1} style={styles.propValue}>
              {projectDisplay}
            </Text>
          </View>
        </View>

        {branchDisplay && item.branch ? (
          <DetailPropertyRow
            label={t("tasksBoard.detail.branch")}
            value={branchDisplay}
            mono
            copyValue={item.branch}
            trailingKind="branch"
          />
        ) : null}

        {diffDisplay ? (
          <DetailPropertyRow label={t("tasksBoard.detail.changes")} value={diffDisplay} mono />
        ) : null}

        {prDisplay ? (
          <DetailPropertyRow
            label="PR"
            value={prDisplay}
            onPress={item.prUrl ? onOpenPr : undefined}
            trailingKind={item.prUrl ? "external" : "pr"}
          />
        ) : null}

        {item.cwd ? (
          <DetailPropertyRow
            label={t("tasksBoard.detail.directory")}
            value={formatMiddleEllipsisPath(item.cwd, 34)}
            mono
            copyValue={item.cwd}
          />
        ) : null}

        <DetailPropertyRow
          label={t("tasksBoard.detail.sessionId")}
          value={item.agentId.slice(0, 14)}
          mono
          copyValue={item.agentId}
        />

        {item.isSubtask && item.parentTitle ? (
          <DetailPropertyRow
            label={t("tasksBoard.detail.parentTask")}
            value={item.parentTitle}
            onPress={item.parentArchived ? onLocateParent : onOpenParent}
            trailingKind="parent"
          />
        ) : null}
      </View>
    </View>
  );
}

function DetailMobileBottomBar({
  item,
  openLabel,
  canStop,
  canMarkRead,
  canArchive,
  isStopping,
  isMarkingRead,
  isArchiving,
  onStop,
  onMarkRead,
  onArchive,
  onOpen,
}: {
  item: TaskBoardItem;
  openLabel: string;
  canStop: boolean;
  canMarkRead: boolean;
  canArchive: boolean;
  isStopping: boolean;
  isMarkingRead: boolean;
  isArchiving: boolean;
  onStop: () => void;
  onMarkRead: () => void;
  onArchive: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.mobileBottomBar}>
      {canStop ? (
        <Pressable
          disabled={isStopping}
          onPress={onStop}
          style={[
            styles.secondaryActionBtn,
            styles.dangerOutlineBtn,
            isStopping && styles.disabledBtn,
          ]}
        >
          <ThemedPower size={13} uniProps={dangerColorMapping} />
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.dangerActionText}>
            {t("tasksBoard.actions.stop")}
          </Text>
        </Pressable>
      ) : null}

      {canMarkRead ? (
        <Pressable
          disabled={isMarkingRead}
          onPress={onMarkRead}
          style={[
            styles.secondaryActionBtn,
            styles.successOutlineBtn,
            isMarkingRead && styles.disabledBtn,
          ]}
        >
          <ThemedCheck size={13} uniProps={successColorMapping} />
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.successActionText}>
            {t("tasksBoard.actions.markRead")}
          </Text>
        </Pressable>
      ) : null}

      {canArchive ? (
        <Pressable
          disabled={isArchiving}
          onPress={onArchive}
          style={[styles.secondaryActionBtn, isArchiving && styles.disabledBtn]}
        >
          <ThemedArchive size={13} uniProps={mutedColorMapping} />
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.secondaryActionText}>
            {t("tasksBoard.actions.archive")}
          </Text>
        </Pressable>
      ) : null}

      {!item.isArchived ? (
        <Pressable onPress={onOpen} style={styles.mobileOpenBtn}>
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.primaryActionText}>
            {openLabel}
          </Text>
          <ThemedArrowUpRight size={14} uniProps={accentForegroundMapping} />
        </Pressable>
      ) : null}
    </View>
  );
}

export const TaskDetailPanel = memo(function TaskDetailPanel({
  item,
  model,
  filters,
  nowMs,
  showHostInfo,
  isOverlay,
  pendingActions,
  canStepPrev,
  canStepNext,
  onStepPrev,
  onStepNext,
  onClose,
  onOpen,
  onOpenParent,
  onLocateTask,
  onStop,
  onMarkRead,
  onArchive,
  onRequestRename,
  onRespondPermission,
  onToggleHostFilter,
  onToggleProviderFilter,
  onToggleProjectFilter,
  onSelectLane,
}: TaskDetailPanelProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.toLowerCase().startsWith("zh");
  const preview = useTaskTimelinePreview(item);

  const handleOpen = useCallback(() => {
    if (item) onOpen(item);
  }, [item, onOpen]);
  const handleStop = useCallback(() => {
    if (item) onStop(item, item.subtaskCounts.running > 0);
  }, [item, onStop]);
  const handleMarkRead = useCallback(() => {
    if (item) onMarkRead(item);
  }, [item, onMarkRead]);
  const handleArchive = useCallback(() => {
    if (item) onArchive(item);
  }, [item, onArchive]);
  const handleRename = useCallback(() => {
    if (item) onRequestRename(item);
  }, [item, onRequestRename]);
  const handleOpenPr = useCallback(() => {
    if (item?.prUrl) void Linking.openURL(item.prUrl);
  }, [item?.prUrl]);
  const handleLocateParent = useCallback(() => {
    if (item?.parentKey) onLocateTask(item.parentKey);
  }, [item?.parentKey, onLocateTask]);
  const handleOpenParent = useCallback(() => {
    if (item) onOpenParent(item);
  }, [item, onOpenParent]);

  if (!item) {
    return (
      <View style={styles.panelContainer} testID="task-detail-overview">
        <BoardOverviewPanel
          model={model}
          filters={filters}
          showHostInfo={showHostInfo}
          onToggleHostFilter={onToggleHostFilter}
          onToggleProviderFilter={onToggleProviderFilter}
          onToggleProjectFilter={onToggleProjectFilter}
          onSelectLane={onSelectLane}
        />
      </View>
    );
  }

  const canStop = item.lane === "running" || item.lane === "waiting";
  const canMarkRead = item.lane === "review" && !item.isArchived;
  const canArchive = !item.isArchived && (item.lane === "review" || item.lane === "done");
  const isStopping = pendingActions.has(`stop:${item.key}`);
  const isMarkingRead = pendingActions.has(`read:${item.key}`);
  const isArchiving = pendingActions.has(`archive:${item.key}`);
  const isPermPending = Boolean(
    item.primaryPermission && pendingActions.has(`perm:${item.key}:${item.primaryPermission.id}`),
  );
  const openLabel = item.isQuestionPermission
    ? t("tasksBoard.actions.openToAnswer")
    : t("tasksBoard.actions.open");

  return (
    <View style={styles.panelContainer} testID={`task-detail-panel-${item.agentId}`}>
      <DetailHeader
        item={item}
        isOverlay={isOverlay}
        openLabel={openLabel}
        canStop={canStop}
        canMarkRead={canMarkRead}
        canArchive={canArchive}
        isStopping={isStopping}
        isMarkingRead={isMarkingRead}
        isArchiving={isArchiving}
        canStepPrev={canStepPrev}
        canStepNext={canStepNext}
        onStepPrev={onStepPrev}
        onStepNext={onStepNext}
        onClose={onClose}
        onOpen={handleOpen}
        onStop={handleStop}
        onMarkRead={handleMarkRead}
        onArchive={handleArchive}
        onRename={handleRename}
      />

      <ScrollView
        style={styles.panelScroll}
        contentContainerStyle={styles.panelContent}
        showsVerticalScrollIndicator={false}
      >
        <DetailFocusCard
          item={item}
          nowMs={nowMs}
          isZh={isZh}
          isPermPending={isPermPending}
          onOpen={onOpen}
          onRespondPermission={onRespondPermission}
        />

        <DetailMarkdownSection
          title={t("tasksBoard.detail.firstPrompt")}
          text={preview.firstPrompt}
          loading={preview.loading}
          emptyLabel={t("tasksBoard.detail.noPromptYet")}
        />

        <DetailMarkdownSection
          title={t("tasksBoard.detail.latestReply")}
          text={preview.latestReply}
          loading={preview.loading}
          emptyLabel={t("tasksBoard.detail.noReplyYet")}
        />

        <DetailSubtasksSection subtasks={item.subtasks} onLocateTask={onLocateTask} />

        <DetailPropertiesSection
          item={item}
          showHostInfo={showHostInfo}
          onOpenPr={handleOpenPr}
          onLocateParent={handleLocateParent}
          onOpenParent={handleOpenParent}
        />

        <DetailUsageSection item={item} isZh={isZh} />
      </ScrollView>

      {isOverlay ? (
        <DetailMobileBottomBar
          item={item}
          openLabel={openLabel}
          canStop={canStop}
          canMarkRead={canMarkRead}
          canArchive={canArchive}
          isStopping={isStopping}
          isMarkingRead={isMarkingRead}
          isArchiving={isArchiving}
          onStop={handleStop}
          onMarkRead={handleMarkRead}
          onArchive={handleArchive}
          onOpen={handleOpen}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  panelContainer: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  panelScroll: {
    flex: 1,
  },
  panelContent: {
    padding: 16,
    gap: 16,
    paddingBottom: 28,
  },
  overviewHeader: {
    gap: 4,
  },
  overviewTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  overviewSubtitle: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.foregroundMuted,
  },
  overviewGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  overviewTile: {
    flexGrow: 1,
    minWidth: "45%",
    padding: 10,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    gap: 4,
  },
  overviewTileTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  overviewTileCount: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: "600",
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foreground,
  },
  overviewTileLabel: {
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.colors.foregroundMuted,
  },
  sectionBlock: {
    gap: 8,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sectionHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sectionHeading: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: "600",
    color: theme.colors.foregroundMuted,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  facetList: {
    gap: 2,
  },
  facetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 6,
    gap: 8,
  },
  facetRowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  facetRowSelected: {
    backgroundColor: theme.colors.surface3,
  },
  facetLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  facetLabel: {
    fontSize: 12.5,
    lineHeight: 16,
    color: theme.colors.foregroundMuted,
    flex: 1,
  },
  facetLabelSelected: {
    color: theme.colors.foreground,
    fontWeight: "600",
  },
  facetCount: {
    fontSize: 11.5,
    lineHeight: 15,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundExtraMuted,
  },
  detailHeader: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    gap: 9,
    backgroundColor: theme.colors.surface0,
  },
  detailHeaderTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  detailLaneTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  detailLaneTagText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    color: theme.colors.foregroundMuted,
  },
  detailHeaderNav: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  detailTitle: {
    fontSize: 15.5,
    lineHeight: 22,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  detailMetaChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  detailChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: theme.colors.surface2,
  },
  detailChipText: {
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.colors.foregroundMuted,
  },
  detailActionBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    paddingTop: 2,
  },
  primaryActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 30,
    paddingHorizontal: 11,
    borderRadius: 7,
    backgroundColor: theme.colors.accent,
  },
  primaryActionText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: theme.colors.accentForeground,
  },
  secondaryActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 30,
    minWidth: 30,
    paddingHorizontal: 8,
    borderRadius: 7,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  secondaryActionText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    color: theme.colors.foregroundMuted,
  },
  dangerOutlineBtn: {
    borderColor: "rgba(239, 68, 68, 0.32)",
  },
  dangerActionText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: theme.colors.statusDanger,
  },
  successOutlineBtn: {
    borderColor: "rgba(34, 197, 94, 0.32)",
  },
  successActionText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: theme.colors.statusSuccess,
  },
  disabledBtn: {
    opacity: 0.45,
  },
  focusCardWarning: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: "rgba(245, 158, 11, 0.38)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(245, 158, 11, 0.09)" : "rgba(245, 158, 11, 0.08)",
    padding: 12,
    gap: 8,
  },
  focusCardDanger: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: "rgba(239, 68, 68, 0.35)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(239, 68, 68, 0.1)" : "rgba(239, 68, 68, 0.07)",
    padding: 12,
    gap: 6,
  },
  focusCardNeutral: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    padding: 12,
    gap: 4,
  },
  focusCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
  },
  focusCardHeaderBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  focusCardTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: theme.colors.foreground,
    flex: 1,
  },
  focusCardDangerTitle: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "600",
    color: theme.colors.statusDanger,
  },
  focusCardDangerBody: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.statusDanger,
  },
  focusCardMono: {
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  focusCardSubtle: {
    fontSize: 11.5,
    lineHeight: 16,
    color: theme.colors.foregroundMuted,
  },
  runningClockValue: {
    fontSize: 13,
    lineHeight: 17,
    fontFamily: theme.fontFamily.mono,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  focusActionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 2,
  },
  detailPermBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: theme.borderWidth[1],
  },
  detailPermAllow: {
    borderColor: "rgba(34, 197, 94, 0.36)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(34, 197, 94, 0.14)" : "rgba(34, 197, 94, 0.1)",
  },
  detailPermDeny: {
    borderColor: "rgba(239, 68, 68, 0.34)",
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(239, 68, 68, 0.12)" : "rgba(239, 68, 68, 0.08)",
  },
  detailPermAllowText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: theme.colors.statusSuccess,
  },
  detailPermDenyText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: theme.colors.statusDanger,
  },
  tinyCopyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  tinyCopyText: {
    fontSize: 11,
    lineHeight: 14,
    color: theme.colors.foregroundMuted,
  },
  markdownCard: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  markdownViewport: {
    overflow: "hidden",
  },
  markdownCollapsed: {
    maxHeight: 126,
    overflow: "hidden",
  },
  markdownContent: {
    flexShrink: 0,
    width: "100%",
  },
  previewLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 4,
  },
  emptySectionText: {
    fontSize: 12,
    lineHeight: 16,
    color: theme.colors.foregroundExtraMuted,
  },
  detailSubtaskList: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    padding: 4,
    gap: 2,
  },
  detailSubtaskRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 6,
  },
  detailSubtaskInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  detailSubtaskTitle: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "500",
    color: theme.colors.foreground,
  },
  detailSubtaskMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  detailSubtaskMeta: {
    fontSize: 11,
    lineHeight: 14,
    color: theme.colors.foregroundMuted,
    flex: 1,
  },
  propsCard: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 8,
  },
  propRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  propLabel: {
    fontSize: 11.5,
    lineHeight: 16,
    color: theme.colors.foregroundExtraMuted,
    flexShrink: 0,
  },
  propValueBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  propProjectVal: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  propValue: {
    fontSize: 12,
    lineHeight: 16,
    color: theme.colors.foreground,
    textAlign: "right",
    flexShrink: 1,
  },
  propValueMono: {
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  contextBarBlock: {
    gap: 5,
  },
  contextTrack: {
    height: 5,
    borderRadius: 9999,
    backgroundColor: theme.colors.surface3,
    overflow: "hidden",
  },
  contextFill: {
    height: "100%",
    borderRadius: 9999,
    backgroundColor: theme.colors.foregroundMuted,
  },
  contextFillWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  contextFillDanger: {
    backgroundColor: theme.colors.statusDanger,
  },
  tokenChipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    paddingVertical: 2,
  },
  tokenChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: theme.colors.surface2,
  },
  tokenChipLabel: {
    fontSize: 10.5,
    lineHeight: 14,
    color: theme.colors.foregroundExtraMuted,
  },
  tokenChipVal: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: theme.fontFamily.mono,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  mobileBottomBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  mobileOpenBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: theme.colors.accent,
  },
}));
