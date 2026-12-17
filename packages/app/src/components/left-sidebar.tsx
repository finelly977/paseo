import { router, usePathname, type Href } from "expo-router";
import {
  Calendar,
  Columns3,
  FolderPlus,
  History,
  Home,
  Puzzle,
  Search,
  Server,
  Settings,
  SquarePen,
  X,
} from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Pressable,
  StyleSheet as RNStyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import { Gesture } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { resolveDesktopSidebarWidth } from "@/components/desktop-sidebar-layout";
import { HostPicker } from "@/components/hosts/host-picker";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import {
  SidebarDisplayPreferencesMenu,
  SidebarHostFilterMenu,
} from "@/components/sidebar/sidebar-display-preferences-menu";
import { SidebarRunningFilterButton } from "@/components/sidebar/sidebar-running-filter-button";
import { SidebarHelpMenu } from "@/components/sidebar/sidebar-help-menu";
import { sidebarUtilityStyle } from "@/components/sidebar/sidebar-utility-control";
import { SidebarResizeHandle } from "@/components/sidebar-resize-handle";
import { Button } from "@/components/ui/button";
import { Shortcut } from "@/components/ui/shortcut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HEADER_INNER_HEIGHT, useIsCompactFormFactor } from "@/constants/layout";
import { useOpenAddProject } from "@/hooks/use-open-add-project";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { useHostFeature } from "@/runtime/host-features";
import {
  type SidebarProjectEntry,
  type SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarModel } from "@/components/sidebar/sidebar-model";
import { RetainedPanelActivity } from "@/components/retained-panel";
import type { StatusGroup } from "@/hooks/sidebar-status-view-model";
import type { PinnedSidebarGroups } from "@/hooks/use-sidebar-pins";
import { type SidebarGroupMode, useSidebarViewStore } from "@/stores/sidebar-view-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useHosts } from "@/runtime/host-runtime";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { useSessionStore } from "@/stores/session-store";
import { deriveTaskBoardBadgeCounts } from "@/tasks-board/model";
import { usePanelStore } from "@/stores/panel-store";
import { useOwnsWindowChromeCorner, WindowChromeSafeArea } from "@/utils/desktop-window";
import { useCloseAgentListGesture } from "@/mobile-panels/gestures";
import { MobilePanelOverlay } from "@/mobile-panels/presentation";
import {
  buildOpenProjectRoute,
  buildNewWorkspaceRoute,
  buildSchedulesRoute,
  buildSessionsRoute,
  buildTasksRoute,
  buildSettingsAddHostRoute,
  buildSettingsHostSectionRoute,
  buildSettingsRoute,
} from "@/utils/host-routes";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { MOTION_PRESS_SCALE } from "@/styles/motion";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { SidebarAgentListSkeleton } from "./sidebar-agent-list-skeleton";
import { SidebarCalloutSlot } from "./sidebar-callout-slot";
import { SidebarWorkspaceList } from "./sidebar-workspace-list";
import { PluginSidebarItems } from "@/plugins";

type SidebarIconTone = "foreground" | "muted";

interface SidebarIconProps {
  icon: typeof FolderPlus;
  size: number;
  strokeWidth?: number;
  tone: SidebarIconTone;
  foregroundColor: string;
  mutedColor: string;
}

function SidebarIcon({
  icon: Icon,
  size,
  strokeWidth,
  tone,
  foregroundColor,
  mutedColor,
}: SidebarIconProps) {
  return (
    <Icon
      size={size}
      strokeWidth={strokeWidth}
      color={tone === "foreground" ? foregroundColor : mutedColor}
    />
  );
}

const ThemedSidebarIcon = withUnistyles(SidebarIcon);
const sidebarIconColorMapping = (theme: Theme) => ({
  foregroundColor: theme.colors.foregroundSidebar,
  mutedColor: theme.colors.foregroundMuted,
});

