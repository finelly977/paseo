import { memo, useCallback, useMemo, useState, type RefObject } from "react";
import { Pressable, Text, TextInput, View, type PressableStateCallbackType } from "react-native";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArrowUpDown,
  ChevronDown,
  EyeOff,
  FolderGit2,
  GitFork,
  RotateCcw,
  Search,
  Server,
  SlidersHorizontal,
  X,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ModelProviderGlyph } from "@/components/model-provider-glyph";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import type { HostProfile } from "@/types/host-connection";
import type { Theme } from "@/styles/theme";
import type {
  TaskBoardFacetOption,
  TaskBoardFilters,
  TaskBoardModel,
  TaskBoardSortKey,
  TaskCompletedWindow,
} from "./model";

const ThemedSearch = withUnistyles(Search);
const ThemedX = withUnistyles(X);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedServer = withUnistyles(Server);
const ThemedFolderGit2 = withUnistyles(FolderGit2);
const ThemedArrowUpDown = withUnistyles(ArrowUpDown);
const ThemedGitFork = withUnistyles(GitFork);
const ThemedArchive = withUnistyles(Archive);
const ThemedEyeOff = withUnistyles(EyeOff);
const ThemedRotateCcw = withUnistyles(RotateCcw);
const ThemedSlidersHorizontal = withUnistyles(SlidersHorizontal);
const ThemedTextInput = withUnistyles(TextInput);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const extraMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const placeholderColorMapping = (theme: Theme) => ({
  placeholderTextColor: theme.colors.foregroundExtraMuted,
});

const SORT_KEYS: readonly TaskBoardSortKey[] = [
  "default",
  "updated",
  "created",
  "duration",
  "context",
  "project",
  "title",
];

const WINDOW_KEYS: readonly TaskCompletedWindow[] = ["24h", "7d", "all"];

function getSortLabelKey(sortBy: TaskBoardSortKey): string {
  switch (sortBy) {
    case "default":
      return "tasksBoard.sort.default";
    case "updated":
      return "tasksBoard.sort.updated";
    case "created":
      return "tasksBoard.sort.created";
    case "duration":
      return "tasksBoard.sort.duration";
    case "context":
      return "tasksBoard.sort.context";
    case "project":
      return "tasksBoard.sort.project";
    case "title":
      return "tasksBoard.sort.title";
  }
}

function FilterMenuOption({
  option,
  selected,
  onPick,
  testIDPrefix,
}: {
  option: TaskBoardFacetOption;
  selected: boolean;
  onPick: (id: string) => void;
  testIDPrefix: string;
}) {
  const handleSelect = useCallback(() => onPick(option.id), [onPick, option.id]);
  return (
    <DropdownMenuItem
      selected={selected}
      onSelect={handleSelect}
      testID={`${testIDPrefix}-${option.id}`}
    >
      {`${option.label} (${option.count})`}
    </DropdownMenuItem>
  );
}

function HostMenuOption({
  host,
  count,
  selected,
  onPick,
}: {
  host: HostProfile;
  count: number;
  selected: boolean;
  onPick: (serverId: string) => void;
}) {
  const handleSelect = useCallback(() => onPick(host.serverId), [host.serverId, onPick]);
  return (
    <DropdownMenuItem
      selected={selected}
      onSelect={handleSelect}
      testID={`tasks-host-filter-${host.serverId}`}
    >
      {count > 0 ? `${host.label} (${count})` : host.label}
    </DropdownMenuItem>
  );
}

