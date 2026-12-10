import { memo, useCallback, useMemo } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { Activity } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SyncedLoader } from "@/components/synced-loader";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSidebarModel } from "@/components/sidebar/sidebar-model";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { MOTION_PRESS_SCALE } from "@/styles/motion";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const ThemedActivity = withUnistyles(Activity);
const ThemedSyncedLoader = withUnistyles(SyncedLoader);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundSidebar });
const accentColorMapping = (theme: Theme) => ({ color: theme.colors.accent });
const runningLoaderColorMapping = (theme: Theme) => ({
  color:
    theme.colorScheme === "light"
      ? theme.colors.palette.amber[700]
      : theme.colors.palette.amber[500],
});

function resolveStandbyIconMapping(active: boolean, highlighted: boolean) {
  if (active) {
    return accentColorMapping;
  }
  return highlighted ? foregroundColorMapping : mutedColorMapping;
}

export const SidebarRunningFilterButton = memo(function SidebarRunningFilterButton() {
  const { runningWorkspaces, runningOnly } = useSidebarModel();
  const toggleRunningOnly = useSidebarViewStore((state) => state.toggleRunningOnly);
  const runningCount = runningWorkspaces.length;
  const hasRunning = runningCount > 0;

  const accessibilityState = useMemo(() => ({ selected: runningOnly }), [runningOnly]);

  const tooltipLabel = useMemo(() => {
    if (runningOnly) {
      return hasRunning
        ? `仅显示运行中会话（${runningCount} 个）· 点击显示全部`
        : "仅显示运行中会话 · 点击显示全部";
    }
    return hasRunning
      ? `仅看运行中会话（当前 ${runningCount} 个）`
      : "仅看运行中会话（当前无运行中）";
  }, [hasRunning, runningCount, runningOnly]);

  const buttonStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => {
      if (hasRunning) {
        return [
          styles.pillTrigger,
          runningOnly ? styles.pillTriggerActive : styles.pillTriggerIdle,
          (hovered || pressed) &&
            (runningOnly ? styles.pillTriggerActiveHovered : styles.pillTriggerIdleHovered),
          pressed && styles.triggerPressed,
        ];
      }
      return [
        styles.iconTrigger,
        runningOnly && styles.iconTriggerActive,
        (hovered || pressed) && !runningOnly && styles.iconTriggerHovered,
        pressed && styles.triggerPressed,
      ];
    },
    [hasRunning, runningOnly],
  );

  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tooltipLabel}
          accessibilityState={accessibilityState}
          aria-pressed={runningOnly}
          testID="sidebar-running-filter-toggle"
          style={buttonStyle}
          onPress={toggleRunningOnly}
        >
          {({ hovered, pressed }) =>
            hasRunning ? (
              <View style={styles.pillContent} dataSet={COMPACT_LABEL_DATASET}>
                <ThemedSyncedLoader size={10} uniProps={runningLoaderColorMapping} />
                <Text style={styles.pillCount} numberOfLines={1}>
                  {runningCount}
                </Text>
              </View>
            ) : (
              <>
                <ThemedActivity
                  size={ICON_SIZE.sm}
                  strokeWidth={1.75}
                  uniProps={resolveStandbyIconMapping(runningOnly, Boolean(hovered || pressed))}
                />
                {runningOnly ? <View style={styles.filterDot} /> : null}
              </>
            )
          }
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="center" offset={8}>
        <View style={styles.tooltipRow} dataSet={COMPACT_LABEL_DATASET}>
          <Text style={styles.tooltipText}>{tooltipLabel}</Text>
        </View>
      </TooltipContent>
    </Tooltip>
  );
});

const styles = StyleSheet.create((theme) => {
  const isLight = theme.colorScheme === "light";
  return {
    iconTrigger: {
      position: "relative",
      width: { xs: 32, md: 26 },
      height: { xs: 32, md: 26 },
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: "transparent",
    },
    iconTriggerHovered: {
      backgroundColor: theme.colors.surfaceSidebarHover,
    },
    iconTriggerActive: {
      backgroundColor: theme.colors.surfaceSidebarSelected,
      borderColor: theme.colors.borderAccent,
    },
    pillTrigger: {
      height: { xs: 32, md: 26 },
      paddingHorizontal: { xs: 9, md: 7 },
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
    },
    pillTriggerIdle: {
      backgroundColor: isLight ? "rgba(217, 119, 6, 0.09)" : "rgba(245, 158, 11, 0.12)",
      borderColor: isLight ? "rgba(180, 83, 9, 0.22)" : "rgba(245, 158, 11, 0.24)",
    },
    pillTriggerIdleHovered: {
      backgroundColor: isLight ? "rgba(217, 119, 6, 0.16)" : "rgba(245, 158, 11, 0.2)",
    },
    pillTriggerActive: {
      backgroundColor: isLight ? "rgba(217, 119, 6, 0.17)" : "rgba(245, 158, 11, 0.22)",
      borderColor: isLight ? "rgba(180, 83, 9, 0.45)" : "rgba(245, 158, 11, 0.56)",
    },
    pillTriggerActiveHovered: {
      backgroundColor: isLight ? "rgba(217, 119, 6, 0.22)" : "rgba(245, 158, 11, 0.28)",
    },
    triggerPressed: {
      transform: [{ scale: MOTION_PRESS_SCALE.iconButton }],
    },
    pillContent: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
    },
    pillCount: {
      fontSize: 12,
      lineHeight: 14,
      fontWeight: theme.fontWeight.semibold,
      fontVariant: ["tabular-nums"],
      color: isLight ? theme.colors.palette.amber[700] : theme.colors.palette.yellow[400],
    },
    filterDot: {
      position: "absolute",
      right: 2,
      top: 2,
      width: 6,
      height: 6,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.accent,
      borderWidth: 1.5,
      borderColor: theme.colors.surfaceSidebar,
    },
    tooltipRow: {
      flexDirection: "row",
      alignItems: "center",
    },
    tooltipText: {
      fontSize: Math.round(theme.fontSize.base * 0.8125),
      lineHeight: Math.ceil(theme.fontSize.base * 0.8125 * 1.4),
      color: theme.colors.popoverForeground,
    },
  };
});
