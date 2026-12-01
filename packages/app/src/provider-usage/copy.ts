// User-facing copy for the provider-usage surfaces, centralized so localization
// is a single-file change. Keep existing top-level keys stable for tests while
// providing localized copy for manual-only provider actions.
export const providerUsageCopy = {
  title: "Plan usage",
  refresh: "Refresh",
  refreshing: "Refreshing...",
  loading: "Loading usage...",
  empty: "No usage data",
  errorTitle: "Unable to load usage",
  hostUnavailable: "Connect to this host to see provider usage",
  hostUpgradeRequired: "Update the host to see provider usage",
  clientUnavailable: "Host connection is not ready",
  retry: "Try again",
  tooltipLoading: "Loading plan usage…",
} as const;

export function getManualUsageCopy(language?: string | null) {
  const isZh = (language ?? "").toLowerCase().startsWith("zh");
  if (isZh) {
    return {
      query: "查询额度",
      querying: "查询中…",
      refresh: "刷新",
      retry: "重试",
      hint: "按需手动查询，不会自动触发 agy /usage。",
      compactHint: "点击手动查询账号额度",
    };
  }
  return {
    query: "Check quota",
    querying: "Checking…",
    refresh: "Refresh",
    retry: "Retry",
    hint: "Checked on demand only — never polled automatically.",
    compactHint: "Click to check account quota manually",
  };
}