interface SidebarSharedProps {
  statusGroups: StatusGroup[];
  pinnedGroups: PinnedSidebarGroups;
  projects: SidebarProjectEntry[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByKey: Map<string, string>;
  isInitialLoad: boolean;
  isRevalidating: boolean;
  isManualRefresh: boolean;
  groupMode: SidebarGroupMode;
  runningOnly: boolean;
  runningWorkspaces: readonly SidebarWorkspaceEntry[];
  collapsedProjectKeys: ReadonlySet<string>;
  shortcutIndexByWorkspaceKey: Map<string, number>;
  toggleProjectCollapsed: (projectKey: string) => void;
  handleRefresh: () => void;
  handleOpenProject: () => void;
  handleHome: () => void;
  handleSettings: () => void;
  labels: SidebarLabels;
  newWorkspaceKeys: ShortcutKey[][] | null;
  handleAddHost: () => void;
  handleOpenHostSettings: (serverId: string) => void;
}

interface SidebarLabels {
  addProject: string;
  newWorkspace: string;
  hosts: string;
  home: string;
  settings: string;
  sessions: string;
  schedules: string;
  tasks: string;
  plugins: string;
  closeSidebar: string;
}

interface MobileSidebarProps extends SidebarSharedProps {
  insetsTop: number;
  insetsBottom: number;
  closeSidebar: () => void;
  handleViewMoreNavigate: () => void;
  handleViewSchedulesNavigate: () => void;
  handleViewTasksNavigate: () => void;
}

interface DesktopSidebarProps extends SidebarSharedProps {
  insetsTop: number;
  active: boolean;
  handleViewMore: () => void;
  handleViewSchedules: () => void;
  handleViewTasks: () => void;
}

export const LeftSidebar = memo(function LeftSidebar({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const isCompactLayout = useIsCompactFormFactor();
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);

  const {
    projects,
    workspaceEntriesByKey,
    projectNamesByKey,
    isInitialLoad,
    isRevalidating,
    refreshAll,
    statusGroups,
    pinnedGroups,
    collapsedProjectKeys,
    toggleProjectCollapsed,
    groupMode,
    runningOnly,
    runningWorkspaces,
    shortcutModel,
  } = useSidebarModel();
  const { shortcutIndexByWorkspaceKey } = shortcutModel;

  const [isManualRefresh, setIsManualRefresh] = useState(false);

  const handleRefresh = useCallback(() => {
    setIsManualRefresh(true);
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!isRevalidating && isManualRefresh) {
      setIsManualRefresh(false);
    }
  }, [isRevalidating, isManualRefresh]);

  const openProjectPicker = useOpenAddProject();

  const handleOpenProjectMobile = useCallback(() => {
    showMobileAgent();
    void openProjectPicker();
  }, [showMobileAgent, openProjectPicker]);

  const handleOpenProjectDesktop = useCallback(() => {
    void openProjectPicker();
  }, [openProjectPicker]);

  const handleSettingsMobile = useCallback(() => {
    showMobileAgent();
    router.push(buildSettingsRoute());
  }, [showMobileAgent]);

  const handleSettingsDesktop = useCallback(() => {
    router.push(buildSettingsRoute());
  }, []);

  const handleAddHostMobile = useCallback(() => {
    showMobileAgent();
    router.push(buildSettingsAddHostRoute(Date.now()));
  }, [showMobileAgent]);

  const handleAddHostDesktop = useCallback(() => {
    router.push(buildSettingsAddHostRoute(Date.now()));
  }, []);

  const handleOpenHostSettingsMobile = useCallback(
    (serverId: string) => {
      showMobileAgent();
      router.push(buildSettingsHostSectionRoute(serverId, "connections"));
    },
    [showMobileAgent],
  );

  const handleOpenHostSettingsDesktop = useCallback((serverId: string) => {
    router.push(buildSettingsHostSectionRoute(serverId, "connections"));
  }, []);

  const handleHomeMobile = useCallback(() => {
    showMobileAgent();
    router.push(buildOpenProjectRoute());
  }, [showMobileAgent]);

  const handleHomeDesktop = useCallback(() => {
    router.push(buildOpenProjectRoute());
  }, []);

  const handleViewMoreNavigate = useCallback(() => {
    router.push(buildSessionsRoute());
  }, []);

  const handleViewSchedulesNavigate = useCallback(() => {
    router.push(buildSchedulesRoute());
  }, []);

  const handleViewTasksNavigate = useCallback(() => {
    router.push(buildTasksRoute() as Href);
  }, []);

  const newWorkspaceKeys = useShortcutKeys("new-workspace");
  const labels = useMemo(
    (): SidebarLabels => ({
      addProject: t("sidebar.actions.addProject"),
      newWorkspace: t("sidebar.actions.newWorkspace"),
      hosts: t("sidebar.actions.hosts"),
      home: t("sidebar.actions.home"),
      settings: t("sidebar.actions.settings"),
      tasks: t("sidebar.sections.tasks"),
      sessions: t("sidebar.sections.sessions"),
      schedules: t("sidebar.sections.schedules"),
      plugins: t("sidebar.sections.plugins"),
      closeSidebar: t("sidebar.actions.closeSidebar"),
    }),
    [t],
  );

  const sharedProps = {
    statusGroups,
    pinnedGroups,
    projects,
    workspaceEntriesByKey,
    projectNamesByKey,
    isInitialLoad,
    isRevalidating,
    isManualRefresh,
    groupMode,
    runningOnly,
    runningWorkspaces,
    collapsedProjectKeys,
    shortcutIndexByWorkspaceKey,
    toggleProjectCollapsed,
    handleRefresh,
    labels,
    newWorkspaceKeys,
  };

  if (isCompactLayout) {
    return (
      <RetainedPanelActivity active={active}>
        <MobileSidebar
          {...sharedProps}
          insetsTop={insets.top}
          insetsBottom={insets.bottom}
          closeSidebar={showMobileAgent}
          handleOpenProject={handleOpenProjectMobile}
          handleHome={handleHomeMobile}
          handleSettings={handleSettingsMobile}
          handleAddHost={handleAddHostMobile}
          handleOpenHostSettings={handleOpenHostSettingsMobile}
          handleViewMoreNavigate={handleViewMoreNavigate}
          handleViewSchedulesNavigate={handleViewSchedulesNavigate}
          handleViewTasksNavigate={handleViewTasksNavigate}
        />
      </RetainedPanelActivity>
    );
  }

  return (
    <RetainedPanelActivity active={active}>
      <DesktopSidebar
        {...sharedProps}
        insetsTop={insets.top}
        active={active}
        handleOpenProject={handleOpenProjectDesktop}
        handleHome={handleHomeDesktop}
        handleSettings={handleSettingsDesktop}
        handleAddHost={handleAddHostDesktop}
        handleOpenHostSettings={handleOpenHostSettingsDesktop}
        handleViewMore={handleViewMoreNavigate}
        handleViewSchedules={handleViewSchedulesNavigate}
        handleViewTasks={handleViewTasksNavigate}
      />
    </RetainedPanelActivity>
  );
});

