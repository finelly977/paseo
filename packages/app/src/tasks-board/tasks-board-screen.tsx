import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type PressableStateCallbackType,
} from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { PanelRight, RefreshCw } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { MenuHeader } from "@/components/headers/menu-header";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import {
  TASK_BOARD_PAGE_SIZE,
  type TaskBoardItem,
  type TaskBoardLane,
  type TaskBoardLaneId,
} from "./model";
import { TaskCard } from "./task-card";
import { TaskDetailPanel } from "./task-detail-panel";
import { TaskStatusIndicator } from "./task-status-indicator";
import { TasksBoardToolbar } from "./tasks-board-toolbar";
import { useTasksBoard, type TasksBoardController } from "./use-tasks-board";

const ThemedRefreshCw = withUnistyles(RefreshCw);
const ThemedPanelRight = withUnistyles(PanelRight);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

const WIDE_DOCK_MIN_WIDTH = 1220;
const COMPACT_MOBILE_MAX_WIDTH = 720;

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

function getLaneEmptyKey(lane: TaskBoardLaneId): string {
  switch (lane) {
    case "waiting":
      return "tasksBoard.empty.waiting";
    case "running":
      return "tasksBoard.empty.running";
    case "review":
      return "tasksBoard.empty.review";
    case "done":
      return "tasksBoard.empty.done";
    case "archived":
      return "tasksBoard.empty.archived";
  }
}

interface LaneColumnProps {
  lane: TaskBoardLane;
  pageLimit: number;
  nowMs: number;
  selectedKey: string | null;
  highlightedKey: string | null;
  compact: boolean;
  showHostLabel: boolean;
  pendingActions: ReadonlySet<string>;
  onLoadMore: (laneId: TaskBoardLaneId) => void;
  onSelect: (item: TaskBoardItem) => void;
  onOpen: (item: TaskBoardItem) => void;
  onOpenParent: (item: TaskBoardItem) => void;
  onLocateTask: (key: string) => void;
  onStop: (item: TaskBoardItem, includeSubtasks?: boolean) => void;
  onMarkRead: (item: TaskBoardItem) => void;
  onArchive: (item: TaskBoardItem) => void;
  onRequestRename: (item: TaskBoardItem) => void;
  onRespondPermission: TasksBoardController["respondPermission"];
  onFilterByProject: (projectKey: string) => void;
  onFilterByProvider: (provider: string) => void;
}

const TaskLaneColumn = memo(function TaskLaneColumn({
  lane,
  pageLimit,
  nowMs,
  selectedKey,
  highlightedKey,
  compact,
  showHostLabel,
  pendingActions,
  onLoadMore,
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
}: LaneColumnProps) {
  const { t } = useTranslation();
  const visibleItems = lane.items.slice(0, pageLimit);
  const remainingCount = Math.max(0, lane.items.length - visibleItems.length);
  const handleLoadMore = useCallback(() => onLoadMore(lane.id), [lane.id, onLoadMore]);

  return (
    <View
      style={compact ? styles.mobileLaneWrap : styles.laneColumn}
      testID={`tasks-lane-${lane.id}`}
    >
      {!compact ? (
        <View style={styles.laneHeader}>
          <View style={styles.laneHeaderLeft}>
            <TaskStatusIndicator lane={lane.id} isFailed={false} size={13} />
            <Text style={styles.laneTitle}>{t(getLaneLabelKey(lane.id))}</Text>
          </View>
          <View style={styles.laneCountPill}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.laneCountText}>
              {lane.items.length}
            </Text>
          </View>
        </View>
      ) : null}

      <ScrollView
        style={styles.laneScroll}
        contentContainerStyle={styles.laneListContent}
        showsVerticalScrollIndicator={false}
      >
        {visibleItems.length === 0 ? (
          <View style={styles.laneEmptyCard}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.laneEmptyText}>
              {t(getLaneEmptyKey(lane.id))}
            </Text>
          </View>
        ) : (
          visibleItems.map((item) => (
            <TaskCard
              key={item.key}
              item={item}
              nowMs={nowMs}
              selected={selectedKey === item.key}
              highlighted={highlightedKey === item.key}
              compact={compact}
              showHostLabel={showHostLabel}
              pendingActions={pendingActions}
              onSelect={onSelect}
              onOpen={onOpen}
              onOpenParent={onOpenParent}
              onLocateTask={onLocateTask}
              onStop={onStop}
              onMarkRead={onMarkRead}
              onArchive={onArchive}
              onRequestRename={onRequestRename}
              onRespondPermission={onRespondPermission}
              onFilterByProject={onFilterByProject}
              onFilterByProvider={onFilterByProvider}
            />
          ))
        )}

        {remainingCount > 0 ? (
          <Pressable
            onPress={handleLoadMore}
            style={styles.loadMoreBtn}
            testID={`tasks-lane-load-more-${lane.id}`}
          >
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.loadMoreText}>
              {t("tasksBoard.loadMore", { count: remainingCount })}
            </Text>
          </Pressable>
        ) : null}

        {lane.hiddenByFilterCount > 0 ? (
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.hiddenHintText}>
            {t("tasksBoard.hiddenByFilters", { count: lane.hiddenByFilterCount })}
          </Text>
        ) : null}

        {lane.hiddenByWindowCount > 0 ? (
          <Text dataSet={COMPACT_LABEL_DATASET} style={styles.hiddenHintText}>
            {t("tasksBoard.hiddenByWindow", { count: lane.hiddenByWindowCount })}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
});

