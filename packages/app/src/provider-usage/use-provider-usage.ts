import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { providerUsageCopy } from "./copy";
import type { ProviderUsageListPayload, ProviderUsageView } from "./types";

export const PROVIDER_USAGE_STALE_TIME_MS = 5 * 60 * 1000;

type ProviderUsageClient = Pick<DaemonClient, "listProviderUsage">;

export function providerUsageQueryKey(serverId: string | null | undefined) {
  return ["providerUsage", serverId ?? ""] as const;
}

function mergeProviderUsagePayload(
  previous: ProviderUsageListPayload | undefined,
  incoming: ProviderUsageListPayload,
): ProviderUsageListPayload {
  if (!previous) return incoming;
  const incomingById = new Map(
    incoming.providers.map((entry) => [entry.providerId.toLowerCase(), entry]),
  );
  const merged = previous.providers.map(
    (entry) => incomingById.get(entry.providerId.toLowerCase()) ?? entry,
  );
  const seen = new Set(merged.map((entry) => entry.providerId.toLowerCase()));
  for (const entry of incoming.providers) {
    if (!seen.has(entry.providerId.toLowerCase())) {
      merged.push(entry);
    }
  }
  return {
    ...incoming,
    providers: merged,
  };
}

async function fetchProviderUsage(
  client: ProviderUsageClient,
  options?: { forceRefresh?: boolean; providers?: string[] },
): Promise<ProviderUsageListPayload> {
  if (options && (options.forceRefresh || options.providers?.length)) {
    return client.listProviderUsage(options);
  }
  return client.listProviderUsage();
}

interface UseProviderUsageOptions {
  enabled?: boolean;
}

export function useProviderUsage(
  serverId: string | null | undefined,
  options: UseProviderUsageOptions = {},
): {
  view: ProviderUsageView;
  refresh: () => Promise<void>;
  refreshProvider: (providerId: string) => Promise<void>;
  refreshingProviderIds: ReadonlySet<string>;
  canFetch: boolean;
} {
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const supportsProviderUsage = useSessionStore(
    (state) => state.sessions[serverId ?? ""]?.serverInfo?.features?.providerUsageList === true,
  );
  const queryKey = useMemo(() => providerUsageQueryKey(serverId), [serverId]);
  const canFetch = Boolean(serverId && client && isConnected && supportsProviderUsage);
  const enabled = Boolean((options.enabled ?? true) && canFetch);
  const [refreshingProviderIds, setRefreshingProviderIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const queryFn = useCallback(async () => {
    if (!client) {
      throw new Error(providerUsageCopy.clientUnavailable);
    }
    return fetchProviderUsage(client);
  }, [client]);

  const query = useQuery({
    queryKey,
    queryFn,
    enabled,
    staleTime: PROVIDER_USAGE_STALE_TIME_MS,
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const refresh = useCallback(async () => {
    if (!enabled || !client) return;
    await queryClient.cancelQueries({ queryKey });
    await queryClient.fetchQuery({
      queryKey,
      queryFn: () => fetchProviderUsage(client, { forceRefresh: true }),
      staleTime: 0,
    });
  }, [client, enabled, queryClient, queryKey]);

  const refreshProvider = useCallback(
    async (providerId: string) => {
      const normalized = providerId.trim();
      if (!enabled || !client || !normalized) return;
      setRefreshingProviderIds((current) => {
        if (current.has(normalized)) return current;
        const next = new Set(current);
        next.add(normalized);
        return next;
      });
      try {
        const payload = await fetchProviderUsage(client, {
          providers: [normalized],
          forceRefresh: true,
        });
        queryClient.setQueryData<ProviderUsageListPayload>(queryKey, (previous) =>
          mergeProviderUsagePayload(previous, payload),
        );
      } finally {
        setRefreshingProviderIds((current) => {
          if (!current.has(normalized)) return current;
          const next = new Set(current);
          next.delete(normalized);
          return next;
        });
      }
    },
    [client, enabled, queryClient, queryKey],
  );

  const view = useMemo<ProviderUsageView>(() => {
    if (!serverId || !client || !isConnected) {
      return { kind: "error", message: providerUsageCopy.hostUnavailable };
    }
    if (!supportsProviderUsage) {
      return { kind: "error", message: providerUsageCopy.hostUpgradeRequired };
    }
    if (query.data) {
      return {
        kind: "ready",
        payload: query.data,
        isRefreshing: query.isFetching,
      };
    }
    if (query.isError) {
      return {
        kind: "error",
        message: query.error instanceof Error ? query.error.message : String(query.error),
      };
    }
    return { kind: "loading" };
  }, [
    client,
    isConnected,
    query.data,
    query.error,
    query.isError,
    query.isFetching,
    serverId,
    supportsProviderUsage,
  ]);

  return { view, refresh, refreshProvider, refreshingProviderIds, canFetch };
}