function sidebarHostOptionTestID(serverId: string): string {
  return `sidebar-host-row-${serverId}`;
}

function FooterIconButton({
  buttonRef,
  onPress,
  testID,
  label,
  icon: Icon,
  shortcutKeys,
  selected = false,
  expanded,
}: {
  onPress: () => void;
  testID: string;
  label: string;
  icon: typeof FolderPlus;
  shortcutKeys?: ReturnType<typeof useShortcutKeys>;
  buttonRef?: RefObject<View | null>;
  selected?: boolean;
  expanded?: boolean;
}) {
  const highlighted = selected || expanded === true;
  const buttonStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) =>
      sidebarUtilityStyle({ hovered, pressed, open: highlighted }),
    [highlighted],
  );
  return (
    <Tooltip delayDuration={300} enabledOnDesktop={!expanded}>
      <TooltipTrigger asChild>
        <Pressable
          ref={buttonRef}
          style={buttonStyle}
          testID={testID}
          nativeID={testID}
          collapsable={false}
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          aria-expanded={expanded}
          aria-haspopup={typeof expanded === "boolean" ? "listbox" : undefined}
          aria-current={selected ? "page" : undefined}
          onPress={onPress}
        >
          {({ hovered, pressed }) => (
            <ThemedSidebarIcon
              icon={Icon}
              size={ICON_SIZE.sm}
              strokeWidth={1.75}
              tone={highlighted || hovered || pressed ? "foreground" : "muted"}
              uniProps={sidebarIconColorMapping}
            />
          )}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <IconTooltipContent label={label} shortcutKeys={shortcutKeys} />
      </TooltipContent>
    </Tooltip>
  );
}

function mobileSidebarCloseStyle(state: PressableStateCallbackType & { hovered?: boolean }) {
  return [sidebarUtilityStyle(state), styles.mobileCloseButton];
}

function FooterAddProjectButton({
  onPress,
  label,
  shortcutKeys,
}: {
  onPress: () => void;
  label: string;
  shortcutKeys: ReturnType<typeof useShortcutKeys>;
}) {
  const [fitsLabel, setFitsLabel] = useState(true);
  const handleLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setFitsLabel(nativeEvent.layout.width >= 96);
  }, []);
  const buttonStyle = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.footerAddProjectButton,
      !fitsLabel && styles.footerAddProjectIconOnly,
      Boolean(hovered) && styles.footerAddProjectButtonHovered,
    ],
    [fitsLabel],
  );
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <View
          style={styles.footerAddProjectSlot}
          dataSet={COMPACT_LABEL_DATASET}
          onLayout={handleLayout}
        >
          <Button
            variant="ghost"
            size="sm"
            style={buttonStyle}
            textStyle={styles.footerAddProjectLabel}
            numberOfLines={1}
            leftIcon={FolderPlus}
            testID="sidebar-add-project"
            nativeID="sidebar-add-project"
            accessibilityLabel={label}
            onPress={onPress}
          >
            {fitsLabel ? label : null}
          </Button>
        </View>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <IconTooltipContent label={label} shortcutKeys={shortcutKeys} />
      </TooltipContent>
    </Tooltip>
  );
}

function SidebarHostPicker({
  label,
  onAddHost,
  onOpenHostSettings,
}: {
  label: string;
  onAddHost: () => void;
  onOpenHostSettings: (serverId: string) => void;
}) {
  const hosts = useHosts();
  const triggerRef = useRef<View | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const handleSelect = useCallback(
    (id: string) => {
      onOpenHostSettings(id);
    },
    [onOpenHostSettings],
  );

  const handleToggle = useCallback(() => setIsOpen((current) => !current), []);

  return (
    <HostPicker
      hosts={hosts}
      value=""
      onSelect={handleSelect}
      open={isOpen}
      onOpenChange={setIsOpen}
      anchorRef={triggerRef}
      includeAddHost
      onAddHost={onAddHost}
      showActiveConnection
      onOpenHostSettings={onOpenHostSettings}
      searchable
      desktopPlacement="top-start"
      desktopMinWidth={240}
      addHostTestID="sidebar-host-add"
      hostOptionTestID={sidebarHostOptionTestID}
    >
      <FooterIconButton
        buttonRef={triggerRef}
        onPress={handleToggle}
        testID="sidebar-hosts-trigger"
        label={label}
        icon={Server}
        expanded={isOpen}
      />
    </HostPicker>
  );
}

function IconTooltipContent({
  label,
  shortcutKeys,
}: {
  label: string;
  shortcutKeys?: ReturnType<typeof useShortcutKeys>;
}) {
  return (
    <View style={styles.tooltipRow} dataSet={COMPACT_LABEL_DATASET}>
      <Text style={styles.tooltipText}>{label}</Text>
      {shortcutKeys ? <Shortcut chord={shortcutKeys} /> : null}
    </View>
  );
}

