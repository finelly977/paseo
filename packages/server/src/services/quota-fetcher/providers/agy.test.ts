import { homedir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { AgyQuotaProvider } from "./agy.js";

const fetchedAt = "2026-12-01T07:22:36.000Z";
const binary = "/test/bin/agy";
const emptyUsage = {
  providerId: "agy",
  displayName: "Antigravity",
  status: "unavailable",
  planLabel: null,
  windows: [],
  balances: [],
  details: [],
  error: null,
};
const manualUsage = { ...emptyUsage, sourceLabel: "agy /usage", manualOnly: true };

function fixture(output: unknown, installed = true) {
  const execCommand = vi.fn(async () => ({ stdout: JSON.stringify(output), stderr: "" }));
  const binaryResolver = vi.fn(async () => (installed ? binary : null));
  const provider = new AgyQuotaProvider({
    binaryResolver,
    execCommand,
    now: () => Date.parse(fetchedAt),
  });
  return { provider, binaryResolver, execCommand };
}

describe("AgyQuotaProvider", () => {
  it("已安装时只探测二进制，不执行额度命令", async () => {
    const { provider, binaryResolver, execCommand } = fixture(null);
    await expect(provider.getIdleUsage()).resolves.toEqual({ ...manualUsage, fetchedAt: null });
    expect(binaryResolver).toHaveBeenCalledTimes(1);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("未安装时不提供手动入口，直接查询则返回明确错误", async () => {
    const { provider, execCommand } = fixture(null, false);
    await expect(provider.getIdleUsage()).resolves.toEqual(emptyUsage);
    await expect(provider.fetchUsage()).resolves.toEqual({
      ...manualUsage,
      fetchedAt,
      status: "error",
      error: "未检测到 Antigravity CLI (agy)",
    });
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("优先使用结构化额度，保留组顺序、组内优先显示五小时窗口", async () => {
    const { provider, execCommand } = fixture({
      status: "SUCCESS",
      response: "Gemini Models\tWeekly Limit Remaining\t94%\t2026-12-08T07:22:36Z",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.9357904,
                  reset_time: "2026-12-08T07:22:36Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.7780035,
                  reset_time: "2026-12-01T12:22:36Z",
                },
              ],
            },
            {
              name: "Other Models",
              buckets: [
                {
                  id: "burst",
                  name: "Burst",
                  remaining_fraction: 1.2,
                  reset_time: "1970-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });
    await expect(provider.fetchUsage()).resolves.toEqual({
      ...manualUsage,
      fetchedAt,
      status: "available",
      windows: [
        {
          id: "gemini-5h",
          label: "Gemini Models · 5h",
          usedPct: 22.2,
          remainingPct: 77.8,
          resetsAt: "2026-12-01T12:22:36.000Z",
          tone: "ok",
        },
        {
          id: "gemini-weekly",
          label: "Gemini Models · Weekly",
          usedPct: 6.4,
          remainingPct: 93.6,
          resetsAt: "2026-12-08T07:22:36.000Z",
          tone: "ok",
        },
        {
          id: "burst",
          label: "Other Models · Burst",
          usedPct: 0,
          remainingPct: 100,
          resetsAt: null,
          tone: "ok",
        },
      ],
    });
    expect(execCommand).toHaveBeenCalledExactlyOnceWith(
      binary,
      ["-p", "/usage", "--output-format", "json", "--print-timeout", "15s"],
      { cwd: homedir(), timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
  });

  it("仅有 TSV 时按组解析有效行，限制百分比并丢弃无效重置时间", async () => {
    const { provider } = fixture({
      status: "SUCCESS",
      response: [
        "Gemini\tWeekly Limit Remaining\t25.62%\tinvalid",
        "Other\t5h\t-2%\t1969-12-31T23:59:59Z",
        "Gemini\tFive Hour Limit Remaining\t84%\t2026-12-01T15:00:00+01:00",
        "Other\tBurst\t?%\tinvalid",
      ].join("\r\n"),
    });
    const usage = await provider.fetchUsage();
    expect(usage.status).toBe("available");
    expect(usage.windows).toMatchObject([
      {
        label: "Gemini · 5h",
        usedPct: 16,
        remainingPct: 84,
        resetsAt: "2026-12-01T14:00:00.000Z",
        tone: "ok",
      },
      {
        label: "Gemini · Weekly",
        usedPct: 74.4,
        remainingPct: 25.6,
        resetsAt: null,
        tone: "warning",
      },
      { label: "Other · 5h", usedPct: 100, remainingPct: 0, resetsAt: null, tone: "danger" },
    ]);
  });

  it.each([
    {
      output: { status: "FAILED", error: { message: "请重新登录\n    at private/path" } },
      message: "请重新登录",
    },
    {
      output: { status: "SUCCESS", response: "Gemini\tWeekly\t%\tinvalid" },
      message: "Antigravity 未返回有效的额度窗口",
    },
  ])("将失败响应或无有效窗口报告为额度错误：$message", async ({ output, message }) => {
    await expect(fixture(output).provider.fetchUsage()).resolves.toEqual({
      ...manualUsage,
      fetchedAt,
      status: "error",
      error: message,
    });
  });

  it("退出码为零但 stdout 不是 JSON 时报告格式错误", async () => {
    const { provider, execCommand } = fixture(null);
    execCommand.mockResolvedValueOnce({ stdout: "not JSON", stderr: "" });
    await expect(provider.fetchUsage()).resolves.toEqual({
      ...manualUsage,
      fetchedAt,
      status: "error",
      error: "Antigravity CLI 返回了无效的 JSON",
    });
  });

  it.each([
    {
      stdout: '{"error":"账号尚未登录"}',
      stderr: "其他诊断",
      killed: false,
      message: "账号尚未登录",
    },
    {
      stdout: "not JSON",
      stderr: "无法连接服务\n    at private/path",
      killed: false,
      message: "无法连接服务",
    },
    { stdout: "", stderr: "", killed: true, message: "Antigravity 额度查询超时" },
    {
      stdout: '{"status":"SUCCESS"}',
      stderr: "",
      killed: false,
      message: "Antigravity CLI 执行失败",
    },
  ])("非零退出或超时只返回可读错误：$message", async ({ stdout, stderr, killed, message }) => {
    const { provider, execCommand } = fixture(null);
    execCommand.mockRejectedValueOnce(
      Object.assign(new Error("Command failed: private/path"), { stdout, stderr, killed }),
    );
    await expect(provider.fetchUsage()).resolves.toEqual({
      ...manualUsage,
      fetchedAt,
      status: "error",
      error: message,
    });
  });
});