function MobileLaneTabButton({
  lane,
  active,
  onPick,
}: {
  lane: TaskBoardLane;
  active: boolean;
  onPick: (id: TaskBoardLaneId) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onPick(lane.id), [lane.id, onPick]);
  return (
    <Pressable
      onPress={handlePress}
      style={[styles.mobileTab, active && styles.mobileTabActive]}
      testID={`tasks-mobile-tab-${lane.id}`}
    >
      <TaskStatusIndicator lane={lane.id} isFailed={false} size={12} />
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        style={[styles.mobileTabLabel, active && styles.mobileTabLabelActive]}
      >
        {t(getLaneLabelKey(lane.id))}
      </Text>
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        style={[styles.mobileTabCount, active && styles.mobileTabCountActive]}
      >
        {lane.items.length}
      </Text>
    </Pressable>
  );
}

function TasksHeaderRight({
  waiting,
  running,
  review,
  isRefreshing,
  showSidebarToggle,
  detailDockedOpen,
  onRefresh,
  onToggleDetailSidebar,
}: {
  waiting: number;
  running: number;
  review: number;
  isRefreshing: boolean;
  showSidebarToggle: boolean;
  detailDockedOpen: boolean;
  onRefresh: () => void;
  onToggleDetailSidebar: () => void;
}) {
  const { t } = useTranslation();
  const iconBtnStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.headerIconBtn,
      (hovered || pressed) && styles.headerIconBtnHover,
    ],
    [],
  );

  return (
    <View style={styles.headerRight}>
      <View style={styles.summaryPills}>
        {waiting > 0 ? (
          <View style={styles.summaryPillWarning}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.summaryTextWarning}>
              {waiting} {t("tasksBoard.lanes.waiting")}
            </Text>
          </View>
        ) : null}
        {running > 0 ? (
          <View style={styles.summaryPillNeutral}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.summaryTextNeutral}>
              {running} {t("tasksBoard.lanes.running")}
            </Text>
          </View>
        ) : null}
        {review > 0 ? (
          <View style={styles.summaryPillSuccess}>
            <Text dataSet={COMPACT_LABEL_DATASET} style={styles.summaryTextSuccess}>
              {review} {t("tasksBoard.lanes.review")}
            </Text>
          </View>
        ) : null}
      </View>

      <Pressable
        onPress={onRefresh}
        disabled={isRefreshing}
        style={iconBtnStyle}
        accessibilityLabel={t("tasksBoard.actions.refresh")}
        testID="tasks-refresh-btn"
      >
        <ThemedRefreshCw size={15} uniProps={mutedColorMapping} />
      </Pressable>

      {showSidebarToggle ? (
        <Pressable
          onPress={onToggleDetailSidebar}
          style={[styles.headerIconBtn, detailDockedOpen && styles.headerIconBtnActive]}
          accessibilityLabel={t("tasksBoard.actions.toggleDetail")}
          testID="tasks-toggle-detail-btn"
        >
          <ThemedPanelRight
            size={15}
            uniProps={detailDockedOpen ? foregroundColorMapping : mutedColorMapping}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = el.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

function findNextBoardSelectionKey(
  visibleLanes: readonly TaskBoardLane[],
  selectedKey: string | null,
  deltaRow: number,
  deltaLane: number,
): string | null {
  const nonEmptyLanes = visibleLanes.filter((lane) => lane.items.length > 0);
  if (nonEmptyLanes.length === 0) return null;

  const currentLaneIdx = selectedKey
    ? nonEmptyLanes.findIndex((lane) => lane.items.some((entry) => entry.key === selectedKey))
    : -1;
  if (currentLaneIdx < 0) {
    return nonEmptyLanes[0]?.items[0]?.key ?? null;
  }
  if (deltaLane !== 0) {
    const nextLaneIdx = Math.max(0, Math.min(nonEmptyLanes.length - 1, currentLaneIdx + deltaLane));
    return nonEmptyLanes[nextLaneIdx]?.items[0]?.key ?? null;
  }
  const lane = nonEmptyLanes[currentLaneIdx];
  if (!lane) return null;
  const curIdx = lane.items.findIndex((entry) => entry.key === selectedKey);
  const nextIdx = Math.max(0, Math.min(lane.items.length - 1, curIdx + deltaRow));
  return lane.items[nextIdx]?.key ?? null;
}

function useBoardKeyboardNavigation(input: {
  visibleLanes: readonly TaskBoardLane[];
  selectedKey: string | null;
  detailOpen: boolean;
  selectedItem: TaskBoardItem | null;
  searchInputRef: React.RefObject<TextInput | null>;
  onSelectKey: (key: string | null) => void;
  onCloseDetail: () => void;
  onToggleDetailSidebar: () => void;
  onOpenTask: (item: TaskBoardItem) => void;
}): void {
  const {
    visibleLanes,
    selectedKey,
    detailOpen,
    selectedItem,
    searchInputRef,
    onSelectKey,
    onCloseDetail,
    onToggleDetailSidebar,
    onOpenTask,
  } = input;

  useEffect(() => {
    if (!isWeb || typeof window === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableKeyboardTarget(event.target)) {
        if (event.key === "Escape") (event.target as HTMLElement).blur?.();
        return;
      }

      if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (event.key === "Escape" && (selectedKey || detailOpen)) {
        event.preventDefault();
        onCloseDetail();
        return;
      }
      if (event.key === "]") {
        event.preventDefault();
        onToggleDetailSidebar();
        return;
      }
      if (event.key === "Enter" && selectedItem && !selectedItem.isArchived) {
        event.preventDefault();
        onOpenTask(selectedItem);
        return;
      }

      const moves: Record<string, readonly [number, number]> = {
        j: [1, 0],
        ArrowDown: [1, 0],
        k: [-1, 0],
        ArrowUp: [-1, 0],
        l: [0, 1],
        ArrowRight: [0, 1],
        h: [0, -1],
        ArrowLeft: [0, -1],
      };
      const delta = moves[event.key];
      if (!delta) return;
      event.preventDefault();
      const nextKey = findNextBoardSelectionKey(visibleLanes, selectedKey, delta[0], delta[1]);
      if (nextKey) onSelectKey(nextKey);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    detailOpen,
    onCloseDetail,
    onOpenTask,
    onSelectKey,
    onToggleDetailSidebar,
    searchInputRef,
    selectedItem,
    selectedKey,
    visibleLanes,
  ]);
}

export function TasksBoardScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) {
    return <View style={styles.container} />;
  }
  return <TasksBoardScreenContent />;
}