const SidebarNewWorkspaceHeaderRow = memo(function SidebarNewWorkspaceHeaderRow({
  label,
  testID,
  variant,
  shortcutKeys,
  onBeforeNavigate,
}: {
  label: string;
  testID: string;
  variant: "header" | "compact" | "primary";
  shortcutKeys: ShortcutKey[][] | null;
  onBeforeNavigate?: () => void;
}) {
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;
  const activeWorkspace = useWorkspace(activeWorkspaceServerId, activeWorkspaceId);
  const supportsWorkspaceMultiplicity = useHostFeature(
    activeWorkspaceServerId,
    "workspaceMultiplicity",
  );
  const canUseActiveWorkspaceContext = Boolean(
    activeWorkspace &&
    (supportsWorkspaceMultiplicity || canCreateWorktreeForProjectKind(activeWorkspace.projectKind)),
  );

  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(
      activeWorkspaceServerId
        ? buildNewWorkspaceRoute(
            activeWorkspace && canUseActiveWorkspaceContext
              ? {
                  serverId: activeWorkspaceServerId,
                  sourceDirectory: activeWorkspace.projectRootPath,
                  projectId: activeWorkspace.projectId,
                }
              : { serverId: activeWorkspaceServerId },
          )
        : buildNewWorkspaceRoute(),
    );
  }, [activeWorkspace, activeWorkspaceServerId, canUseActiveWorkspaceContext, onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={SquarePen}
      label={label}
      onPress={handlePress}
      testID={testID}
      variant={variant}
      shortcutKeys={shortcutKeys}
    />
  );
});

interface SidebarQuickNavItemProps {
  icon: typeof FolderPlus;
  label: string;
  tooltipLabel?: string;
  badgeTone?: "warning" | "running" | "success" | null;
  isActive: boolean;
  onPress: () => void;
  testID: string;
}

function SidebarQuickNavItem({
  icon,
  label,
  tooltipLabel,
  badgeTone = null,
  isActive,
  onPress,
  testID,
}: SidebarQuickNavItemProps) {
  const buttonStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.quickNavItem,
      isActive && styles.quickNavItemActive,
      !isActive && Boolean(hovered) && styles.quickNavItemHovered,
      pressed && styles.quickNavItemPressed,
    ],
    [isActive],
  );
  return (
    <Tooltip delayDuration={450}>
      <TooltipTrigger asChild>
        <Pressable
          onPress={onPress}
          testID={testID}
          nativeID={testID}
          accessible
          accessibilityRole="button"
          accessibilityLabel={tooltipLabel ?? label}
          aria-current={isActive ? "page" : undefined}
          style={buttonStyle}
        >
          {({ hovered }) => {
            const isHighlighted = isActive || Boolean(hovered);
            return (
              <>
                <View style={styles.quickNavIconSlot}>
                  <ThemedSidebarIcon
                    icon={icon}
                    size={ICON_SIZE.sm}
                    strokeWidth={1.75}
                    tone={isHighlighted ? "foreground" : "muted"}
                    uniProps={sidebarIconColorMapping}
                  />
                  {badgeTone ? (
                    <View
                      style={[
                        styles.quickNavBadgeDot,
                        badgeTone === "warning" && styles.quickNavBadgeWarning,
                        badgeTone === "running" && styles.quickNavBadgeRunning,
                        badgeTone === "success" && styles.quickNavBadgeSuccess,
                      ]}
                    />
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.quickNavLabel,
                    isHighlighted && styles.quickNavLabelHighlighted,
                    isActive && styles.quickNavLabelActive,
                  ]}
                >
                  {label}
                </Text>
              </>
            );
          }}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="center" offset={6}>
        <IconTooltipContent label={tooltipLabel ?? label} />
      </TooltipContent>
    </Tooltip>
  );
}

function SidebarQuickNavRow({
  labels,
  isTasksActive,
  isSessionsActive,
  isSchedulesActive,
  isPluginsActive,
  onViewTasks,
  onViewMore,
  onViewSchedules,
  onViewPlugins,
}: {
  labels: Pick<SidebarLabels, "tasks" | "sessions" | "schedules" | "plugins">;
  isTasksActive: boolean;
  isSessionsActive: boolean;
  isSchedulesActive: boolean;
  isPluginsActive: boolean;
  onViewTasks: () => void;
  onViewMore: () => void;
  onViewSchedules: () => void;
  onViewPlugins: () => void;
}) {
  const { t } = useTranslation();
  const sessions = useSessionStore((state) => state.sessions);
  const badgeCounts = useMemo(() => deriveTaskBoardBadgeCounts(sessions), [sessions]);
  const tasksBadgeTone = useMemo(() => {
    if (badgeCounts.waiting > 0) return "warning" as const;
    if (badgeCounts.running > 0) return "running" as const;
    if (badgeCounts.review > 0) return "success" as const;
    return null;
  }, [badgeCounts.review, badgeCounts.running, badgeCounts.waiting]);
  const tasksTooltipLabel = useMemo(() => {
    const parts: string[] = [];
    if (badgeCounts.waiting > 0) {
      parts.push(`${badgeCounts.waiting} ${t("tasksBoard.lanes.waiting")}`);
    }
    if (badgeCounts.running > 0) {
      parts.push(`${badgeCounts.running} ${t("tasksBoard.lanes.running")}`);
    }
    if (badgeCounts.review > 0) {
      parts.push(`${badgeCounts.review} ${t("tasksBoard.lanes.review")}`);
    }
    return parts.length > 0 ? `${labels.tasks} · ${parts.join(" · ")}` : labels.tasks;
  }, [badgeCounts.review, badgeCounts.running, badgeCounts.waiting, labels.tasks, t]);

  return (
    <View style={styles.quickNavInset} dataSet={COMPACT_LABEL_DATASET}>
      <View style={styles.quickNavRow} testID="sidebar-quick-nav">
        <SidebarQuickNavItem
          icon={Columns3}
          label={labels.tasks}
          tooltipLabel={tasksTooltipLabel}
          badgeTone={tasksBadgeTone}
          isActive={isTasksActive}
          onPress={onViewTasks}
          testID="sidebar-tasks"
        />
        <SidebarQuickNavItem
          icon={History}
          label={labels.sessions}
          isActive={isSessionsActive}
          onPress={onViewMore}
          testID="sidebar-sessions"
        />
        <SidebarQuickNavItem
          icon={Calendar}
          label={labels.schedules}
          isActive={isSchedulesActive}
          onPress={onViewSchedules}
          testID="sidebar-schedules"
        />
        <SidebarQuickNavItem
          icon={Puzzle}
          label={labels.plugins}
          isActive={isPluginsActive}
          onPress={onViewPlugins}
          testID="sidebar-codex-plugins"
        />
      </View>
    </View>
  );
}

