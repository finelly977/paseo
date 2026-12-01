import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { RefreshCw } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { getProviderIcon } from "@/components/provider-icons";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { StatusBadge } from "@/components/ui/status-badge";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import type { Theme } from "@/styles/theme";
import { ProviderUsageBalanceBar } from "./balance-bar";
import { getManualUsageCopy } from "./copy";
import { formatAgo } from "./format";
import type { ProviderUsage } from "./types";
import { ProviderUsageWindowBar } from "./window-bar";

interface ProviderUsageIconProps {
  iconKey: string;
  size: number;
  color?: string;
}

function ProviderUsageIcon({ iconKey, size, color = "" }: ProviderUsageIconProps) {
  const Icon = getProviderIcon(iconKey);
  return <Icon size={size} color={color} />;
}

const ThemedProviderUsageIcon = withUnistyles(ProviderUsageIcon);
const ThemedRefreshCw = withUnistyles(RefreshCw);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const mutedIconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function isManualIdleUsage(usage: ProviderUsage): boolean {
  return (
    usage.manualOnly === true &&
    usage.status === "unavailable" &&
    usage.windows.length === 0 &&
    !usage.error
  );
}

function statusText(usage: ProviderUsage): string | null {
  if (usage.status === "available") return null;
  if (isManualIdleUsage(usage)) return null;
  return usage.status === "error" ? "Error" : "Unavailable";
}

