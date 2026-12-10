import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableStateCallbackType,
} from "react-native";
import { NestableScrollContainer } from "react-native-draggable-flatlist";
import { Activity } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SyncedLoader } from "@/components/synced-loader";
import { Button } from "@/components/ui/button";
import {
  buildStatusRowSubtitle,
  StatusWorkspaceRow,
} from "@/components/sidebar/sidebar-status-list";
import { useSidebarListSpacing } from "@/components/sidebar/sidebar-list-spacing";
import { isNative as platformIsNative } from "@/constants/platform";
import {
  resolveSidebarHostLabel,
  type SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import type { ToggleSidebarWorkspacePin } from "@/hooks/use-sidebar-workspace-pin";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { MOTION_PRESS_SCALE } from "@/styles/motion";
import { SIDEBAR_TYPOGRAPHY_DATASET } from "@/styles/sidebar-typography";
import type { Theme } from "@/styles/theme";

const ThemedActivity = withUnistyles(Activity);
const ThemedSyncedLoader = withUnistyles(SyncedLoader);

const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const runningLoaderColorMapping = (theme: Theme) => ({
  color:
    theme.colorScheme === "light"
      ? theme.colors.palette.amber[700]
      : theme.colors.palette.amber[500],
});

interface SidebarRunningWorkspaceListProps {
  workspaces: readonly SidebarWorkspaceEntry[];
  projectNamesByKey: Map<string, string>;
  shortcutIndexByWorkspaceKey: Map<string, number>;
  showShortcutBadges: boolean;
  onWorkspacePress?: () => void;
  onShowAll: () => void;
  hostLabelByServerId: ReadonlyMap<string, string>;
  localDaemonServerId: string | null;
  showHostLabels: boolean;
  supportsPinningByServerId: ReadonlyMap<string, boolean>;
  onToggleWorkspacePin: ToggleSidebarWorkspacePin;
  listHeaderComponent?: ReactNode;
}

export function SidebarRunningWorkspaceList({
  workspaces,
  projectNamesByKey,
  shortcutIndexByWorkspaceKey,
  showShortcutBadges,
  onWorkspacePress,
  onShowAll,
  hostLabelByServerId,
  localDaemonServerId,
  showHostLabels,
  supportsPinningByServerId,
  onToggleWorkspacePin,
  listHeaderComponent,
}: SidebarRunningWorkspaceListProps) {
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
  const clearActionStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.clearAction,
      (hovered || pressed) && styles.clearActionHovered,
      pressed && styles.clearActionPressed,
    ],
    [],
  );

  const shortcutIndex = showShortcutBadges
    ? shortcutIndexByWorkspaceKey
    : new Map<string, number>();

  const content =
    workspaces.length === 0 ? (
      <View style={styles.emptyState} testID="sidebar-running-empty">
        <View style={styles.emptyIconWell}>
          <ThemedActivity size={16} strokeWidth={1.75} uniProps={foregroundMutedColorMapping} />
        </View>
        <Text style={styles.emptyTitle}>暂无运行中的会话</Text>
        <Text style={styles.emptyDescription}>有会话开始执行任务时会自动出现在这里</Text>
        <Button
          variant="ghost"
          size="sm"
          onPress={onShowAll}
          testID="sidebar-running-show-all"
          style={styles.emptyButton}
        >
          显示全部会话
        </Button>
      </View>
    ) : (
      <View style={styles.section} testID="sidebar-running-list">
        <View style={styles.sectionHeader}>
          <View style={styles.sectionHeaderLeft}>
            <View style={styles.sectionIconSlot}>
              <ThemedSyncedLoader size={11} uniProps={runningLoaderColorMapping} />
            </View>
            <Text style={styles.sectionTitle} numberOfLines={1}>
              运行中
            </Text>
            <View style={styles.countChip} dataSet={COMPACT_LABEL_DATASET}>
              <Text style={styles.countChipText}>{workspaces.length}</Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="显示全部会话"
            onPress={onShowAll}
            style={clearActionStyle}
            testID="sidebar-running-show-all"
          >
            {({ hovered, pressed }) => (
              <Text
                style={[
                  styles.clearActionText,
                  (hovered || pressed) && styles.clearActionTextHovered,
                ]}
                dataSet={COMPACT_LABEL_DATASET}
              >
                显示全部
              </Text>
            )}
          </Pressable>
        </View>
        {workspaces.map((workspace) => (
          <StatusWorkspaceRow
            key={workspace.workspaceKey}
            workspace={workspace}
            subtitle={buildStatusRowSubtitle({
              projectName: projectNamesByKey.get(workspace.projectKey) ?? workspace.projectName,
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
      </View>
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
          testID="sidebar-running-list-scroll"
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
          testID="sidebar-running-list-scroll"
        >
          {content}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const isLight = theme.colorScheme === "light";
  return {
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
      paddingTop: 2,
      paddingBottom: theme.spacing[4],
      flexGrow: 1,
    },
    section: {
      gap: 0,
    },
    sectionHeader: {
      minHeight: 34,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.spacing[2],
      paddingLeft: theme.spacing[2],
      paddingRight: theme.spacing[1],
      marginBottom: theme.spacing[1],
      userSelect: "none",
    },
    sectionHeaderLeft: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1.5],
      flex: 1,
      minWidth: 0,
    },
    sectionIconSlot: {
      width: 14,
      height: 14,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    sectionTitle: {
      color: theme.colors.foregroundSidebar,
      fontSize: theme.fontSize.sidebar,
      fontWeight: theme.fontWeight.medium,
      flexShrink: 1,
      minWidth: 0,
    },
    countChip: {
      minWidth: 18,
      height: 18,
      paddingHorizontal: 5,
      borderRadius: theme.borderRadius.full,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: isLight ? "rgba(217, 119, 6, 0.1)" : "rgba(245, 158, 11, 0.14)",
    },
    countChipText: {
      fontSize: 11,
      lineHeight: 13,
      fontWeight: theme.fontWeight.semibold,
      fontVariant: ["tabular-nums"],
      color: isLight ? theme.colors.palette.amber[700] : theme.colors.palette.yellow[400],
    },
    clearAction: {
      paddingHorizontal: theme.spacing[2],
      paddingVertical: 4,
      borderRadius: theme.borderRadius.md,
      flexShrink: 0,
    },
    clearActionHovered: {
      backgroundColor: theme.colors.surfaceSidebarHover,
    },
    clearActionPressed: {
      transform: [{ scale: MOTION_PRESS_SCALE.button }],
    },
    clearActionText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: theme.fontWeight.normal,
      color: theme.colors.foregroundMuted,
    },
    clearActionTextHovered: {
      color: theme.colors.foregroundSidebar,
    },
    emptyState: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: theme.spacing[4],
      paddingVertical: theme.spacing[8],
      gap: theme.spacing[2],
    },
    emptyIconWell: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.surface0,
      borderWidth: theme.borderWidth[1],
      borderColor: theme.colors.border,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: theme.spacing[1],
    },
    emptyTitle: {
      color: theme.colors.foregroundSidebar,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      textAlign: "center",
    },
    emptyDescription: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.xs,
      textAlign: "center",
    },
    emptyButton: {
      marginTop: theme.spacing[1],
    },
  };
});