function SidebarFooter({
  handleOpenProject,
  handleHome,
  handleSettings,
  labels,
  handleAddHost,
  handleOpenHostSettings,
}: {
  handleOpenProject: () => void;
  handleHome: () => void;
  handleSettings: () => void;
  labels: {
    addProject: string;
    hosts: string;
    home: string;
    settings: string;
  };
  handleAddHost: () => void;
  handleOpenHostSettings: (serverId: string) => void;
}) {
  const newAgentKeys = useShortcutKeys("new-agent");
  const settingsKeys = useShortcutKeys("toggle-settings");
  const pathname = usePathname();

  return (
    <View style={styles.sidebarFooter} testID="sidebar-footer">
      <FooterAddProjectButton
        onPress={handleOpenProject}
        label={labels.addProject}
        shortcutKeys={newAgentKeys}
      />
      <View style={styles.footerIconRow} testID="sidebar-footer-utilities">
        <SidebarHostPicker
          label={labels.hosts}
          onAddHost={handleAddHost}
          onOpenHostSettings={handleOpenHostSettings}
        />
        <FooterIconButton
          onPress={handleHome}
          testID="sidebar-home"
          label={labels.home}
          icon={Home}
          selected={pathname === buildOpenProjectRoute()}
        />
        <SidebarHelpMenu />
        <FooterIconButton
          onPress={handleSettings}
          testID="sidebar-settings"
          label={labels.settings}
          icon={Settings}
          shortcutKeys={settingsKeys}
          selected={pathname === buildSettingsRoute() || pathname.startsWith("/settings/")}
        />
      </View>
    </View>
  );
}

