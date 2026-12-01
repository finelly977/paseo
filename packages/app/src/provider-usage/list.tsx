import { Fragment, useCallback } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { settingsStyles } from "@/styles/settings";
import { ProviderUsageCard } from "./card";
import type { ProviderUsage } from "./types";

function ProviderUsageListItem({
  usage,
  onRefreshProvider,
  isRefreshing,
}: {
  usage: ProviderUsage;
  onRefreshProvider?: (providerId: string) => void;
  isRefreshing: boolean;
}) {
  const handleManualRefresh = useCallback(() => {
    onRefreshProvider?.(usage.providerId);
  }, [onRefreshProvider, usage.providerId]);

  return (
    <ProviderUsageCard
      usage={usage}
      onManualRefresh={onRefreshProvider ? handleManualRefresh : undefined}
      isManualRefreshing={isRefreshing}
    />
  );
}

export function ProviderUsageList({
  providers,
  onRefreshProvider,
  refreshingProviderIds,
}: {
  providers: ProviderUsage[];
  onRefreshProvider?: (providerId: string) => void;
  refreshingProviderIds?: ReadonlySet<string>;
}) {
  return (
    <View style={settingsStyles.card}>
      {providers.map((usage, index) => (
        <Fragment key={usage.providerId}>
          {index > 0 ? <View style={styles.divider} /> : null}
          <ProviderUsageListItem
            usage={usage}
            onRefreshProvider={onRefreshProvider}
            isRefreshing={refreshingProviderIds?.has(usage.providerId) === true}
          />
        </Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  divider: {
    height: 1,
    backgroundColor: theme.colors.border,
  },
}));