function footerText(usage: ProviderUsage): string | null {
  if (isManualIdleUsage(usage)) return null;
  const updated = formatAgo(usage.fetchedAt);
  const parts = [usage.sourceLabel, updated ? `Updated ${updated}` : null].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

function resolveManualActionLabel(input: {
  isRefreshing: boolean;
  isManualIdle: boolean;
  isError: boolean;
  copy: ReturnType<typeof getManualUsageCopy>;
}): string {
  if (input.isRefreshing) return input.copy.querying;
  if (input.isManualIdle) return input.copy.query;
  if (input.isError) return input.copy.retry;
  return input.copy.refresh;
}

function CompactManualActionButton({
  providerId,
  label,
  loading,
  onPress,
}: {
  providerId: string;
  label: string;
  loading: boolean;
  onPress: () => void;
}) {
  const buttonStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.compactAction,
      (hovered || pressed) && !loading && styles.compactActionInteractive,
      loading && styles.compactActionDisabled,
    ],
    [loading],
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={loading}
      onPress={onPress}
      style={buttonStyle}
      testID={`provider-usage-manual-refresh-${providerId}`}
    >
      {loading ? (
        <ThemedLoadingSpinner size={12} uniProps={mutedIconColor} />
      ) : (
        <ThemedRefreshCw size={11} uniProps={mutedIconColor} />
      )}
      <Text dataSet={COMPACT_LABEL_DATASET} style={styles.compactActionText} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function ManualRefreshAction({
  providerId,
  label,
  compact,
  manualIdle,
  loading,
  onPress,
}: {
  providerId: string;
  label: string;
  compact: boolean;
  manualIdle: boolean;
  loading: boolean;
  onPress: () => void;
}) {
  if (compact) {
    return (
      <CompactManualActionButton
        providerId={providerId}
        label={label}
        loading={loading}
        onPress={onPress}
      />
    );
  }
  return (
    <Button
      variant={manualIdle ? "secondary" : "ghost"}
      size="sm"
      leftIcon={RefreshCw}
      loading={loading}
      disabled={loading}
      onPress={onPress}
      accessibilityLabel={label}
      testID={`provider-usage-manual-refresh-${providerId}`}
    >
      {label}
    </Button>
  );
}

export function ProviderUsageCard({
  usage,
  compact = false,
  onManualRefresh,
  isManualRefreshing = false,
}: {
  usage: ProviderUsage;
  compact?: boolean;
  onManualRefresh?: () => void;
  isManualRefreshing?: boolean;
}) {
  const { i18n } = useTranslation();
  const manualCopy = getManualUsageCopy(i18n.language);
  const manualIdle = isManualIdleUsage(usage);
  const showManualAction = usage.manualOnly === true && Boolean(onManualRefresh);
  const manualActionLabel = resolveManualActionLabel({
    isRefreshing: isManualRefreshing,
    isManualIdle: manualIdle,
    isError: usage.status === "error",
    copy: manualCopy,
  });
  const status = statusText(usage);
  const footer = footerText(usage);
  const balances = usage.balances ?? [];
  const details = usage.details ?? [];

  const containerStyle = useMemo(
    () => [styles.container, compact ? styles.containerCompact : styles.containerPadded],
    [compact],
  );
  const dotStyle = useMemo(
    () => [
      styles.statusDot,
      usage.status === "available" && styles.statusDotAvailable,
      usage.status === "error" && styles.statusDotError,
    ],
    [usage.status],
  );

  return (
    <View style={containerStyle}>
      <View style={styles.header}>
        <ThemedProviderUsageIcon iconKey={usage.providerId} size={14} uniProps={mutedIconColor} />
        <Text style={styles.name} numberOfLines={1}>
          {usage.displayName}
        </Text>
        {usage.planLabel ? <StatusBadge label={usage.planLabel} variant="muted" /> : null}
        <View style={styles.headerSpacer} />
        {status ? (
          <View style={styles.statusRow}>
            <View style={dotStyle} />
            <Text style={styles.statusLabel}>{status}</Text>
          </View>
        ) : null}
        {showManualAction && onManualRefresh ? (
          <ManualRefreshAction
            providerId={usage.providerId}
            label={manualActionLabel}
            compact={compact}
            manualIdle={manualIdle}
            loading={isManualRefreshing}
            onPress={onManualRefresh}
          />
        ) : null}
      </View>

      {manualIdle ? (
        <Text
          dataSet={compact ? COMPACT_LABEL_DATASET : undefined}
          style={compact ? styles.manualHintCompact : styles.manualHint}
        >
          {compact ? manualCopy.compactHint : manualCopy.hint}
        </Text>
      ) : null}

      {usage.error ? (
        <Text style={styles.error} numberOfLines={3}>
          {usage.error}
        </Text>
      ) : null}

      {usage.windows.length > 0 || balances.length > 0 ? (
        <View style={styles.bars}>
          {usage.windows.map((window) => (
            <ProviderUsageWindowBar key={window.id} window={window} />
          ))}
          {balances.map((balance) => (
            <ProviderUsageBalanceBar key={balance.id} balance={balance} />
          ))}
        </View>
      ) : null}

      {details.length > 0 ? (
        <View style={styles.details}>
          {details.map((detail) => (
            <View key={detail.id} style={styles.detailRow}>
              <Text style={styles.detailLabel} numberOfLines={1}>
                {detail.label}
              </Text>
              <Text style={styles.detailValue} numberOfLines={1}>
                {detail.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {footer ? (
        <Text style={styles.footer} numberOfLines={1}>
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[3],
  },
  containerPadded: {
    gap: theme.spacing[4],
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  containerCompact: {
    gap: theme.spacing[3],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  name: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  headerSpacer: {
    flex: 1,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.foregroundMuted,
  },
  statusDotAvailable: {
    backgroundColor: theme.colors.statusSuccess,
  },
  statusDotError: {
    backgroundColor: theme.colors.statusDanger,
  },
  statusLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
  },
  compactAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 3,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  compactActionInteractive: {
    backgroundColor: theme.colors.surface3,
  },
  compactActionDisabled: {
    opacity: 0.65,
  },
  compactActionText: {
    color: theme.colors.foreground,
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: theme.fontWeight.medium,
  },
  manualHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    lineHeight: Math.round(theme.fontSize.xs * 1.45),
  },
  manualHintCompact: {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
    lineHeight: 16,
  },
  bars: {
    gap: theme.spacing[3],
  },
  details: {
    gap: theme.spacing[1],
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  detailLabel: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
  },
  detailValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xs,
  },
  error: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.xs,
    lineHeight: theme.fontSize.xs * 1.4,
  },
  footer: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
  },
}));