function MobileSidebar({
  statusGroups,
  pinnedGroups,
  projects,
  workspaceEntriesByKey,
  projectNamesByKey,
  isInitialLoad,
  isRevalidating,
  isManualRefresh,
  groupMode,
  runningOnly,
  runningWorkspaces,
  collapsedProjectKeys,
  shortcutIndexByWorkspaceKey,
  toggleProjectCollapsed,
  handleRefresh,
  newWorkspaceKeys,
  handleOpenProject,
  handleHome,
  handleSettings,
  labels,
  handleAddHost,
  handleOpenHostSettings,
  insetsTop,
  insetsBottom,
  closeSidebar,
  handleViewMoreNavigate,
  handleViewSchedulesNavigate,
  handleViewTasksNavigate,
}: MobileSidebarProps) {
  const pathname = usePathname();
  const hasActiveHostFilter = useSidebarViewStore((state) => state.hostFilters.length > 0);
  const isTasksActive = pathname.includes("/tasks");
  const isSessionsActive = pathname.includes("/sessions");
  const isSchedulesActive = pathname.includes("/schedules");
  const { gesture: closeGesture, gestureRef: closeGestureRef } = useCloseAgentListGesture();

  const handleViewTasks = useCallback(() => {
    closeSidebar();
    handleViewTasksNavigate();
  }, [closeSidebar, handleViewTasksNavigate]);

  const handleViewMore = useCallback(() => {
    closeSidebar();
    handleViewMoreNavigate();
  }, [closeSidebar, handleViewMoreNavigate]);

  const handleViewSchedules = useCallback(() => {
    closeSidebar();
    handleViewSchedulesNavigate();
  }, [closeSidebar, handleViewSchedulesNavigate]);
  const handleViewPlugins = useCallback(() => {
    closeSidebar();
    router.push("/codex-plugins");
  }, [closeSidebar]);

  const handleWorkspacePress = useCallback(() => {
    closeSidebar();
  }, [closeSidebar]);

  const mobileSidebarInsetStyle = useMemo(
    () => ({
      paddingTop: insetsTop,
      paddingBottom: insetsBottom,
    }),
    [insetsTop, insetsBottom],
  );

  return (
    <MobilePanelOverlay panel="agent-list" closeGesture={closeGesture}>
      <View style={[styles.sidebarContent, mobileSidebarInsetStyle]} pointerEvents="auto">
        <WindowChromeSafeArea placement="below" />
        <View style={styles.sidebarHeaderGroup}>
          <WindowChromeSafeArea placement="inline" style={styles.mobileHeaderRow}>
            <View style={styles.mobileHeaderTitle}>
              <SidebarNewWorkspaceHeaderRow
                label={labels.newWorkspace}
                testID="sidebar-global-new-workspace"
                variant="primary"
                shortcutKeys={newWorkspaceKeys}
                onBeforeNavigate={closeSidebar}
              />
            </View>
            <Pressable
              style={mobileSidebarCloseStyle}
              onPress={closeSidebar}
              testID="sidebar-close"
              nativeID="sidebar-close"
              accessible
              accessibilityRole="button"
              accessibilityLabel={labels.closeSidebar}
            >
              {({ hovered, pressed }) => (
                <ThemedSidebarIcon
                  icon={X}
                  size={ICON_SIZE.md}
                  tone={hovered || pressed ? "foreground" : "muted"}
                  uniProps={sidebarIconColorMapping}
                />
              )}
            </Pressable>
          </WindowChromeSafeArea>
          <SidebarQuickNavRow
            labels={labels}
            isTasksActive={isTasksActive}
            isSessionsActive={isSessionsActive}
            isSchedulesActive={isSchedulesActive}
            isPluginsActive={pathname.includes("/codex-plugins")}
            onViewTasks={handleViewTasks}
            onViewMore={handleViewMore}
            onViewSchedules={handleViewSchedules}
            onViewPlugins={handleViewPlugins}
          />
          <PluginSidebarItems onBeforeNavigate={closeSidebar} />
        </View>

        {isInitialLoad && !hasActiveHostFilter ? (
          <SidebarAgentListSkeleton />
        ) : (
          <SidebarWorkspaceList
            pinnedGroups={pinnedGroups}
            collapsedProjectKeys={collapsedProjectKeys}
            onToggleProjectCollapsed={toggleProjectCollapsed}
            shortcutIndexByWorkspaceKey={shortcutIndexByWorkspaceKey}
            groupMode={groupMode}
            runningOnly={runningOnly}
            runningWorkspaces={runningWorkspaces}
            statusGroups={statusGroups}
            projects={projects}
            workspaceEntriesByKey={workspaceEntriesByKey}
            projectNamesByKey={projectNamesByKey}
            isRefreshing={isManualRefresh && isRevalidating}
            onRefresh={handleRefresh}
            onWorkspacePress={handleWorkspacePress}
            onAddProject={handleOpenProject}
            parentGestureRef={closeGestureRef}
            listHeaderComponent={workspacesSectionHeaderElement}
          />
        )}

        <SidebarFooter
          handleOpenProject={handleOpenProject}
          handleHome={handleHome}
          handleSettings={handleSettings}
          labels={labels}
          handleAddHost={handleAddHost}
          handleOpenHostSettings={handleOpenHostSettings}
        />
      </View>
    </MobilePanelOverlay>
  );
}