function HostFilterDropdown({
  hosts,
  facets,
  value,
  onChange,
}: {
  hosts: readonly HostProfile[];
  facets: readonly TaskBoardFacetOption[];
  value: string;
  onChange: (hostId: string) => void;
}) {
  const { t } = useTranslation();
  const isFiltered = value !== "__all__";
  const selectAll = useCallback(() => onChange("__all__"), [onChange]);
  const countByHostId = useMemo(
    () => new Map(facets.map((entry) => [entry.id, entry.count])),
    [facets],
  );
  const currentLabel = useMemo(() => {
    if (!isFiltered) return t("tasksBoard.filters.allHosts");
    return hosts.find((host) => host.serverId === value)?.label ?? value;
  }, [hosts, isFiltered, t, value]);
  const triggerStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.filterPill,
      isFiltered && styles.filterPillActive,
      (hovered || pressed) && styles.filterPillHover,
    ],
    [isFiltered],
  );

  return (
    <DropdownMenu compact selectionCloseScope="current">
      <DropdownMenuTrigger style={triggerStyle} testID="tasks-host-filter-trigger">
        <ThemedServer
          size={12}
          uniProps={isFiltered ? foregroundColorMapping : mutedColorMapping}
        />
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.filterPillText, isFiltered && styles.filterPillTextActive]}
        >
          {currentLabel}
        </Text>
        <ThemedChevronDown
          size={11}
          uniProps={isFiltered ? foregroundColorMapping : mutedColorMapping}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" width={200} maxHeight={260} scrollable>
        <DropdownMenuItem
          selected={!isFiltered}
          onSelect={selectAll}
          testID="tasks-host-filter-all"
        >
          {t("tasksBoard.filters.allHosts")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {hosts.map((host) => (
          <HostMenuOption
            key={host.serverId}
            host={host}
            count={countByHostId.get(host.serverId) ?? 0}
            selected={value === host.serverId}
            onPick={onChange}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SortMenuOption({
  sortKey,
  label,
  selected,
  onPick,
}: {
  sortKey: TaskBoardSortKey;
  label: string;
  selected: boolean;
  onPick: (key: TaskBoardSortKey) => void;
}) {
  const handleSelect = useCallback(() => onPick(sortKey), [onPick, sortKey]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect} testID={`tasks-sort-${sortKey}`}>
      {label}
    </DropdownMenuItem>
  );
}

function WindowTab({
  windowKey,
  label,
  active,
  onSelect,
}: {
  windowKey: TaskCompletedWindow;
  label: string;
  active: boolean;
  onSelect: (window: TaskCompletedWindow) => void;
}) {
  const handlePress = useCallback(() => onSelect(windowKey), [onSelect, windowKey]);
  const tabStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.windowTab,
      active && styles.windowTabActive,
      !active && (hovered || pressed) && styles.windowTabHover,
    ],
    [active],
  );
  return (
    <Pressable onPress={handlePress} style={tabStyle} testID={`tasks-window-${windowKey}`}>
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        style={[styles.windowTabText, active && styles.windowTabTextActive]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function WindowSwitcher({
  value,
  onChange,
}: {
  value: TaskCompletedWindow;
  onChange: (window: TaskCompletedWindow) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.windowGroup} testID="tasks-window-control">
      {WINDOW_KEYS.map((key) => (
        <WindowTab
          key={key}
          windowKey={key}
          label={key === "all" ? t("tasksBoard.filters.windowAll") : key}
          active={value === key}
          onSelect={onChange}
        />
      ))}
    </View>
  );
}

function ProviderFilterDropdown({
  options,
  value,
  onChange,
}: {
  options: readonly TaskBoardFacetOption[];
  value: string | null;
  onChange: (provider: string | null) => void;
}) {
  const { t } = useTranslation();
  const clearProvider = useCallback(() => onChange(null), [onChange]);
  const currentLabel = useMemo(() => {
    if (!value) return t("tasksBoard.filters.allProviders");
    return options.find((opt) => opt.id === value)?.label ?? value;
  }, [options, t, value]);
  const triggerStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.filterPill,
      Boolean(value) && styles.filterPillActive,
      (hovered || pressed) && styles.filterPillHover,
    ],
    [value],
  );

  return (
    <DropdownMenu compact selectionCloseScope="current">
      <DropdownMenuTrigger style={triggerStyle} testID="tasks-provider-filter-trigger">
        {value ? <ModelProviderGlyph provider={value} size={12} /> : null}
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.filterPillText, Boolean(value) && styles.filterPillTextActive]}
        >
          {currentLabel}
        </Text>
        <ThemedChevronDown
          size={11}
          uniProps={value ? foregroundColorMapping : mutedColorMapping}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" width={200} maxHeight={260} scrollable>
        <DropdownMenuItem
          selected={value === null}
          onSelect={clearProvider}
          testID="tasks-provider-filter-all"
        >
          {t("tasksBoard.filters.allProviders")}
        </DropdownMenuItem>
        {options.length > 0 ? <DropdownMenuSeparator /> : null}
        {options.map((opt) => (
          <FilterMenuOption
            key={opt.id}
            option={opt}
            selected={value === opt.id}
            onPick={onChange}
            testIDPrefix="tasks-provider-filter"
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProjectFilterDropdown({
  options,
  value,
  onChange,
}: {
  options: readonly TaskBoardFacetOption[];
  value: string | null;
  onChange: (projectKey: string | null) => void;
}) {
  const { t } = useTranslation();
  const clearProject = useCallback(() => onChange(null), [onChange]);
  const currentLabel = useMemo(() => {
    if (!value) return t("tasksBoard.filters.allProjects");
    return options.find((opt) => opt.id === value)?.label ?? value;
  }, [options, t, value]);
  const triggerStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.filterPill,
      Boolean(value) && styles.filterPillActive,
      (hovered || pressed) && styles.filterPillHover,
    ],
    [value],
  );

  return (
    <DropdownMenu compact selectionCloseScope="current">
      <DropdownMenuTrigger style={triggerStyle} testID="tasks-project-filter-trigger">
        <ThemedFolderGit2 size={12} uniProps={value ? foregroundColorMapping : mutedColorMapping} />
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.filterPillText, Boolean(value) && styles.filterPillTextActive]}
        >
          {currentLabel}
        </Text>
        <ThemedChevronDown
          size={11}
          uniProps={value ? foregroundColorMapping : mutedColorMapping}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" width={220} maxHeight={280} scrollable>
        <DropdownMenuItem
          selected={value === null}
          onSelect={clearProject}
          testID="tasks-project-filter-all"
        >
          {t("tasksBoard.filters.allProjects")}
        </DropdownMenuItem>
        {options.length > 0 ? <DropdownMenuSeparator /> : null}
        {options.map((opt) => (
          <FilterMenuOption
            key={opt.id}
            option={opt}
            selected={value === opt.id}
            onPick={onChange}
            testIDPrefix="tasks-project-filter"
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SortDropdown({
  value,
  onChange,
}: {
  value: TaskBoardSortKey;
  onChange: (sortBy: TaskBoardSortKey) => void;
}) {
  const { t } = useTranslation();
  const triggerStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.filterPill,
      value !== "default" && styles.filterPillActive,
      (hovered || pressed) && styles.filterPillHover,
    ],
    [value],
  );

  return (
    <DropdownMenu compact selectionCloseScope="current">
      <DropdownMenuTrigger style={triggerStyle} testID="tasks-sort-trigger">
        <ThemedArrowUpDown
          size={12}
          uniProps={value !== "default" ? foregroundColorMapping : mutedColorMapping}
        />
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.filterPillText, value !== "default" && styles.filterPillTextActive]}
        >
          {t(getSortLabelKey(value))}
        </Text>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" width={180}>
        <DropdownMenuLabel>{t("tasksBoard.filters.sortBy")}</DropdownMenuLabel>
        {SORT_KEYS.map((key) => (
          <SortMenuOption
            key={key}
            sortKey={key}
            label={t(getSortLabelKey(key))}
            selected={value === key}
            onPick={onChange}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ToggleChip({
  active,
  label,
  iconKind,
  onPress,
  testID,
}: {
  active: boolean;
  label: string;
  iconKind: "subtasks" | "archived" | "empty";
  onPress: () => void;
  testID: string;
}) {
  const chipStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.toggleChip,
      active && styles.toggleChipActive,
      (hovered || pressed) && styles.filterPillHover,
    ],
    [active],
  );
  const iconMapping = active ? foregroundColorMapping : mutedColorMapping;

  return (
    <Pressable onPress={onPress} style={chipStyle} testID={testID}>
      {iconKind === "subtasks" ? <ThemedGitFork size={12} uniProps={iconMapping} /> : null}
      {iconKind === "archived" ? <ThemedArchive size={12} uniProps={iconMapping} /> : null}
      {iconKind === "empty" ? <ThemedEyeOff size={12} uniProps={iconMapping} /> : null}
      <Text
        dataSet={COMPACT_LABEL_DATASET}
        numberOfLines={1}
        style={[styles.toggleChipText, active && styles.toggleChipTextActive]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export interface TasksBoardToolbarProps {
  filters: TaskBoardFilters;
  model: TaskBoardModel;
  hosts: readonly HostProfile[];
  compact: boolean;
  searchInputRef: RefObject<TextInput | null>;
  onFilterChange: <K extends keyof TaskBoardFilters>(key: K, value: TaskBoardFilters[K]) => void;
  onResetFilters: () => void;
}

export const TasksBoardToolbar = memo(function TasksBoardToolbar({
  filters,
  model,
  hosts,
  compact,
  searchInputRef,
  onFilterChange,
  onResetFilters,
}: TasksBoardToolbarProps) {
  const { t } = useTranslation();
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const handleQueryChange = useCallback(
    (text: string) => onFilterChange("query", text),
    [onFilterChange],
  );
  const handleClearQuery = useCallback(() => onFilterChange("query", ""), [onFilterChange]);
  const handleHostChange = useCallback(
    (hostId: string) => onFilterChange("hostId", hostId),
    [onFilterChange],
  );
  const handleProviderChange = useCallback(
    (provider: string | null) => onFilterChange("provider", provider),
    [onFilterChange],
  );
  const handleProjectChange = useCallback(
    (projectKey: string | null) => onFilterChange("projectKey", projectKey),
    [onFilterChange],
  );
  const handleWindowChange = useCallback(
    (window: TaskCompletedWindow) => onFilterChange("completedWindow", window),
    [onFilterChange],
  );
  const handleSortChange = useCallback(
    (sortBy: TaskBoardSortKey) => onFilterChange("sortBy", sortBy),
    [onFilterChange],
  );
  const handleToggleSubtasks = useCallback(
    () => onFilterChange("showSubtasks", !filters.showSubtasks),
    [filters.showSubtasks, onFilterChange],
  );
  const handleToggleArchived = useCallback(
    () => onFilterChange("showArchived", !filters.showArchived),
    [filters.showArchived, onFilterChange],
  );
  const handleToggleHideEmpty = useCallback(
    () => onFilterChange("hideEmptyLanes", !filters.hideEmptyLanes),
    [filters.hideEmptyLanes, onFilterChange],
  );
  const handleToggleMobileFilters = useCallback(() => setMobileFiltersOpen((prev) => !prev), []);

  const showHostFilter = hosts.length > 1;
  const activeFilterBadgeCount =
    (filters.hostId !== "__all__" ? 1 : 0) +
    (filters.provider ? 1 : 0) +
    (filters.projectKey ? 1 : 0);

  return (
    <View style={styles.toolbarWrap}>
      <View style={styles.primaryRow}>
        {/* Search Input */}
        <View style={[styles.searchBox, compact && styles.searchBoxCompact]}>
          <ThemedSearch size={13} uniProps={extraMutedColorMapping} />
          <ThemedTextInput
            ref={searchInputRef}
            value={filters.query}
            onChangeText={handleQueryChange}
            placeholder={t("tasksBoard.filters.searchPlaceholder")}
            style={styles.searchInput}
            uniProps={placeholderColorMapping}
            autoCapitalize="none"
            autoCorrect={false}
            testID="tasks-search-input"
          />
          {filters.query.length > 0 ? (
            <Pressable
              onPress={handleClearQuery}
              style={styles.searchClearBtn}
              testID="tasks-search-clear"
            >
              <ThemedX size={12} uniProps={mutedColorMapping} />
            </Pressable>
          ) : null}
        </View>

        {compact ? (
          <View style={styles.compactRightGroup}>
            <ToggleChip
              active={filters.showArchived}
              label={t("tasksBoard.lanes.archived")}
              iconKind="archived"
              onPress={handleToggleArchived}
              testID="tasks-toggle-archived"
            />
            <Pressable
              onPress={handleToggleMobileFilters}
              style={[
                styles.filterPill,
                (mobileFiltersOpen || activeFilterBadgeCount > 0) && styles.filterPillActive,
              ]}
              testID="tasks-mobile-filters-toggle"
            >
              <ThemedSlidersHorizontal
                size={13}
                uniProps={
                  mobileFiltersOpen || activeFilterBadgeCount > 0
                    ? foregroundColorMapping
                    : mutedColorMapping
                }
              />
              {activeFilterBadgeCount > 0 ? (
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.filterPillTextActive}>
                  {activeFilterBadgeCount}
                </Text>
              ) : null}
            </Pressable>
          </View>
        ) : (
          <View style={styles.desktopControls}>
            {showHostFilter ? (
              <HostFilterDropdown
                hosts={hosts}
                facets={model.facets.hosts}
                value={filters.hostId}
                onChange={handleHostChange}
              />
            ) : null}
            <ProviderFilterDropdown
              options={model.facets.providers}
              value={filters.provider}
              onChange={handleProviderChange}
            />
            <ProjectFilterDropdown
              options={model.facets.projects}
              value={filters.projectKey}
              onChange={handleProjectChange}
            />
            <View style={styles.controlDivider} />
            <WindowSwitcher value={filters.completedWindow} onChange={handleWindowChange} />
            <SortDropdown value={filters.sortBy} onChange={handleSortChange} />
            <ToggleChip
              active={filters.showSubtasks}
              label={t("tasksBoard.filters.subtasks")}
              iconKind="subtasks"
              onPress={handleToggleSubtasks}
              testID="tasks-toggle-subtasks"
            />
            <ToggleChip
              active={filters.showArchived}
              label={t("tasksBoard.lanes.archived")}
              iconKind="archived"
              onPress={handleToggleArchived}
              testID="tasks-toggle-archived"
            />
            <ToggleChip
              active={filters.hideEmptyLanes}
              label={t("tasksBoard.filters.hideEmpty")}
              iconKind="empty"
              onPress={handleToggleHideEmpty}
              testID="tasks-toggle-hide-empty"
            />
            {model.hasActiveFilters ? (
              <Pressable
                onPress={onResetFilters}
                style={styles.resetBtn}
                testID="tasks-reset-filters"
              >
                <ThemedRotateCcw size={11} uniProps={mutedColorMapping} />
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.resetBtnText}>
                  {t("tasksBoard.filters.clear")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        )}
      </View>

      {/* Expandable drawer row on compact mobile/narrow widths */}
      {compact && mobileFiltersOpen ? (
        <View style={styles.mobileDrawer} testID="tasks-mobile-filters-drawer">
          <View style={styles.mobileDrawerRow}>
            {showHostFilter ? (
              <HostFilterDropdown
                hosts={hosts}
                facets={model.facets.hosts}
                value={filters.hostId}
                onChange={handleHostChange}
              />
            ) : null}
            <ProviderFilterDropdown
              options={model.facets.providers}
              value={filters.provider}
              onChange={handleProviderChange}
            />
            <ProjectFilterDropdown
              options={model.facets.projects}
              value={filters.projectKey}
              onChange={handleProjectChange}
            />
          </View>
          <View style={styles.mobileDrawerRow}>
            <WindowSwitcher value={filters.completedWindow} onChange={handleWindowChange} />
            <SortDropdown value={filters.sortBy} onChange={handleSortChange} />
            <ToggleChip
              active={filters.showSubtasks}
              label={t("tasksBoard.filters.subtasks")}
              iconKind="subtasks"
              onPress={handleToggleSubtasks}
              testID="tasks-toggle-subtasks"
            />
            {model.hasActiveFilters ? (
              <Pressable onPress={onResetFilters} style={styles.resetBtn}>
                <ThemedRotateCcw size={11} uniProps={mutedColorMapping} />
                <Text dataSet={COMPACT_LABEL_DATASET} style={styles.resetBtnText}>
                  {t("tasksBoard.filters.clear")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  toolbarWrap: {
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: 14,
    paddingVertical: 9,
    gap: 8,
  },
  primaryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 28,
    width: 210,
    paddingHorizontal: 9,
    borderRadius: 6,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  searchBoxCompact: {
    flex: 1,
    width: undefined,
    minWidth: 140,
  },
  searchInput: {
    flex: 1,
    fontSize: 12,
    color: theme.colors.foreground,
    paddingVertical: 0,
    minWidth: 0,
  },
  searchClearBtn: {
    width: 18,
    height: 18,
    borderRadius: 9999,
    alignItems: "center",
    justifyContent: "center",
  },
  desktopControls: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    flex: 1,
  },
  compactRightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  controlDivider: {
    width: 1,
    height: 16,
    backgroundColor: theme.colors.border,
    marginHorizontal: 2,
  },
  filterPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 28,
    paddingHorizontal: 9,
    borderRadius: 6,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    maxWidth: 180,
  },
  filterPillActive: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  filterPillHover: {
    backgroundColor: theme.colors.surface2,
  },
  filterPillText: {
    fontSize: 12,
    lineHeight: 16,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  filterPillTextActive: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    color: theme.colors.foreground,
    flexShrink: 1,
  },
  windowGroup: {
    flexDirection: "row",
    alignItems: "center",
    height: 28,
    padding: 2,
    borderRadius: 6,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    gap: 2,
  },
  windowTab: {
    height: 22,
    paddingHorizontal: 8,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  windowTabActive: {
    backgroundColor: theme.colors.surface3,
  },
  windowTabHover: {
    backgroundColor: theme.colors.surface2,
  },
  windowTabText: {
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.colors.foregroundMuted,
  },
  windowTabTextActive: {
    color: theme.colors.foreground,
    fontWeight: "600",
  },
  toggleChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  toggleChipActive: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  toggleChipText: {
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.colors.foregroundMuted,
  },
  toggleChipTextActive: {
    color: theme.colors.foreground,
    fontWeight: "500",
  },
  resetBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  resetBtnText: {
    fontSize: 11.5,
    lineHeight: 15,
    color: theme.colors.foregroundMuted,
  },
  mobileDrawer: {
    paddingTop: 6,
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    gap: 8,
  },
  mobileDrawerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
}));