export function TasksBoardScreenContent(): ReactElement {
  const { t } = useTranslation();
  const { width: viewportWidth } = useWindowDimensions();
  const isCompact = viewportWidth < COMPACT_MOBILE_MAX_WIDTH;
  const isWide = viewportWidth >= WIDE_DOCK_MIN_WIDTH;

  const controller = useTasksBoard();
  const {
    model,
    filters,
    hosts,
    nowMs,
    isRefreshing,
    pendingActions,
    setFilter,
    resetFilters,
    refreshAll,
    openTask,
    openParentTask,
    stopTask,
    markTaskRead,
    archiveTask,
    renameTask,
    respondPermission,
  } = controller;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [detailDockedOpen, setDetailDockedOpen] = useState(false);
  const [mobileLane, setMobileLane] = useState<TaskBoardLaneId>("running");
  const [renameTarget, setRenameTarget] = useState<TaskBoardItem | null>(null);
  const [laneLimits, setLaneLimits] = useState<Record<TaskBoardLaneId, number>>({
    waiting: TASK_BOARD_PAGE_SIZE,
    running: TASK_BOARD_PAGE_SIZE,
    review: TASK_BOARD_PAGE_SIZE,
    done: TASK_BOARD_PAGE_SIZE,
    archived: TASK_BOARD_PAGE_SIZE,
  });

  const searchInputRef = useRef<TextInput | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Pick initial mobile lane with content if default "running" is empty
  const mobileLaneInitializedRef = useRef(false);
  useEffect(() => {
    if (mobileLaneInitializedRef.current || model.summary.visibleTotal === 0) return;
    mobileLaneInitializedRef.current = true;
    const preferred: TaskBoardLaneId[] = ["waiting", "running", "review", "done", "archived"];
    const firstNonEmpty = preferred.find((id) => model.summary[id] > 0);
    if (firstNonEmpty) {
      setMobileLane(firstNonEmpty);
    }
  }, [model.summary]);

  // Keep mobile lane valid when showArchived toggles off
  useEffect(() => {
    if (!filters.showArchived && mobileLane === "archived") {
      setMobileLane("done");
    }
  }, [filters.showArchived, mobileLane]);

  const selectedItem = useMemo(
    () => (selectedKey ? (model.allItemsByKey.get(selectedKey) ?? null) : null),
    [model.allItemsByKey, selectedKey],
  );

  // Compute same-lane prev/next stepping for overlay detail
  const laneStepping = useMemo(() => {
    if (!selectedItem)
      return { prev: null as TaskBoardItem | null, next: null as TaskBoardItem | null };
    const lane = model.visibleLanes.find((l) => l.id === selectedItem.lane);
    if (!lane) return { prev: null, next: null };
    const idx = lane.items.findIndex((entry) => entry.key === selectedItem.key);
    if (idx < 0) return { prev: null, next: null };
    return {
      prev: idx > 0 ? (lane.items[idx - 1] ?? null) : null,
      next: idx + 1 < lane.items.length ? (lane.items[idx + 1] ?? null) : null,
    };
  }, [model.visibleLanes, selectedItem]);

  const handleSelectItem = useCallback(
    (item: TaskBoardItem) => {
      if (selectedKey === item.key && detailDockedOpen) {
        setSelectedKey(null);
        setDetailDockedOpen(false);
        return;
      }
      setSelectedKey(item.key);
      setDetailDockedOpen(true);
    },
    [detailDockedOpen, selectedKey],
  );

  const handleCloseDetail = useCallback(() => {
    setSelectedKey(null);
    setDetailDockedOpen(false);
  }, []);

  const handleToggleDetailSidebar = useCallback(() => {
    setDetailDockedOpen((prev) => !prev);
  }, []);

  const handleLocateTask = useCallback(
    (key: string) => {
      const target = model.allItemsByKey.get(key);
      if (!target) return;
      if (target.lane === "archived" && !filters.showArchived) {
        setFilter("showArchived", true);
      }
      if (isCompact) {
        setMobileLane(target.lane);
      }
      setSelectedKey(target.key);
      setHighlightedKey(target.key);
      setDetailDockedOpen(true);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightedKey(null), 1600);
    },
    [filters.showArchived, isCompact, model.allItemsByKey, setFilter],
  );

  const handleLoadMore = useCallback((laneId: TaskBoardLaneId) => {
    setLaneLimits((prev) => ({
      ...prev,
      [laneId]: prev[laneId] + TASK_BOARD_PAGE_SIZE,
    }));
  }, []);

  const handleStepPrev = useCallback(() => {
    if (laneStepping.prev) setSelectedKey(laneStepping.prev.key);
  }, [laneStepping.prev]);

  const handleStepNext = useCallback(() => {
    if (laneStepping.next) setSelectedKey(laneStepping.next.key);
  }, [laneStepping.next]);

  const handleFilterByProject = useCallback(
    (projectKey: string) => {
      setFilter("projectKey", filters.projectKey === projectKey ? null : projectKey);
    },
    [filters.projectKey, setFilter],
  );

  const handleFilterByProvider = useCallback(
    (provider: string) => {
      setFilter("provider", filters.provider === provider ? null : provider);
    },
    [filters.provider, setFilter],
  );

  const handleToggleHostFilter = useCallback(
    (hostId: string) => {
      setFilter("hostId", filters.hostId === hostId ? "__all__" : hostId);
    },
    [filters.hostId, setFilter],
  );

  const handleRenameSubmit = useCallback(
    async (value: string) => {
      if (!renameTarget) return;
      await renameTask(renameTarget, value);
    },
    [renameTarget, renameTask],
  );
  const handleCloseRename = useCallback(() => setRenameTarget(null), []);

  useBoardKeyboardNavigation({
    visibleLanes: model.visibleLanes,
    selectedKey,
    detailOpen: detailDockedOpen,
    selectedItem,
    searchInputRef,
    onSelectKey: setSelectedKey,
    onCloseDetail: handleCloseDetail,
    onToggleDetailSidebar: handleToggleDetailSidebar,
    onOpenTask: openTask,
  });

  const showHostLabel = hosts.length > 1;
  const activeMobileLane =
    model.visibleLanes.find((lane) => lane.id === mobileLane) ?? model.visibleLanes[0];

  const headerRight = useMemo(
    () => (
      <TasksHeaderRight
        waiting={model.summary.waiting}
        running={model.summary.running}
        review={model.summary.review}
        isRefreshing={isRefreshing}
        showSidebarToggle={isWide}
        detailDockedOpen={detailDockedOpen}
        onRefresh={refreshAll}
        onToggleDetailSidebar={handleToggleDetailSidebar}
      />
    ),
    [
      detailDockedOpen,
      handleToggleDetailSidebar,
      isRefreshing,
      isWide,
      model.summary.review,
      model.summary.running,
      model.summary.waiting,
      refreshAll,
    ],
  );

  const showDockedDetail = isWide && detailDockedOpen;
  const showFloatingDetail = !isWide && !isCompact && selectedItem !== null;
  const showMobileDetail = isCompact && selectedItem !== null;

  return (
    <View style={styles.container} testID="tasks-board-screen">
      <MenuHeader title={t("tasksBoard.title")} rightContent={headerRight} />

      <TasksBoardToolbar
        filters={filters}
        model={model}
        hosts={hosts}
        compact={isCompact}
        searchInputRef={searchInputRef}
        onFilterChange={setFilter}
        onResetFilters={resetFilters}
      />

      {/* Mobile single-lane tab switcher */}
      {isCompact ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.mobileTabsBar}
          contentContainerStyle={styles.mobileTabsContent}
        >
          {model.visibleLanes.map((lane) => (
            <MobileLaneTabButton
              key={lane.id}
              lane={lane}
              active={activeMobileLane?.id === lane.id}
              onPick={setMobileLane}
            />
          ))}
        </ScrollView>
      ) : null}

      {/* Main Board + Detail Area */}
      <View style={styles.workspaceArea}>
        {isCompact && activeMobileLane ? (
          <TaskLaneColumn
            lane={activeMobileLane}
            pageLimit={laneLimits[activeMobileLane.id]}
            nowMs={nowMs}
            selectedKey={selectedKey}
            highlightedKey={highlightedKey}
            compact
            showHostLabel={showHostLabel}
            pendingActions={pendingActions}
            onLoadMore={handleLoadMore}
            onSelect={handleSelectItem}
            onOpen={openTask}
            onOpenParent={openParentTask}
            onLocateTask={handleLocateTask}
            onStop={stopTask}
            onMarkRead={markTaskRead}
            onArchive={archiveTask}
            onRequestRename={setRenameTarget}
            onRespondPermission={respondPermission}
            onFilterByProject={handleFilterByProject}
            onFilterByProvider={handleFilterByProvider}
          />
        ) : null}

        {!isCompact ? (
          <ScrollView
            horizontal
            style={styles.lanesHorizontalScroll}
            contentContainerStyle={styles.lanesRow}
            showsHorizontalScrollIndicator={isWeb}
          >
            {model.visibleLanes.map((lane) => (
              <TaskLaneColumn
                key={lane.id}
                lane={lane}
                pageLimit={laneLimits[lane.id]}
                nowMs={nowMs}
                selectedKey={selectedKey}
                highlightedKey={highlightedKey}
                compact={false}
                showHostLabel={showHostLabel}
                pendingActions={pendingActions}
                onLoadMore={handleLoadMore}
                onSelect={handleSelectItem}
                onOpen={openTask}
                onOpenParent={openParentTask}
                onLocateTask={handleLocateTask}
                onStop={stopTask}
                onMarkRead={markTaskRead}
                onArchive={archiveTask}
                onRequestRename={setRenameTarget}
                onRespondPermission={respondPermission}
                onFilterByProject={handleFilterByProject}
                onFilterByProvider={handleFilterByProvider}
              />
            ))}
          </ScrollView>
        ) : null}

        {/* Docked right detail sidebar on wide screens */}
        {showDockedDetail ? (
          <View style={styles.dockedDetailSidebar}>
            <TaskDetailPanel
              item={selectedItem}
              model={model}
              filters={filters}
              nowMs={nowMs}
              showHostInfo={showHostLabel}
              isOverlay={false}
              pendingActions={pendingActions}
              canStepPrev={Boolean(laneStepping.prev)}
              canStepNext={Boolean(laneStepping.next)}
              onStepPrev={handleStepPrev}
              onStepNext={handleStepNext}
              onClose={handleCloseDetail}
              onOpen={openTask}
              onOpenParent={openParentTask}
              onLocateTask={handleLocateTask}
              onStop={stopTask}
              onMarkRead={markTaskRead}
              onArchive={archiveTask}
              onRequestRename={setRenameTarget}
              onRespondPermission={respondPermission}
              onToggleHostFilter={handleToggleHostFilter}
              onToggleProviderFilter={handleFilterByProvider}
              onToggleProjectFilter={handleFilterByProject}
            />
          </View>
        ) : null}

        {/* Floating right drawer on medium screens (720–1079px) */}
        {showFloatingDetail ? (
          <View style={styles.overlayLayer}>
            <Pressable style={styles.overlayBackdrop} onPress={handleCloseDetail} />
            <View style={styles.floatingDetailDrawer}>
              <TaskDetailPanel
                item={selectedItem}
                model={model}
                filters={filters}
                nowMs={nowMs}
                showHostInfo={showHostLabel}
                isOverlay
                pendingActions={pendingActions}
                canStepPrev={Boolean(laneStepping.prev)}
                canStepNext={Boolean(laneStepping.next)}
                onStepPrev={handleStepPrev}
                onStepNext={handleStepNext}
                onClose={handleCloseDetail}
                onOpen={openTask}
                onOpenParent={openParentTask}
                onLocateTask={handleLocateTask}
                onStop={stopTask}
                onMarkRead={markTaskRead}
                onArchive={archiveTask}
                onRequestRename={setRenameTarget}
                onRespondPermission={respondPermission}
                onToggleHostFilter={handleToggleHostFilter}
                onToggleProviderFilter={handleFilterByProvider}
                onToggleProjectFilter={handleFilterByProject}
              />
            </View>
          </View>
        ) : null}

        {/* Full overlay sheet on mobile (< 720px) */}
        {showMobileDetail ? (
          <View style={styles.mobileDetailOverlay}>
            <TaskDetailPanel
              item={selectedItem}
              model={model}
              filters={filters}
              nowMs={nowMs}
              showHostInfo={showHostLabel}
              isOverlay
              pendingActions={pendingActions}
              canStepPrev={Boolean(laneStepping.prev)}
              canStepNext={Boolean(laneStepping.next)}
              onStepPrev={handleStepPrev}
              onStepNext={handleStepNext}
              onClose={handleCloseDetail}
              onOpen={openTask}
              onOpenParent={openParentTask}
              onLocateTask={handleLocateTask}
              onStop={stopTask}
              onMarkRead={markTaskRead}
              onArchive={archiveTask}
              onRequestRename={setRenameTarget}
              onRespondPermission={respondPermission}
              onToggleHostFilter={handleToggleHostFilter}
              onToggleProviderFilter={handleFilterByProvider}
              onToggleProjectFilter={handleFilterByProject}
              onSelectLane={setMobileLane}
            />
          </View>
        ) : null}
      </View>

      <AdaptiveRenameModal
        visible={renameTarget !== null}
        title={t("tasksBoard.renameModal.title")}
        initialValue={renameTarget?.title ?? ""}
        placeholder={t("tasksBoard.renameModal.placeholder")}
        submitLabel={t("common.actions.save")}
        onClose={handleCloseRename}
        onSubmit={handleRenameSubmit}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  summaryPills: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginRight: 2,
  },
  summaryPillWarning: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9999,
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(245, 158, 11, 0.16)" : "rgba(245, 158, 11, 0.12)",
  },
  summaryTextWarning: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
    color: theme.colors.statusWarning,
  },
  summaryPillNeutral: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9999,
    backgroundColor: theme.colors.surface2,
  },
  summaryTextNeutral: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  summaryPillSuccess: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9999,
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(34, 197, 94, 0.16)" : "rgba(34, 197, 94, 0.12)",
  },
  summaryTextSuccess: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
    color: theme.colors.statusSuccess,
  },
  headerIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  headerIconBtnHover: {
    backgroundColor: theme.colors.surface2,
  },
  headerIconBtnActive: {
    backgroundColor: theme.colors.surface2,
  },
  workspaceArea: {
    flex: 1,
    flexDirection: "row",
    position: "relative",
    minHeight: 0,
  },
  lanesHorizontalScroll: {
    flex: 1,
    minWidth: 0,
  },
  lanesRow: {
    flexDirection: "row",
    alignItems: "stretch",
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 10,
    minWidth: "100%",
    height: "100%",
  },
  laneColumn: {
    flex: 1,
    minWidth: 240,
    maxWidth: 400,
    height: "100%",
    minHeight: 0,
    borderRadius: theme.borderRadius.xl,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor:
      theme.colorScheme === "dark" ? "rgba(255, 255, 255, 0.015)" : "rgba(0, 0, 0, 0.015)",
    overflow: "hidden",
    flexDirection: "column",
  },
  mobileLaneWrap: {
    flex: 1,
  },
  laneHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  laneHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  laneTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: theme.colors.foreground,
  },
  laneCountPill: {
    minWidth: 22,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 9999,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
  },
  laneCountText: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: theme.fontFamily.mono,
    fontWeight: "600",
    color: theme.colors.foregroundMuted,
  },
  laneScroll: {
    flex: 1,
  },
  laneListContent: {
    padding: 10,
    gap: 9,
    paddingBottom: 24,
  },
  laneEmptyCard: {
    paddingVertical: 28,
    paddingHorizontal: 16,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  laneEmptyText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.foregroundExtraMuted,
    textAlign: "center",
  },
  loadMoreBtn: {
    paddingVertical: 9,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    alignItems: "center",
  },
  loadMoreText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    color: theme.colors.foregroundMuted,
  },
  hiddenHintText: {
    fontSize: 11,
    lineHeight: 15,
    color: theme.colors.foregroundExtraMuted,
    textAlign: "center",
    paddingVertical: 4,
  },
  mobileTabsBar: {
    flexGrow: 0,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  mobileTabsContent: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  mobileTab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9999,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  mobileTabActive: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  mobileTabLabel: {
    fontSize: 12,
    lineHeight: 16,
    color: theme.colors.foregroundMuted,
  },
  mobileTabLabelActive: {
    color: theme.colors.foreground,
    fontWeight: "600",
  },
  mobileTabCount: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundExtraMuted,
  },
  mobileTabCountActive: {
    color: theme.colors.foreground,
  },
  dockedDetailSidebar: {
    width: 368,
    flexShrink: 0,
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  overlayLayer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  overlayBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.28)",
  },
  floatingDetailDrawer: {
    width: 390,
    maxWidth: "86%",
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    ...theme.shadow.lg,
  },
  mobileDetailOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.surface0,
  },
}));