function DesktopSidebar({
  statusGroups,
  pinnedGroups,
  projects,
  workspaceEntriesByKey,
  projectNamesByKey,
  isInitialLoad,
  isRevalidating,
  isManualRefresh,
  groupMode,
  runningOnly,
  runningWorkspaces,
  collapsedProjectKeys,
  shortcutIndexByWorkspaceKey,
  toggleProjectCollapsed,
  handleRefresh,
  newWorkspaceKeys,
  handleOpenProject,
  handleHome,
  handleSettings,
  labels,
  handleAddHost,
  handleOpenHostSettings,
  insetsTop,
  active,
  handleViewMore,
  handleViewSchedules,
  handleViewTasks,
}: DesktopSidebarProps) {
  const ownsTopLeft = useOwnsWindowChromeCorner("top-left");
  const pathname = usePathname();
  const hasActiveHostFilter = useSidebarViewStore((state) => state.hostFilters.length > 0);
  const isTasksActive = pathname.includes("/tasks");
  const isSessionsActive = pathname.includes("/sessions");
  const isSchedulesActive = pathname.includes("/schedules");
  const handleViewPlugins = useCallback(() => router.push("/codex-plugins"), []);
  const sidebarWidth = usePanelStore((state) => state.sidebarWidth);
  const setSidebarWidth = usePanelStore((state) => state.setSidebarWidth);
  const { width: viewportWidth } = useWindowDimensions();
  const visibleSidebarWidth = resolveDesktopSidebarWidth({
    requestedWidth: sidebarWidth,
    viewportWidth,
  });

  const startWidthRef = useRef(visibleSidebarWidth);
  const resizeWidth = useSharedValue(visibleSidebarWidth);

  useEffect(() => {
    resizeWidth.value = visibleSidebarWidth;
  }, [resizeWidth, visibleSidebarWidth]);

  const resizeGesture = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ left: 8, right: 8, top: 0, bottom: 0 })
        .onStart(() => {
          startWidthRef.current = visibleSidebarWidth;
          resizeWidth.value = visibleSidebarWidth;
        })
        .onUpdate((event) => {
          // Dragging right (positive translationX) increases width
          const newWidth = startWidthRef.current + event.translationX;
          resizeWidth.value = resolveDesktopSidebarWidth({
            requestedWidth: newWidth,
            viewportWidth,
          });
        })
        .onEnd(() => {
          runOnJS(setSidebarWidth)(resizeWidth.value);
        }),
    [resizeWidth, setSidebarWidth, viewportWidth, visibleSidebarWidth],
  );

  const resizeAnimatedStyle = useAnimatedStyle(() => ({
    width: resizeWidth.value,
  }));

  const desktopSidebarStyle = useMemo(
    () => [
      staticStyles.desktopSidebar,
      !active && staticStyles.desktopSidebarHidden,
      resizeAnimatedStyle,
    ],
    [active, resizeAnimatedStyle],
  );
  const desktopSidebarBorderStyle = useMemo(
    () => [styles.desktopSidebarBorder, { flex: 1, paddingTop: insetsTop }],
    [insetsTop],
  );
  const sidebarHeaderGroupStyle = useMemo(
    () => [styles.sidebarHeaderGroup, ownsTopLeft && styles.sidebarHeaderGroupBelowChrome],
    [ownsTopLeft],
  );
  return (
    <Animated.View
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
      pointerEvents={active ? "auto" : "none"}
      style={desktopSidebarStyle}
    >
      <View style={desktopSidebarBorderStyle}>
        <View style={styles.sidebarDragArea}>
          {ownsTopLeft ? (
            <View style={styles.desktopChromeRow}>
              <TitlebarDragRegion />
            </View>
          ) : (
            <TitlebarDragRegion />
          )}
          <View style={sidebarHeaderGroupStyle}>
            <SidebarNewWorkspaceHeaderRow
              label={labels.newWorkspace}
              testID="sidebar-global-new-workspace"
              variant="primary"
              shortcutKeys={newWorkspaceKeys}
            />
            <SidebarQuickNavRow
              labels={labels}
              isTasksActive={isTasksActive}
              isSessionsActive={isSessionsActive}
              isSchedulesActive={isSchedulesActive}
              isPluginsActive={pathname.includes("/codex-plugins")}
              onViewTasks={handleViewTasks}
              onViewMore={handleViewMore}
              onViewSchedules={handleViewSchedules}
              onViewPlugins={handleViewPlugins}
            />
            <PluginSidebarItems />
          </View>
        </View>

        {isInitialLoad && !hasActiveHostFilter ? (
          <SidebarAgentListSkeleton />
        ) : (
          <SidebarWorkspaceList
            pinnedGroups={pinnedGroups}
            collapsedProjectKeys={collapsedProjectKeys}
            onToggleProjectCollapsed={toggleProjectCollapsed}
            shortcutIndexByWorkspaceKey={shortcutIndexByWorkspaceKey}
            groupMode={groupMode}
            runningOnly={runningOnly}
            runningWorkspaces={runningWorkspaces}
            statusGroups={statusGroups}
            projects={projects}
            workspaceEntriesByKey={workspaceEntriesByKey}
            projectNamesByKey={projectNamesByKey}
            isRefreshing={isManualRefresh && isRevalidating}
            onRefresh={handleRefresh}
            onAddProject={handleOpenProject}
            listHeaderComponent={workspacesSectionHeaderElement}
          />
        )}

        <SidebarCalloutSlot />

        <SidebarFooter
          handleOpenProject={handleOpenProject}
          handleHome={handleHome}
          handleSettings={handleSettings}
          labels={labels}
          handleAddHost={handleAddHost}
          handleOpenHostSettings={handleOpenHostSettings}
        />

        <SidebarResizeHandle
          edge="right"
          gesture={resizeGesture}
          testID="left-sidebar-resize-handle"
        />
      </View>
    </Animated.View>
  );
}

function WorkspacesSectionHeader() {
  const { t } = useTranslation();
  const { resolvedProjectFilters } = useSidebarModel();
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const commandCenterKeys = useShortcutKeys("toggle-command-center");
  const handleSearchPress = useCallback(() => setCommandCenterOpen(true), [setCommandCenterOpen]);
  const searchButtonStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.workspacesHeaderIconButton,
      (hovered || pressed) && styles.workspacesHeaderIconButtonHovered,
      pressed && styles.workspacesHeaderIconButtonPressed,
    ],
    [],
  );
  const searchLabel = t("common.actions.search");
  const displayPreferencesTooltip =
    resolvedProjectFilters.length > 0
      ? `${t("sidebar.displayPreferences.ariaLabel")} · ${resolvedProjectFilters.length}`
      : t("sidebar.displayPreferences.ariaLabel");

  return (
    <View style={styles.workspacesSectionHeader}>
      <Text style={styles.workspacesSectionTitle} dataSet={COMPACT_LABEL_DATASET} numberOfLines={1}>
        {t("shell.commandCenter.workspaces")}
      </Text>
      <View style={styles.workspacesSectionActions}>
        <SidebarRunningFilterButton />
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={searchLabel}
              testID="sidebar-command-center-search"
              style={searchButtonStyle}
              onPress={handleSearchPress}
            >
              {({ hovered, pressed }) => (
                <ThemedSidebarIcon
                  icon={Search}
                  size={ICON_SIZE.sm}
                  strokeWidth={1.75}
                  tone={hovered || pressed ? "foreground" : "muted"}
                  uniProps={sidebarIconColorMapping}
                />
              )}
            </Pressable>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="center" offset={8}>
            <IconTooltipContent label={searchLabel} shortcutKeys={commandCenterKeys} />
          </TooltipContent>
        </Tooltip>
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <View>
              <SidebarDisplayPreferencesMenu />
            </View>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="center" offset={8}>
            <IconTooltipContent label={displayPreferencesTooltip} />
          </TooltipContent>
        </Tooltip>
        <SidebarHostFilterMenu />
      </View>
    </View>
  );
}

