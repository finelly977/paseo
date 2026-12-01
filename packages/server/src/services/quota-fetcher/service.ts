import type { Logger } from "pino";
import type { ProviderUsage } from "../../server/messages.js";
import { createProviderUsageFetchers } from "./manifest.js";
import type { ProviderApiFetch, ProviderUsageFetcher } from "./provider.js";
import { unavailableUsage } from "./usage.js";

export interface ProviderUsageServiceOptions {
  logger: Logger;
  fetchers?: ProviderUsageFetcher[];
  fetch?: ProviderApiFetch;
  cacheTtlMs?: number;
  now?: () => number;
}

export interface ProviderUsageListResult {
  fetchedAt: string;
  providers: ProviderUsage[];
}

const DEFAULT_PROVIDER_USAGE_CACHE_TTL_MS = 5 * 60 * 1000;

export class ProviderUsageService {
  private readonly logger: Logger;
  private readonly fetchers: ProviderUsageFetcher[];
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cached = new Map<
    string,
    {
      usage: ProviderUsage;
      refresh: "manual" | "automatic";
      fetchedAtMs: number;
    }
  >();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly listInFlight = new Map<string, Promise<void>>();
  private snapshot: ProviderUsageListResult | null = null;

  constructor(options: ProviderUsageServiceOptions) {
    this.logger = options.logger.child({ module: "provider-usage-service" });
    this.fetchers =
      options.fetchers ??
      createProviderUsageFetchers({
        logger: this.logger,
        fetch: options.fetch,
      });
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_PROVIDER_USAGE_CACHE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  async listUsage(options?: {
    forceRefresh?: boolean;
    providers?: string[];
  }): Promise<ProviderUsageListResult> {
    const targets = new Set(options?.providers?.map((id) => id.trim().toLowerCase()));
    const nowMs = this.now();
    if (targets.size > 0) {
      const selected = this.fetchers.filter(({ providerId }) =>
        targets.has(providerId.toLowerCase()),
      );
      await Promise.all(selected.map((fetcher) => this.fetchUsage(fetcher, nowMs)));
    } else {
      const stale = this.fetchers.filter(({ providerId, manualOnly }) => {
        const cached = this.cached.get(providerId);
        if (manualOnly) return cached?.refresh !== "manual";
        return !cached || options?.forceRefresh || nowMs - cached.fetchedAtMs >= this.cacheTtlMs;
      });
      await this.refreshList(stale, nowMs);
    }

    return (this.snapshot ??= {
      fetchedAt: new Date(nowMs).toISOString(),
      providers: this.fetchers.flatMap(
        ({ providerId }) => this.cached.get(providerId)?.usage ?? [],
      ),
    });
  }

  private async refreshList(stale: ProviderUsageFetcher[], nowMs: number): Promise<void> {
    // 同批列表读取共享已启动的项；强制刷新仍可补上上一批因 TTL 未查询的提供方。
    const started: string[] = [];
    try {
      await Promise.all(
        stale.map((fetcher) => {
          const id = fetcher.providerId;
          const pending = this.listInFlight.get(id);
          if (pending) return pending;
          const request = fetcher.manualOnly
            ? this.updateUsage(fetcher, true, nowMs)
            : this.fetchUsage(fetcher, nowMs);
          started.push(id);
          this.listInFlight.set(id, request);
          return request;
        }),
      );
    } finally {
      for (const id of started) this.listInFlight.delete(id);
    }
  }

  private fetchUsage(fetcher: ProviderUsageFetcher, nowMs: number): Promise<void> {
    const id = fetcher.providerId;
    const pending = this.inFlight.get(id);
    if (pending) return pending;
    const request = this.updateUsage(fetcher, false, nowMs).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, request);
    return request;
  }

  private async updateUsage(
    fetcher: ProviderUsageFetcher,
    idle: boolean,
    nowMs: number,
  ): Promise<void> {
    let usage: ProviderUsage;
    try {
      usage = idle
        ? ((await fetcher.getIdleUsage?.()) ?? unavailableUsage(fetcher))
        : await fetcher.fetchUsage();
    } catch (error) {
      this.logger.debug(
        { err: error, providerId: fetcher.providerId },
        "Provider usage fetch failed",
      );
      usage = unavailableUsage({
        providerId: fetcher.providerId,
        displayName: fetcher.displayName,
        error: error instanceof Error ? error.message : String(error),
      });
      if (fetcher.manualOnly) usage.manualOnly = true;
    }
    // 较晚完成的安装探测不能覆盖用户刚刚取得的额度。
    if (idle && this.cached.get(fetcher.providerId)?.refresh === "manual") return;
    this.cached.set(fetcher.providerId, {
      usage,
      refresh: fetcher.manualOnly && !idle ? "manual" : "automatic",
      fetchedAtMs: nowMs,
    });
    this.snapshot = null;
  }
}
