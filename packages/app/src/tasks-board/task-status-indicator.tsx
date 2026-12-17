import { memo, useMemo } from "react";
import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { AlertCircle, Archive, CheckCircle2, CircleAlert } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SyncedLoader } from "@/components/synced-loader";
import { ProjectIconView } from "@/components/project-icon-view";
import { projectIconToDataUri, useProjectIconQuery } from "@/hooks/use-project-icon-query";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import type { Theme } from "@/styles/theme";
import type { TaskBoardLaneId } from "./model";

const ThemedSyncedLoader = withUnistyles(SyncedLoader);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedAlertCircle = withUnistyles(AlertCircle);
const ThemedCheckCircle2 = withUnistyles(CheckCircle2);
const ThemedArchive = withUnistyles(Archive);

const loaderColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const warningColorMapping = (theme: Theme) => ({ color: theme.colors.statusWarning });
const dangerColorMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });

export const TaskStatusIndicator = memo(function TaskStatusIndicator({
  lane,
  isFailed,
  size = 14,
}: {
  lane: TaskBoardLaneId;
  isFailed: boolean;
  size?: number;
}) {
  if (lane === "running") {
    return (
      <View style={styles.statusSlot}>
        <ThemedSyncedLoader size={Math.max(10, size - 3)} uniProps={loaderColorMapping} />
      </View>
    );
  }
  if (lane === "waiting") {
    return (
      <View style={styles.statusSlot}>
        <ThemedCircleAlert size={size} uniProps={warningColorMapping} />
      </View>
    );
  }
  if (isFailed) {
    return (
      <View style={styles.statusSlot}>
        <ThemedAlertCircle size={size} uniProps={dangerColorMapping} />
      </View>
    );
  }
  if (lane === "review") {
    return (
      <View style={styles.statusSlot}>
        <View style={styles.unreadDot} />
      </View>
    );
  }
  if (lane === "archived") {
    return (
      <View style={styles.statusSlot}>
        <ThemedArchive size={Math.max(12, size - 1)} uniProps={mutedColorMapping} />
      </View>
    );
  }
  return (
    <View style={styles.statusSlot}>
      <ThemedCheckCircle2 size={Math.max(12, size - 1)} uniProps={mutedColorMapping} />
    </View>
  );
});

interface RingSvgProps {
  pct: number;
  size: number;
  trackColor?: string;
  progressColor?: string;
}

function ContextRingSvg({
  pct,
  size,
  trackColor = "#3f3f46",
  progressColor = "#a1a1aa",
}: RingSvgProps) {
  const strokeWidth = 2;
  const radius = (size - strokeWidth) / 2;
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, pct));
  const strokeDashoffset = circumference * (1 - clamped / 100);

  return (
    <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <Circle
        cx={center}
        cy={center}
        r={radius}
        stroke={trackColor}
        strokeWidth={strokeWidth}
        fill="none"
      />
      <Circle
        cx={center}
        cy={center}
        r={radius}
        stroke={progressColor}
        strokeWidth={strokeWidth}
        strokeDasharray={`${circumference} ${circumference}`}
        strokeDashoffset={strokeDashoffset}
        strokeLinecap="round"
        fill="none"
        transform={`rotate(-90 ${center} ${center})`}
      />
    </Svg>
  );
}

const ThemedContextRingSvg = withUnistyles(ContextRingSvg);
const normalRingMapping = (theme: Theme) => ({
  trackColor: theme.colors.surface3,
  progressColor: theme.colors.foregroundMuted,
});
const warningRingMapping = (theme: Theme) => ({
  trackColor: theme.colors.surface3,
  progressColor: theme.colors.statusWarning,
});
const dangerRingMapping = (theme: Theme) => ({
  trackColor: theme.colors.surface3,
  progressColor: theme.colors.statusDanger,
});

function resolveRingColors(pct: number) {
  if (pct > 90) return dangerRingMapping;
  if (pct >= 70) return warningRingMapping;
  return normalRingMapping;
}

function resolveRingLabelStyle(pct: number) {
  if (pct > 90) return styles.ringLabelDanger;
  if (pct >= 70) return styles.ringLabelWarning;
  return styles.ringLabelMuted;
}

export const TaskContextRing = memo(function TaskContextRing({
  pct,
  size = 14,
  showLabel = false,
}: {
  pct: number | null;
  size?: number;
  showLabel?: boolean;
}) {
  if (pct === null) return null;
  const mapping = resolveRingColors(pct);
  const textStyle = resolveRingLabelStyle(pct);

  return (
    <View style={styles.ringWrap}>
      <ThemedContextRingSvg pct={pct} size={size} uniProps={mapping} />
      {showLabel ? (
        <Text dataSet={COMPACT_LABEL_DATASET} style={textStyle}>
          {pct}%
        </Text>
      ) : null}
    </View>
  );
});

export const TaskProjectBadge = memo(function TaskProjectBadge({
  serverId,
  cwd,
  projectKey,
  initial,
  size = 16,
}: {
  serverId: string;
  cwd: string | null;
  projectKey: string;
  initial: string;
  size?: number;
}) {
  const { icon } = useProjectIconQuery({ serverId, cwd: cwd ?? "" });
  const dataUri = useMemo(() => projectIconToDataUri(icon), [icon]);
  const boxStyle = useMemo(() => [styles.projectIconBox, { width: size, height: size }], [size]);
  const imgStyle = useMemo(() => [styles.projectIconImg, { width: size, height: size }], [size]);

  return (
    <ProjectIconView
      iconDataUri={dataUri}
      initial={initial}
      projectKey={projectKey}
      imageStyle={imgStyle}
      fallbackStyle={boxStyle}
      textStyle={styles.projectIconText}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  statusSlot: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 9999,
    backgroundColor: theme.colors.statusSuccess,
  },
  ringWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  ringLabelMuted: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  ringLabelWarning: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: theme.fontFamily.mono,
    fontWeight: "600",
    color: theme.colors.statusWarning,
  },
  ringLabelDanger: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: theme.fontFamily.mono,
    fontWeight: "600",
    color: theme.colors.statusDanger,
  },
  projectIconBox: {
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  projectIconImg: {
    borderRadius: 4,
    flexShrink: 0,
  },
  projectIconText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: "600",
  },
}));