// Stable element so the sidebar list's listHeaderComponent prop keeps identity across
// renders (WorkspacesSectionHeader takes no props).
const workspacesSectionHeaderElement = <WorkspacesSectionHeader />;

// Static styles for Animated.Views — must NOT use Unistyles dynamic theme to
// avoid the "Unable to find node on an unmounted component" crash when Unistyles
// tries to patch the native node that Reanimated also manages.
const staticStyles = RNStyleSheet.create({
  desktopSidebar: {
    position: "relative" as const,
  },
  desktopSidebarHidden: {
    display: "none",
  },
});

const styles = StyleSheet.create((theme) => ({
  sidebarHeaderGroup: {
    paddingTop: theme.spacing[3],
    gap: theme.spacing[2],
    paddingBottom: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  sidebarHeaderGroupBelowChrome: {
    paddingTop: 0,
  },
  quickNavInset: {
    paddingHorizontal: theme.spacing[2],
  },
  quickNavRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: theme.spacing[1] / 2,
    padding: theme.spacing[1] / 2,
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    userSelect: "none",
  },
  quickNavItem: {
    flex: 1,
    minWidth: 0,
    minHeight: { xs: 44, md: 30 },
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 4,
    borderRadius: theme.borderRadius.md,
  },
  quickNavIconSlot: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  quickNavBadgeDot: {
    position: "absolute",
    top: -2,
    right: -3,
    width: 6,
    height: 6,
    borderRadius: 9999,
    borderWidth: 1,
    borderColor: theme.colors.surfaceSidebar,
  },
  quickNavBadgeWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  quickNavBadgeRunning: {
    backgroundColor: theme.colors.accent,
  },
  quickNavBadgeSuccess: {
    backgroundColor: theme.colors.statusSuccess,
  },
  quickNavItemHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  quickNavItemActive: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
  },
  quickNavItemPressed: {
    transform: [{ scale: MOTION_PRESS_SCALE.button }],
  },
  quickNavLabel: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: Math.round(theme.fontSize.base * 0.8125),
    lineHeight: Math.ceil(theme.fontSize.base * 0.8125 * 1.4),
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  quickNavLabelHighlighted: {
    color: theme.colors.foregroundSidebar,
  },
  quickNavLabelActive: {
    color: theme.colors.foreground,
  },
  workspacesSectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    minHeight: { xs: 38, md: 32 },
    // Rendered inside the sticky header wrapper with matching sidebar horizontalPadding,
    // so the title lands at spacing[2] left to align with custom group headers and project icons.
    paddingLeft: theme.spacing[2],
    paddingRight: 0,
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[1],
    userSelect: "none",
  },
  workspacesSectionTitle: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: Math.round(theme.fontSize.sidebar * 0.875),
    lineHeight: Math.ceil(theme.fontSize.sidebar * 0.875 * 1.4),
    fontWeight: theme.fontWeight.medium,
  },
  workspacesSectionActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  workspacesHeaderIconButton: {
    width: { xs: 32, md: 26 },
    height: { xs: 32, md: 26 },
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
  },
  workspacesHeaderIconButtonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  workspacesHeaderIconButtonPressed: {
    transform: [{ scale: MOTION_PRESS_SCALE.iconButton }],
  },
  sidebarContent: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  mobileHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  mobileHeaderTitle: {
    flex: 1,
    minWidth: 0,
  },
  mobileCloseButton: {
    marginRight: theme.spacing[2],
    flexShrink: 0,
  },
  desktopSidebarBorder: {
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  sidebarDragArea: {
    position: "relative",
  },
  desktopChromeRow: {
    position: "relative",
    height: HEADER_INNER_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: "transparent",
  },
  sidebarFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  footerIconRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1] / 2,
    padding: theme.spacing[1] / 2,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    flexShrink: 0,
  },
  footerAddProjectSlot: {
    minWidth: 0,
    flex: 1,
  },
  footerAddProjectButton: {
    minHeight: { xs: 44, md: 32 },
    justifyContent: "flex-start",
    gap: theme.spacing[1.5],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
  },
  footerAddProjectButtonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  footerAddProjectIconOnly: {
    justifyContent: "center",
    paddingHorizontal: 0,
  },
  footerAddProjectLabel: {
    minWidth: 0,
    flexShrink: 1,
    fontSize: Math.round(theme.fontSize.base * 0.875),
    lineHeight: Math.ceil(theme.fontSize.base * 0.875 * 1.4),
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundSidebar,
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: Math.round(theme.fontSize.base * 0.8125),
    lineHeight: Math.ceil(theme.fontSize.base * 0.8125 * 1.4),
    color: theme.colors.popoverForeground,
  },
}));
