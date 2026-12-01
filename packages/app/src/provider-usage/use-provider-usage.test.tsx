/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderUsageListPayload } from "./types";
import { useProviderUsage } from "./use-provider-usage";

const runtime = vi.hoisted(() => ({
  client: {
    listProviderUsage: vi.fn<
      (options?: {
        requestId?: string;
        forceRefresh?: boolean;
        providers?: string[];
      }) => Promise<ProviderUsageListPayload>
    >(async () => ({
      requestId: "request-1",
      fetchedAt: "2026-09-18T00:00:00.000Z",
      providers: [],
    })),
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => true,
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        "server-1": {
          serverInfo: { features: { providerUsageList: true } },
        },
      },
    }),
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useProviderUsage", () => {
  beforeEach(() => {
    runtime.client.listProviderUsage.mockClear();
  });

  it("关闭后既不自动探测，也不允许手动刷新触发探测", async () => {
    const { result } = renderHook(() => useProviderUsage("server-1", { enabled: false }), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await result.current.refresh();
      await result.current.refreshProvider("agy");
    });

    expect(runtime.client.listProviderUsage).not.toHaveBeenCalled();
  });

  it("重新启用后恢复账户额度探测", async () => {
    const { rerender } = renderHook(({ enabled }) => useProviderUsage("server-1", { enabled }), {
      initialProps: { enabled: false },
      wrapper: createWrapper(),
    });

    rerender({ enabled: true });

    await waitFor(() => expect(runtime.client.listProviderUsage).toHaveBeenCalledTimes(1));
    expect(runtime.client.listProviderUsage).toHaveBeenCalledWith();
  });

  it("全局刷新透传 forceRefresh 且不附带 providers 列表", async () => {
    const { result } = renderHook(() => useProviderUsage("server-1"), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(runtime.client.listProviderUsage).toHaveBeenCalledTimes(1));
    runtime.client.listProviderUsage.mockClear();

    await act(async () => {
      await result.current.refresh();
    });

    expect(runtime.client.listProviderUsage).toHaveBeenCalledTimes(1);
    expect(runtime.client.listProviderUsage).toHaveBeenCalledWith({ forceRefresh: true });
  });

  it("手动刷新指定提供商仅请求该提供商并合并保留其它提供商缓存", async () => {
    runtime.client.listProviderUsage
      .mockResolvedValueOnce({
        requestId: "req-initial",
        fetchedAt: "2026-12-01T08:00:00.000Z",
        providers: [
          {
            providerId: "claude",
            displayName: "Claude",
            status: "available",
            planLabel: null,
            windows: [{ id: "5h", label: "5h", usedPct: 20 }],
          },
          {
            providerId: "agy",
            displayName: "Antigravity",
            status: "unavailable",
            manualOnly: true,
            planLabel: null,
            windows: [],
          },
        ],
      })
      .mockResolvedValueOnce({
        requestId: "req-manual",
        fetchedAt: "2026-12-01T08:01:00.000Z",
        providers: [
          {
            providerId: "agy",
            displayName: "Antigravity",
            status: "available",
            manualOnly: true,
            planLabel: null,
            sourceLabel: "agy /usage",
            fetchedAt: "2026-12-01T08:01:00.000Z",
            windows: [{ id: "gemini-5h", label: "Gemini 5h", usedPct: 22, remainingPct: 78 }],
          },
        ],
      });

    const { result } = renderHook(() => useProviderUsage("server-1"), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.view.kind).toBe("ready"));

    await act(async () => {
      await result.current.refreshProvider("agy");
    });

    expect(runtime.client.listProviderUsage).toHaveBeenLastCalledWith({
      providers: ["agy"],
      forceRefresh: true,
    });
    expect(result.current.refreshingProviderIds.has("agy")).toBe(false);
    expect(result.current.view.kind).toBe("ready");
    if (result.current.view.kind === "ready") {
      expect(result.current.view.payload.providers.map((item) => item.providerId)).toEqual([
        "claude",
        "agy",
      ]);
      expect(result.current.view.payload.providers[1]?.status).toBe("available");
      expect(result.current.view.payload.providers[1]?.windows).toHaveLength(1);
    }
  });
});
