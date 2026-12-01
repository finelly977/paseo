import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { homedir } from "node:os";
import { promisify, stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { findDefaultAgyBinary } from "../../../server/agent/providers/agy-acp-agent.js";
import type { ProviderUsage, ProviderUsageWindow } from "../../../server/messages.js";
import type { ProviderUsageFetcher } from "../provider.js";
import { toneFromUsedPct, unavailableUsage } from "../usage.js";

interface AgyQuotaProviderOptions {
  binaryResolver?: typeof findDefaultAgyBinary;
  execCommand?: (
    binary: string,
    args: string[],
    options: ExecFileOptionsWithStringEncoding,
  ) => Promise<{ stdout: string; stderr: string }>;
  now?: () => number;
}

const outputSchema = z.object({
  status: z.unknown().optional(),
  error: z.unknown().optional(),
  response: z.unknown().optional(),
  command: z.unknown().optional(),
});
const groupsSchema = z.object({ data: z.object({ groups: z.array(z.unknown()) }) });
const commandFailureSchema = z.object({
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  killed: z.boolean().optional(),
  code: z.union([z.string(), z.number()]).nullish(),
});
const groupSchema = z.object({ name: z.string().trim().min(1), buckets: z.array(z.unknown()) });
const bucketSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1),
  window: z.string().nullish(),
  remaining_fraction: z.number().finite(),
  reset_time: z.unknown().optional(),
});
type Bucket = z.infer<typeof bucketSchema>;

function bucketKind(bucket: Bucket): "5h" | "Weekly" | null {
  if (bucket.window === "5h" || /\b(?:5h|five[ -]hour)\b/i.test(bucket.name)) return "5h";
  if (bucket.window === "weekly" || /\bweekly\b/i.test(bucket.name)) return "Weekly";
  return null;
}

function usageWindows(output: z.infer<typeof outputSchema>): ProviderUsageWindow[] {
  const groups = new Map<string, Bucket[]>();
  const command = groupsSchema.safeParse(output.command);
  if (command.success) {
    for (const entry of command.data.data.groups) {
      const group = groupSchema.safeParse(entry);
      if (!group.success) continue;
      const buckets = group.data.buckets.flatMap((value) => {
        const bucket = bucketSchema.safeParse(value);
        return bucket.success ? [bucket.data] : [];
      });
      if (buckets.length) {
        const previous = groups.get(group.data.name);
        if (previous) previous.push(...buckets);
        else groups.set(group.data.name, buckets);
      }
    }
  }
  if (!groups.size && typeof output.response === "string") {
    for (const line of output.response.split(/\r?\n/)) {
      const fields = line.split("\t").map((field) => field.trim());
      const [group, name, pct, reset_time] = fields;
      if (
        fields.length !== 4 ||
        !group ||
        !name ||
        !pct ||
        !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%$/.test(pct)
      ) {
        continue;
      }
      const fraction = Number(pct.slice(0, -1)) / 100;
      if (!Number.isFinite(fraction)) continue;
      const buckets = groups.get(group) ?? [];
      buckets.push({ name, remaining_fraction: fraction, reset_time });
      groups.set(group, buckets);
    }
  }
  return Array.from(groups).flatMap(([group, buckets]) =>
    buckets
      .sort((a, b) => Number(bucketKind(b) === "5h") - Number(bucketKind(a) === "5h"))
      .map((bucket) => {
        const fraction = Math.max(0, Math.min(1, bucket.remaining_fraction));
        const usedPct = Math.round((1 - fraction) * 1000) / 10;
        const resetMs = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
        return {
          id: bucket.id ?? `${group}:${bucket.name}`,
          label: `${group} · ${bucketKind(bucket) ?? bucket.name}`,
          usedPct,
          remainingPct: Math.round(fraction * 1000) / 10,
          resetsAt: resetMs > 0 ? new Date(resetMs).toISOString() : null,
          tone: toneFromUsedPct(usedPct),
        };
      }),
  );
}

function briefError(value: unknown): string | undefined {
  const text = value && typeof value === "object" && "message" in value ? value.message : value;
  if (typeof text !== "string") return undefined;
  const line = stripVTControlCharacters(text)
    .trim()
    .split(/[\r\n]/, 1)[0];
  return line && !/^at\s/.test(line) ? line.slice(0, 240) : undefined;
}

function parseUsage(stdout: string, stderr: string, failure?: string): ProviderUsageWindow[] {
  const diagnostic = briefError(stderr);
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch (cause) {
    throw new Error(diagnostic ?? failure ?? "Antigravity CLI 返回了无效的 JSON", { cause });
  }
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) throw new Error(diagnostic ?? failure ?? "无法识别 Antigravity 额度响应");
  const reason = briefError(parsed.data.error) ?? diagnostic;
  if (failure || parsed.data.status !== "SUCCESS") {
    throw new Error(reason ?? failure ?? "Antigravity 额度查询失败");
  }
  const windows = usageWindows(parsed.data);
  if (!windows.length) throw new Error(reason ?? "Antigravity 未返回有效的额度窗口");
  return windows;
}

export class AgyQuotaProvider implements ProviderUsageFetcher {
  readonly providerId = "agy";
  readonly displayName = "Antigravity";
  readonly manualOnly = true;
  private readonly binaryResolver;
  private readonly execCommand;
  private readonly now;

  constructor(options: AgyQuotaProviderOptions = {}) {
    this.binaryResolver = options.binaryResolver ?? findDefaultAgyBinary;
    this.execCommand = options.execCommand ?? promisify(execFile);
    this.now = options.now ?? Date.now;
  }

  async getIdleUsage(): Promise<ProviderUsage> {
    const usage = unavailableUsage(this);
    return (await this.binaryResolver())
      ? { ...usage, sourceLabel: "agy /usage", fetchedAt: null, manualOnly: true }
      : usage;
  }

  async fetchUsage(): Promise<ProviderUsage> {
    const base = {
      ...unavailableUsage(this),
      sourceLabel: "agy /usage",
      fetchedAt: new Date(this.now()).toISOString(),
      manualOnly: true,
    };
    try {
      const binary = await this.binaryResolver();
      if (!binary) throw new Error("未检测到 Antigravity CLI (agy)");
      let stdout: string;
      let stderr: string;
      let failure: string | undefined;
      try {
        ({ stdout, stderr } = await this.execCommand(
          binary,
          ["-p", "/usage", "--output-format", "json", "--print-timeout", "15s"],
          {
            cwd: homedir(),
            timeout: 20_000,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
          },
        ));
      } catch (error) {
        // 非零退出时，execFile 把输出附在异常上；stdout 里仍可能有 CLI 的业务错误。
        const detail = commandFailureSchema.safeParse(error).data;
        stdout = detail?.stdout ?? "";
        stderr = detail?.stderr ?? "";
        const message = briefError(error);
        if (detail?.killed || detail?.code === "ETIMEDOUT") {
          failure = "Antigravity 额度查询超时";
        } else {
          failure =
            message && !message.startsWith("Command failed:")
              ? message
              : "Antigravity CLI 执行失败";
        }
      }
      return { ...base, status: "available", windows: parseUsage(stdout, stderr, failure) };
    } catch (error) {
      return { ...base, status: "error", error: briefError(error) ?? "Antigravity 额度查询失败" };
    }
  }
}
