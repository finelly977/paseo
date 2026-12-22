import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import type {
  AgentLaunchContext,
  AgentSession,
  AgentSessionConfig,
  AgentSlashCommand,
  AgentStreamEvent,
} from "../agent-sdk-types.js";
import {
  buildCodexAppServerEnv,
  CodexAppServerAgentClient,
  CodexAppServerAgentSession,
  codexAppServerTurnInputFromPrompt,
  listCodexSkills,
  listCodexInstalledPluginSkills,
  mapCodexPatchNotificationToToolCall,
  mapCodexPlanUpdateToTodo,
  mapCodexPlanToToolCall,
  normalizeCodexOutputSchema,
  threadItemToTimeline,
  toAgentUsage,
} from "./codex-app-server-agent.js";

test("草稿目录读取原生启用的插件版本，排除旧缓存和停用插件", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "codex-plugin-skills-"));
  const skillPath = path.join(
    home,
    "plugins/cache/official/remotion/4.0.534/skills/render/SKILL.md",
  );
  mkdirSync(path.dirname(skillPath), { recursive: true });
  const manifestPath = path.join(
    home,
    "plugins/cache/official/remotion/4.0.534/.codex-plugin/plugin.json",
  );
  mkdirSync(path.dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, JSON.stringify({ skills: "./skills" }));
  const connectorManifest = path.join(
    home,
    "plugins/cache/official/connector/1/.codex-plugin/plugin.json",
  );
  mkdirSync(path.dirname(connectorManifest), { recursive: true });
  writeFileSync(connectorManifest, JSON.stringify({ name: "connector" }));
  writeFileSync(skillPath, "---\nname: remotion-render\ndescription: 渲染视频\n---\n正文");
  const request = vi.fn(async () => ({
    marketplaces: [
      {
        name: "official",
        plugins: [
          {
            name: "remotion",
            remotePluginId: "remote-remotion",
            version: "4.0.534",
            installed: true,
            enabled: true,
          },
          {
            name: "disabled",
            remotePluginId: "remote-disabled",
            version: "1",
            installed: true,
            enabled: false,
          },
          {
            name: "connector",
            remotePluginId: "remote-connector",
            version: "1",
            installed: true,
            enabled: true,
          },
          {
            name: "uninstalled",
            remotePluginId: "remote-uninstalled",
            version: "1",
            installed: false,
            enabled: true,
          },
        ],
      },
    ],
  }));
  try {
    await expect(
      listCodexInstalledPluginSkills({ client: { request }, cwd: "/repo", codexHome: home }),
    ).resolves.toEqual([
      { name: "remotion:remotion-render", description: "渲染视频", path: skillPath },
    ]);
    expect(request).toHaveBeenCalledWith("plugin/installed", { cwds: ["/repo"] });
    await expect(
      listCodexInstalledPluginSkills({
        client: { request: async () => ({}) },
        cwd: "/repo",
        codexHome: home,
      }),
    ).rejects.toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("mapCodexPlanUpdateToTodo", () => {
  test("preserves checklist progress without creating a plan card", () => {
    expect(
      mapCodexPlanUpdateToTodo([
        { step: "Inspect", status: "completed" },
        { step: "Implement", status: "inProgress" },
        { step: "Verify", status: "pending" },
      ]),
    ).toEqual({
      type: "todo",
      items: [
        { id: "0", text: "Inspect", status: "completed", completed: true },
        { id: "1", text: "Implement", status: "in_progress", completed: false },
        { id: "2", text: "Verify", status: "pending", completed: false },
      ],
    });
  });
});

import { CodexAppServerClient } from "./codex/app-server-transport.js";
import {
  createFakeCodexAppServer,
  type FakeCodexAppServer,
  waitForNextPermission,
  waitForNextTimelineItem,
  waitForProviderSubagent,
  waitForTimelineToolCall,
} from "./codex/test-utils/fake-app-server.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { asInternals as castInternals, createStub } from "../../test-utils/class-mocks.js";
import { buildProviderRegistry, wrapSessionProvider } from "../provider-registry.js";
import { CODEX_MODEL_CAPACITY_MESSAGE } from "./codex/capacity-retry.js";

interface CollaborationModeRecord {
  name: string;
  mode?: string | null;
  model?: string | null;
  reasoning_effort?: string | null;
  developer_instructions?: string | null;
}

interface CodexSessionTestAccess {
  ensureThreadLoaded(): Promise<void>;
  handleToolApprovalRequest(params: unknown): Promise<unknown>;
  handleNotification(method: string, params: unknown): void;
  loadPersistedHistory(): Promise<void>;
  refreshResolvedCollaborationMode(): void;
  serviceTier: string | null;
  planModeEnabled: boolean;
  collaborationModes: CollaborationModeRecord[];
  config: AgentSessionConfig;
}

interface CodexClientLike {
  request: (method: string, ...rest: unknown[]) => Promise<unknown>;
}

type CodexTestSession = AgentSession & {
  connected: boolean;
  currentThreadId: string | null;
  activeForegroundTurnId: string | null;
  client: CodexClientLike | null;
};

type TurnTerminalEvent = Extract<
  AgentStreamEvent,
  { type: "turn_completed" | "turn_failed" | "turn_canceled" }
>;

const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X1r0AAAAASUVORK5CYII=";
const CODEX_PROVIDER = "codex";

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: CODEX_PROVIDER,
    cwd: "/tmp/codex-question-test",
    modeId: "auto",
    model: "gpt-5.4",
    ...overrides,
  };
}

function createSession(
  configOverrides: Partial<AgentSessionConfig> = {},
  options: { goalsEnabled?: boolean; autoReviewEnabled?: boolean } = {},
): CodexTestSession {
  const session = new CodexAppServerAgentSession(
    createConfig(configOverrides),
    null,
    createTestLogger(),
    () => {
      throw new Error("Test session cannot spawn Codex app-server");
    },
    {},
    false,
    options.goalsEnabled === true,
    options.autoReviewEnabled === true,
  ) as CodexTestSession;
  session.connected = true;
  session.currentThreadId = "test-thread";
  session.activeForegroundTurnId = "test-turn";
  return session;
}

function createProviderWithFakeAppServer(appServer: FakeCodexAppServer): CodexAppServerAgentClient {
  const provider = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    spawnAppServer: () => appServer.spawnChild(),
    resolveCodexVersion: async () => "0.0.0",
    resolveCodexLaunchCommand: async () => process.execPath,
  });
  return provider;
}

test("全局与项目模型目录共享原生探测，显式刷新重新读取", async () => {
  const appServer = createFakeCodexAppServer();
  const provider = createProviderWithFakeAppServer(appServer);
  const global = { scope: "global" as const, force: false };
  const first = provider.fetchCatalog(global);
  const other = provider.fetchCatalog({ scope: "workspace", cwd: "/other", force: false });
  expect(await first).toEqual(await other);
  await provider.fetchCatalog({ scope: "workspace", cwd: "/third", force: false });
  expect(appServer.children).toHaveLength(1);
  await provider.fetchCatalog({ ...global, force: true });
  expect(appServer.children).toHaveLength(2);
  appServer.assertNoErrors();
});

test("模型目录探测失败不写入成功缓存，后续读取可以重试", async () => {
  let fail = true;
  const appServer = createFakeCodexAppServer({
    "model/list": () => {
      if (fail) return { __jsonRpcError: { code: -1, message: "原生模型目录不可用" } };
      return { data: [] };
    },
  });
  const provider = createProviderWithFakeAppServer(appServer);
  await expect(provider.fetchCatalog({ scope: "global", force: false })).rejects.toThrow(
    "原生模型目录不可用",
  );
  fail = false;
  await expect(provider.fetchCatalog({ scope: "global", force: false })).resolves.toMatchObject({
    models: [],
  });
  expect(appServer.children).toHaveLength(2);
});

async function startPublicSteeringSession(
  appServer: FakeCodexAppServer,
  resolveSlashCommandInvocation?: (prompt: AgentPromptInput) => Promise<{
    commandName: string;
    args?: string;
  } | null>,
): Promise<{ session: AgentSession; paseoTurnId: string }> {
  const session = new CodexAppServerAgentSession(
    createConfig({ cwd: "/workspace/project" }),
    null,
    createTestLogger(),
    () => appServer.spawnChild(),
    { resolveSlashCommandInvocation },
  );
  const started = await session.startTurn("first");
  await appServer.waitForTurnStart();
  appServer.startsTurn({ threadId: "thread-1", turnId: "native-A" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { session, paseoTurnId: started.turnId };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("Codex active-turn steering admission", () => {
  test("原生自主派发的子任务在新发送后也不会借用新回合身份", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { historyMode: "paginated" } }),
      "thread/turns/list": () => ({
        data: [{ id: "child-turn", status: "completed", items: [] }],
        nextCursor: null,
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
      { connectDesktopTools: async () => null },
    );
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    try {
      await session.connect();
      const announced = waitForProviderSubagent(session, "autonomous-child");
      appServer.startsSubAgent({
        callId: "autonomous-spawn",
        threadId: "autonomous-child",
        agentPath: "/root/process_layout_review",
      });
      await announced;
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          item: expect.objectContaining({ callId: "autonomous-spawn" }),
        }),
      );
      await session.startTurn("新的用户消息");
      events.length = 0;
      await session.refreshProviderSubagentStatuses();
      expect(events.filter((event) => event.type === "timeline")).toEqual([]);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({ id: "autonomous-child", status: "completed" }),
        }),
      );
    } finally {
      unsubscribe();
      await session.close();
      appServer.assertNoErrors();
    }
  });

  test("新回合核对旧子任务和迟到输出时，父工具始终属于派发它的原回合", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { historyMode: "paginated" } }),
      "thread/turns/list": () => ({
        data: [{ id: "child-turn", status: "completed", items: [] }],
        nextCursor: null,
      }),
    });
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    try {
      const announced = waitForProviderSubagent(session, "old-child");
      appServer.startsSubAgent({
        callId: "old-spawn",
        threadId: "old-child",
        agentPath: "/root/process_layout_review",
      });
      await announced;
      const finished = new Promise<void>((resolve) => {
        const stop = session.subscribe((event) => {
          if (event.type === "turn_completed") {
            stop();
            resolve();
          }
        });
      });
      appServer.completeTurn();
      await finished;
      const next = await session.startTurn("新的用户消息");
      events.length = 0;
      if (!session.refreshProviderSubagentStatuses) throw new Error("缺少状态核对接口");
      await session.refreshProviderSubagentStatuses();
      const childMessage = waitForProviderSubagent(session, "old-child");
      appServer.says({ threadId: "old-child", itemId: "late", text: "旧任务的迟到结果" });
      await childMessage;
      const updates = events.filter(
        (event) => event.type === "timeline" && event.item.type === "tool_call",
      );
      expect(updates.length).toBeGreaterThan(0);
      expect(updates.map((event) => event.turnId)).toEqual(updates.map(() => paseoTurnId));
      expect(updates.some((event) => event.turnId === next.turnId)).toBe(false);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({ id: "old-child" }),
        }),
      );
      const newChild = waitForProviderSubagent(session, "new-child");
      appServer.startsSubAgent({
        callId: "new-spawn",
        threadId: "new-child",
        agentPath: "/root/process_layout_review",
      });
      await newChild;
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          turnId: next.turnId,
          item: expect.objectContaining({ type: "tool_call", callId: "new-spawn" }),
        }),
      );
    } finally {
      unsubscribe();
      await session.close();
      appServer.assertNoErrors();
    }
  });

  test("只读历史恢复的子任务在新发送期间核对终态时不重新插入父回复", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { id: "parent", historyMode: "paginated" } }),
      "thread/turns/list": () => ({
        data: [{ id: "child-turn", status: "completed", items: [] }],
        nextCursor: null,
      }),
      "thread/items/list": () => ({
        data: [
          {
            turnId: "old-parent-turn",
            item: {
              type: "subAgentActivity",
              id: "old-spawn",
              kind: "started",
              agentThreadId: "child",
              agentPath: "/root/process_layout_review",
            },
          },
        ],
        nextCursor: null,
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "parent" },
      createTestLogger(),
      () => appServer.spawnChild(),
      { connectDesktopTools: async () => null },
      false,
      false,
      false,
      undefined,
      "interactive",
      false,
      true,
    );
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    try {
      await session.connect();
      if (!session.nativeHistory) throw new Error("缺少原生历史接口");
      await session.nativeHistory.readTurn("old-parent-turn", null);
      await session.startTurn("新消息");
      events.length = 0;
      await session.refreshProviderSubagentStatuses();
      expect(events.filter((event) => event.type === "timeline")).toEqual([]);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({ id: "child", status: "completed" }),
        }),
      );
    } finally {
      unsubscribe();
      await session.close();
      appServer.assertNoErrors();
    }
  });
  test.each(["started", "completed"] as const)(
    "父列表核对期间收到子任务 %s 事件时舍弃旧状态",
    async (edge) => {
      const reading = deferred<void>();
      const release = deferred<void>();
      const appServer = createFakeCodexAppServer({
        "thread/read": () => ({ thread: { historyMode: "paginated" } }),
        "thread/turns/list": async () => {
          reading.resolve();
          await release.promise;
          return {
            data: [
              {
                id: "old-turn",
                status: edge === "started" ? "completed" : "inProgress",
                items: [],
              },
            ],
            nextCursor: null,
          };
        },
      });
      const { session } = await startPublicSteeringSession(appServer);
      const events: AgentStreamEvent[] = [];
      const unsubscribe = session.subscribe((event) => events.push(event));
      try {
        const announced = waitForProviderSubagent(session, "child");
        appServer.startsSubAgent({ callId: "spawn", threadId: "child", agentPath: "/root/review" });
        await announced;
        if (!session.refreshProviderSubagentStatuses) throw new Error("缺少子任务状态核对接口");
        const refresh = session.refreshProviderSubagentStatuses();
        await reading.promise;
        const notified = waitForProviderSubagent(session, "child");
        if (edge === "started") appServer.startsTurn({ threadId: "child", turnId: "new-turn" });
        else appServer.completeTurn({ threadId: "child" });
        await notified;
        release.resolve();
        await refresh;
        expect(
          events.findLast(
            (event) => event.type === "provider_subagent" && event.event.type === "upsert",
          ),
        ).toMatchObject({
          event: { id: "child", status: edge === "started" ? "running" : "completed" },
        });
      } finally {
        release.resolve();
        unsubscribe();
        await session.close();
        appServer.assertNoErrors();
      }
    },
  );

  test.each(["inProgress", "completed", "interrupted", "failed"] as const)(
    "不打开详情，仅核对父列表即可按子任务自身的 %s 更新轨道和父工具",
    async (status) => {
      const requests: { method: string; params: unknown }[] = [];
      const appServer = createFakeCodexAppServer({
        "thread/read": (params) => {
          requests.push({ method: "thread/read", params });
          return { thread: { historyMode: "paginated" } };
        },
        "thread/turns/list": (params) => {
          requests.push({ method: "thread/turns/list", params });
          return { data: [{ id: "child-last", status, items: [] }], nextCursor: "older" };
        },
      });
      const { session: inner } = await startPublicSteeringSession(appServer);
      const session = wrapSessionProvider("codex", inner);
      const events: AgentStreamEvent[] = [];
      const unsubscribe = session.subscribe((event) => events.push(event));
      try {
        const announced = waitForProviderSubagent(session, "child");
        appServer.startsSubAgent({ callId: "spawn", threadId: "child", agentPath: "/root/review" });
        await announced;
        appServer.completeTurn();
        if (!session.refreshProviderSubagentStatuses) throw new Error("未转发子任务状态核对接口");
        await session.refreshProviderSubagentStatuses();
        const expected = {
          inProgress: "running",
          completed: "completed",
          interrupted: "canceled",
          failed: "failed",
        }[status];
        expect(
          events.findLast(
            (event) => event.type === "provider_subagent" && event.event.type === "upsert",
          ),
        ).toMatchObject({ event: { id: "child", status: expected, runId: "child-last" } });
        expect(
          events.findLast((event) => event.type === "timeline" && event.item.type === "tool_call"),
        ).toMatchObject({ item: { callId: "spawn", status: expected } });
        expect(requests).toEqual([
          { method: "thread/read", params: { threadId: "child", includeTurns: false } },
          {
            method: "thread/turns/list",
            params: {
              threadId: "child",
              cursor: null,
              limit: 1,
              sortDirection: "desc",
              itemsView: "notLoaded",
            },
          },
        ]);
      } finally {
        unsubscribe();
        await session.close();
        appServer.assertNoErrors();
      }
    },
  );

  test("重新打开原生已完成的子智能体时，定向读取其终态和最终回复，不沿用父工具的运行态", async () => {
    const requested: string[] = [];
    const appServer = createFakeCodexAppServer({
      "thread/read": (params) => {
        const parsed = z.object({ threadId: z.string() }).parse(params);
        requested.push(parsed.threadId);
        return {
          thread: {
            id: parsed.threadId,
            historyMode: "legacy",
            turns: [
              {
                id: "child-turn",
                status: "completed",
                startedAt: 1,
                completedAt: 2,
                items: [
                  {
                    type: "agentMessage",
                    id: "child-final",
                    phase: "final_answer",
                    text: "子任务已经结束，这是完整结果。",
                  },
                ],
              },
            ],
          },
        };
      },
    });
    const { session: inner } = await startPublicSteeringSession(appServer);
    const session = wrapSessionProvider("codex", inner);
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    try {
      const announced = waitForProviderSubagent(session, "child-thread");
      appServer.startsSubAgent({
        callId: "spawn",
        threadId: "child-thread",
        agentPath: "/root/layout_review",
      });
      await announced;
      if (!session.readProviderSubagentTimeline) throw new Error("没有实现子会话定向核对");
      expect(await session.readProviderSubagentTimeline("child-thread")).toEqual([
        {
          item: {
            type: "assistant_message",
            messageId: "child-final",
            text: "子任务已经结束，这是完整结果。",
          },
          timestamp: "1970-01-01T00:00:02.000Z",
          turnId: "child-turn",
        },
      ]);
      expect(
        events.findLast(
          (event) => event.type === "provider_subagent" && event.event.type === "upsert",
        ),
      ).toMatchObject({
        event: { id: "child-thread", status: "completed" },
      });
      expect(requested).toEqual(["child-thread", "child-thread"]);
    } finally {
      unsubscribe();
      await session.close();
      appServer.assertNoErrors();
    }
  });
  test.each(["started", "completed"] as const)(
    "子智能体核对期间收到 %s 原生回合事件时，不让过期快照覆盖新状态",
    async (event) => {
      const reading = deferred<void>();
      const response = deferred<void>();
      const appServer = createFakeCodexAppServer({
        "thread/read": async () => {
          reading.resolve();
          await response.promise;
          return {
            thread: {
              id: "child",
              historyMode: "legacy",
              turns: [
                {
                  id: "old-child-turn",
                  status: event === "started" ? "completed" : "inProgress",
                  items: [],
                },
              ],
            },
          };
        },
      });
      const { session } = await startPublicSteeringSession(appServer);
      try {
        const announced = waitForProviderSubagent(session, "child");
        appServer.startsSubAgent({ callId: "spawn", threadId: "child", agentPath: "/root/review" });
        await announced;
        if (!session.readProviderSubagentTimeline) throw new Error("没有实现子会话定向核对");
        const result = session.readProviderSubagentTimeline("child");
        await reading.promise;
        const updated = waitForProviderSubagent(session, "child");
        if (event === "started") appServer.startsTurn({ threadId: "child", turnId: "new-turn" });
        else appServer.completeTurn({ threadId: "child" });
        await updated;
        response.resolve();
        expect(await result).toBeNull();
      } finally {
        response.resolve();
        await session.close();
        appServer.assertNoErrors();
      }
    },
  );

  test("父回合结束时，原生仍在运行的子智能体保持运行态", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({
        thread: {
          id: "child",
          historyMode: "legacy",
          turns: [{ id: "child-turn", status: "inProgress", items: [] }],
        },
      }),
    });
    const { session } = await startPublicSteeringSession(appServer);
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    try {
      const announced = waitForProviderSubagent(session, "child");
      appServer.startsSubAgent({ callId: "spawn", threadId: "child", agentPath: "/root/review" });
      await announced;
      appServer.completeTurn();
      if (!session.readProviderSubagentTimeline) throw new Error("没有实现子会话定向核对");
      await session.readProviderSubagentTimeline("child");
      expect(
        events.findLast(
          (event) => event.type === "provider_subagent" && event.event.type === "upsert",
        ),
      ).toMatchObject({ event: { id: "child", status: "running" } });
    } finally {
      unsubscribe();
      await session.close();
      appServer.assertNoErrors();
    }
  });

  test("new provider runtimes never reuse a logical foreground turn ID", async () => {
    const startInNewRuntime = async (): Promise<string> => {
      const appServer = createFakeCodexAppServer();
      const session = new CodexAppServerAgentSession(
        createConfig({ cwd: "/workspace/project" }),
        null,
        createTestLogger(),
        () => appServer.spawnChild(),
      );
      try {
        const started = await session.startTurn("hello");
        return started.turnId;
      } finally {
        await session.close();
        appServer.assertNoErrors();
      }
    };

    const first = await startInNewRuntime();
    const second = await startInNewRuntime();

    expect(first).toMatch(/^codex-turn-[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });

  test("a steer without the clearing contract leaves permissions open", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/steer": () => ({ turn: { id: "native-A" } }),
    });
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
    castInternals<{ emitSyntheticPlanApprovalRequest: (planText: string) => void }>(
      session,
    ).emitSyntheticPlanApprovalRequest("Ship the thing");

    await expect(
      session.steerActiveTurn!("background notification", { expectedTurnId: paseoTurnId }),
    ).resolves.toEqual({ status: "accepted" });
    expect(session.getPendingPermissions()).toHaveLength(1);

    const requestId = session.getPendingPermissions()[0]!.id;
    await session.respondToPermission(requestId, { behavior: "deny", message: "test cleanup" });
    await session.close();
    appServer.assertNoErrors();
  });

  test("a clearing steer denies every pending permission through its provider handler", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/steer": () => ({ turn: { id: "native-A" } }),
    });
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const commandPermission = waitForNextPermission(session);
    appServer.requestCommandApproval({
      itemId: "command-1",
      threadId: "thread-1",
      turnId: "native-A",
      command: "git status",
      cwd: "/workspace/project",
      reason: "Needs approval",
    });
    await commandPermission;

    const filePermission = waitForNextPermission(session);
    appServer.requestFileChangeApproval({
      itemId: "file-1",
      threadId: "thread-1",
      turnId: "native-A",
      reason: "Apply the patch",
    });
    await filePermission;

    const questionPermission = waitForNextPermission(session);
    appServer.requestUserInput({
      itemId: "question-1",
      threadId: "thread-1",
      turnId: "native-A",
      questions: [
        {
          id: "choice",
          header: "Choice",
          question: "Which option?",
          options: [{ label: "One" }, { label: "Two" }],
        },
      ],
    });
    await questionPermission;

    const mcpPermission = waitForNextPermission(session);
    appServer.requestMcpElicitation({
      threadId: "thread-1",
      turnId: "native-A",
      serverName: "browser",
      message: "Open this page?",
      requestedSchema: { type: "object", properties: {} },
    });
    await mcpPermission;

    castInternals<{ emitSyntheticPlanApprovalRequest: (planText: string) => void }>(
      session,
    ).emitSyntheticPlanApprovalRequest("Ship the thing");
    expect(session.getPendingPermissions()).toHaveLength(5);

    await expect(
      session.steerActiveTurn!("review this instead", {
        expectedTurnId: paseoTurnId,
        clearPendingPermissions: true,
      }),
    ).resolves.toEqual({ status: "accepted" });

    expect(session.getPendingPermissions()).toEqual([]);
    await expect(appServer.waitForApprovalDecision("command-1")).resolves.toEqual({
      decision: "decline",
    });
    await expect(appServer.waitForApprovalDecision("file-1")).resolves.toEqual({
      decision: "decline",
    });
    await expect(appServer.waitForApprovalDecision("question-1")).resolves.toEqual({ answers: {} });
    await expect(appServer.waitForMcpElicitationDecision()).resolves.toEqual({
      action: "decline",
      content: null,
      _meta: null,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "timeline",
        item: expect.objectContaining({
          name: "plan_approval",
          detail: { type: "plan", text: "Ship the thing" },
          metadata: expect.objectContaining({ approved: false }),
        }),
      }),
    );
    await session.close();
    appServer.assertNoErrors();
  });

  test("does not steer B when A completes while command resolution is pending", async () => {
    const commandResolution = deferred<{ commandName: string } | null>();
    const resolverEntered = deferred<void>();
    const appServer = createFakeCodexAppServer();
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer, async (prompt) => {
      if (prompt !== "/held") return null;
      resolverEntered.resolve();
      return commandResolution.promise;
    });

    const steer = session.steerActiveTurn!("/held", {
      expectedTurnId: paseoTurnId,
      clientMessageId: "steer-A",
    });
    await resolverEntered.promise;
    appServer.completeTurn({ threadId: "thread-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const startedB = await session.startTurn("second");
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-B" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    commandResolution.resolve(null);

    await expect(steer).resolves.toEqual({ status: "unavailable" });
    expect(startedB.turnId).not.toBe(paseoTurnId);
    expect(appServer.requests().filter((request) => request.method === "turn/steer")).toEqual([]);
    await session.close();
    appServer.assertNoErrors();
  });

  test.each([
    ["method unavailable", -32601, "method not found", undefined, "unavailable"],
    ["no active turn", -32600, "no active turn to steer", undefined, "unavailable"],
    [
      "expected turn mismatch",
      -32600,
      "expected active turn id `native-A` but found `native-B`",
      undefined,
      "unavailable",
    ],
    [
      "output schema mismatch",
      -32600,
      "active turn uses a different output schema",
      undefined,
      "unavailable",
    ],
    [
      "review turn",
      -32600,
      "cannot steer a review turn",
      { codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } } },
      "unavailable",
    ],
    ["unknown invalid request", -32600, "input must not be empty", undefined, "throws"],
  ] as const)("classifies JSON-RPC $0", async (_name, code, message, data, expected) => {
    const appServer = createFakeCodexAppServer({
      "turn/steer": () => ({ __jsonRpcError: { code, message, ...(data ? { data } : {}) } }),
    });
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
    const steer = session.steerActiveTurn!("follow up", {
      expectedTurnId: paseoTurnId,
      clientMessageId: "steer-frame",
    });
    if (expected === "unavailable") {
      await expect(steer).resolves.toEqual({ status: "unavailable" });
    } else {
      await expect(steer).rejects.toThrow(message);
    }
    await session.close();
    appServer.assertNoErrors();
  });

  test("leaves a JSON-RPC server error ambiguous", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/steer": () => ({
        __jsonRpcError: { code: -32000, message: "connection lost" },
      }),
    });
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
    await expect(
      session.steerActiveTurn!("follow up", {
        expectedTurnId: paseoTurnId,
        clientMessageId: "steer-transport",
      }),
    ).rejects.toThrow("connection lost");
    await session.close();
  });

  test("rejects an in-flight steer when the app-server transport disconnects", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/steer": () => new Promise<void>(() => undefined),
    });
    const { session, paseoTurnId } = await startPublicSteeringSession(appServer);
    const steer = session.steerActiveTurn!("follow up", {
      expectedTurnId: paseoTurnId,
      clientMessageId: "steer-disconnect",
    });
    await appServer.waitForRequest("turn/steer");
    appServer.disconnect();

    await expect(steer).rejects.toThrow("Codex app-server exited");
    expect(appServer.requests().filter((request) => request.method === "turn/steer")).toHaveLength(
      1,
    );
    await session.close();
  });
});

async function startCompactionTurnTest(): Promise<{
  appServer: FakeCodexAppServer;
  session: AgentSession;
  events: AgentStreamEvent[];
  terminalEvent: Promise<TurnTerminalEvent>;
}> {
  const appServer = createFakeCodexAppServer();
  const session = new CodexAppServerAgentSession(
    createConfig({ cwd: "/workspace/project" }),
    null,
    createTestLogger(),
    () => appServer.spawnChild(),
  );
  const events: AgentStreamEvent[] = [];
  const terminalEvent = new Promise<TurnTerminalEvent>((resolve) => {
    session.subscribe((event) => {
      const isCompaction = event.type === "timeline" && event.item.type === "compaction";
      const isTerminal =
        event.type === "turn_completed" ||
        event.type === "turn_failed" ||
        event.type === "turn_canceled";
      if (isCompaction || isTerminal) {
        events.push(event);
      }
      if (isTerminal) {
        resolve(event);
      }
    });
  });

  await session.startTurn("exercise compaction lifecycle");
  appServer.startsTurn({ threadId: "thread-1", turnId: "codex-turn-1" });
  return { appServer, session, events, terminalEvent };
}

function archivedThreadHandle() {
  return {
    sessionId: "archived-thread-id",
    metadata: {
      cwd: "/tmp/codex-question-test",
      modeId: "auto",
      model: "gpt-5.4",
    },
  };
}

function archivedThreadErrorMessage(threadId: string): string {
  return (
    `session ${threadId} is archived. ` +
    `Run \`codex unarchive ${threadId}\` to unarchive it first.`
  );
}

function asInternals(session: CodexTestSession): CodexSessionTestAccess {
  return castInternals<CodexSessionTestAccess>(session);
}

function markdownImageSource(markdown: string): string {
  const match = markdown.match(/^!\[[^\]]*]\((.*)\)$/);
  if (!match) {
    throw new Error(`Expected markdown image, got: ${markdown}`);
  }
  const source = match[1].replace(/\\\)/g, ")");
  return source.startsWith("file://") ? fileURLToPath(source) : source;
}

function emitCodexUserMessage(
  appServer: FakeCodexAppServer,
  input: { id: string; text: string; threadId?: string },
): void {
  appServer.child.stdout.write(
    `${JSON.stringify({
      method: "item/started",
      params: {
        threadId: input.threadId ?? "thread-1",
        item: {
          type: "userMessage",
          id: input.id,
          content: [{ type: "text", text: input.text }],
        },
      },
    })}\n`,
  );
}

function emitCodexCapacityFailure(appServer: FakeCodexAppServer): void {
  appServer.child.stdout.write(
    `${JSON.stringify({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: {
          status: "failed",
          error: { message: CODEX_MODEL_CAPACITY_MESSAGE },
        },
      },
    })}\n`,
  );
}

function countVisibleUserMessages(events: readonly AgentStreamEvent[]): number {
  return events.filter((event) => event.type === "timeline" && event.item.type === "user_message")
    .length;
}

type CapturedFakeCodexRecord = Record<string, unknown>;

async function runCustomCodexProviderTurn(
  providerId: string,
  baseUrl: string,
): Promise<CapturedFakeCodexRecord[]> {
  const tempDir = await mkdtemp(path.join(tmpdir(), "codex-custom-provider-"));
  const fakeAppServerPath = path.join(tempDir, "fake-codex-app-server.cjs");
  const capturedRequestsPath = path.join(tempDir, "requests.jsonl");
  writeFileSync(
    fakeAppServerPath,
    `
const fs = require("node:fs");

const capturePath = process.env.PASEO_FAKE_CODEX_CAPTURE;
let buffer = "";

fs.appendFileSync(capturePath, JSON.stringify({
  kind: "env",
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
}) + "\\n");

function record(method, params) {
  fs.appendFileSync(capturePath, JSON.stringify({ kind: "request", method, params }) + "\\n");
}

function resultFor(method) {
  if (method === "initialize") return {};
  if (method === "collaborationMode/list") return { data: [] };
  if (method === "plugin/installed") return { marketplaces: [] };
  if (method === "skills/list") return { data: [] };
  if (method === "config/read") return { config: {} };
  if (method === "getUserSavedConfig") return { config: {} };
  if (method === "model/list") return { data: [{ id: "custom-model", isDefault: true }] };
  if (method === "thread/start") return { thread: { id: "thread-1" } };
  if (method === "turn/start") return {};
  return {};
}

process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  for (;;) {
    const newlineIndex = buffer.indexOf("\\n");
    if (newlineIndex === -1) break;
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    record(message.method, message.params);
    process.stdout.write(JSON.stringify({ id: message.id, result: resultFor(message.method) }) + "\\n");
  }
});
`,
  );

  const registry = buildProviderRegistry(createTestLogger(), {
    providerOverrides: {
      [providerId]: {
        extends: "codex",
        label: "Custom Codex",
        command: [process.execPath, fakeAppServerPath],
        env: {
          OPENAI_API_KEY: "sk-custom",
          OPENAI_BASE_URL: baseUrl,
          PASEO_FAKE_CODEX_CAPTURE: capturedRequestsPath,
        },
      },
    },
  });
  const session = await registry[providerId].createClient(createTestLogger()).createSession({
    provider: providerId,
    cwd: "/workspace/project",
    modeId: "auto",
    model: "custom-model",
  });

  try {
    await session.startTurn("use the custom endpoint");
    return readFileSync(capturedRequestsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as CapturedFakeCodexRecord);
  } finally {
    await session.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function capturedThreadStartConfig(records: CapturedFakeCodexRecord[]): unknown {
  const threadStart = records.find((record) => record.method === "thread/start");
  const params = threadStart?.params as Record<string, unknown> | undefined;
  return params?.config;
}

async function listCommandsFromFakeCodex(skills: unknown[]): Promise<AgentSlashCommand[]> {
  const tempDir = await mkdtemp(path.join(tmpdir(), "codex-command-list-"));
  const fakeCodexPath = path.join(tempDir, "fake-codex.cjs");
  writeFileSync(
    fakeCodexPath,
    `
let buffer = "";

function resultFor(method, params) {
  if (method === "initialize") return {};
  if (method === "config/read") return { config: {} };
  if (method === "model/list") return { data: [{ id: "gpt-5.4", isDefault: true, defaultReasoningEffort: "medium" }] };
  if (method === "collaborationMode/list") return { data: [] };
  if (method === "plugin/installed") return { marketplaces: [] };
  if (method === "skills/list") {
    const cwds = params && params.cwds;
    const projectCwd = "/tmp/codex-question-test";
    if (!Array.isArray(cwds) || cwds.length !== 1 || cwds[0] !== projectCwd) {
      return { data: [] };
    }
    return {
      data: [
        {
          cwd: projectCwd,
          skills: ${JSON.stringify(skills)},
          errors: [],
        },
      ],
    };
  }
  throw new Error("Unexpected Codex request: " + method);
}

process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  for (;;) {
    const newlineIndex = buffer.indexOf("\\n");
    if (newlineIndex === -1) break;
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (typeof message.id !== "number") continue;
    try {
      process.stdout.write(JSON.stringify({ id: message.id, result: resultFor(message.method, message.params) }) + "\\n");
    } catch (error) {
      process.stdout.write(JSON.stringify({ id: message.id, error: { message: error.message } }) + "\\n");
    }
  }
});
`,
  );

  const client = new CodexAppServerAgentClient(createTestLogger(), {
    command: { mode: "replace", argv: [process.execPath, fakeCodexPath] },
  });
  const session = await client.createSession(createConfig());
  try {
    return await session.listCommands();
  } finally {
    await session.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("Codex app-server provider", () => {
  test("Codex 草稿未选择模型也能列出技能，不创建会话或读取模型目录", async () => {
    const appServer = createFakeCodexAppServer({
      "skills/list": () => ({
        data: [
          {
            skills: [{ name: "render", description: "渲染视频", path: "/skills/render/SKILL.md" }],
          },
        ],
      }),
    });
    const provider = new CodexAppServerAgentClient(createTestLogger(), undefined, {
      spawnAppServer: () => appServer.spawnChild(),
      resolveCodexVersion: async () => "codex-cli 0.164.0",
    });
    const commands = await provider.listCommands({ provider: "codex", cwd: "/repo" });
    expect(commands).toContainEqual({
      name: "render",
      description: "渲染视频",
      argumentHint: "",
      kind: "skill",
    });
    expect(appServer.requests().map((request) => request.method)).toEqual([
      "initialize",
      "initialized",
      "skills/list",
      "plugin/installed",
    ]);
    appServer.assertNoErrors();
  });

  test.each([
    { name: "新建", handle: null, method: "thread/start" },
    { name: "恢复", handle: { sessionId: "thread-1" }, method: "thread/resume" },
  ])("$name 会话使用独立桌面工具配置并保留原有 MCP", async ({ handle, method }) => {
    const appServer = createFakeCodexAppServer();
    const inputs: Array<{ overrides: Record<string, unknown>; codexLaunchCommand?: string }> = [];
    let disposed = 0;
    const desktopConfig = { "mcp_servers.node_repl.env.SKY_CUA_NATIVE_PIPE_DIRECTORY": "独立管道" };
    const session = new CodexAppServerAgentSession(
      createConfig({ mcpServers: { project: { type: "stdio", command: "project-tools" } } }),
      handle,
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        async resolveCodexLaunchCommand() {
          return "C:\\npm\\codex.cmd";
        },
        async connectDesktopTools({ overrides, codexLaunchCommand }) {
          inputs.push({ overrides, codexLaunchCommand });
          return {
            config: desktopConfig,
            handleNotification() {},
            async dispose() {
              disposed++;
            },
          };
        },
      },
    );
    try {
      await session.startTurn("验证会话配置");
      expect(inputs).toEqual([
        {
          overrides: { mcp_servers: { project: { command: "project-tools" } } },
          codexLaunchCommand: "C:\\npm\\codex.cmd",
        },
      ]);
      expect(appServer.requests()).toContainEqual(
        expect.objectContaining({
          method,
          params: expect.objectContaining({
            config: {
              mcp_servers: { project: { command: "project-tools" } },
              ...desktopConfig,
            },
          }),
        }),
      );
      appServer.assertNoErrors();
    } finally {
      await session.close();
      await session.close();
    }
    expect(disposed).toBe(1);
  });

  test.each([
    { handle: null, method: "thread/start" },
    { handle: { sessionId: "thread-1" }, method: "thread/resume" },
  ])("$method 同时发送注入的 modelProvider 和 config", async ({ handle, method }) => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({
        extra: {
          codex: {
            model_provider: "proxy_api",
            model_providers: {
              proxy_api: { name: "Proxy API", base_url: "https://proxy.example/v1" },
            },
          },
        },
      }),
      handle,
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        async connectDesktopTools() {
          return null;
        },
      },
    );
    try {
      await session.startTurn("验证动态服务商");
      expect(appServer.requests()).toContainEqual(
        expect.objectContaining({
          method,
          params: expect.objectContaining({
            modelProvider: "proxy_api",
            config: expect.objectContaining({ model_provider: "proxy_api" }),
          }),
        }),
      );
    } finally {
      await session.close();
    }
  });

  test("恢复线程失败后释放已取得的桌面工具租约", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/resume": () => Promise.reject(new Error("恢复失败")),
    });
    let disposed = 0;
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        async connectDesktopTools() {
          return {
            config: {},
            handleNotification() {},
            async dispose() {
              disposed++;
            },
          };
        },
      },
    );
    await expect(session.connect()).rejects.toThrow("恢复失败");
    await session.close();
    expect(disposed).toBe(1);
    appServer.assertNoErrors();
  });

  test("Codex 异常退出会释放桌面组件且不会重复释放", async () => {
    const appServer = createFakeCodexAppServer();
    const released = Promise.withResolvers<void>();
    let disposed = 0;
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        async connectDesktopTools() {
          return {
            config: {},
            handleNotification() {},
            async dispose() {
              disposed++;
              released.resolve();
            },
          };
        },
      },
    );
    await session.connect();
    appServer.disconnect();
    await released.promise;
    await session.close();
    expect(disposed).toBe(1);
  });

  test("真实传输收到的回合通知会转交桌面工具生命周期", async () => {
    const appServer = createFakeCodexAppServer();
    const completed = Promise.withResolvers<void>();
    const methods: string[] = [];
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        async connectDesktopTools() {
          return {
            config: {},
            handleNotification(method) {
              methods.push(method);
              if (method === "turn/completed") completed.resolve();
            },
            async dispose() {},
          };
        },
      },
    );
    try {
      await session.startTurn("验证清理通知");
      appServer.startsTurn({ threadId: "thread-1", turnId: "turn-1" });
      appServer.completeTurn({ status: "interrupted" });
      await completed.promise;
      expect(methods).toEqual(["turn/started", "turn/completed"]);
    } finally {
      await session.close();
    }
  });

  test("初始化期间关闭会话不会遗留随后才准备好的桌面组件", async () => {
    const appServer = createFakeCodexAppServer();
    const started = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    let disposed = 0;
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        async connectDesktopTools() {
          started.resolve();
          await ready.promise;
          return {
            config: {},
            handleNotification() {},
            async dispose() {
              disposed++;
            },
          };
        },
      },
    );
    const connecting = session.connect();
    const failure = expect(connecting).rejects.toThrow("closed while desktop tools were starting");
    await started.promise;
    await session.close();
    ready.resolve();
    await failure;
    expect(disposed).toBe(1);
    expect(appServer.requests().filter((request) => request.method === "thread/start")).toEqual([]);
  });

  test("getAvailableModes includes auto-review when the Codex version supports it", async () => {
    const session = createSession({}, { autoReviewEnabled: true });

    await expect(session.getAvailableModes()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "auto-review",
          label: "Auto-review",
        }),
      ]),
    );
  });

  test("getAvailableModes excludes auto-review when the Codex version is too old", async () => {
    const session = createSession({}, { autoReviewEnabled: false });

    await expect(session.getAvailableModes()).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "auto-review" })]),
    );
  });

  test("自定义权限模式读取并应用 config.toml 的权限设置", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const session = createSession({ modeId: "auto", thinkingOptionId: "medium" });
    session.currentThreadId = null;
    session.activeForegroundTurnId = null;
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method === "config/read") {
          return {
            config: {
              approval_policy: "untrusted",
              approvals_reviewer: "user",
              sandbox_mode: "workspace-write",
              sandbox_workspace_write: {
                writable_roots: ["D:/shared"],
                network_access: true,
                exclude_tmpdir_env_var: true,
                exclude_slash_tmp: true,
              },
            },
          };
        }
        if (method === "thread/start") {
          return { thread: { id: "custom-permissions-thread" } };
        }
        if (method === "turn/start") {
          return {};
        }
        throw new Error(`Unexpected request: ${method}`);
      }),
    };

    await expect(session.getAvailableModes()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "custom",
          label: "自定义 (config.toml)",
        }),
      ]),
    );
    await session.setMode("custom");
    await session.startTurn("使用自定义权限");

    expect(requests.filter((request) => request.method === "config/read")).toHaveLength(1);
    expect(requests.find((request) => request.method === "thread/start")?.params).toMatchObject({
      approvalPolicy: "untrusted",
      approvalsReviewer: "user",
      sandbox: "workspace-write",
    });
    expect(requests.find((request) => request.method === "turn/start")?.params).toMatchObject({
      approvalPolicy: "untrusted",
      approvalsReviewer: "user",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: ["D:/shared"],
        networkAccess: true,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    });
  });

  test("自定义权限配置非法时明确终止而不是静默使用默认值", async () => {
    const session = createSession({ modeId: "custom", thinkingOptionId: "medium" });
    session.currentThreadId = null;
    session.activeForegroundTurnId = null;
    session.client = {
      request: vi.fn(async (method: string) => {
        if (method === "config/read") {
          return {
            config: {
              sandbox_mode: "workspace-write",
              sandbox_workspace_write: {
                writable_roots: [],
                network_access: "yes",
                exclude_tmpdir_env_var: false,
                exclude_slash_tmp: false,
              },
            },
          };
        }
        throw new Error(`Unexpected request: ${method}`);
      }),
    };

    await expect(session.startTurn("使用非法自定义权限")).rejects.toThrow(
      "Codex config.toml 中的自定义权限配置无效",
    );
  });

  test("setMode auto-review sends approvalsReviewer to thread/start", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const session = createSession(
      { modeId: "auto", thinkingOptionId: "medium" },
      { autoReviewEnabled: true },
    );
    session.currentThreadId = null;
    session.activeForegroundTurnId = null;
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method === "thread/start") {
          return { thread: { id: "auto-review-thread" } };
        }
        if (method === "turn/start") {
          return {};
        }
        throw new Error(`Unexpected request: ${method}`);
      }),
    };

    await session.setMode("auto-review");
    await session.startTurn("trigger thread creation");

    const startCall = requests.find((req) => req.method === "thread/start");
    expect(startCall?.params).toMatchObject({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      approvalsReviewer: "auto_review",
    });
  });

  test("setMode and setThinkingOption return a next-turn notice while a turn is active", async () => {
    const session = createSession({ modeId: "auto", thinkingOptionId: "medium" });

    await expect(session.setMode("full-access")).resolves.toEqual({
      type: "warning",
      message: "Permission mode applies next turn",
    });
    await expect(session.setThinkingOption?.("high")).resolves.toEqual({
      type: "warning",
      message: "Thinking level applies next turn",
    });

    session.activeForegroundTurnId = null;

    await expect(session.setMode("auto")).resolves.toBeUndefined();
    await expect(session.setThinkingOption?.("low")).resolves.toBeUndefined();
  });

  test.each(["auto_review", "guardian_subagent"])(
    "parses %s thread/start response as auto-review mode",
    async (approvalsReviewer) => {
      const session = createSession(
        { modeId: "auto", thinkingOptionId: "medium" },
        { autoReviewEnabled: true },
      );
      session.currentThreadId = null;
      session.activeForegroundTurnId = null;
      session.client = {
        request: vi.fn(async (method: string) => {
          if (method === "thread/start") {
            return {
              thread: { id: "auto-review-thread" },
              approvalPolicy: "on-request",
              sandbox: { type: "workspaceWrite", networkAccess: false },
              approvalsReviewer,
            };
          }
          if (method === "turn/start") {
            return {};
          }
          throw new Error(`Unexpected request: ${method}`);
        }),
      };

      await session.startTurn("trigger thread creation");

      await expect(session.getCurrentMode()).resolves.toBe("auto-review");
    },
  );

  test("turn/start forwards approvalsReviewer while in auto-review mode", async () => {
    const session = createSession({ modeId: "auto-review" }, { autoReviewEnabled: true });
    const request = vi.fn(async (method: string) => {
      if (method === "thread/loaded/list") {
        return { data: ["test-thread"] };
      }
      if (method === "turn/start") {
        return {};
      }
      throw new Error(`Unexpected request: ${method}`);
    });
    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({ request });

    await session.startTurn("needs approval");

    const turnStartCall = request.mock.calls.find(([method]) => method === "turn/start");
    expect(turnStartCall?.[1]).toEqual(
      expect.objectContaining({
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
      }),
    );
  });

  test("passes ephemeral: true to thread/start when constructed as ephemeral", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const fakeClient: CodexClientLike = {
      async request(method: string, params?: unknown) {
        requests.push({ method, params });
        if (method === "thread/start") {
          return { thread: { id: "ephemeral-thread" } };
        }
        return null;
      },
    };

    const session = new CodexAppServerAgentSession(
      createConfig({ thinkingOptionId: "medium" }),
      null,
      createTestLogger(),
      () => {
        throw new Error("Test session cannot spawn Codex app-server");
      },
      {},
      true,
    );
    castInternals<{ client: CodexClientLike }>(session).client = fakeClient;

    await castInternals<{ ensureThread: () => Promise<void> }>(session).ensureThread();

    const startCall = requests.find((req) => req.method === "thread/start");
    expect(startCall).toBeDefined();
    expect(startCall?.params).toMatchObject({ ephemeral: true });
  });

  test("omits ephemeral from thread/start by default", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const fakeClient: CodexClientLike = {
      async request(method: string, params?: unknown) {
        requests.push({ method, params });
        if (method === "thread/start") {
          return { thread: { id: "persistent-thread" } };
        }
        return null;
      },
    };

    const session = new CodexAppServerAgentSession(
      createConfig({ thinkingOptionId: "medium" }),
      null,
      createTestLogger(),
      () => {
        throw new Error("Test session cannot spawn Codex app-server");
      },
    );
    castInternals<{ client: CodexClientLike }>(session).client = fakeClient;

    await castInternals<{ ensureThread: () => Promise<void> }>(session).ensureThread();

    const startCall = requests.find((req) => req.method === "thread/start");
    expect(startCall).toBeDefined();
    expect((startCall!.params as Record<string, unknown>).ephemeral).toBeUndefined();
  });

  test("disposes an unresponsive app-server child with SIGKILL", async () => {
    vi.useFakeTimers();
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdin = new PassThrough() as ChildProcessWithoutNullStreams["stdin"];
    child.stdout = new PassThrough() as ChildProcessWithoutNullStreams["stdout"];
    child.stderr = new PassThrough() as ChildProcessWithoutNullStreams["stderr"];
    child.exitCode = null;
    child.signalCode = null;
    child.kill = vi.fn(() => true) as ChildProcessWithoutNullStreams["kill"];
    const client = new CodexAppServerClient(child, createTestLogger());

    try {
      const disposePromise = client.dispose();
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");

      await vi.advanceTimersByTimeAsync(2_000);
      expect(child.kill).toHaveBeenCalledWith("SIGKILL");

      await vi.advanceTimersByTimeAsync(1_000);
      await expect(disposePromise).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("round-trips server-initiated command approvals through the real app-server transport", async () => {
    const appServer = createFakeCodexAppServer({
      initialize: () => ({}),
      "collaborationMode/list": () => ({ data: [] }),
      "skills/list": () => ({ data: [] }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.connect();
    appServer.assertNoErrors();

    const permissionRequested = waitForNextPermission(session);
    appServer.requestCommandApproval({
      itemId: "exec-approval-1",
      threadId: "thread-1",
      turnId: "turn-1",
      command: "git restore README.md",
      cwd: "/workspace/project",
      reason: "requires escalated permissions",
    });

    const permissionEvent = await permissionRequested;
    expect(permissionEvent.request).toMatchObject({
      id: "permission-exec-approval-1",
      provider: "codex",
      name: "CodexBash",
      kind: "tool",
      title: "Run command: git restore README.md",
      description: "requires escalated permissions",
      input: {
        command: "git restore README.md",
        cwd: "/workspace/project",
      },
      metadata: {
        itemId: "exec-approval-1",
        threadId: "thread-1",
        turnId: "turn-1",
      },
    });

    await session.respondToPermission(permissionEvent.request.id, { behavior: "allow" });

    await expect(appServer.waitForCommandApprovalDecision("exec-approval-1")).resolves.toEqual({
      decision: "accept",
    });
    appServer.assertNoErrors();
    await session.close();
  });

  test("shows a successful shell command that produces no output", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      await session.connect();
      const nextTimelineItem = waitForNextTimelineItem(session);

      appServer.completesSilentCommand({
        threadId: "thread-1",
        callId: "silent-merge",
        command: "gh pr merge 2030 --squash",
        cwd: "/workspace/project",
      });
      appServer.says({ threadId: "thread-1", text: "Merged." });

      await expect(nextTimelineItem).resolves.toEqual({
        type: "timeline",
        provider: "codex",
        item: {
          type: "tool_call",
          callId: "silent-merge",
          name: "shell",
          status: "completed",
          error: null,
          detail: {
            type: "shell",
            command: "gh pr merge 2030 --squash",
            cwd: "/workspace/project",
            exitCode: 0,
          },
        },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("shows a silent shell command from legacy live notifications", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      await session.connect();
      const nextTimelineItem = waitForNextTimelineItem(session);

      appServer.completesSilentLegacyCommand({
        threadId: "thread-1",
        callId: "legacy-silent-merge",
        command: "gh pr merge 2030 --squash",
        cwd: "/workspace/project",
      });

      await expect(nextTimelineItem).resolves.toEqual({
        type: "timeline",
        provider: "codex",
        item: {
          type: "tool_call",
          callId: "legacy-silent-merge",
          name: "shell",
          status: "completed",
          error: null,
          detail: {
            type: "shell",
            command: "gh pr merge 2030 --squash",
            cwd: "/workspace/project",
            exitCode: 0,
          },
        },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("shows the exact bytes Codex writes into an existing terminal", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      await session.connect();
      const nextTimelineItem = waitForNextTimelineItem(session);

      appServer.typesIntoTerminal({
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "interactive-shell",
        processId: "4242",
        text: "gh pr merge 2030 --squash\n",
      });

      await expect(nextTimelineItem).resolves.toEqual({
        type: "timeline",
        provider: "codex",
        item: {
          type: "tool_call",
          callId: "terminal-session-4242-1",
          name: "terminal",
          status: "completed",
          error: null,
          detail: {
            type: "plain_text",
            text: "gh pr merge 2030 --squash\n",
            icon: "square_terminal",
          },
          metadata: {
            processId: "4242",
          },
        },
      });

      const relabeledTerminal = waitForTimelineToolCall(session, "terminal-session-4242-1");
      appServer.runsLegacyCommand({
        threadId: "thread-1",
        callId: "interactive-shell",
        command: "sleep 30",
        output: "Process running with session id 4242",
      });

      await expect(relabeledTerminal).resolves.toEqual({
        type: "timeline",
        provider: "codex",
        item: {
          type: "tool_call",
          callId: "terminal-session-4242-1",
          name: "terminal",
          status: "completed",
          error: null,
          detail: {
            type: "plain_text",
            label: "sleep 30",
            text: "gh pr merge 2030 --squash\n",
            icon: "square_terminal",
          },
          metadata: {
            processId: "4242",
          },
        },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("keeps repeated writes to one terminal as separate timeline rows", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      await session.connect();

      const firstTimelineItem = waitForNextTimelineItem(session);
      appServer.typesIntoTerminal({
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "interactive-shell",
        processId: "4242",
        text: "git status\n",
      });

      const secondTimelineItem = waitForNextTimelineItem(session);
      appServer.typesIntoTerminal({
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "interactive-shell",
        processId: "4242",
        text: "git push\n",
      });

      const [first, second] = await Promise.all([firstTimelineItem, secondTimelineItem]);
      expect(first.item).toMatchObject({
        type: "tool_call",
        callId: "terminal-session-4242-1",
        detail: { type: "plain_text", text: "git status\n" },
      });
      expect(second.item).toMatchObject({
        type: "tool_call",
        callId: "terminal-session-4242-2",
        detail: { type: "plain_text", text: "git push\n" },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("surfaces an MCP elicitation and returns Codex's required approval action", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.connect();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const permissionRequested = waitForNextPermission(session);
    appServer.requestMcpElicitation({
      threadId: "thread-1",
      turnId: "turn-1",
      serverName: "browser",
      message: "Allow the browser to open this page?",
      requestedSchema: {
        type: "object",
        properties: {},
      },
    });

    const permission = await permissionRequested;
    expect(permission.request).toEqual({
      id: expect.any(String),
      provider: "codex",
      name: "CodexMcpElicitation",
      kind: "tool",
      title: "MCP approval: browser",
      description: "Allow the browser to open this page?",
      input: {
        mode: "openai/form",
        requestedSchema: {
          type: "object",
          properties: {},
        },
        url: null,
      },
      metadata: {
        threadId: "thread-1",
        turnId: "turn-1",
        serverName: "browser",
        elicitationId: null,
      },
    });
    await session.respondToPermission(permission.request.id, { behavior: "allow" });

    await expect(appServer.waitForMcpElicitationDecision()).resolves.toEqual({
      action: "accept",
      content: {},
      _meta: null,
    });
    appServer.resolvesMcpElicitation();

    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: "permission_resolved",
        provider: "codex",
        requestId: permission.request.id,
        resolution: { behavior: "allow" },
      });
    });
    expect(events).not.toContainEqual({
      type: "permission_resolved",
      provider: "codex",
      requestId: permission.request.id,
      resolution: { behavior: "deny", interrupt: true },
    });
    await session.close();
  });

  test("initializes Codex app-server without making Paseo the request originator", async () => {
    let initializeParams: unknown;
    const appServer = createFakeCodexAppServer({
      initialize: (params) => {
        initializeParams = params;
        return {};
      },
      "collaborationMode/list": () => ({ data: [] }),
      "skills/list": () => ({ data: [] }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.connect();

    expect(initializeParams).toEqual({
      clientInfo: {
        name: "codex_app_server_daemon",
        title: "Codex App Server Daemon",
        version: "0.0.0",
      },
      capabilities: { experimentalApi: true, mcpServerOpenaiFormElicitation: true },
    });
    appServer.assertNoErrors();
    await session.close();
  });

  test("原生浏览不等待执行准备和完整历史，同一连接按需读取更早正文", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
      "thread/turns/list": (params) => ({
        data: [
          {
            id: "turn-1",
            status: "completed",
            startedAt: 1,
            durationMs: 1000,
            error: null,
            items: [{ type: "agentMessage", id: "answer", text: "原生回复" }],
          },
        ],
        nextCursor: (params as { cursor: string | null }).cursor === null ? "older" : null,
      }),
      "thread/items/list": () => ({
        data: [
          {
            turnId: "turn-1",
            item: {
              type: "collabAgentToolCall",
              id: "spawn-from-history",
              tool: "spawnAgent",
              status: "completed",
              prompt: "检查项目",
              receiverThreadIds: ["native-child"],
              agentsStates: { "native-child": { status: "completed", message: "检查完成" } },
            },
          },
        ],
        nextCursor: null,
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
      {},
      false,
      false,
      false,
      undefined,
      "interactive",
      false,
      true,
    );
    try {
      await session.connect();
      const history = session.nativeHistory;
      if (!history) throw new Error("缺少原生历史浏览接口");
      expect((await history.readPage(null, 5)).turns[0].items).toEqual([
        { type: "assistant_message", messageId: "answer", text: "原生回复" },
      ]);
      expect((await history.readPage("older", 20)).readId).toBe("thread-1");
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      await history.readTurn("turn-1", null);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({ type: "upsert", id: "native-child" }),
        }),
      );
      expect(appServer.requests().map((request) => request.method)).toEqual([
        "initialize",
        "initialized",
        "thread/read",
        "thread/turns/list",
        "thread/turns/list",
        "thread/items/list",
      ]);
      expect(appServer.children).toHaveLength(1);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("原生分页历史倒序预取已完成回合时子智能体保持终态且不重复或回退为运行中", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { id: "parent", historyMode: "paginated" } }),
      "thread/turns/list": () => ({
        data: [
          {
            id: "turn-3",
            status: "completed",
            startedAt: 30,
            durationMs: 1000,
            error: null,
            items: [],
          },
          {
            id: "turn-1",
            status: "interrupted",
            startedAt: 10,
            durationMs: 2000,
            error: null,
            items: [],
          },
        ],
        nextCursor: null,
      }),
      "thread/items/list": (params) => {
        const turnId = (params as { turnId?: string }).turnId;
        if (turnId === "turn-3") {
          return {
            data: [
              {
                turnId: "turn-3",
                item: {
                  type: "subAgentActivity",
                  id: "interacted-markets",
                  kind: "interacted",
                  agentThreadId: "child-markets",
                  agentPath: "/root/markets",
                },
              },
              {
                turnId: "turn-3",
                item: {
                  type: "subAgentActivity",
                  id: "completed-markets",
                  kind: "completed",
                  agentThreadId: "child-markets",
                  agentPath: "/root/markets",
                },
              },
            ],
            nextCursor: null,
          };
        }
        return {
          data: [
            {
              turnId: "turn-1",
              item: {
                type: "subAgentActivity",
                id: "started-markets",
                kind: "started",
                agentThreadId: "child-markets",
                agentPath: "/root/markets",
              },
            },
            {
              turnId: "turn-1",
              item: {
                type: "subAgentActivity",
                id: "started-project",
                kind: "started",
                agentThreadId: "child-project",
                agentPath: "/root/project",
              },
            },
            {
              turnId: "turn-1",
              item: {
                type: "subAgentActivity",
                id: "completed-project",
                kind: "completed",
                agentThreadId: "child-project",
                agentPath: "/root/project",
              },
            },
          ],
          nextCursor: null,
        };
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "parent" },
      createTestLogger(),
      () => appServer.spawnChild(),
      {},
      false,
      false,
      false,
      undefined,
      "interactive",
      false,
      true,
    );
    const upserts: Array<{ id: string; status: string }> = [];
    session.subscribe((event) => {
      if (event.type === "provider_subagent" && event.event.type === "upsert") {
        upserts.push({ id: event.event.id, status: event.event.status });
      }
    });
    try {
      await session.connect();
      const history = session.nativeHistory;
      if (!history) throw new Error("缺少原生历史浏览接口");
      await history.readPage(null, 5);
      const turn3 = await history.readTurn("turn-3", null);
      const turn1 = await history.readTurn("turn-1", null);
      expect(turn3.items).toHaveLength(1);
      expect(turn3.items[0]).toMatchObject({ type: "tool_call", status: "completed" });
      expect(turn1.items).toHaveLength(2);
      expect(
        turn1.items.every((entry) => entry.type === "tool_call" && entry.status === "completed"),
      ).toBe(true);
      expect(upserts).toEqual([
        { id: "child-markets", status: "completed" },
        { id: "child-project", status: "completed" },
      ]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("实时收到 subAgentActivity completed 事件时立即将子智能体置为已完成", () => {
    const session = createSession();
    const upserts: Array<{ id: string; status: string }> = [];
    session.subscribe((event) => {
      if (event.type === "provider_subagent" && event.event.type === "upsert") {
        upserts.push({ id: event.event.id, status: event.event.status });
      }
    });

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-1",
        kind: "started",
        agentThreadId: "child-1",
        agentPath: "/root/markets",
      },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "subagent-completed-1",
        kind: "completed",
        agentThreadId: "child-1",
        agentPath: "/root/markets",
      },
    });

    expect(upserts).toEqual([
      { id: "child-1", status: "running" },
      { id: "child-1", status: "completed" },
    ]);
  });

  test("只读打开会话即可补齐 Fast 与计划模式，目录慢时不阻塞历史且首次发送复用读取", async () => {
    const catalog = Promise.withResolvers<unknown>();
    let desktopStarts = 0;
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({
        thread: {
          id: "thread-1",
          historyMode: "paginated",
          model: "gpt-5.4",
          reasoningEffort: "high",
        },
      }),
      "thread/turns/list": () => ({ data: [], nextCursor: null }),
      "model/list": () => catalog.promise,
      "config/read": () => ({ config: { service_tier: "priority" } }),
      "collaborationMode/list": () => ({
        data: [
          { name: "Code", mode: "default" },
          { name: "Plan", mode: "plan" },
        ],
      }),
    });
    const inner = new CodexAppServerAgentSession(
      createConfig({ model: undefined, thinkingOptionId: undefined }),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
      {
        connectDesktopTools: async () => {
          desktopStarts += 1;
          return null;
        },
      },
      false,
      false,
      false,
      undefined,
      "interactive",
      false,
      true,
    );
    const session = wrapSessionProvider("codex", inner);
    try {
      await inner.connect();
      if (!session.prepareMetadata) throw new Error("缺少只读会话菜单准备接口");
      if (!session.nativeHistory) throw new Error("缺少原生浏览接口");
      const preparation = session.prepareMetadata();
      expect((await session.nativeHistory.readPage(null, 5)).turns).toEqual([]);
      catalog.resolve({
        data: [
          {
            id: "gpt-5.4",
            isDefault: true,
            defaultReasoningEffort: "medium",
            serviceTiers: [{ id: "priority", name: "Fast" }],
          },
        ],
      });
      await preparation;
      expect(await session.getRuntimeInfo()).toMatchObject({
        model: "gpt-5.4",
        thinkingOptionId: "high",
      });
      expect(session.features).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "fast_mode", value: true }),
          expect.objectContaining({ id: "plan_mode", value: false }),
        ]),
      );
      expect(desktopStarts).toBe(0);
      expect(
        appServer
          .requests()
          .filter((request) =>
            ["thread/resume", "thread/start", "turn/start", "skills/list"].includes(request.method),
          ),
      ).toEqual([]);
      await inner.setFeature("fast_mode", false);
      await inner.startTurn("首次发送");
      for (const method of ["model/list", "config/read", "collaborationMode/list"])
        expect(appServer.requests().filter((request) => request.method === method)).toHaveLength(1);
      expect(desktopStarts).toBe(1);
      expect(session.features).toContainEqual(
        expect.objectContaining({ id: "fast_mode", value: false }),
      );
      appServer.assertNoErrors();
    } finally {
      catalog.resolve({ data: [] });
      await inner.close();
    }
  });

  test.each(["model/list", "collaborationMode/list"])(
    "只读菜单 %s 读取失败不缓存为空，后续操作可以重试",
    async (method) => {
      let fail = true;
      const appServer = createFakeCodexAppServer({
        "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
        [method]: () => {
          if (fail) return { __jsonRpcError: { code: -1, message: "测试：菜单读取失败" } };
          return method === "model/list"
            ? {
                data: [
                  {
                    id: "gpt-5.4",
                    isDefault: true,
                    serviceTiers: [{ id: "priority", name: "Fast" }],
                  },
                ],
              }
            : { data: [{ name: "Plan", mode: "plan" }] };
        },
      });
      const session = new CodexAppServerAgentSession(
        createConfig(),
        { sessionId: "thread-1" },
        createTestLogger(),
        () => appServer.spawnChild(),
        {},
        false,
        false,
        false,
        undefined,
        "interactive",
        false,
        true,
      );
      try {
        await session.connect();
        await expect(session.prepareMetadata()).rejects.toThrow("菜单读取失败");
        expect(session.features).toEqual([]);
        fail = false;
        await session.setFeature("fast_mode", true);
        expect(session.features).toContainEqual(
          expect.objectContaining({ id: "fast_mode", value: true }),
        );
        expect(appServer.requests().filter((request) => request.method === method)).toHaveLength(2);
        expect(
          appServer
            .requests()
            .filter((request) => ["thread/resume", "turn/start"].includes(request.method)),
        ).toEqual([]);
        appServer.assertNoErrors();
      } finally {
        await session.close();
      }
    },
  );

  test("原生浏览后的首次发送才准备执行，不为发送完整扫描原生历史", async () => {
    let loaded = false;
    const appServer = createFakeCodexAppServer({
      "thread/resume": () => {
        loaded = true;
        return {};
      },
      "thread/loaded/list": () => ({ data: loaded ? ["thread-1"] : [] }),
      "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
      { connectDesktopTools: async () => null },
      false,
      false,
      false,
      undefined,
      "interactive",
      false,
      true,
    );
    try {
      await session.connect();
      expect(appServer.requests().map((request) => request.method)).toEqual([
        "initialize",
        "initialized",
        "thread/read",
      ]);
      await session.startTurn("继续当前原生上下文");
      expect(
        appServer.requests().filter((request) => request.method === "thread/resume"),
      ).toHaveLength(1);
      expect(
        appServer.requests().filter((request) => request.method === "turn/start"),
      ).toHaveLength(1);
      expect(
        appServer.requests().filter((request) => request.method === "thread/items/list"),
      ).toEqual([]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("中断回合的说明和工具在完整历史中保留原生回合标识", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({
        thread: {
          id: "thread-1",
          historyMode: "legacy",
          turns: [
            {
              id: "stopped-turn",
              status: "interrupted",
              items: [
                { id: "commentary", type: "agentMessage", text: "中断前的说明" },
                {
                  id: "command",
                  type: "commandExecution",
                  command: "git status --short",
                  status: "completed",
                  exitCode: 0,
                  aggregatedOutput: "",
                },
              ],
            },
          ],
        },
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    try {
      await session.connect();
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual([
        expect.objectContaining({
          type: "timeline",
          turnId: "stopped-turn",
          item: expect.objectContaining({ type: "assistant_message", text: "中断前的说明" }),
        }),
        expect.objectContaining({
          type: "timeline",
          turnId: "stopped-turn",
          item: expect.objectContaining({ type: "tool_call", callId: "command" }),
        }),
      ]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("单进程恢复后完整读取官方历史，所有分页完成前不发布就绪", async () => {
    const resume = Promise.withResolvers<unknown>();
    const lastPage = Promise.withResolvers<unknown>();
    const lastPageRequested = Promise.withResolvers<void>();
    const appServer = createFakeCodexAppServer({
      "thread/resume": () => resume.promise,
      "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
      "thread/turns/list": () => ({ data: [{ id: "turn-1", items: [] }], nextCursor: null }),
      "thread/items/list": (params) => {
        const { cursor, sortDirection } = z
          .object({ cursor: z.string().nullable(), sortDirection: z.literal("asc") })
          .parse(params);
        expect(sortDirection).toBe("asc");
        if (cursor === null) {
          return {
            data: [
              {
                turnId: "turn-1",
                item: { id: "earlier", type: "agentMessage", text: "较早的历史" },
              },
            ],
            nextCursor: "last",
          };
        }
        lastPageRequested.resolve();
        return lastPage.promise;
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    let connected = false;
    const connecting = session.connect().then(() => {
      connected = true;
      return undefined;
    });
    try {
      expect(await appServer.waitForRequest("thread/resume")).toMatchObject({
        threadId: "thread-1",
        excludeTurns: true,
      });
      expect(appServer.requests().filter((request) => request.method === "thread/read")).toEqual(
        [],
      );
      resume.resolve({ thread: { id: "thread-1", turns: [] } });
      await lastPageRequested.promise;
      expect(connected).toBe(false);
      const prematureHistory: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) prematureHistory.push(event);
      expect(prematureHistory).toEqual([]);
      lastPage.resolve({
        data: [
          {
            turnId: "turn-1",
            item: {
              id: "official-app-message",
              type: "agentMessage",
              text: "官方 App 中新增的回复",
            },
          },
        ],
        nextCursor: null,
      });
      await connecting;
      expect(connected).toBe(true);
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history.map((event) => (event.type === "timeline" ? event.item : event))).toEqual([
        { type: "assistant_message", messageId: "earlier", text: "较早的历史" },
        {
          type: "assistant_message",
          messageId: "official-app-message",
          text: "官方 App 中新增的回复",
        },
      ]);
      expect(appServer.children).toHaveLength(1);
      expect(appServer.requests().filter((request) => request.method === "thread/read")).toEqual([
        expect.objectContaining({ params: { threadId: "thread-1", includeTurns: false } }),
      ]);
      appServer.assertNoErrors();
    } finally {
      resume.resolve({});
      lastPage.resolve({ data: [], nextCursor: null });
      await connecting;
      await session.close();
    }
  });

  test.each([false, true])("渐进恢复只发布原生最新页，完整读取延后执行：%s", async (hasOlder) => {
    const fullPage = Promise.withResolvers<unknown>();
    const fullRequested = Promise.withResolvers<void>();
    const latestItem = {
      turnId: "turn-1",
      item: { id: "latest", type: "agentMessage", text: "原生最新回复" },
    };
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
      "thread/turns/list": () => ({ data: [{ id: "turn-1", items: [] }], nextCursor: null }),
      "thread/items/list": (params) => {
        const { sortDirection } = z
          .object({ sortDirection: z.enum(["asc", "desc"]) })
          .parse(params);
        if (sortDirection === "desc")
          return { data: [latestItem], nextCursor: hasOlder ? "older" : null };
        fullRequested.resolve();
        return fullPage.promise;
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
      {},
      false,
      false,
      false,
      undefined,
      "interactive",
      true,
    );
    let continuing: Promise<void> | undefined;
    try {
      await session.connect();
      const preview: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) preview.push(event);
      expect(preview.map((event) => event.type === "timeline" && event.item)).toEqual([
        { type: "assistant_message", messageId: "latest", text: "原生最新回复" },
      ]);
      expect(session.historyContinuation).toBeTypeOf("function");
      expect(
        appServer.requests().filter((request) => request.method === "thread/items/list"),
      ).toHaveLength(1);
      const continuation = session.historyContinuation;
      if (!continuation) throw new Error("缺少后台历史读取入口");
      continuing = continuation();
      if (hasOlder) {
        await fullRequested.promise;
        fullPage.resolve({
          data: [
            { turnId: "turn-1", item: { id: "old", type: "agentMessage", text: "原生早期回复" } },
            latestItem,
          ],
          nextCursor: null,
        });
      }
      await continuing;
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history.filter((event) => event.type === "timeline")).toHaveLength(hasOlder ? 2 : 1);
      expect(appServer.children).toHaveLength(1);
      appServer.assertNoErrors();
    } finally {
      fullPage.resolve({ data: [], nextCursor: null });
      if (continuing) await continuing;
      await session.close();
    }
  });

  test.each(["thread/resume", "thread/turns/list", "thread/items/list"])(
    "%s 失败时关闭单个进程，不发布半份历史",
    async (failedMethod) => {
      const appServer = createFakeCodexAppServer({
        "thread/read": () => ({ thread: { historyMode: "paginated" } }),
        "thread/turns/list": () => ({ data: [{ id: "turn-1", items: [] }], nextCursor: null }),
        "thread/items/list": () => ({ data: [], nextCursor: null }),
        [failedMethod]: () => Promise.reject(new Error("原生加载失败")),
      });
      const session = new CodexAppServerAgentSession(
        createConfig(),
        { sessionId: "thread-1" },
        createTestLogger(),
        () => appServer.spawnChild(),
      );
      const exits: unknown[] = [];
      appServer.child.on("exit", (_code, signal) => exits.push(signal));
      await expect(session.connect()).rejects.toThrow("原生加载失败");
      expect(exits).toEqual(["SIGTERM"]);
      expect(appServer.children).toHaveLength(1);
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual([]);
      expect(
        appServer
          .requests()
          .filter((request) => request.method === "thread/read")
          .map((request) => request.params),
      ).not.toContainEqual({ threadId: "thread-1", includeTurns: true });
      await session.close();
      appServer.assertNoErrors();
    },
  );

  test.each(["主动关闭", "进程退出"])(
    "分页途中%s，取消请求且迟到响应不能恢复就绪",
    async (cause) => {
      const read = Promise.withResolvers<unknown>();
      const appServer = createFakeCodexAppServer({
        "thread/read": () => ({ thread: { historyMode: "paginated" } }),
        "thread/turns/list": () => ({ data: [{ id: "turn-1", items: [] }], nextCursor: null }),
        "thread/items/list": () => read.promise,
      });
      const session = new CodexAppServerAgentSession(
        createConfig(),
        { sessionId: "thread-1" },
        createTestLogger(),
        () => appServer.spawnChild(),
      );
      const failure = expect(session.connect()).rejects.toThrow(
        cause === "主动关闭" ? "closed" : "exited",
      );
      await appServer.waitForRequest("thread/items/list");
      if (cause === "主动关闭") await session.close();
      else appServer.disconnect();
      await failure;
      read.resolve({
        data: [{ turnId: "turn-1", item: { id: "late", type: "agentMessage", text: "迟到响应" } }],
        nextCursor: null,
      });
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual([]);
      await session.close();
      expect(session.id).toBe(null);
      appServer.assertNoErrors();
    },
  );

  test("父线程与子智能体都使用原生分页，并保留子轨道正文", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { historyMode: "paginated" } }),
      "thread/turns/list": () => ({ data: [{ id: "turn-1", items: [] }], nextCursor: null }),
      "thread/items/list": (params) => {
        const { threadId } = z.object({ threadId: z.string() }).parse(params);
        if (threadId === "thread-1") {
          return {
            data: [
              {
                turnId: "turn-1",
                item: {
                  type: "subAgentActivity",
                  id: "child-started",
                  kind: "started",
                  agentThreadId: "child-thread",
                  agentPath: "/root/child",
                },
              },
            ],
            nextCursor: null,
          };
        }
        expect(threadId).toBe("child-thread");
        return {
          data: [
            {
              turnId: "turn-1",
              item: { type: "agentMessage", id: "child-answer", text: "子智能体原生历史" },
            },
          ],
          nextCursor: null,
        };
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    try {
      await session.connect();
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "provider_subagent",
            event: expect.objectContaining({
              type: "timeline",
              item: expect.objectContaining({
                type: "assistant_message",
                text: "子智能体原生历史",
              }),
            }),
          }),
        ]),
      );
      expect(
        appServer
          .requests()
          .filter((request) => request.method === "thread/items/list")
          .map((request) => request.params),
      ).toEqual([
        { threadId: "thread-1", cursor: null, limit: 100, sortDirection: "asc" },
        { threadId: "child-thread", cursor: null, limit: 100, sortDirection: "asc" },
      ]);
      expect(appServer.children).toHaveLength(1);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("loads archived Codex history without resuming the native thread", async () => {
    const threadRequests: string[] = [];
    const appServer = createFakeCodexAppServer({
      "thread/loaded/list": () => {
        threadRequests.push("thread/loaded/list");
        return { data: [] };
      },
      "thread/resume": () => {
        threadRequests.push("thread/resume");
        return Promise.reject(new Error(archivedThreadErrorMessage("archived-thread-id")));
      },
      "thread/read": () => {
        threadRequests.push("thread/read");
        return { thread: { historyMode: "legacy", turns: [] } };
      },
    });
    const provider = createProviderWithFakeAppServer(appServer);

    const session = await provider.resumeSession(archivedThreadHandle(), undefined, undefined, {
      purpose: "history",
    });

    expect(threadRequests.filter((method) => method !== "thread/read")).toEqual([
      "thread/loaded/list",
      "thread/resume",
    ]);
    expect(threadRequests.filter((method) => method === "thread/read")).toEqual([
      "thread/read",
      "thread/read",
    ]);
    await session.close();
    appServer.assertNoErrors();
  });

  test("unarchives Codex when an active Paseo agent resumes an archived thread", async () => {
    const threadRequests: string[] = [];
    let resumeAttempts = 0;
    const appServer = createFakeCodexAppServer({
      "thread/loaded/list": () => {
        threadRequests.push("thread/loaded/list");
        return { data: [] };
      },
      "thread/resume": () => {
        threadRequests.push("thread/resume");
        resumeAttempts += 1;
        if (resumeAttempts === 1) {
          return Promise.reject(new Error(archivedThreadErrorMessage("archived-thread-id")));
        }
        return { thread: { id: "archived-thread-id" } };
      },
      "thread/unarchive": () => {
        threadRequests.push("thread/unarchive");
        return { thread: { id: "archived-thread-id" } };
      },
      "thread/read": () => {
        threadRequests.push("thread/read");
        return { thread: { historyMode: "legacy", turns: [] } };
      },
    });
    const provider = createProviderWithFakeAppServer(appServer);

    const session = await provider.resumeSession(archivedThreadHandle());

    expect(threadRequests.filter((method) => method !== "thread/read")).toEqual([
      "thread/loaded/list",
      "thread/resume",
      "thread/unarchive",
      "thread/resume",
    ]);
    expect(threadRequests.filter((method) => method === "thread/read")).toEqual([
      "thread/read",
      "thread/read",
    ]);
    await session.close();
    appServer.assertNoErrors();
  });

  test("closes Codex app-server when an interactive resume fails", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/resume": () => Promise.reject(new Error("thread resume failed")),
    });
    const killSpy = vi.spyOn(appServer.child, "kill");
    const provider = createProviderWithFakeAppServer(appServer);

    await expect(provider.resumeSession(archivedThreadHandle())).rejects.toThrow(
      "thread resume failed",
    );

    expect(killSpy).toHaveBeenCalledWith("SIGTERM");
    appServer.assertNoErrors();
  });

  test("closes Codex app-server when archived history hydration fails", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/resume": () =>
        Promise.reject(new Error(archivedThreadErrorMessage("archived-thread-id"))),
      "thread/read": () => Promise.reject(new Error("thread history is unavailable")),
    });
    const killSpy = vi.spyOn(appServer.child, "kill");
    const provider = createProviderWithFakeAppServer(appServer);

    await expect(
      provider.resumeSession(archivedThreadHandle(), undefined, undefined, { purpose: "history" }),
    ).rejects.toThrow("thread history is unavailable");

    expect(killSpy).toHaveBeenCalledWith("SIGTERM");
    appServer.assertNoErrors();
  });

  test("unarchives a persisted Codex thread through app-server", async () => {
    const threadRequests: Array<{ method: string; params: unknown }> = [];
    const appServer = createFakeCodexAppServer({
      "thread/unarchive": (params) => {
        threadRequests.push({ method: "thread/unarchive", params });
        return { thread: { id: "native-thread-id" } };
      },
    });
    const provider = new CodexAppServerAgentClient(createTestLogger());
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = () => appServer.spawnChild();

    await provider.unarchiveNativeSession({
      provider: "codex",
      sessionId: "persisted-thread-id",
      nativeHandle: "native-thread-id",
    });

    expect(threadRequests).toEqual([
      { method: "thread/unarchive", params: { threadId: "native-thread-id" } },
    ]);
    appServer.assertNoErrors();
  });

  test("archives a persisted Codex thread through app-server", async () => {
    const threadRequests: Array<{ method: string; params: unknown }> = [];
    const appServer = createFakeCodexAppServer({
      "thread/archive": (params) => {
        threadRequests.push({ method: "thread/archive", params });
        return {};
      },
    });
    const provider = new CodexAppServerAgentClient(createTestLogger());
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = () => appServer.spawnChild();

    await provider.archiveNativeSession({
      provider: "codex",
      sessionId: "persisted-thread-id",
      nativeHandle: "native-thread-id",
    });

    expect(threadRequests).toEqual([
      { method: "thread/archive", params: { threadId: "native-thread-id" } },
    ]);
    appServer.assertNoErrors();
  });

  test("unarchives a persisted Codex thread using sessionId when nativeHandle is absent", async () => {
    const threadRequests: Array<{ method: string; params: unknown }> = [];
    const appServer = createFakeCodexAppServer({
      "thread/unarchive": (params) => {
        threadRequests.push({ method: "thread/unarchive", params });
        return { thread: { id: "persisted-thread-id" } };
      },
    });
    const provider = new CodexAppServerAgentClient(createTestLogger());
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = () => appServer.spawnChild();

    await provider.unarchiveNativeSession({
      provider: "codex",
      sessionId: "persisted-thread-id",
    });

    expect(threadRequests).toEqual([
      { method: "thread/unarchive", params: { threadId: "persisted-thread-id" } },
    ]);
    appServer.assertNoErrors();
  });

  test("treats a readable Codex thread as already unarchived", async () => {
    const threadRequests: Array<{ method: string; params: unknown }> = [];
    const appServer = createFakeCodexAppServer({
      "thread/unarchive": (params) => {
        threadRequests.push({ method: "thread/unarchive", params });
        return Promise.reject(
          new Error(
            "failed to unarchive thread: no archived rollout found for thread id active-thread-id",
          ),
        );
      },
      "thread/read": (params) => {
        threadRequests.push({ method: "thread/read", params });
        return { thread: { id: "active-thread-id", turns: [] } };
      },
    });
    const provider = new CodexAppServerAgentClient(createTestLogger());
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = () => appServer.spawnChild();

    await provider.unarchiveNativeSession({
      provider: "codex",
      sessionId: "active-thread-id",
    });

    expect(threadRequests).toEqual([
      { method: "thread/unarchive", params: { threadId: "active-thread-id" } },
      { method: "thread/read", params: { threadId: "active-thread-id" } },
    ]);
    appServer.assertNoErrors();
  });

  test("propagates Codex unarchive failure when the thread cannot be read", async () => {
    const threadRequests: Array<{ method: string; params: unknown }> = [];
    const appServer = createFakeCodexAppServer({
      "thread/unarchive": (params) => {
        threadRequests.push({ method: "thread/unarchive", params });
        return Promise.reject(
          new Error(
            "failed to unarchive thread: no archived rollout found for thread id missing-thread-id",
          ),
        );
      },
      "thread/read": (params) => {
        threadRequests.push({ method: "thread/read", params });
        return Promise.reject(new Error("thread not found"));
      },
    });
    const provider = new CodexAppServerAgentClient(createTestLogger());
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = () => appServer.spawnChild();

    await expect(
      provider.unarchiveNativeSession({
        provider: "codex",
        sessionId: "missing-thread-id",
      }),
    ).rejects.toThrow("no archived rollout found for thread id missing-thread-id");

    expect(threadRequests).toEqual([
      { method: "thread/unarchive", params: { threadId: "missing-thread-id" } },
      { method: "thread/read", params: { threadId: "missing-thread-id" } },
    ]);
    appServer.assertNoErrors();
  });

  test("rewinds the conversation to a freshly emitted Codex user message id", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.startTurn("remember first");
    emitCodexUserMessage(appServer, { id: "codex-first", text: "remember first" });
    appServer.completeTurn();
    await session.startTurn("remember second");
    emitCodexUserMessage(appServer, { id: "codex-second", text: "remember second" });
    appServer.completeTurn();

    await session.revertConversation({ messageId: "codex-first" });

    expect(appServer.recordedRollbacks).toEqual([{ threadId: "thread-1", numTurns: 2 }]);
    await expect(session.getRuntimeInfo()).resolves.toMatchObject({
      sessionId: "thread-1",
    });
    appServer.assertNoErrors();
    await session.close();
  });

  test("correlates a Codex user message with the submitting client message", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.startTurn("remember this", { clientMessageId: "client-message" });
    const userMessage = waitForNextTimelineItem(session, "user_message");
    emitCodexUserMessage(appServer, { id: "codex-message", text: "remember this" });

    await expect(userMessage).resolves.toMatchObject({
      item: {
        type: "user_message",
        messageId: "codex-message",
        clientMessageId: "client-message",
      },
    });
    appServer.completeTurn();
    await session.close();
  });

  test.each(["client-target", "codex-target"])(
    "恢复历史后按消息 %s 直接定位原生回合，回退后更新定位缓存",
    async (messageId) => {
      let retained = false;
      const appServer = createFakeCodexAppServer({
        "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
        "thread/turns/list": (params) => {
          const { cursor, itemsView } = z
            .object({ cursor: z.string().nullable(), itemsView: z.literal("notLoaded") })
            .parse(params);
          expect(itemsView).toBe("notLoaded");
          expect(cursor).toBe(retained ? "retained-turns" : null);
          const turnIds = retained ? ["turn-first"] : ["turn-first", "turn-target"];
          return {
            data: turnIds.map((id) => ({ id, items: [], status: "completed" })),
            nextCursor: null,
          };
        },
        "thread/items/list": (params) => {
          const { cursor, sortDirection } = z
            .object({ cursor: z.string().nullable(), sortDirection: z.enum(["asc", "desc"]) })
            .parse(params);
          expect(cursor).toBe(retained ? "retained-items" : null);
          expect(sortDirection).toBe(retained ? "desc" : "asc");
          const data = [
            {
              turnId: "turn-first",
              item: {
                id: "codex-first",
                type: "userMessage",
                clientId: "client-first",
                content: [{ type: "text", text: "保留" }],
              },
            },
          ];
          if (!retained)
            data.push({
              turnId: "turn-target",
              item: {
                id: "codex-target",
                type: "userMessage",
                clientId: "client-target",
                content: [{ type: "text", text: "回退目标" }],
              },
            });
          return { data, nextCursor: null };
        },
        "thread/revert": (params) => {
          expect(params).toEqual({
            threadId: "thread-1",
            beforeTurnId: retained ? "turn-first" : "turn-target",
          });
          const clearHistory = retained;
          retained = true;
          return {
            thread: { id: "thread-1", historyMode: "paginated", turns: [] },
            turnsBackwardsCursor: clearHistory ? null : "retained-turns",
            itemsBackwardsCursor: clearHistory ? null : "retained-items",
          };
        },
      });
      const session = new CodexAppServerAgentSession(
        createConfig(),
        { sessionId: "thread-1" },
        createTestLogger(),
        () => appServer.spawnChild(),
      );
      try {
        await session.connect();
        await session.revertConversation({ messageId });
        await session.revertConversation({ messageId: "client-first" });
        expect(
          appServer.requests().filter((request) => request.method === "thread/items/list"),
        ).toHaveLength(2);
        const history: AgentStreamEvent[] = [];
        for await (const event of session.streamHistory()) history.push(event);
        expect(history).toEqual([]);
        appServer.assertNoErrors();
      } finally {
        await session.close();
      }
    },
  );

  test("原生会话回退复用回退响应历史，不再立即全量读取第二遍", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({ thread: { id: "thread-1", historyMode: "paginated" } }),
      "thread/items/list": (params) => {
        const { cursor } = z.object({ cursor: z.string().nullable() }).parse(params);
        if (cursor === null) {
          return {
            data: [
              {
                turnId: "turn-target",
                item: { id: "codex-target", type: "userMessage", clientId: "client-target" },
              },
            ],
            nextCursor: null,
          };
        }
        expect(cursor).toBe("retained-items");
        return {
          data: [
            {
              turnId: "turn-first",
              item: { id: "answer-first", type: "agentMessage", text: "第一轮答复" },
            },
            {
              turnId: "turn-first",
              item: {
                id: "codex-first",
                type: "userMessage",
                clientId: "client-first",
                content: [{ type: "text", text: "第一轮" }],
              },
            },
          ],
          nextCursor: null,
        };
      },
      "thread/turns/list": (params) => {
        const { cursor } = z.object({ cursor: z.string().nullable() }).parse(params);
        expect(cursor).toBe("retained-turns");
        return {
          data: [{ id: "turn-first", items: [], status: "completed" }],
          nextCursor: null,
        };
      },
      "thread/revert": () => ({
        thread: { id: "thread-1", historyMode: "paginated", turns: [] },
        turnsBackwardsCursor: "retained-turns",
        itemsBackwardsCursor: "retained-items",
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "thread-1" },
      createTestLogger(),
      () => appServer.spawnChild(),
      {},
      false,
      false,
      false,
      undefined,
      "interactive",
      false,
      true,
    );
    try {
      await session.connect();
      await session.revertConversation({ messageId: "client-target" });
      const historyRequestsBeforeCompletion = appServer
        .requests()
        .filter((request) =>
          ["thread/turns/list", "thread/items/list"].includes(request.method),
        ).length;
      await session.nativeHistory?.complete();
      expect(
        appServer
          .requests()
          .filter((request) => ["thread/turns/list", "thread/items/list"].includes(request.method))
          .length,
      ).toBe(historyRequestsBeforeCompletion);
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual([
        expect.objectContaining({
          type: "timeline",
          turnId: "turn-first",
          item: expect.objectContaining({ type: "user_message", text: "第一轮" }),
        }),
        expect.objectContaining({
          type: "timeline",
          turnId: "turn-first",
          item: expect.objectContaining({ type: "assistant_message", text: "第一轮答复" }),
        }),
      ]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("分页会话立即中断后可按客户端消息回退，保留旧历史并继续同一会话", async () => {
    const retainedTurn = {
      id: "turn-first",
      itemsView: "full",
      items: [
        {
          type: "userMessage",
          id: "codex-first",
          clientId: "client-first",
          content: [{ type: "text", text: "保留第一轮" }],
        },
        { type: "agentMessage", id: "answer-first", text: "第一轮答复" },
      ],
    };
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": async () => ({}),
      "thread/read": async (params) => {
        expect(params).toEqual({ threadId: "thread-1", includeTurns: false });
        return { thread: { id: "thread-1", historyMode: "paginated" } };
      },
      "thread/turns/list": async (params) => {
        expect(params).toMatchObject({
          cursor: "retained-tail",
          itemsView: "notLoaded",
          limit: 100,
          sortDirection: "desc",
        });
        return { data: [{ ...retainedTurn, itemsView: "notLoaded", items: [] }], nextCursor: null };
      },
      "thread/items/list": async (params) => {
        const { cursor } = z.object({ cursor: z.string().nullable() }).parse(params);
        if (cursor === "retained-items")
          return {
            data: retainedTurn.items
              .toReversed()
              .map((item) => ({ turnId: retainedTurn.id, item })),
            nextCursor: null,
          };
        expect(cursor).toBeNull();
        return {
          data: [
            {
              turnId: "turn-interrupted",
              item: {
                type: "userMessage",
                id: "codex-interrupted",
                clientId: "client-interrupted",
              },
            },
          ],
          nextCursor: null,
        };
      },
      "thread/revert": async (params) => {
        expect(params).toEqual({ threadId: "thread-1", beforeTurnId: "turn-interrupted" });
        return {
          thread: { id: "thread-1", historyMode: "paginated", turns: [] },
          turnsBackwardsCursor: "retained-tail",
          itemsBackwardsCursor: "retained-items",
        };
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.startTurn("保留第一轮", { clientMessageId: "client-first" });
    emitCodexUserMessage(appServer, { id: "codex-first", text: "保留第一轮" });
    appServer.completeTurn();
    await session.startTurn("立即撤回", { clientMessageId: "client-interrupted" });
    appServer.startsTurn({ threadId: "thread-1", turnId: "turn-interrupted" });
    await session.interrupt();
    appServer.completeTurn({ status: "interrupted" });

    await session.revertConversation({ messageId: "client-interrupted" });
    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }
    expect(history).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn-first",
        item: {
          type: "user_message",
          messageId: "codex-first",
          clientMessageId: "client-first",
          text: "保留第一轮",
          turnRole: "start",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn-first",
        item: {
          type: "assistant_message",
          messageId: "answer-first",
          text: "第一轮答复",
        },
      },
    ]);
    await expect(session.getRuntimeInfo()).resolves.toMatchObject({ sessionId: "thread-1" });
    await session.startTurn("回退后继续", { clientMessageId: "client-after" });
    appServer.completeTurn();

    expect(
      appServer
        .requests()
        .filter((request) => request.method === "turn/start")
        .map((request) => request.params),
    ).toMatchObject([
      { threadId: "thread-1", clientUserMessageId: "client-first" },
      { threadId: "thread-1", clientUserMessageId: "client-interrupted" },
      { threadId: "thread-1", clientUserMessageId: "client-after" },
    ]);
    expect(
      appServer
        .requests()
        .filter((request) => ["thread/rollback", "thread/fork"].includes(String(request.method))),
    ).toEqual([]);
    appServer.assertNoErrors();
    await session.close();
  });

  test("立即中断时即使尚未收到原生用户消息，也能按客户端消息标识回退", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": () => ({}),
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    const resultPromise = session.run("立即停止", { clientMessageId: "client-interrupted" });
    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "turn-interrupted" });
    await session.interrupt();
    appServer.completeTurn({ status: "interrupted" });
    await resultPromise;

    await session.revertConversation({ messageId: "client-interrupted" });

    expect(appServer.recordedRollbacks).toEqual([{ threadId: "thread-1", numTurns: 1 }]);
    appServer.assertNoErrors();
    await session.close();
  });

  test("原生用户消息稍后到达时不会把客户端消息重复计算为两个回合", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.startTurn("只计算一次", { clientMessageId: "client-once" });
    emitCodexUserMessage(appServer, { id: "codex-once", text: "只计算一次" });
    appServer.completeTurn();

    await session.revertConversation({ messageId: "client-once" });

    expect(appServer.recordedRollbacks).toEqual([{ threadId: "thread-1", numTurns: 1 }]);
    appServer.assertNoErrors();
    await session.close();
  });

  test("容量错误前已有有效答复时自动发送继续且不结束当前逻辑回合", async () => {
    const turnStarts: Record<string, unknown>[] = [];
    const appServer = createFakeCodexAppServer({
      "turn/start": (params) => {
        turnStarts.push(params as Record<string, unknown>);
        return {};
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));

    await session.startTurn("完成任务");
    emitCodexUserMessage(appServer, { id: "original-user", text: "完成任务" });
    appServer.says({ threadId: "thread-1", itemId: "partial-answer", text: "已经完成第一步" });
    emitCodexCapacityFailure(appServer);

    await vi.waitFor(() => expect(turnStarts).toHaveLength(2));
    expect(turnStarts[1]).toMatchObject({ input: [{ type: "text", text: "继续" }] });
    expect(appServer.recordedRollbacks).toEqual([]);
    expect(events.some((event) => event.type === "turn_failed")).toBe(false);

    appServer.completeTurn();
    unsubscribe();
    await session.close();
  });

  test("容量错误前已经执行工具时发送继续而不回退重放副作用", async () => {
    const turnStarts: Record<string, unknown>[] = [];
    const appServer = createFakeCodexAppServer({
      "turn/start": (params) => {
        turnStarts.push(params as Record<string, unknown>);
        return {};
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await session.startTurn("检查项目");
    emitCodexUserMessage(appServer, { id: "tool-progress-user", text: "检查项目" });
    const toolCall = waitForTimelineToolCall(session, "capacity-command");
    appServer.completesCommand({
      threadId: "thread-1",
      callId: "capacity-command",
      command: "git status",
      output: "工作区有修改",
    });
    await toolCall;
    emitCodexCapacityFailure(appServer);

    await vi.waitFor(() => expect(turnStarts).toHaveLength(2));
    expect(turnStarts[1]).toMatchObject({ input: [{ type: "text", text: "继续" }] });
    expect(appServer.recordedRollbacks).toEqual([]);

    appServer.completeTurn();
    await session.close();
  });

  test("只有容量提示时回退原回合并重发用户消息且不重复显示", async () => {
    const turnStarts: Record<string, unknown>[] = [];
    const appServer = createFakeCodexAppServer({
      "turn/start": (params) => {
        turnStarts.push(params as Record<string, unknown>);
        return {};
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));

    await session.startTurn("重新尝试任务");
    emitCodexUserMessage(appServer, { id: "capacity-user", text: "重新尝试任务" });
    appServer.says({
      threadId: "thread-1",
      itemId: "capacity-answer",
      text: CODEX_MODEL_CAPACITY_MESSAGE,
      chunks: ["Selected model is at capacity. ", "Please try a different model."],
    });
    emitCodexCapacityFailure(appServer);

    await vi.waitFor(() => expect(turnStarts).toHaveLength(2));
    expect(appServer.recordedRollbacks).toEqual([{ threadId: "thread-1", numTurns: 1 }]);
    expect(turnStarts[1]).toMatchObject({
      input: [{ type: "text", text: "重新尝试任务" }],
    });
    emitCodexUserMessage(appServer, { id: "capacity-user-retry", text: "重新尝试任务" });
    await vi.waitFor(() => expect(countVisibleUserMessages(events)).toBe(1));
    expect(
      events.some(
        (event) =>
          event.type === "timeline" &&
          event.item.type === "assistant_message" &&
          event.item.text.includes(CODEX_MODEL_CAPACITY_MESSAGE),
      ),
    ).toBe(false);
    expect(events.some((event) => event.type === "turn_failed")).toBe(false);

    appServer.completeTurn();
    unsubscribe();
    await session.close();
  });

  test("configures Codex app-server to use a custom provider base URL", async () => {
    const capturedRequests = await runCustomCodexProviderTurn(
      "codex-iisb",
      "https://custom-relay.example.com",
    );

    expect(capturedRequests[0]).toEqual({
      kind: "env",
      OPENAI_API_KEY: "sk-custom",
      OPENAI_BASE_URL: "https://custom-relay.example.com",
    });
    expect(capturedThreadStartConfig(capturedRequests)).toEqual({
      model_provider: "codex-iisb",
      model_providers: {
        "codex-iisb": {
          name: "Custom Codex",
          base_url: "https://custom-relay.example.com/v1",
          env_key: "OPENAI_API_KEY",
          requires_openai_auth: false,
          wire_api: "responses",
        },
      },
    });
  });

  test("does not append v1 twice for custom Codex provider base URLs", async () => {
    const capturedRequests = await runCustomCodexProviderTurn(
      "codex-custom",
      "https://custom-relay.example.com/v1/",
    );

    expect(capturedThreadStartConfig(capturedRequests)).toEqual({
      model_provider: "codex-custom",
      model_providers: {
        "codex-custom": expect.objectContaining({
          base_url: "https://custom-relay.example.com/v1",
        }),
      },
    });
  });

  test("resumeSession does not replace a persisted Codex thread when app-server resume fails", async () => {
    const threadRequests: string[] = [];
    const appServer = createFakeCodexAppServer({
      "thread/loaded/list": () => {
        threadRequests.push("thread/loaded/list");
        return { data: [] };
      },
      "thread/resume": () => {
        threadRequests.push("thread/resume");
        return Promise.reject(new Error("no tool-call found for thread id archived-thread-id"));
      },
      "thread/start": () => {
        threadRequests.push("thread/start");
        return { thread: { id: "replacement-empty-thread-id" } };
      },
      "thread/read": () => {
        threadRequests.push("thread/read");
        return { thread: { historyMode: "legacy", turns: [] } };
      },
      getUserSavedConfig: () => {
        threadRequests.push("getUserSavedConfig");
        return { config: {} };
      },
      "config/read": () => {
        return { config: {} };
      },
      "model/list": () => {
        threadRequests.push("model/list");
        return {
          data: [{ id: "gpt-5.4", isDefault: true, defaultReasoningEffort: "medium" }],
        };
      },
    });
    const provider = createProviderWithFakeAppServer(appServer);

    await expect(
      provider.resumeSession({
        sessionId: "archived-thread-id",
        metadata: { cwd: "/tmp/codex-question-test", modeId: "auto", model: "gpt-5.4" },
      }),
    ).rejects.toThrow("no tool-call found for thread id archived-thread-id");
    expect(threadRequests.filter((method) => method !== "thread/read")).toEqual([
      "model/list",
      "thread/loaded/list",
      "thread/resume",
    ]);
    appServer.assertNoErrors();
  });

  test("lists repo skills using WorkspaceGitService repo-root resolution", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "codex-skills-"));
    const cwd = path.join(tempDir, "repo", "packages", "app");
    const repoSkillDir = path.join(tempDir, "repo", ".codex", "skills", "shipper");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(repoSkillDir, { recursive: true });
    writeFileSync(
      path.join(repoSkillDir, "SKILL.md"),
      "---\nname: shipper\ndescription: Ship changes carefully.\n---\n",
    );
    const workspaceGitService = {
      resolveRepoRoot: vi.fn().mockResolvedValue(path.join(tempDir, "repo")),
    };

    try {
      await expect(listCodexSkills(cwd, workspaceGitService)).resolves.toContainEqual({
        name: "shipper",
        description: "Ship changes carefully.",
        argumentHint: "",
        kind: "skill",
      });
      expect(workspaceGitService.resolveRepoRoot).toHaveBeenCalledWith(cwd);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  const logger = createTestLogger();

  test("extracts context window usage from snake_case token payloads", () => {
    expect(
      toAgentUsage({
        model_context_window: 200000,
        last: {
          total_tokens: 50000,
          inputTokens: 30000,
          cachedInputTokens: 5000,
          outputTokens: 15000,
        },
      }),
    ).toEqual({
      inputTokens: 30000,
      cachedInputTokens: 5000,
      outputTokens: 15000,
      contextWindowMaxTokens: 200000,
      contextWindowUsedTokens: 50000,
    });
  });

  test("extracts context window usage from camelCase token payloads", () => {
    expect(
      toAgentUsage({
        modelContextWindow: 200000,
        last: {
          totalTokens: 50000,
          inputTokens: 30000,
          cachedInputTokens: 5000,
          outputTokens: 15000,
        },
      }),
    ).toEqual({
      inputTokens: 30000,
      cachedInputTokens: 5000,
      outputTokens: 15000,
      contextWindowMaxTokens: 200000,
      contextWindowUsedTokens: 50000,
    });
  });

  test("keeps existing usage behavior when context window fields are missing", () => {
    expect(
      toAgentUsage({
        last: {
          inputTokens: 30000,
          cachedInputTokens: 5000,
          outputTokens: 15000,
        },
      }),
    ).toEqual({
      inputTokens: 30000,
      cachedInputTokens: 5000,
      outputTokens: 15000,
    });
  });

  test("excludes invalid context window values", () => {
    expect(
      toAgentUsage({
        model_context_window: Number.NaN,
        modelContextWindow: "200000",
        last: {
          total_tokens: Number.NaN,
          totalTokens: "50000",
          inputTokens: 30000,
          cachedInputTokens: 5000,
          outputTokens: 15000,
        },
      }),
    ).toEqual({
      inputTokens: 30000,
      cachedInputTokens: 5000,
      outputTokens: 15000,
    });
  });

  test("normalizes raw output schemas for Codex structured outputs", () => {
    const input = {
      type: "object",
      properties: {
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              severity: { type: "string" },
              summary: { type: "string" },
            },
            required: ["severity"],
          },
        },
        overall: { type: "string" },
      },
      required: ["overall"],
    };

    const normalized = normalizeCodexOutputSchema(input);

    expect(normalized).toEqual({
      type: "object",
      properties: {
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              severity: { type: "string" },
              summary: { type: "string" },
            },
            required: ["severity", "summary"],
            additionalProperties: false,
          },
        },
        overall: { type: "string" },
      },
      required: ["overall", "findings"],
      additionalProperties: false,
    });
    expect(input).toEqual({
      type: "object",
      properties: {
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              severity: { type: "string" },
              summary: { type: "string" },
            },
            required: ["severity"],
          },
        },
        overall: { type: "string" },
      },
      required: ["overall"],
    });
  });

  test("passes a normalized output schema to turn/start", async () => {
    const session = createSession();
    const request = vi.fn(async (method: string) => {
      if (method === "thread/loaded/list") {
        return { data: ["test-thread"] };
      }
      if (method === "turn/start") {
        return {};
      }
      throw new Error(`Unexpected request: ${method}`);
    });

    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({ request });

    await session.startTurn("Return JSON", {
      outputSchema: {
        type: "object",
        properties: {
          summary: { type: "string" },
        },
      },
    });

    const turnStartCall = request.mock.calls.find(([method]) => method === "turn/start");
    expect(turnStartCall?.[1]).toEqual(
      expect.objectContaining({
        outputSchema: {
          type: "object",
          properties: {
            summary: { type: "string" },
          },
          required: ["summary"],
          additionalProperties: false,
        },
      }),
    );
  });

  test("resolves Codex skill slash commands into app-server skill input", async () => {
    const session = createSession();
    const request = vi.fn(async (method: string) => {
      if (method === "plugin/installed") return { marketplaces: [] };
      if (method === "skills/list") {
        return {
          data: [
            {
              cwd: "/tmp/codex-question-test",
              skills: [
                {
                  name: "paseo-implement",
                  description: "Execute an existing Paseo plan.",
                  path: "/tmp/skills/paseo-implement/SKILL.md",
                },
              ],
              errors: [],
            },
          ],
        };
      }
      if (method === "thread/loaded/list") {
        return { data: ["test-thread"] };
      }
      if (method === "turn/start") {
        return {};
      }
      throw new Error(`Unexpected request: ${method}`);
    });

    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({ request });

    await session.startTurn("/paseo-implement in a worktree, remember to use Claude for the UI");

    const turnStartCall = request.mock.calls.find(([method]) => method === "turn/start");
    expect(turnStartCall?.[1]).toEqual(
      expect.objectContaining({
        input: [
          {
            type: "skill",
            name: "paseo-implement",
            path: "/tmp/skills/paseo-implement/SKILL.md",
          },
          {
            type: "text",
            text: "$paseo-implement in a worktree, remember to use Claude for the UI",
            text_elements: [],
          },
        ],
      }),
    );
  });

  test("lists project skill commands when app-server receives the project cwd in cwds", async () => {
    const commands = await listCommandsFromFakeCodex([
      {
        name: "project-skill-discovery-regression",
        description: "A skill discovered from this project.",
        path: "/tmp/codex-question-test/.agents/skills/project-skill-discovery-regression/SKILL.md",
      },
    ]);

    expect(commands).toContainEqual({
      name: "project-skill-discovery-regression",
      description: "A skill discovered from this project.",
      argumentHint: "",
      kind: "skill",
    });
  });

  test("deduplicates Codex skill slash commands returned from multiple skill roots", async () => {
    const commands = await listCommandsFromFakeCodex([
      {
        name: "paseo",
        description: "Shared orchestration skill.",
        path: "/Users/test/.agents/skills/paseo/SKILL.md",
      },
      {
        name: "paseo",
        description: "Shared orchestration skill.",
        path: "/Users/test/.codex/skills/paseo/SKILL.md",
      },
    ]);

    expect(commands.filter((command) => command.name === "paseo")).toEqual([
      {
        name: "paseo",
        description: "Shared orchestration skill.",
        argumentHint: "",
        kind: "skill",
      },
    ]);
  });

  test("maps image prompt blocks to Codex localImage input", async () => {
    const input = await codexAppServerTurnInputFromPrompt(
      [
        { type: "text", text: "hello" },
        { type: "image", mimeType: "image/png", data: ONE_BY_ONE_PNG_BASE64 },
      ],
      logger,
    );
    const localImage = input.find((item) => (item as { type?: string })?.type === "localImage") as
      | { type: "localImage"; path?: string }
      | undefined;
    expect(localImage?.path).toBeTypeOf("string");
    if (localImage?.path) {
      expect(existsSync(localImage.path)).toBe(true);
      rmSync(localImage.path, { force: true });
    }
  });

  test("maps github_pr prompt attachments to Codex text input", async () => {
    const input = await codexAppServerTurnInputFromPrompt(
      [
        {
          type: "github_pr",
          mimeType: "application/github-pr",
          number: 123,
          title: "Fix race in worktree setup",
          url: "https://github.com/getpaseo/paseo/pull/123",
          body: "Review body",
          baseRefName: "main",
          headRefName: "fix/worktree-race",
        },
      ],
      logger,
    );

    expect(input).toEqual([
      {
        type: "text",
        text_elements: [],
        text: expect.stringContaining("GitHub PR #123: Fix race in worktree setup"),
      },
    ]);
  });

  test("passes Codex skill prompt blocks through to Codex app-server input", async () => {
    const input = await codexAppServerTurnInputFromPrompt(
      [
        { type: "skill", name: "fix-build", path: "/tmp/skills/fix-build/SKILL.md" },
        { type: "text", text: "keep this build moving" },
      ],
      logger,
    );

    expect(input).toEqual([
      { type: "skill", name: "fix-build", path: "/tmp/skills/fix-build/SKILL.md" },
      { type: "text", text: "keep this build moving", text_elements: [] },
    ]);
  });

  test("separates Codex text prompts from rendered attachment text", async () => {
    const input = await codexAppServerTurnInputFromPrompt(
      [
        { type: "text", text: "Please review this" },
        {
          type: "github_issue",
          mimeType: "application/github-issue",
          number: 456,
          title: "Attachment spacing",
          url: "https://github.com/getpaseo/paseo/issues/456",
        },
      ],
      logger,
    );

    expect(input).toEqual([
      { type: "text", text: "Please review this", text_elements: [] },
      {
        type: "text",
        text: expect.stringMatching(/^\n\nGitHub Issue #456: Attachment spacing/),
        text_elements: [],
      },
    ]);
  });

  test("does not prefix Codex attachment-only prompts with a blank line", async () => {
    const input = await codexAppServerTurnInputFromPrompt(
      [
        {
          type: "github_issue",
          mimeType: "application/github-issue",
          number: 456,
          title: "Attachment spacing",
          url: "https://github.com/getpaseo/paseo/issues/456",
        },
      ],
      logger,
    );

    expect(input).toEqual([
      {
        type: "text",
        text: expect.stringMatching(/^GitHub Issue #456: Attachment spacing/),
        text_elements: [],
      },
    ]);
  });

  test("maps patch notifications with array-style changes and alias diff keys", () => {
    const item = mapCodexPatchNotificationToToolCall({
      callId: "patch-array-alias",
      changes: [
        {
          path: "/tmp/repo/src/array-alias.ts",
          kind: "modify",
          unified_diff: "@@\n-old\n+new\n",
        },
      ],
      cwd: "/tmp/repo",
      running: false,
    });

    expect(item.detail.type).toBe("edit");
    if (item.detail.type === "edit") {
      expect(item.detail.filePath).toBe("src/array-alias.ts");
      expect(item.detail.unifiedDiff).toContain("-old");
      expect(item.detail.unifiedDiff).toContain("+new");
      expect(item.detail.newString).toBeUndefined();
    }
  });

  test("maps Codex plan markdown to a synthetic plan tool call", () => {
    const item = mapCodexPlanToToolCall({
      callId: "plan-turn-1",
      text: "### Login Screen\n- Build layout\n- Add validation",
    });

    expect(item).toEqual({
      type: "tool_call",
      callId: "plan-turn-1",
      name: "plan",
      status: "completed",
      error: null,
      detail: {
        type: "plan",
        text: "### Login Screen\n- Build layout\n- Add validation",
      },
    });
  });

  test("maps patch notifications with object-style single change payloads", () => {
    const item = mapCodexPatchNotificationToToolCall({
      callId: "patch-object-single",
      changes: {
        path: "/tmp/repo/src/object-single.ts",
        kind: "modify",
        patch: "@@\n-before\n+after\n",
      },
      cwd: "/tmp/repo",
      running: false,
    });

    expect(item.detail.type).toBe("edit");
    if (item.detail.type === "edit") {
      expect(item.detail.filePath).toBe("src/object-single.ts");
      expect(item.detail.unifiedDiff).toContain("-before");
      expect(item.detail.unifiedDiff).toContain("+after");
      expect(item.detail.newString).toBeUndefined();
    }
  });

  test("preserves all paths from live object-style multi-file patch notifications", () => {
    const item = mapCodexPatchNotificationToToolCall({
      callId: "patch-object-multi",
      changes: {
        "E:\\paseo\\docs\\fork-features.md": {
          type: "update",
          unified_diff: "@@\n-old docs\n+new docs\n",
        },
        "E:\\paseo\\packages\\app\\src\\message.tsx": {
          type: "update",
          unified_diff: "@@\n-old app\n+new app\n",
        },
        "E:\\paseo\\packages\\server\\src\\session.ts": {
          type: "update",
          unified_diff: "@@\n-old server\n+new server\n",
        },
      },
      cwd: "E:\\paseo",
      running: false,
    });

    expect(item.detail.type).toBe("edit");
    if (item.detail.type === "edit") {
      expect(item.detail.filePath).toBe("docs/fork-features.md");
      expect(item.detail.filePaths).toEqual([
        "docs/fork-features.md",
        "packages/app/src/message.tsx",
        "packages/server/src/session.ts",
      ]);
    }
  });

  test("maps patch notifications with file_path aliases in array-style changes", () => {
    const item = mapCodexPatchNotificationToToolCall({
      callId: "patch-array-file-path",
      changes: [
        {
          file_path: "/tmp/repo/src/alias-path.ts",
          type: "modify",
          diff: "@@\n-before\n+after\n",
        },
      ],
      cwd: "/tmp/repo",
      running: false,
    });

    expect(item.detail.type).toBe("edit");
    if (item.detail.type === "edit") {
      expect(item.detail.filePath).toBe("src/alias-path.ts");
      expect(item.detail.unifiedDiff).toContain("-before");
      expect(item.detail.unifiedDiff).toContain("+after");
      expect(item.detail.newString).toBeUndefined();
    }
  });

  test("builds app-server env from launch-context env overrides", () => {
    const launchContext: AgentLaunchContext = {
      env: {
        PASEO_AGENT_ID: "00000000-0000-4000-8000-000000000301",
        PASEO_TEST_FLAG: "codex-launch-value",
      },
    };
    const env = buildCodexAppServerEnv(
      {
        env: {
          PASEO_AGENT_ID: "runtime-value",
          PASEO_TEST_FLAG: "runtime-test-value",
        },
      },
      launchContext.env,
    );

    expect(env.PASEO_AGENT_ID).toBe(launchContext.env?.PASEO_AGENT_ID);
    expect(env.PASEO_TEST_FLAG).toBe(launchContext.env?.PASEO_TEST_FLAG);
  });

  test("projects request_user_input into a question permission and running timeline tool call", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    void asInternals(session).handleToolApprovalRequest({
      itemId: "call-question-1",
      threadId: "thread-1",
      turnId: "turn-1",
      questions: [
        {
          id: "favorite_drink",
          header: "Drink",
          question: "Which drink do you want?",
          options: [{ label: "Coffee", description: "Default" }, { label: "Tea" }],
        },
      ],
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "tool_call",
          callId: "call-question-1",
          name: "request_user_input",
          status: "running",
          error: null,
          detail: {
            type: "plain_text",
            text: "Drink: Which drink do you want?\nOptions: Coffee, Tea",
            icon: "brain",
          },
          metadata: {
            questions: [
              {
                id: "favorite_drink",
                header: "Drink",
                question: "Which drink do you want?",
                options: [{ label: "Coffee", description: "Default" }, { label: "Tea" }],
              },
            ],
          },
        },
      },
      {
        type: "permission_requested",
        provider: "codex",
        turnId: "test-turn",
        request: {
          id: "permission-call-question-1",
          provider: "codex",
          name: "request_user_input",
          kind: "question",
          title: "Question",
          detail: {
            type: "plain_text",
            text: "Drink: Which drink do you want?\nOptions: Coffee, Tea",
            icon: "brain",
          },
          input: {
            questions: [
              {
                id: "favorite_drink",
                header: "Drink",
                question: "Which drink do you want?",
                options: [{ label: "Coffee", description: "Default" }, { label: "Tea" }],
              },
            ],
          },
          metadata: {
            itemId: "call-question-1",
            threadId: "thread-1",
            turnId: "turn-1",
            questions: [
              {
                id: "favorite_drink",
                header: "Drink",
                question: "Which drink do you want?",
                options: [{ label: "Coffee", description: "Default" }, { label: "Tea" }],
              },
            ],
          },
        },
      },
    ]);
  });

  test("converts Codex collab agent notifications through the normal timeline path", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: {
        type: "collabAgentToolCall",
        id: "call-sub-agent-normal-path",
        tool: "spawnAgent",
        status: "inProgress",
        prompt: "Inspect the stream path.",
        receiverThreadIds: [],
        agentsStates: {},
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "tool_call",
          callId: "call-sub-agent-normal-path",
          name: "Sub-agent",
          status: "running",
          error: null,
          detail: {
            type: "sub_agent",
            subAgentType: "Sub-agent",
            description: "Inspect the stream path.",
            log: "",
            actions: [],
          },
        },
      },
    ]);
  });

  test("folds child-thread Codex activity into the parent sub-agent tool call", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "collabAgentToolCall",
        id: "call-sub-agent-child-activity",
        tool: "spawnAgent",
        status: "completed",
        prompt: "Report findings.",
        receiverThreadIds: ["child-thread-1"],
        agentsStates: {
          "child-thread-1": { status: "pendingInit", message: null },
        },
      },
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      threadId: "child-thread-1",
      itemId: "child-message-1",
      delta: "Found",
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "child-thread-1",
      item: {
        type: "agentMessage",
        id: "child-message-1",
        text: "Found the path.",
      },
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "child-thread-1",
      turn: { status: "completed" },
    });

    const timelineEvents = events.filter((event) => event.type === "timeline");
    expect(timelineEvents).toHaveLength(4);
    expect(timelineEvents.every((event) => event.item.type === "tool_call")).toBe(true);
    const finalItem = timelineEvents.at(-1)?.item;
    expect(finalItem).toMatchObject({
      type: "tool_call",
      callId: "call-sub-agent-child-activity",
      name: "Sub-agent",
      status: "completed",
      detail: {
        type: "sub_agent",
        subAgentType: "Sub-agent",
        description: "Report findings.",
        log: "[Assistant] Found the path.",
        actions: [],
      },
    });

    const providerEvents = events.flatMap((event) =>
      event.type === "provider_subagent" ? [event.event] : [],
    );
    expect(providerEvents).toContainEqual(
      expect.objectContaining({
        type: "upsert",
        id: "child-thread-1",
        description: "Report findings.",
      }),
    );
    expect(providerEvents).toContainEqual({
      type: "timeline",
      id: "child-thread-1",
      item: {
        type: "assistant_message",
        messageId: "child-message-1",
        text: "Found",
      },
    });
    expect(providerEvents).toContainEqual({
      type: "timeline",
      id: "child-thread-1",
      item: {
        type: "assistant_message",
        messageId: "child-message-1",
        text: " the path.",
      },
    });
    expect(providerEvents.at(-1)).toMatchObject({
      type: "upsert",
      id: "child-thread-1",
      status: "completed",
    });
  });

  test("keeps a settled child completed until Codex starts another child turn", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    try {
      const resultPromise = session.run("Delegate the investigation.");
      await appServer.waitForTurnStart();

      appServer.startsSubAgent({
        callId: "call-settled-child",
        threadId: "settled-child-thread",
        agentPath: "/root/settled-child",
      });
      appServer.completeTurn({ threadId: "settled-child-thread" });
      appServer.says({
        threadId: "settled-child-thread",
        itemId: "late-child-message",
        text: "Late trailing output.",
      });

      const providerUpserts = events.flatMap((event) =>
        event.type === "provider_subagent" && event.event.type === "upsert" ? [event.event] : [],
      );
      expect(providerUpserts.at(-1)).toMatchObject({
        id: "settled-child-thread",
        status: "completed",
      });
      expect(events.at(-1)).toMatchObject({
        type: "timeline",
        item: {
          callId: "call-settled-child",
          status: "completed",
          detail: { type: "sub_agent", log: "[Assistant] Late trailing output." },
        },
      });

      appServer.completesSubAgentActivity({
        callId: "late-child-interaction",
        threadId: "settled-child-thread",
        agentPath: "/root/settled-child",
        kind: "interacted",
      });
      expect(
        events.findLast(
          (event) => event.type === "provider_subagent" && event.event.type === "upsert",
        ),
      ).toMatchObject({ event: { id: "settled-child-thread", status: "completed" } });

      appServer.startsTurn({
        threadId: "settled-child-thread",
        turnId: "next-child-turn",
      });
      expect(
        events.findLast(
          (event) => event.type === "provider_subagent" && event.event.type === "upsert",
        ),
      ).toMatchObject({
        event: { id: "settled-child-thread", status: "running", runId: "next-child-turn" },
      });

      appServer.completeTurn({ threadId: "settled-child-thread" });
      appServer.completeTurn();
      await resultPromise;
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("updates a registered child with its later native activity name", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "collabAgentToolCall",
        id: "call-native-name-later",
        tool: "spawnAgent",
        status: "completed",
        prompt: "Inspect the repository.",
        receiverThreadIds: ["child-native-name-later"],
        agentsStates: {
          "child-native-name-later": { status: "pendingInit", message: null },
        },
      },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "activity-native-name-later",
        kind: "started",
        agentThreadId: "child-native-name-later",
        agentPath: "/root/research/investigator",
      },
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider_subagent",
        provider: "codex",
        event: expect.objectContaining({
          type: "upsert",
          id: "child-native-name-later",
          title: "Research / Investigator",
        }),
      }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "timeline",
      item: {
        callId: "call-native-name-later",
        detail: {
          type: "sub_agent",
          subAgentType: "Research / Investigator",
          description: "Inspect the repository.",
        },
      },
    });
  });

  test("renders child MCP image results in the provider subagent timeline", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-image-child",
        kind: "started",
        agentThreadId: "image-child-thread",
        agentPath: "/root/image-child",
      },
    });

    asInternals(session).handleNotification("item/completed", {
      threadId: "image-child-thread",
      item: {
        id: "child-mcp-image",
        type: "mcpToolCall",
        status: "completed",
        server: "paseo",
        tool: "browser_screenshot",
        arguments: {},
        result: {
          content: [{ type: "image", data: ONE_BY_ONE_PNG_BASE64, mimeType: "image/png" }],
        },
      },
    });

    const childItems = events.flatMap((event) =>
      event.type === "provider_subagent" &&
      event.event.type === "timeline" &&
      event.event.id === "image-child-thread"
        ? [event.event.item]
        : [],
    );
    expect(childItems).toHaveLength(2);
    expect(childItems[0]).toMatchObject({ type: "tool_call", callId: "child-mcp-image" });
    expect(childItems[1]).toMatchObject({ type: "assistant_message" });
    if (childItems[1]?.type !== "assistant_message") {
      throw new Error("Expected child image markdown");
    }
    const source = markdownImageSource(childItems[1].text);
    expect(existsSync(source)).toBe(true);
    rmSync(source, { force: true });
  });

  test("renders a child user message once across lifecycle notifications", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-user-child",
        kind: "started",
        agentThreadId: "user-child-thread",
        agentPath: "/root/user-child",
      },
    });
    const childUserMessage = {
      type: "userMessage",
      id: "child-user-message",
      content: [{ type: "text", text: "Inspect this path." }],
    };

    asInternals(session).handleNotification("item/started", {
      threadId: "user-child-thread",
      item: childUserMessage,
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "user-child-thread",
      item: childUserMessage,
    });

    expect(
      events.filter(
        (event) =>
          event.type === "provider_subagent" &&
          event.event.type === "timeline" &&
          event.event.id === "user-child-thread" &&
          event.event.item.type === "user_message",
      ),
    ).toHaveLength(1);
  });

  test("keeps the parent running when a MultiAgentV2 sub-agent finishes", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the investigation, then report the result.");
      await appServer.waitForTurnStart();

      appServer.startsSubAgent({
        callId: "spawn-child-1",
        threadId: "child-thread-1",
        agentPath: "/root/child",
      });
      appServer.says({
        threadId: "child-thread-1",
        itemId: "child-message-1",
        text: "Child findings.",
      });
      appServer.completeTurn({ threadId: "child-thread-1" });
      appServer.says({
        threadId: "thread-1",
        itemId: "parent-message-1",
        text: "Parent report.",
        chunks: ["Parent ", "report."],
      });
      appServer.completeTurn();

      const result = await resultPromise;
      expect(result.finalText).toBe("Parent report.");
      const assistantMessages = result.timeline.filter((item) => item.type === "assistant_message");
      expect(assistantMessages.map((item) => item.messageId)).toEqual([
        "parent-message-1",
        "parent-message-1",
      ]);
      expect(assistantMessages.map((item) => item.text).join("")).toBe("Parent report.");
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("returns only the latest assistant item without its visual boundary", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Report twice, then finish.");
      await appServer.waitForTurnStart();

      appServer.says({
        threadId: "thread-1",
        itemId: "first-parent-message",
        text: "First report.",
      });
      appServer.says({
        threadId: "thread-1",
        itemId: "second-parent-message",
        text: "Second report.",
        chunks: ["", "Second report."],
      });
      appServer.completeTurn();

      const result = await resultPromise;
      expect(result.finalText).toBe("Second report.");
      expect(result.finalText).not.toContain("---");
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("returns only the latest id-less assistant item", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Report twice, then finish.");
      await appServer.waitForTurnStart();

      appServer.says({ threadId: "thread-1", text: "First report." });
      appServer.says({ threadId: "thread-1", text: "Second report." });
      appServer.completeTurn();

      const result = await resultPromise;
      expect(result.finalText).toBe("Second report.");
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("replays MultiAgentV2 child activity that arrives before its parent mapping", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the investigation, then report the result.");
      await appServer.waitForTurnStart();

      appServer.startsTurn({ threadId: "child-thread-early" });
      appServer.says({
        threadId: "child-thread-early",
        itemId: "child-message-early",
        text: "Early child findings.",
      });
      appServer.completeTurn({ threadId: "child-thread-early" });
      appServer.startsSubAgent({
        callId: "spawn-child-early",
        threadId: "child-thread-early",
        agentPath: "/root/early-child",
      });
      appServer.says({
        threadId: "thread-1",
        itemId: "parent-message-after-early-child",
        text: "Parent report after replay.",
      });
      appServer.completeTurn();

      const result = await resultPromise;
      expect(result.finalText).toBe("Parent report after replay.");
      expect(result.timeline.filter((item) => item.type === "assistant_message")).toEqual([
        {
          type: "assistant_message",
          messageId: "parent-message-after-early-child",
          text: "Parent report after replay.",
        },
      ]);
      expect(result.timeline.findLast((item) => item.type === "tool_call")).toMatchObject({
        type: "tool_call",
        callId: "spawn-child-early",
        status: "completed",
        detail: {
          type: "sub_agent",
          log: "[Assistant] Early child findings.",
        },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("keeps MultiAgentV2 interaction and interruption on the original child card", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the investigation.");
      await appServer.waitForTurnStart();

      appServer.startsSubAgent({
        callId: "spawn-child-stable",
        threadId: "child-thread-stable",
        agentPath: "/root/stable-child",
      });
      appServer.beginsSubAgentActivity({
        callId: "message-child-stable",
        threadId: "child-thread-stable",
        agentPath: "/root/stable-child",
        kind: "interacted",
      });
      appServer.completesSubAgentActivity({
        callId: "message-child-stable",
        threadId: "child-thread-stable",
        agentPath: "/root/stable-child",
        kind: "interacted",
      });
      appServer.says({
        threadId: "child-thread-stable",
        itemId: "stable-child-message",
        text: "Still on the same card.",
      });
      appServer.beginsSubAgentActivity({
        callId: "interrupt-child-stable",
        threadId: "child-thread-stable",
        agentPath: "/root/stable-child",
        kind: "interrupted",
      });
      appServer.completesSubAgentActivity({
        callId: "interrupt-child-stable",
        threadId: "child-thread-stable",
        agentPath: "/root/stable-child",
        kind: "interrupted",
      });
      appServer.completeTurn();

      const result = await resultPromise;
      const toolCalls = result.timeline.filter((item) => item.type === "tool_call");
      expect(new Set(toolCalls.map((item) => item.callId))).toEqual(
        new Set(["spawn-child-stable"]),
      );
      expect(toolCalls.at(-1)).toMatchObject({
        callId: "spawn-child-stable",
        status: "canceled",
        detail: {
          type: "sub_agent",
          log: "[Assistant] Still on the same card.",
        },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("does not reopen a completed MultiAgentV2 child on activity completion", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the investigation.");
      await appServer.waitForTurnStart();

      appServer.completeTurn({ threadId: "child-thread-fast" });
      const activity = {
        callId: "spawn-child-fast",
        threadId: "child-thread-fast",
        agentPath: "/root/fast-child",
        kind: "started" as const,
      };
      appServer.beginsSubAgentActivity(activity);
      appServer.completesSubAgentActivity(activity);
      appServer.completeTurn();

      const result = await resultPromise;
      const toolCalls = result.timeline.filter((item) => item.type === "tool_call");
      expect(toolCalls.map((item) => item.status)).toEqual(["running", "completed"]);
      expect(toolCalls.at(-1)).toMatchObject({
        callId: "spawn-child-fast",
        status: "completed",
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("preserves a completed child status when replaying a late compaction", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the investigation.");
      await appServer.waitForTurnStart();

      appServer.completeTurn({ threadId: "child-late-compaction" });
      appServer.completesCompaction({
        threadId: "child-late-compaction",
        itemId: "late-child-compaction",
      });
      appServer.startsSubAgent({
        callId: "spawn-child-late-compaction",
        threadId: "child-late-compaction",
        agentPath: "/root/late-compaction",
      });
      appServer.completeTurn();

      const result = await resultPromise;
      const toolCalls = result.timeline.filter((item) => item.type === "tool_call");
      expect(toolCalls.map((item) => item.status)).toEqual(["running", "completed", "completed"]);
      expect(toolCalls.at(-1)).toMatchObject({
        callId: "spawn-child-late-compaction",
        status: "completed",
        detail: { type: "sub_agent", log: "[Compacted]" },
      });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("projects legacy child tools into one stable sub-agent log", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the implementation.");
      await appServer.waitForTurnStart();

      appServer.startsSubAgent({
        callId: "spawn-legacy-tool-child",
        threadId: "legacy-tool-child",
        agentPath: "/root/legacy-tool-child",
      });
      const command = {
        threadId: "legacy-tool-child",
        callId: "legacy-child-command",
        command: "printf child",
        output: "child output",
      };
      appServer.runsLegacyCommand(command);
      appServer.completesCommand(command);
      appServer.appliesLegacyPatch({
        threadId: "legacy-tool-child",
        callId: "legacy-child-patch",
        path: "/workspace/project/src/child.ts",
        diff: "@@\n-old\n+new\n",
      });
      appServer.completeTurn({ threadId: "legacy-tool-child" });
      appServer.completeTurn();

      const result = await resultPromise;
      const toolCalls = result.timeline.filter((item) => item.type === "tool_call");
      expect(new Set(toolCalls.map((item) => item.callId))).toEqual(
        new Set(["spawn-legacy-tool-child"]),
      );
      const finalToolCall = toolCalls.at(-1);
      expect(finalToolCall).toMatchObject({
        callId: "spawn-legacy-tool-child",
        status: "completed",
        detail: { type: "sub_agent" },
      });
      if (finalToolCall?.detail.type === "sub_agent") {
        expect(finalToolCall.detail.log.match(/\[Shell\]/g)).toHaveLength(1);
        expect(finalToolCall.detail.log).toContain("[Edit]");
      }
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("keeps nested MultiAgentV2 output inside the root sub-agent card", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-child-root",
        kind: "started",
        agentThreadId: "child-thread-root",
        agentPath: "/root/child",
      },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "child-thread-root",
      item: {
        type: "subAgentActivity",
        id: "spawn-grandchild",
        kind: "started",
        agentThreadId: "grandchild-thread",
        agentPath: "/root/child/grandchild",
      },
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      threadId: "grandchild-thread",
      itemId: "grandchild-message",
      delta: "Grandchild findings.",
    });
    asInternals(session).handleNotification("turn/completed", {
      threadId: "grandchild-thread",
      turn: { status: "completed" },
    });

    const beforeParentCompletes = events
      .filter((event) => event.type === "timeline" && event.item.type === "tool_call")
      .map((event) => event.item);
    expect(new Set(beforeParentCompletes.map((item) => item.callId))).toEqual(
      new Set(["spawn-child-root"]),
    );
    expect(beforeParentCompletes.at(-1)).toMatchObject({
      callId: "spawn-child-root",
      status: "running",
      detail: { type: "sub_agent", log: expect.stringContaining("Grandchild findings.") },
    });

    asInternals(session).handleNotification("turn/completed", {
      threadId: "child-thread-root",
      turn: { status: "completed" },
    });
    expect(events.at(-1)).toMatchObject({
      type: "timeline",
      item: { callId: "spawn-child-root", status: "completed" },
    });
  });

  test("never treats an unmapped foreign terminal as the root terminal", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/completed", {
      threadId: "unmapped-child-thread",
      turn: { status: "completed" },
    });
    expect(events).toEqual([]);

    asInternals(session).handleNotification("turn/completed", {
      threadId: "test-thread",
      turn: { status: "completed" },
    });
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);

    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "next-root-turn" },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-reused-foreign-thread",
        kind: "started",
        agentThreadId: "unmapped-child-thread",
        agentPath: "/root/reused-child",
      },
    });
    expect(events.at(-1)).toMatchObject({
      type: "timeline",
      item: { callId: "spawn-reused-foreign-thread", status: "running" },
    });
  });

  test("routes msg-scoped legacy Codex events to their child thread", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-legacy-envelope-child",
        kind: "started",
        agentThreadId: "legacy-envelope-child",
        agentPath: "/root/legacy-envelope-child",
      },
    });
    asInternals(session).handleNotification("codex/event/exec_command_begin", {
      msg: {
        type: "exec_command_begin",
        threadId: "legacy-envelope-child",
        call_id: "child-command",
        command: "pwd",
      },
    });
    asInternals(session).handleNotification("codex/event/task_complete", {
      msg: {
        type: "task_complete",
        thread_id: "legacy-envelope-child",
      },
    });

    expect(
      events.some(
        (event) =>
          event.type === "timeline" &&
          event.item.type === "tool_call" &&
          event.item.callId === "child-command",
      ),
    ).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider_subagent",
        event: {
          type: "timeline",
          id: "legacy-envelope-child",
          item: expect.objectContaining({
            type: "tool_call",
            callId: "child-command",
            status: "running",
          }),
        },
      }),
    );
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({
      type: "timeline",
      item: {
        callId: "spawn-legacy-envelope-child",
        status: "completed",
      },
    });

    asInternals(session).handleNotification("codex/event/task_complete", {
      msg: { type: "task_complete" },
    });
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
  });

  test("discovers a MultiAgentV2 child from a legacy-only lifecycle notification", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Delegate the investigation.");
      await appServer.waitForTurnStart();
      const child = waitForProviderSubagent(session, "legacy-only-child-thread");
      const spawn = waitForTimelineToolCall(session, "spawn-legacy-only-child");

      appServer.startsTurn({ threadId: "thread-1", turnId: "turn-with-legacy-only-child" });
      appServer.startsLegacyOnlySubAgent({
        callId: "spawn-legacy-only-child",
        threadId: "legacy-only-child-thread",
        agentPath: "/root/legacy-only-child",
      });

      const childEvent = await child;
      expect(childEvent).toMatchObject({
        type: "provider_subagent",
        provider: "codex",
        turnId: expect.stringMatching(/^codex-turn-[0-9a-f-]{36}$/),
        event: {
          type: "upsert",
          id: "legacy-only-child-thread",
          status: "running",
        },
      });
      const spawnEvent = await spawn;
      expect(spawnEvent).toMatchObject({
        type: "timeline",
        provider: "codex",
        turnId: childEvent.turnId,
        item: {
          type: "tool_call",
          callId: "spawn-legacy-only-child",
          status: "running",
          detail: {
            type: "sub_agent",
            description: "legacy-only-child",
          },
        },
      });

      appServer.completeTurn();
      await resultPromise;
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("reports when Codex rejects a foreground turn interrupt", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": async () => {
        throw new Error("A foreground turn is already active");
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Wait for the child.");
      await appServer.waitForTurnStart();
      appServer.startsTurn({ threadId: "thread-1", turnId: "turn-waiting-for-child" });

      await expect(session.interrupt()).rejects.toThrow("A foreground turn is already active");

      appServer.completeTurn();
      await resultPromise;
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("把提供方已经空闲视为中断成功", async () => {
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": () => ({
        __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Wait for the child.");
      await appServer.waitForTurnStart();
      appServer.startsTurn({ threadId: "thread-1", turnId: "turn-already-idle" });

      await expect(session.interrupt()).resolves.toBeUndefined();

      appServer.completeTurn();
      await resultPromise;
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("等待 Codex 确认原生回合后再中断", async () => {
    const interruptedTurns: unknown[] = [];
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": async (params) => {
        interruptedTurns.push(params);
        return {};
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Start working.");
      await appServer.waitForTurnStart();

      const interruptPromise = session.interrupt();
      appServer.startsTurn({ threadId: "thread-1", turnId: "turn-identified-late" });
      await interruptPromise;

      expect(interruptedTurns).toEqual([{ threadId: "thread-1", turnId: "turn-identified-late" }]);
      appServer.completeTurn();
      await resultPromise;
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("回合在原生标识出现前结束时也确认中断", async () => {
    const interruptedTurns: unknown[] = [];
    const appServer = createFakeCodexAppServer({
      "turn/interrupt": async (params) => {
        interruptedTurns.push(params);
        return {};
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      const resultPromise = session.run("Finish before identification.");
      await appServer.waitForTurnStart();
      const interruptPromise = session.interrupt();
      appServer.completeTurn();

      await expect(interruptPromise).resolves.toBeUndefined();
      await resultPromise;
      expect(interruptedTurns).toEqual([]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("尚未创建原生线程时中断是成功的空操作", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    await expect(session.interrupt()).resolves.toBeUndefined();

    await session.close();
  });

  test("冷启动期间中断不会再向 Codex 提交原生回合", async () => {
    const threadStart = deferred<{ thread: { id: string } }>();
    const appServer = createFakeCodexAppServer({
      "thread/start": () => threadStart.promise,
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    const resultPromise = session.run("Start after the delayed thread.");

    try {
      await appServer.waitForRequest("thread/start");
      let interruptSettled = false;
      const interruptPromise = session.interrupt().then(() => {
        interruptSettled = true;
        return undefined;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(interruptSettled).toBe(false);

      threadStart.resolve({ thread: { id: "thread-1" } });
      await expect(interruptPromise).resolves.toBeUndefined();
      await expect(resultPromise).rejects.toThrow("提交给提供方之前已被中断");
      expect(appServer.requests()).not.toContainEqual(
        expect.objectContaining({ method: "turn/start" }),
      );
      appServer.assertNoErrors();
    } finally {
      threadStart.resolve({ thread: { id: "thread-1" } });
      await session.close();
    }
  });

  test("interrupts an autonomous Codex turn identified by live notifications", async () => {
    const session = createSession();
    const requests: Array<{ method: string; params: unknown }> = [];
    session.activeForegroundTurnId = null;
    session.client = {
      request: async (method, params) => {
        requests.push({ method, params });
        return {};
      },
    };

    asInternals(session).handleNotification("turn/started", {
      threadId: "test-thread",
      turn: { id: "autonomous-turn" },
    });

    await session.interrupt();

    expect(requests).toContainEqual({
      method: "turn/interrupt",
      params: {
        threadId: "test-thread",
        turnId: "autonomous-turn",
      },
    });
  });

  test("never replaces the root identity with an early child thread start", () => {
    const session = createSession();

    asInternals(session).handleNotification("thread/started", {
      thread: { id: "child-thread-started-early" },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-child-thread-started-early",
        kind: "started",
        agentThreadId: "child-thread-started-early",
        agentPath: "/root/early-thread",
      },
    });

    expect(session.currentThreadId).toBe("test-thread");
  });

  test("does not leak aggregate child telemetry into the root timeline", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-child-telemetry",
        kind: "started",
        agentThreadId: "child-thread-telemetry",
        agentPath: "/root/telemetry-child",
      },
    });
    const eventCountAfterSpawn = events.length;

    asInternals(session).handleNotification("turn/plan/updated", {
      threadId: "child-thread-telemetry",
      plan: [{ step: "Child-only plan", status: "inProgress" }],
    });

    expect(events).toHaveLength(eventCountAfterSpawn);
  });

  test("keeps child context compaction inside the child card", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "spawn-child-compaction",
        kind: "started",
        agentThreadId: "child-thread-compaction",
        agentPath: "/root/compacting-child",
      },
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "child-thread-compaction",
      item: { type: "contextCompaction", id: "child-compaction" },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "child-thread-compaction",
      item: { type: "contextCompaction", id: "child-compaction" },
    });

    const timelineItems = events.flatMap((event) =>
      event.type === "timeline" ? [event.item] : [],
    );
    expect(timelineItems.every((item) => item.type === "tool_call")).toBe(true);
    expect(
      timelineItems.every(
        (item) => item.type === "tool_call" && item.callId === "spawn-child-compaction",
      ),
    ).toBe(true);
    expect(timelineItems.at(-1)).toMatchObject({
      type: "tool_call",
      detail: { type: "sub_agent", log: "[Compacted]" },
    });
  });

  test("keeps the parent sub-agent running when a child command fails during the child turn", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "collabAgentToolCall",
        id: "call-sub-agent-child-command-failure",
        tool: "spawnAgent",
        status: "completed",
        prompt: "Fix the regression test-first.",
        receiverThreadIds: ["child-thread-1"],
        agentsStates: {
          "child-thread-1": { status: "running", message: null },
        },
      },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "child-thread-1",
      item: {
        type: "commandExecution",
        id: "child-failing-command",
        status: "failed",
        command: "npx vitest run packages/server/src/server/agent/providers/opencode-agent.test.ts",
        aggregatedOutput: "expected false to be true",
        exitCode: 1,
        error: { message: "Command failed" },
      },
    });

    expect(events.at(-1)?.item).toMatchObject({
      type: "tool_call",
      callId: "call-sub-agent-child-command-failure",
      name: "Sub-agent",
      status: "running",
      error: null,
      detail: {
        type: "sub_agent",
        subAgentType: "Sub-agent",
        description: "Fix the regression test-first.",
      },
    });
  });

  test("does not synthesize a parent sub-agent failure from child error state alone", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "collabAgentToolCall",
        id: "call-sub-agent-transient-child-error",
        tool: "spawnAgent",
        status: "completed",
        prompt: "Validate the child agent result.",
        receiverThreadIds: ["child-thread-1"],
        agentsStates: {
          "child-thread-1": { status: "error", message: "Sub-agent failed" },
        },
      },
    });

    expect(events.at(-1)?.item).toMatchObject({
      type: "tool_call",
      callId: "call-sub-agent-transient-child-error",
      name: "Sub-agent",
      status: "running",
      error: null,
      detail: {
        type: "sub_agent",
        subAgentType: "Sub-agent",
        description: "Validate the child agent result.",
      },
    });
  });

  test("loads Codex persisted history from the app-server thread", async () => {
    const session = createSession();
    const requests: Array<{ method: string; params: unknown }> = [];
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method !== "thread/read") {
          return {};
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                items: [
                  {
                    type: "agentMessage",
                    id: "message-history",
                    text: "History loaded.",
                    timestamp: "2026-05-01T10:00:00.000Z",
                  },
                  {
                    type: "contextCompaction",
                    id: "compact-history",
                    createdAt: "2026-05-01T10:00:01.000Z",
                  },
                ],
              },
            ],
          },
        };
      }),
    };

    await asInternals(session).loadPersistedHistory();

    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }

    expect(requests.map((request) => [request.method, request.params])).toEqual([
      ["thread/read", { threadId: "test-thread", includeTurns: false }],
      ["thread/read", { threadId: "test-thread", includeTurns: true }],
    ]);
    expect(history).toEqual([
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-05-01T10:00:00.000Z",
        item: {
          type: "assistant_message",
          text: "History loaded.",
          messageId: "message-history",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-05-01T10:00:01.000Z",
        item: {
          type: "compaction",
          compactionId: "compact-history",
          status: "completed",
        },
      },
    ]);
  });

  test("restores new-turn and in-turn steer roles from native Codex history", async () => {
    const session = createSession();
    session.client = {
      request: vi.fn(async (method: string) => {
        if (method !== "thread/read") {
          return {};
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                items: [
                  { type: "userMessage", id: "first", content: [{ type: "text", text: "first" }] },
                  { type: "userMessage", id: "steer", content: [{ type: "text", text: "steer" }] },
                ],
              },
              {
                items: [
                  {
                    type: "userMessage",
                    id: "second",
                    content: [{ type: "text", text: "second" }],
                  },
                  {
                    type: "agentMessage",
                    id: "capacity",
                    text: CODEX_MODEL_CAPACITY_MESSAGE,
                  },
                ],
              },
              {
                items: [
                  {
                    type: "userMessage",
                    id: "capacity-continue",
                    content: [{ type: "text", text: "继续" }],
                  },
                ],
              },
            ],
          },
        };
      }),
    };

    await asInternals(session).loadPersistedHistory();

    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }
    expect(
      history.flatMap((event) =>
        event.type === "timeline" && event.item.type === "user_message"
          ? [{ text: event.item.text, turnRole: event.item.turnRole }]
          : [],
      ),
    ).toEqual([
      { text: "first", turnRole: "start" },
      { text: "steer", turnRole: "steer" },
      { text: "second", turnRole: "start" },
      { text: "继续", turnRole: "steer" },
    ]);
  });

  test("loads mixed legacy and MultiAgentV2 sub-agent history", async () => {
    const session = createSession();
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        if (method !== "thread/read") {
          return {};
        }
        const threadId = (params as { threadId?: string }).threadId;
        if (threadId !== "test-thread") {
          return {
            thread: {
              historyMode: "legacy",
              turns: [
                {
                  items: [
                    {
                      type: "agentMessage",
                      id: `message-${threadId}`,
                      text: `History from ${threadId}`,
                    },
                  ],
                },
              ],
            },
          };
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                items: [
                  {
                    type: "collabAgentToolCall",
                    id: "legacy-spawn-history",
                    tool: "spawnAgent",
                    status: "completed",
                    prompt: "Legacy child",
                    receiverThreadIds: ["legacy-child-thread"],
                    agentsStates: { "legacy-child-thread": { status: "completed" } },
                  },
                  {
                    type: "subAgentActivity",
                    id: "legacy-native-name-history",
                    kind: "started",
                    agentThreadId: "legacy-child-thread",
                    agentPath: "/root/sentinel_child",
                  },
                  {
                    type: "subAgentActivity",
                    id: "v2-spawn-history",
                    kind: "started",
                    agentThreadId: "v2-child-thread",
                    agentPath: "/root/v2-child",
                  },
                ],
              },
            ],
          },
        };
      }),
    };

    await asInternals(session).loadPersistedHistory();

    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }
    expect(
      history.flatMap((event) =>
        event.type === "provider_subagent" && event.event.type === "upsert" ? [event.event] : [],
      ),
    ).toMatchObject([
      {
        type: "upsert",
        id: "legacy-child-thread",
        status: "completed",
        title: "Sentinel child",
      },
      { type: "upsert", id: "v2-child-thread", status: "completed" },
    ]);
    expect(
      history.flatMap((event) =>
        event.type === "provider_subagent" && event.event.type === "timeline" ? [event.event] : [],
      ),
    ).toEqual([
      {
        type: "timeline",
        id: "legacy-child-thread",
        item: {
          type: "assistant_message",
          messageId: "message-legacy-child-thread",
          text: "History from legacy-child-thread",
        },
      },
      {
        type: "timeline",
        id: "v2-child-thread",
        item: {
          type: "assistant_message",
          messageId: "message-v2-child-thread",
          text: "History from v2-child-thread",
        },
      },
    ]);
    expect(
      history
        .filter((event) => event.type === "timeline" && event.item.type === "tool_call")
        .map((event) => event.item),
    ).toMatchObject([
      {
        callId: "legacy-spawn-history",
        status: "completed",
        detail: {
          type: "sub_agent",
          description: "Legacy child",
          subAgentType: "Sentinel child",
        },
      },
      {
        callId: "v2-spawn-history",
        status: "completed",
        detail: { type: "sub_agent", description: "v2-child" },
      },
    ]);

    const liveEvents: AgentStreamEvent[] = [];
    session.subscribe((event) => liveEvents.push(event));
    asInternals(session).handleNotification("turn/started", {
      threadId: "v2-child-thread",
      turn: { id: "v2-child-turn-after-resume" },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "subAgentActivity",
        id: "v2-interaction-after-resume",
        kind: "interacted",
        agentThreadId: "v2-child-thread",
        agentPath: "/root/v2-child",
      },
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      threadId: "v2-child-thread",
      itemId: "v2-child-message-after-resume",
      delta: "More findings after resume.",
    });

    const liveToolCalls = liveEvents.flatMap((event) =>
      event.type === "timeline" && event.item.type === "tool_call" ? [event.item] : [],
    );
    expect(liveToolCalls).toEqual([]);
    expect(liveEvents).toContainEqual(
      expect.objectContaining({
        type: "provider_subagent",
        event: expect.objectContaining({
          type: "timeline",
          id: "v2-child-thread",
          item: expect.objectContaining({ text: "More findings after resume." }),
        }),
      }),
    );

    liveEvents.length = 0;
    asInternals(session).handleNotification("turn/started", {
      threadId: "legacy-child-thread",
      turn: { id: "legacy-child-turn-after-resume" },
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      threadId: "legacy-child-thread",
      itemId: "legacy-child-message-after-resume",
      delta: "Legacy findings after resume.",
    });
    expect(liveEvents.filter((event) => event.type === "timeline")).toEqual([]);
    expect(liveEvents).toContainEqual(
      expect.objectContaining({
        type: "provider_subagent",
        event: expect.objectContaining({
          type: "timeline",
          id: "legacy-child-thread",
          item: expect.objectContaining({ text: "Legacy findings after resume." }),
        }),
      }),
    );
  });

  test("coalesces persisted MultiAgentV2 activity for one child into one terminal card", async () => {
    const session = createSession();
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        if (method !== "thread/read") {
          return {};
        }
        if ((params as { threadId?: string }).threadId !== "test-thread") {
          return { thread: { historyMode: "legacy", turns: [] } };
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                items: [
                  {
                    type: "subAgentActivity",
                    id: "child-started-history",
                    kind: "started",
                    agentThreadId: "history-child-thread",
                    agentPath: "/root/history-child",
                    timestamp: "2026-07-09T10:00:00.000Z",
                  },
                  {
                    type: "subAgentActivity",
                    id: "child-interacted-history",
                    kind: "interacted",
                    agentThreadId: "history-child-thread",
                    agentPath: "/root/history-child",
                    timestamp: "2026-07-09T10:01:00.000Z",
                  },
                  {
                    type: "subAgentActivity",
                    id: "child-interrupted-history",
                    kind: "interrupted",
                    agentThreadId: "history-child-thread",
                    agentPath: "/root/history-child",
                    timestamp: "2026-07-09T10:02:00.000Z",
                  },
                ],
              },
            ],
          },
        };
      }),
    };

    await asInternals(session).loadPersistedHistory();

    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }
    expect(history).toEqual([
      {
        type: "provider_subagent",
        provider: "codex",
        event: expect.objectContaining({
          type: "upsert",
          id: "history-child-thread",
          status: "canceled",
        }),
      },
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-07-09T10:00:00.000Z",
        item: expect.objectContaining({
          type: "tool_call",
          callId: "child-started-history",
          status: "canceled",
          detail: expect.objectContaining({
            type: "sub_agent",
            description: "history-child",
          }),
        }),
      },
    ]);
  });

  test("冷恢复按子任务自己的终态同时修正父工具卡片和子任务描述", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": (params) => {
        const { threadId } = z.object({ threadId: z.string() }).parse(params);
        return {
          thread: {
            id: threadId,
            historyMode: "legacy",
            turns: [
              {
                id: `${threadId}-turn`,
                status: "completed",
                items:
                  threadId === "parent"
                    ? [
                        {
                          type: "subAgentActivity",
                          id: "spawn",
                          kind: "started",
                          agentThreadId: "child",
                          agentPath: "/root/review",
                        },
                      ]
                    : [
                        {
                          type: "agentMessage",
                          id: "final",
                          text: "完整结果",
                          phase: "final_answer",
                        },
                      ],
              },
            ],
          },
        };
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace" }),
      { sessionId: "parent" },
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    try {
      await session.connect();
      const history: AgentStreamEvent[] = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(
        history.findLast(
          (event) => event.type === "provider_subagent" && event.event.type === "upsert",
        ),
      ).toMatchObject({ event: { id: "child", status: "completed", runId: "child-turn" } });
      expect(
        history.find((event) => event.type === "timeline" && event.item.type === "tool_call"),
      ).toMatchObject({ item: { callId: "spawn", status: "completed" } });
      expect(
        history.find(
          (event) => event.type === "provider_subagent" && event.event.type === "timeline",
        ),
      ).toMatchObject({ event: { item: { type: "assistant_message", text: "完整结果" } } });
    } finally {
      await session.close();
      appServer.assertNoErrors();
    }
  });

  test("does not import a parent interaction from child history as another sub-agent", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": (params) => {
        const threadId = (params as { threadId?: string }).threadId;
        if (threadId === "test-thread") {
          return {
            thread: {
              historyMode: "legacy",
              turns: [
                {
                  items: [
                    {
                      type: "subAgentActivity",
                      id: "child-started",
                      kind: "started",
                      agentThreadId: "child-thread",
                      agentPath: "/root/child",
                    },
                  ],
                },
              ],
            },
          };
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                items: [
                  {
                    type: "subAgentActivity",
                    id: "parent-interacted",
                    kind: "interacted",
                    agentThreadId: "test-thread",
                    agentPath: "/root",
                  },
                ],
              },
            ],
          },
        };
      },
    });
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      { sessionId: "test-thread" },
      createTestLogger(),
      () => appServer.spawnChild(),
    );

    try {
      await session.connect();

      const providerSubagentIds = new Set<string>();
      for await (const event of session.streamHistory()) {
        if (event.type === "provider_subagent" && event.event.type === "upsert") {
          providerSubagentIds.add(event.event.id);
        }
      }

      expect(providerSubagentIds).toEqual(new Set(["child-thread"]));
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("does not register a parent interaction on a child thread as another sub-agent", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    const providerSubagentIds = new Set<string>();
    session.subscribe((event) => {
      if (event.type === "provider_subagent" && event.event.type === "upsert") {
        providerSubagentIds.add(event.event.id);
      }
    });

    try {
      const resultPromise = session.run("Delegate the investigation.");
      await appServer.waitForTurnStart();

      const child = waitForProviderSubagent(session, "child-thread");
      appServer.startsSubAgent({
        callId: "child-started",
        threadId: "child-thread",
        agentPath: "/root/child",
      });
      await child;
      appServer.beginsSubAgentActivity({
        callId: "parent-interacted",
        threadId: "thread-1",
        parentThreadId: "child-thread",
        kind: "interacted",
        agentPath: "/root",
      });
      appServer.completeTurn();
      await resultPromise;

      expect(providerSubagentIds).toEqual(new Set(["child-thread"]));
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("restores Codex user images without exposing image wrapper paths as message text", () => {
    const timelineItem = threadItemToTimeline({
      type: "userMessage",
      id: "user-with-image",
      content: [
        { type: "text", text: "Check this screenshot." },
        {
          type: "text",
          text: '<image name=[Image #1] path="C:\\Temp\\missing-paseo-image.png">',
        },
        { type: "image", imageUrl: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}` },
        { type: "text", text: "</image>" },
      ],
    });

    expect(timelineItem).toMatchObject({
      type: "user_message",
      text: "Check this screenshot.",
      messageId: "user-with-image",
    });
    if (timelineItem?.type !== "user_message") {
      throw new Error("预期得到已恢复的 Codex 用户消息");
    }
    expect(timelineItem.images).toHaveLength(1);
    expect(timelineItem.images?.[0]?.mimeType).toBe("image/png");
    expect(existsSync(timelineItem.images?.[0]?.path ?? "")).toBe(true);
  });

  test("uses Codex turn timestamps for timestamp-less persisted history items", async () => {
    const session = createSession();
    session.client = {
      request: vi.fn(async (method: string) => {
        if (method !== "thread/read") {
          return {};
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                startedAt: 1_778_832_941,
                completedAt: 1_778_833_094,
                items: [
                  {
                    type: "userMessage",
                    id: "user-history",
                    content: [{ type: "text", text: "Check OpenCode timestamps." }],
                  },
                  {
                    type: "agentMessage",
                    id: "message-history",
                    text: "History loaded.",
                  },
                ],
              },
            ],
          },
        };
      }),
    };

    await asInternals(session).loadPersistedHistory();

    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }

    expect(history).toEqual([
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-05-15T08:15:41.000Z",
        item: {
          type: "user_message",
          text: "Check OpenCode timestamps.",
          messageId: "user-history",
          turnRole: "start",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-05-15T08:18:14.000Z",
        item: {
          type: "assistant_message",
          text: "History loaded.",
          messageId: "message-history",
        },
      },
    ]);
  });

  test("preserves Codex app-server assistant item ids in persisted history", async () => {
    const session = createSession();
    session.client = {
      request: vi.fn(async (method: string) => {
        if (method !== "thread/read") {
          return {};
        }
        return {
          thread: {
            historyMode: "legacy",
            turns: [
              {
                items: [
                  {
                    type: "agentMessage",
                    id: "before-tool-message",
                    text: "I checked the workspace.",
                  },
                  {
                    type: "agentMessage",
                    id: "after-tool-message",
                    text: "The tests are green.",
                  },
                ],
              },
            ],
          },
        };
      }),
    };

    await asInternals(session).loadPersistedHistory();

    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      history.push(event);
    }

    expect(history).toEqual([
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "assistant_message",
          text: "I checked the workspace.",
          messageId: "before-tool-message",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "assistant_message",
          text: "The tests are green.",
          messageId: "after-tool-message",
        },
      },
    ]);
  });

  test("captures live Codex user message ids from item events", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const userMessageItem = {
      type: "userMessage",
      id: "codex-user-live-1",
      content: [{ type: "text", text: "Use the native Codex id." }],
    };

    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: userMessageItem,
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: userMessageItem,
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "user_message",
          text: "Use the native Codex id.",
          messageId: "codex-user-live-1",
        },
      },
    ]);
  });

  test("Codex compaction 标识在当前通知和历史转换中保持一致", () => {
    expect(threadItemToTimeline({ type: "contextCompaction", id: "compact-identity" })).toEqual({
      type: "compaction",
      status: "completed",
      compactionId: "compact-identity",
    });
  });

  test("emits Codex context compaction markers from live thread items", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: {
        type: "contextCompaction",
        id: "compact-live",
      },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "contextCompaction",
        id: "compact-live",
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "compaction",
          status: "loading",
          compactionId: "compact-live",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "compaction",
          status: "completed",
          compactionId: "compact-live",
        },
      },
    ]);
  });

  test("completes a pending Codex compaction when its turn ends", async () => {
    const { appServer, session, events, terminalEvent } = await startCompactionTurnTest();

    try {
      appServer.startsCompaction({
        threadId: "thread-1",
        itemId: "compact-without-completion",
      });
      appServer.completeTurn();
      await terminalEvent;

      expect(
        events.map((event) =>
          event.type === "timeline" ? `${event.item.type}:${event.item.status}` : event.type,
        ),
      ).toEqual(["compaction:loading", "compaction:completed", "turn_completed"]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("does not complete a Codex compaction twice when its item finishes before the turn", async () => {
    const { appServer, session, events, terminalEvent } = await startCompactionTurnTest();

    try {
      appServer.startsCompaction({
        threadId: "thread-1",
        itemId: "compact-completed-normally",
      });
      appServer.completesCompaction({
        threadId: "thread-1",
        itemId: "compact-completed-normally",
      });
      appServer.completeTurn();
      await terminalEvent;

      expect(
        events.map((event) =>
          event.type === "timeline" ? `${event.item.type}:${event.item.status}` : event.type,
        ),
      ).toEqual(["compaction:loading", "compaction:completed", "turn_completed"]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("does not let a late compaction completion consume the current pending item", async () => {
    const { appServer, session, events, terminalEvent } = await startCompactionTurnTest();

    try {
      appServer.startsCompaction({ threadId: "thread-1", itemId: "current-compaction" });
      appServer.completesCompaction({ threadId: "thread-1", itemId: "older-compaction" });
      appServer.completeTurn();
      await terminalEvent;

      expect(
        events.map((event) =>
          event.type === "timeline" ? `${event.item.type}:${event.item.status}` : event.type,
        ),
      ).toEqual(["compaction:loading", "compaction:completed", "turn_completed"]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test.each([
    { status: "failed", terminalType: "turn_failed" },
    { status: "interrupted", terminalType: "turn_canceled" },
  ])("completes a pending compaction before a $status turn", async ({ status, terminalType }) => {
    const { appServer, session, events, terminalEvent } = await startCompactionTurnTest();

    try {
      appServer.startsCompaction({ threadId: "thread-1", itemId: `compact-${status}` });
      appServer.completeTurn({
        status,
        error: status === "failed" ? { message: "Compaction failed" } : null,
      });
      await terminalEvent;

      expect(
        events.map((event) =>
          event.type === "timeline" ? `${event.item.type}:${event.item.status}` : event.type,
        ),
      ).toEqual(["compaction:loading", "compaction:completed", terminalType]);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("compaction 双通道先收到线程完成时，开始与完成保留相同的逻辑回合和原生标识", async () => {
    const { appServer, session, events, terminalEvent } = await startCompactionTurnTest();
    try {
      appServer.startsCompaction({ threadId: "thread-1", itemId: "dual-channel-compact" });
      appServer.child.stdout.write(
        `${JSON.stringify({
          method: "thread/compacted",
          params: { threadId: "thread-1", turnId: "codex-turn-1" },
        })}\n`,
      );
      appServer.completesCompaction({ threadId: "thread-1", itemId: "dual-channel-compact" });
      appServer.completeTurn();
      await terminalEvent;
      const markers = events.filter((event) => event.type === "timeline");
      expect(markers).toHaveLength(2);
      expect(markers.map((event) => event.item)).toEqual([
        { type: "compaction", compactionId: "dual-channel-compact", status: "loading" },
        { type: "compaction", compactionId: "dual-channel-compact", status: "completed" },
      ]);
      expect(markers[0].turnId).toBe(markers[1].turnId);
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("compaction 的旧回合迟到通知不认领当前回合的压缩", async () => {
    const { appServer, session, events, terminalEvent } = await startCompactionTurnTest();
    try {
      appServer.startsCompaction({ threadId: "thread-1", itemId: "current-compact" });
      appServer.child.stdout.write(
        `${JSON.stringify({
          method: "thread/compacted",
          params: { threadId: "thread-1", turnId: "older-native-turn" },
        })}\n`,
      );
      appServer.completesCompaction({ threadId: "thread-1", itemId: "current-compact" });
      appServer.completeTurn();
      await terminalEvent;
      const markers = events.filter((event) => event.type === "timeline");
      expect(markers.map((event) => event.item)).toEqual([
        { type: "compaction", compactionId: "current-compact", status: "loading" },
        { type: "compaction", status: "completed" },
        { type: "compaction", compactionId: "current-compact", status: "completed" },
      ]);
      expect(markers[0].turnId).toBe(markers[2].turnId);
      expect(markers[1].turnId).toBe("older-native-turn");
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("emits and dedupes Codex thread/compacted notifications", () => {
    const session = createSession();
    session.activeForegroundTurnId = null;
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("thread/compacted", {
      threadId: "test-thread",
      turnId: "legacy-compact-turn",
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "contextCompaction",
        id: "legacy-compact-item",
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "legacy-compact-turn",
        item: {
          type: "compaction",
          status: "completed",
        },
      },
    ]);
  });

  test("emits consecutive Codex thread/compacted notifications", () => {
    const session = createSession();
    session.activeForegroundTurnId = null;
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("thread/compacted", {
      threadId: "test-thread",
      turnId: "legacy-compact-turn-1",
    });
    asInternals(session).handleNotification("thread/compacted", {
      threadId: "test-thread",
      turnId: "legacy-compact-turn-2",
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "legacy-compact-turn-1",
        item: {
          type: "compaction",
          status: "completed",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "legacy-compact-turn-2",
        item: {
          type: "compaction",
          status: "completed",
        },
      },
    ]);
  });

  test("旧的未配对通知不会吞掉后续压缩完成事件", () => {
    const session = createSession();
    session.activeForegroundTurnId = null;
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("thread/compacted", {
      threadId: "test-thread",
      turnId: "old-compact-turn",
    });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: { type: "contextCompaction", id: "new-compact-item" },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: { type: "contextCompaction", id: "new-compact-item" },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "old-compact-turn",
        item: { type: "compaction", status: "completed" },
      },
      {
        type: "timeline",
        provider: "codex",
        item: { type: "compaction", status: "loading", compactionId: "new-compact-item" },
      },
      {
        type: "timeline",
        provider: "codex",
        item: { type: "compaction", status: "completed", compactionId: "new-compact-item" },
      },
    ]);
  });

  test("does not replace a persisted Codex thread when app-server resume fails", async () => {
    const session = createSession({ thinkingOptionId: "medium" });
    session.currentThreadId = "archived-thread-id";
    const requests: Array<{ method: string; params: unknown }> = [];
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method === "thread/loaded/list") {
          return { data: [] };
        }
        if (method === "thread/resume") {
          throw new Error("no tool-call found for thread id archived-thread-id");
        }
        if (method === "thread/start") {
          return { thread: { id: "replacement-empty-thread-id" } };
        }
        return {};
      }),
    };

    await expect(asInternals(session).ensureThreadLoaded()).rejects.toThrow(
      "no tool-call found for thread id archived-thread-id",
    );

    expect(session.currentThreadId).toBe("archived-thread-id");
    expect(requests).toEqual([
      { method: "thread/loaded/list", params: {} },
      {
        method: "thread/resume",
        params: { threadId: "archived-thread-id", excludeTurns: true, model: "gpt-5.4" },
      },
    ]);
  });

  test("appends blank-line spacing to /goal status messages", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const session = createSession({}, { goalsEnabled: true });
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method === "thread/loaded/list") {
          return { data: ["test-thread"] };
        }
        return {};
      }),
    };

    const handler = session.tryHandleOutOfBand?.("/goal ship feature");
    expect(handler).not.toBeNull();

    const events: AgentStreamEvent[] = [];
    await handler?.run({ emit: (event) => events.push(event) });

    expect(requests).toContainEqual({
      method: "thread/goal/set",
      params: {
        threadId: "test-thread",
        objective: "ship feature",
        status: "active",
      },
    });
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "assistant_message",
          text: "Goal set: ship feature\n\n",
        },
      },
    ]);
  });

  test("lists /compact and sends Codex compaction out of band", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const session = createSession();
    session.client = {
      request: vi.fn(async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method === "thread/loaded/list") {
          return { data: ["test-thread"] };
        }
        if (method === "plugin/installed") return { marketplaces: [] };
        if (method === "skills/list") {
          return { data: [] };
        }
        return {};
      }),
    };

    await expect(session.listCommands?.()).resolves.toContainEqual({
      name: "compact",
      description: "Summarize conversation to prevent hitting the context limit",
      argumentHint: "",
      kind: "command",
    });

    const handler = session.tryHandleOutOfBand?.("/compact");
    expect(handler).not.toBeNull();

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await handler?.run({ emit: (event) => events.push(event) });
    asInternals(session).handleNotification("item/started", {
      threadId: "test-thread",
      item: {
        type: "contextCompaction",
        id: "manual-compact",
      },
    });
    asInternals(session).handleNotification("item/completed", {
      threadId: "test-thread",
      item: {
        type: "contextCompaction",
        id: "manual-compact",
      },
    });

    expect(requests).toContainEqual({
      method: "thread/compact/start",
      params: { threadId: "test-thread" },
    });
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "compaction",
          status: "loading",
          trigger: "manual",
          compactionId: "manual-compact",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "compaction",
          status: "completed",
          trigger: "manual",
          compactionId: "manual-compact",
        },
      },
    ]);
  });

  test("maps question responses from headers back to question ids and completes the tool call", async () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const pendingResponse = asInternals(session).handleToolApprovalRequest({
      itemId: "call-question-2",
      threadId: "thread-1",
      turnId: "turn-1",
      questions: [
        {
          id: "favorite_drink",
          header: "Drink",
          question: "Which drink do you want?",
          options: [{ label: "Coffee" }, { label: "Tea" }],
        },
      ],
    });

    await session.respondToPermission("permission-call-question-2", {
      behavior: "allow",
      updatedInput: {
        answers: {
          Drink: "Tea",
        },
      },
    });

    await expect(pendingResponse).resolves.toEqual({
      answers: {
        favorite_drink: { answers: ["Tea"] },
      },
    });
    expect(events.at(-2)).toEqual({
      type: "permission_resolved",
      provider: "codex",
      turnId: "test-turn",
      requestId: "permission-call-question-2",
      resolution: {
        behavior: "allow",
        updatedInput: {
          answers: {
            Drink: "Tea",
          },
        },
      },
    });
    expect(events.at(-1)).toEqual({
      type: "timeline",
      provider: "codex",
      turnId: "test-turn",
      item: {
        type: "tool_call",
        callId: "call-question-2",
        name: "request_user_input",
        status: "completed",
        error: null,
        detail: {
          type: "plain_text",
          text: "Drink: Which drink do you want?\nOptions: Coffee, Tea\n\nAnswers:\n\nfavorite_drink: Tea",
          icon: "brain",
        },
        metadata: {
          questions: [
            {
              id: "favorite_drink",
              header: "Drink",
              question: "Which drink do you want?",
              options: [{ label: "Coffee" }, { label: "Tea" }],
            },
          ],
          answers: {
            favorite_drink: ["Tea"],
          },
        },
      },
    });
  });

  test("emits a synthetic plan approval permission after a successful Codex plan turn", () => {
    const session = createSession({
      featureValues: { plan_mode: true, fast_mode: true },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-1" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [
        { step: "Inspect the existing auth flow", status: "completed" },
        { step: "Implement the button behavior", status: "pending" },
      ],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    expect(
      events.some(
        (event) =>
          event.type === "timeline" &&
          event.item.type === "tool_call" &&
          event.item.detail.type === "plan",
      ),
    ).toBe(false);
    expect(events.at(-2)).toEqual({
      type: "permission_requested",
      provider: "codex",
      turnId: "test-turn",
      request: expect.objectContaining({
        provider: "codex",
        name: "CodexPlanApproval",
        kind: "plan",
        title: "Plan",
        input: {
          plan: "- Inspect the existing auth flow\n- Implement the button behavior",
        },
        actions: [
          expect.objectContaining({
            id: "dismiss",
            label: "Dismiss",
            behavior: "deny",
          }),
          expect.objectContaining({
            id: "implement",
            label: "Implement",
            behavior: "allow",
          }),
        ],
      }),
    });
    expect(events.at(-1)).toEqual({
      type: "turn_completed",
      provider: "codex",
      turnId: "test-turn",
      usage: undefined,
    });
  });

  test("does not emit Codex plan thread items as timeline cards while plan approval is pending", () => {
    const session = createSession({
      featureValues: { plan_mode: true, fast_mode: true },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-thread-item" },
    });
    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "plan-item-1",
        type: "plan",
        text: "- Inspect README\n- Add a short note",
      },
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "timeline",
        item: expect.objectContaining({
          type: "tool_call",
          detail: expect.objectContaining({ type: "plan" }),
        }),
      }),
    );
    expect(events.at(-2)).toEqual({
      type: "permission_requested",
      provider: "codex",
      turnId: "test-turn",
      request: expect.objectContaining({
        provider: "codex",
        name: "CodexPlanApproval",
        kind: "plan",
        input: {
          plan: "- Inspect README\n- Add a short note",
        },
      }),
    });
  });

  test("replaces a pending synthetic plan approval when a later plan completes", () => {
    const session = createSession({
      featureValues: { plan_mode: true },
    });

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-first" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the first plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-second" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the revised plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    expect(session.getPendingPermissions()).toEqual([
      expect.objectContaining({
        kind: "plan",
        input: { plan: "- Implement the revised plan" },
      }),
    ]);
  });

  test("dismisses a pending synthetic plan approval after a new prompt is accepted", async () => {
    const session = createSession({
      featureValues: { plan_mode: true },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-pending" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the original plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });
    const pendingPlan = session.getPendingPermissions()[0];
    expect(pendingPlan).toBeDefined();

    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({
      request: async (method) => {
        if (method === "thread/loaded/list") return { data: ["test-thread"] };
        if (method === "turn/start") return {};
        throw new Error(`Unexpected request: ${method}`);
      },
    });

    await session.startTurn("Revise the plan to include tests");

    expect(session.getPendingPermissions()).toEqual([]);
    expect(events).toContainEqual({
      type: "permission_resolved",
      provider: "codex",
      requestId: pendingPlan!.id,
      resolution: {
        behavior: "deny",
        message: "新消息已取代待处理的计划批准",
      },
    });
  });

  test("makes the old plan non-actionable while a new prompt is being prepared", async () => {
    const session = createSession({
      featureValues: { plan_mode: true },
    });

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-pending" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the original plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });
    const pendingPlan = session.getPendingPermissions()[0];
    expect(pendingPlan).toBeDefined();

    let continuePromptSetup: (() => void) | undefined;
    let markPromptSetupStarted: (() => void) | undefined;
    const promptSetupStarted = new Promise<void>((resolve) => {
      markPromptSetupStarted = resolve;
    });
    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({
      request: async (method) => {
        if (method === "thread/loaded/list") {
          markPromptSetupStarted?.();
          await new Promise<void>((resolve) => {
            continuePromptSetup = resolve;
          });
          return { data: ["test-thread"] };
        }
        if (method === "turn/start") return {};
        throw new Error(`Unexpected request: ${method}`);
      },
    });

    const startTurn = session.startTurn("Revise the plan");
    await promptSetupStarted;

    expect(session.getPendingPermissions()).toEqual([]);
    await expect(
      session.respondToPermission(pendingPlan!.id, {
        behavior: "allow",
        selectedActionId: "implement",
      }),
    ).rejects.toThrow(
      `No pending Codex app-server permission request with id '${pendingPlan!.id}'`,
    );

    continuePromptSetup?.();
    await startTurn;
  });

  test("does not dismiss a new plan approval emitted while a prompt is being accepted", async () => {
    const session = createSession({
      featureValues: { plan_mode: true },
    });

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-pending" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the original plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    let acceptPrompt: (() => void) | undefined;
    let markPromptRequested: (() => void) | undefined;
    const promptRequested = new Promise<void>((resolve) => {
      markPromptRequested = resolve;
    });
    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({
      request: async (method) => {
        if (method === "thread/loaded/list") return { data: ["test-thread"] };
        if (method === "turn/start") {
          markPromptRequested?.();
          return await new Promise<void>((resolve) => {
            acceptPrompt = resolve;
          });
        }
        throw new Error(`Unexpected request: ${method}`);
      },
    });

    const startTurn = session.startTurn("Revise the plan");
    await promptRequested;
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the newer plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });
    acceptPrompt?.();
    await startTurn;

    expect(session.getPendingPermissions()).toEqual([
      expect.objectContaining({ input: { plan: "- Implement the newer plan" } }),
    ]);
  });

  test("keeps a synthetic plan dismissed when a new prompt is rejected", async () => {
    const session = createSession({
      featureValues: { plan_mode: true },
    });

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-pending" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the original plan", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });
    const pendingPlan = session.getPendingPermissions()[0];
    expect(pendingPlan).toBeDefined();

    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({
      request: async (method) => {
        if (method === "thread/loaded/list") return { data: ["test-thread"] };
        if (method === "turn/start") throw new Error("Prompt rejected");
        throw new Error(`Unexpected request: ${method}`);
      },
    });

    await expect(session.startTurn("Revise the plan")).rejects.toThrow("Prompt rejected");

    expect(session.getPendingPermissions()).toEqual([]);
  });

  test("emits imageView paths with spaces as valid assistant markdown images", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "image-view-1",
        type: "imageView",
        path: "/tmp/paseo image.png",
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          text: "![Image](file:///tmp/paseo%20image.png)",
        },
      },
    ]);
  });

  test.each([
    ["savedPath", { savedPath: "/tmp/generated-camel.png" }, "file:///tmp/generated-camel.png"],
    ["saved_path", { saved_path: "/tmp/generated-snake.png" }, "file:///tmp/generated-snake.png"],
  ])(
    "emits imageGeneration thread items with %s as assistant markdown images",
    (_fieldName, imageFields, expectedPath) => {
      const session = createSession();
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));

      asInternals(session).handleNotification("item/completed", {
        item: {
          id: `image-generation-${_fieldName}`,
          type: "imageGeneration",
          status: "completed",
          ...imageFields,
        },
      });

      expect(events).toEqual([
        {
          type: "timeline",
          provider: "codex",
          turnId: "test-turn",
          item: {
            type: "assistant_message",
            text: `![Image](${expectedPath})`,
          },
        },
      ]);
    },
  );

  test("materializes imageGeneration base64 results before rendering markdown", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "image-generation-base64",
        type: "imageGeneration",
        status: "completed",
        result: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`,
      },
    });

    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toMatchObject({
      type: "timeline",
      provider: "codex",
      turnId: "test-turn",
      item: { type: "assistant_message" },
    });
    if (event?.type !== "timeline" || event.item.type !== "assistant_message") {
      throw new Error("Expected assistant timeline event");
    }
    expect(event.item.text).not.toContain("data:image");
    expect(event.item.text).not.toContain(ONE_BY_ONE_PNG_BASE64);
    const source = markdownImageSource(event.item.text);
    expect(source).toMatch(/paseo-attachments(?:-[^\\/]+)?[\\/].+\.png$/);
    expect(existsSync(source)).toBe(true);
    rmSync(source, { force: true });
  });

  test("mcpToolCall image content emits a completed tool call plus assistant markdown image", async () => {
    const appServer = createFakeCodexAppServer();
    const session = new CodexAppServerAgentSession(
      createConfig({ cwd: "/workspace/project" }),
      null,
      createTestLogger(),
      () => appServer.spawnChild(),
    );
    const events: AgentStreamEvent[] = [];
    const timelineEvents: Array<Extract<AgentStreamEvent, { type: "timeline" }>> = [];
    const timelineItemsReceived = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error("Timed out waiting for MCP image timeline events"));
      }, 1000);
      const unsubscribe = session.subscribe((event) => {
        events.push(event);
        if (event.type !== "timeline") {
          return;
        }
        timelineEvents.push(event);
        if (timelineEvents.length === 2) {
          clearTimeout(timeout);
          unsubscribe();
          resolve();
        }
      });
    });

    try {
      const { turnId } = await session.startTurn("capture a browser screenshot");
      appServer.child.stdout.write(
        `${JSON.stringify({
          method: "item/completed",
          params: {
            item: {
              id: "mcp-browser-screenshot",
              type: "mcpToolCall",
              status: "completed",
              server: "paseo",
              tool: "browser_screenshot",
              arguments: { browserId: "11111111-1111-4111-8111-111111111111" },
              result: {
                content: [
                  { type: "text", text: "Captured browser screenshot (1x1)." },
                  { type: "image", data: ONE_BY_ONE_PNG_BASE64, mimeType: "image/png" },
                ],
                structuredContent: {
                  ok: true,
                  result: {
                    command: "screenshot",
                    browserId: "11111111-1111-4111-8111-111111111111",
                    mimeType: "image/png",
                    width: 1,
                    height: 1,
                  },
                },
              },
            },
          },
        })}\n`,
      );

      await timelineItemsReceived;

      expect(timelineEvents).toEqual([
        {
          type: "timeline",
          provider: "codex",
          turnId,
          item: {
            type: "tool_call",
            callId: "mcp-browser-screenshot",
            name: "paseo.browser_screenshot",
            status: "completed",
            error: null,
            detail: {
              type: "unknown",
              input: { browserId: "11111111-1111-4111-8111-111111111111" },
              output: {
                content: [
                  { type: "text", text: "Captured browser screenshot (1x1)." },
                  { type: "text", text: "[image]" },
                ],
                structuredContent: {
                  ok: true,
                  result: {
                    command: "screenshot",
                    browserId: "11111111-1111-4111-8111-111111111111",
                    mimeType: "image/png",
                    width: 1,
                    height: 1,
                  },
                },
              },
            },
          },
        },
        {
          type: "timeline",
          provider: "codex",
          turnId,
          item: expect.objectContaining({ type: "assistant_message" }),
        },
      ]);
      const imageEvent = timelineEvents[1];
      if (imageEvent.item.type !== "assistant_message") {
        throw new Error("Expected assistant image timeline event");
      }
      expect(JSON.stringify(events)).not.toContain(ONE_BY_ONE_PNG_BASE64);
      const source = markdownImageSource(imageEvent.item.text);
      expect(source).toMatch(/paseo-attachments(?:-[^\\/]+)?[\\/].+\.png$/);
      expect(existsSync(source)).toBe(true);
      rmSync(source, { force: true });
      appServer.assertNoErrors();
    } finally {
      await session.close();
    }
  });

  test("ignores incomplete imageGeneration thread items without failing the turn", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    expect(() =>
      asInternals(session).handleNotification("item/completed", {
        item: {
          id: "image-generation-incomplete",
          type: "imageGeneration",
          status: "in_progress",
        },
      }),
    ).not.toThrow();
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    expect(events).toEqual([
      {
        type: "turn_completed",
        provider: "codex",
        turnId: "test-turn",
        usage: undefined,
      },
    ]);
  });

  test("emits usage_updated on token usage updates and keeps usage on turn completion", async () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("thread/tokenUsage/updated", {
      tokenUsage: {
        model_context_window: 200000,
        last: {
          total_tokens: 50000,
          inputTokens: 30000,
          cachedInputTokens: 5000,
          outputTokens: 15000,
        },
      },
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    expect(events).toContainEqual({
      type: "usage_updated",
      provider: "codex",
      turnId: "test-turn",
      usage: {
        inputTokens: 30000,
        cachedInputTokens: 5000,
        outputTokens: 15000,
        contextWindowMaxTokens: 200000,
        contextWindowUsedTokens: 50000,
      },
    });
    expect(events.at(-1)).toEqual({
      type: "turn_completed",
      provider: "codex",
      turnId: "test-turn",
      usage: {
        inputTokens: 30000,
        cachedInputTokens: 5000,
        outputTokens: 15000,
        contextWindowMaxTokens: 200000,
        contextWindowUsedTokens: 50000,
      },
    });
    await expect(session.getUsage()).resolves.toEqual({
      inputTokens: 30000,
      cachedInputTokens: 5000,
      outputTokens: 15000,
      contextWindowMaxTokens: 200000,
      contextWindowUsedTokens: 50000,
    });
  });

  test("streams Codex assistant message deltas and does not replay completed text", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/agentMessage/delta", {
      itemId: "assistant-item-1",
      delta: "Hel",
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      itemId: "assistant-item-1",
      delta: "lo",
    });
    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "assistant-item-1",
        type: "agentMessage",
        text: "Hello",
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "assistant_message", text: "Hel", messageId: "assistant-item-1" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "assistant_message", text: "lo", messageId: "assistant-item-1" },
      },
    ]);
  });

  test("emits only the missing assistant suffix when completed text extends streamed deltas", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/agentMessage/delta", {
      itemId: "assistant-item-2",
      delta: "Hel",
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      itemId: "assistant-item-2",
      delta: "lo",
    });
    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "assistant-item-2",
        type: "agentMessage",
        text: "Hello!",
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "assistant_message", text: "Hel", messageId: "assistant-item-2" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "assistant_message", text: "lo", messageId: "assistant-item-2" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "assistant_message", text: "!", messageId: "assistant-item-2" },
      },
    ]);
  });

  test("emits a markdown divider when a new Codex assistant item starts after the previous one completed", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/agentMessage/delta", {
      itemId: "assistant-item-3",
      delta:
        "I’m in the waiting phase now. The next read is intentionally delayed so we get meaningful CI state instead of churn.",
    });
    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "assistant-item-3",
        type: "agentMessage",
        text: "I’m in the waiting phase now. The next read is intentionally delayed so we get meaningful CI state instead of churn.",
      },
    });
    asInternals(session).handleNotification("item/agentMessage/delta", {
      itemId: "assistant-item-4",
      delta:
        "CI is still cooking. I’m staying on the current run rather than jumping around, because the first red job will tell us exactly whether anything else needs work.",
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          messageId: "assistant-item-3",
          text: "I’m in the waiting phase now. The next read is intentionally delayed so we get meaningful CI state instead of churn.",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          messageId: "assistant-item-4",
          text: "\n\n---\n\nCI is still cooking. I’m staying on the current run rather than jumping around, because the first red job will tell us exactly whether anything else needs work.",
        },
      },
    ]);
  });

  test("流式输出 Codex reasoning 摘要并在完成时去重", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/reasoning/summaryTextDelta", {
      itemId: "reasoning-item-1",
      delta: "Think",
    });
    asInternals(session).handleNotification("item/reasoning/summaryTextDelta", {
      itemId: "reasoning-item-1",
      delta: "ing",
    });
    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "reasoning-item-1",
        type: "reasoning",
        summary: ["Thinking"],
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "reasoning", text: "Think" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "reasoning", text: "ing" },
      },
    ]);
  });

  test("完成事件携带新增结尾时只补发缺失的 Codex reasoning 摘要后缀", () => {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("item/reasoning/summaryTextDelta", {
      itemId: "reasoning-item-2",
      delta: "Think",
    });
    asInternals(session).handleNotification("item/reasoning/summaryTextDelta", {
      itemId: "reasoning-item-2",
      delta: "ing",
    });
    asInternals(session).handleNotification("item/completed", {
      item: {
        id: "reasoning-item-2",
        type: "reasoning",
        summary: ["Thinking!"],
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "reasoning", text: "Think" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "reasoning", text: "ing" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: { type: "reasoning", text: "!" },
      },
    ]);
  });

  test("approving a synthetic Codex plan permission disables plan mode, preserves fast mode, and returns follow-up prompt", async () => {
    const session = createSession({
      featureValues: { plan_mode: true, fast_mode: true },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-2" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the new flow", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    const request = events.find(
      (event): event is Extract<AgentStreamEvent, { type: "permission_requested" }> =>
        event.type === "permission_requested" && event.request.kind === "plan",
    );
    expect(request).toBeDefined();
    if (!request) {
      throw new Error("Expected synthetic plan approval permission");
    }

    const result = await session.respondToPermission(request.request.id, {
      behavior: "allow",
      selectedActionId: "implement",
    });

    expect(asInternals(session).serviceTier).toBe("priority");
    expect(asInternals(session).planModeEnabled).toBe(false);
    expect(asInternals(session).config.featureValues).toEqual({
      plan_mode: false,
      fast_mode: true,
    });
    // The session returns the follow-up prompt instead of calling startTurn directly.
    // The caller (session/agent-manager) is responsible for sending it through streamAgent.
    expect(result).toBeDefined();
    expect(result!.followUpPrompt).toEqual(
      expect.stringContaining("The user approved the plan. Implement it now."),
    );
    expect(events.at(-1)).toEqual({
      type: "permission_resolved",
      provider: "codex",
      requestId: request.request.id,
      resolution: {
        behavior: "allow",
        selectedActionId: "implement",
      },
    });
  });

  test("approving a synthetic Codex plan permission keeps fast mode disabled when it started disabled", async () => {
    const session = createSession({
      featureValues: { plan_mode: true, fast_mode: false },
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-3" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the safe flow", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    const request = events.find(
      (event): event is Extract<AgentStreamEvent, { type: "permission_requested" }> =>
        event.type === "permission_requested" && event.request.kind === "plan",
    );
    expect(request).toBeDefined();
    if (!request) {
      throw new Error("Expected synthetic plan approval permission");
    }

    const result = await session.respondToPermission(request.request.id, {
      behavior: "allow",
      selectedActionId: "implement",
    });

    expect(asInternals(session).serviceTier).toBeNull();
    expect(asInternals(session).planModeEnabled).toBe(false);
    expect(asInternals(session).config.featureValues).toEqual({
      plan_mode: false,
      fast_mode: false,
    });
    expect(result?.followUpPrompt).toEqual(
      expect.stringContaining("The user approved the plan. Implement it now."),
    );
  });

  test("follow-up implementation turn keeps fast service tier and switches back to code collaboration mode", async () => {
    const session = createSession({
      featureValues: { plan_mode: true, fast_mode: true },
    });
    asInternals(session).collaborationModes = [
      {
        name: "Code",
        mode: "code",
        developer_instructions: "Built-in code mode",
      },
      {
        name: "Plan",
        mode: "plan",
        developer_instructions: "Built-in plan mode",
      },
    ];
    asInternals(session).refreshResolvedCollaborationMode();
    const request = vi.fn(async (method: string) => {
      if (method === "thread/loaded/list") {
        return { data: ["test-thread"] };
      }
      if (method === "turn/start") {
        return {};
      }
      throw new Error(`Unexpected request: ${method}`);
    });

    session.activeForegroundTurnId = null;
    session.client = createStub<CodexClientLike>({ request });

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    asInternals(session).handleNotification("turn/started", {
      turn: { id: "turn-plan-4" },
    });
    asInternals(session).handleNotification("turn/plan/updated", {
      plan: [{ step: "Implement the fast flow", status: "pending" }],
    });
    asInternals(session).handleNotification("turn/completed", {
      turn: { status: "completed", error: null },
    });

    const permissionRequest = events.find(
      (event): event is Extract<AgentStreamEvent, { type: "permission_requested" }> =>
        event.type === "permission_requested" && event.request.kind === "plan",
    );
    expect(permissionRequest).toBeDefined();
    if (!permissionRequest) {
      throw new Error("Expected synthetic plan approval permission");
    }

    const result = await session.respondToPermission(permissionRequest.request.id, {
      behavior: "allow",
      selectedActionId: "implement",
    });
    expect(result?.followUpPrompt).toEqual(expect.any(String));

    await session.startTurn(result!.followUpPrompt!);

    const turnStartCall = request.mock.calls.find(([method]) => method === "turn/start");
    expect(turnStartCall?.[1]).toEqual(
      expect.objectContaining({
        serviceTier: "priority",
        collaborationMode: expect.objectContaining({
          mode: "code",
        }),
      }),
    );
  });
});

describe("Codex importable sessions", () => {
  test("listImportableSessions reads authoritative metadata without hydrating thread history", async () => {
    const allThreads = [
      {
        id: "thread-a1",
        cwd: "/workspace/project-a",
        preview: "First A session",
        name: "Named first A session",
        createdAt: 1000,
        updatedAt: 2000,
      },
      {
        id: "thread-a2",
        cwd: "/workspace/project-a",
        preview: "Second A session",
        createdAt: 1500,
        updatedAt: 2500,
      },
      {
        id: "thread-b1",
        cwd: "/workspace/project-b",
        preview: "B session",
        createdAt: 3000,
        updatedAt: 4000,
      },
    ];
    const calls: Array<{ method: string; params?: unknown }> = [];

    const fakeClient = {
      request: async (method: string, params?: unknown) => {
        calls.push({ method, params });
        if (method === "thread/list") {
          const isArchived = typeof params === "object" && params !== null && "archived" in params;
          if (isArchived) {
            return { data: [] };
          }
          const hasCursor = typeof params === "object" && params !== null && "cursor" in params;
          return hasCursor
            ? { data: [allThreads[1]] }
            : { data: [allThreads[0], allThreads[2]], nextCursor: "page-2" };
        }
        return {};
      },
      notify: () => {},
      dispose: async () => {},
    };

    const provider = new CodexAppServerAgentClient(createTestLogger(), undefined, {
      _createCodexClient: () => fakeClient,
    });
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = async () => {
      const child = new EventEmitter() as ChildProcessWithoutNullStreams;
      child.exitCode = 0;
      child.signalCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = vi.fn(() => true) as ChildProcessWithoutNullStreams["kill"];
      return child;
    };

    const sessions = await provider.listImportableSessions({ cwd: "/workspace/project-a" });

    expect(sessions.map((session) => session.providerHandleId).sort()).toEqual([
      "thread-a1",
      "thread-a2",
    ]);
    expect(sessions.every((session) => session.cwd === "/workspace/project-a")).toBe(true);
    expect(sessions[0]).toEqual(
      expect.objectContaining({
        providerHandleId: "thread-a1",
        title: "Named first A session",
        firstPromptPreview: "First A session",
        lastPromptPreview: "First A session",
      }),
    );
    expect(calls).toEqual([
      {
        method: "initialize",
        params: {
          clientInfo: {
            name: "codex_app_server_daemon",
            title: "Codex App Server Daemon",
            version: "0.0.0",
          },
          capabilities: { experimentalApi: true, mcpServerOpenaiFormElicitation: true },
        },
      },
      { method: "thread/list", params: { limit: 100, cwd: "/workspace/project-a" } },
      {
        method: "thread/list",
        params: { limit: 100, cwd: "/workspace/project-a", archived: true },
      },
      { method: "thread/list", params: { limit: 100, useStateDbOnly: true } },
      { method: "thread/list", params: { limit: 100, archived: true, useStateDbOnly: true } },
      {
        method: "thread/list",
        params: { limit: 100, cursor: "page-2", cwd: "/workspace/project-a" },
      },
      { method: "thread/list", params: { limit: 100, cursor: "page-2", useStateDbOnly: true } },
    ]);
  });

  test("listImportableSessions includes archived Codex threads", async () => {
    const calls: Array<{ method: string; params?: unknown }> = [];
    const fakeClient = {
      request: async (method: string, params?: unknown) => {
        calls.push({ method, params });
        if (method === "thread/list") {
          const isArchived = typeof params === "object" && params !== null && "archived" in params;
          return isArchived
            ? {
                data: [
                  {
                    id: "archived-thread",
                    cwd: "/workspace/project-a",
                    preview: "Archived session",
                    updatedAt: 5000,
                  },
                ],
              }
            : { data: [] };
        }
        return {};
      },
      notify: () => {},
      dispose: async () => {},
    };

    const provider = new CodexAppServerAgentClient(createTestLogger(), undefined, {
      _createCodexClient: () => fakeClient,
    });
    castInternals<{ spawnAppServer: () => Promise<ChildProcessWithoutNullStreams> }>(
      provider,
    ).spawnAppServer = async () => {
      const child = new EventEmitter() as ChildProcessWithoutNullStreams;
      child.exitCode = 0;
      child.signalCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = vi.fn(() => true) as ChildProcessWithoutNullStreams["kill"];
      return child;
    };

    await expect(provider.listImportableSessions({ cwd: "/workspace/project-a" })).resolves.toEqual(
      [
        expect.objectContaining({
          providerHandleId: "archived-thread",
          title: "Archived session",
        }),
      ],
    );
    expect(calls).toContainEqual({
      method: "thread/list",
      params: { limit: 100, cwd: "/workspace/project-a", archived: true },
    });
  });
});

describe("Codex denied plan approvals", () => {
  function planApprovalRows(events: AgentStreamEvent[]) {
    return events.filter(
      (event) =>
        event.type === "timeline" &&
        event.item.type === "tool_call" &&
        event.item.name === "plan_approval",
    );
  }

  function createPlanSession(): { session: CodexTestSession; events: AgentStreamEvent[] } {
    const session = createSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    castInternals<{ emitSyntheticPlanApprovalRequest: (planText: string) => void }>(
      session,
    ).emitSyntheticPlanApprovalRequest("Ship the thing");
    return { session, events };
  }

  function pendingPlanRequestId(session: CodexTestSession): string {
    const [request] = session.getPendingPermissions?.() ?? [];
    if (!request) throw new Error("expected a pending plan permission");
    return request.id;
  }

  test("answering the card with a denial records the plan decision", async () => {
    const { session, events } = createPlanSession();
    const requestId = pendingPlanRequestId(session);

    await session.respondToPermission?.(requestId, {
      behavior: "deny",
      message: "The user answered with a message instead of approving.",
    });

    const [row] = planApprovalRows(events);
    expect(row).toBeDefined();
    expect((row as { item: { detail: unknown; metadata?: unknown } }).item).toMatchObject({
      detail: { type: "plan", text: "Ship the thing" },
      metadata: { approved: false },
    });
  });

  test("a plan superseded by a new prompt records the same decision", () => {
    const { session, events } = createPlanSession();

    castInternals<{ dismissPendingPlanApprovals: (message: string) => void }>(
      session,
    ).dismissPendingPlanApprovals("Dismissed by a new prompt");

    // dismissPendingPlanApprovals 会直接进入 resolvePlanPermission；若只在响应处理器中记录，
    // 这条路径就会完全漏掉计划拒绝记录。
    const [row] = planApprovalRows(events);
    expect(row).toBeDefined();
    expect((row as { item: { detail: unknown; metadata?: unknown } }).item).toMatchObject({
      detail: { type: "plan", text: "Ship the thing" },
      metadata: { approved: false },
    });
  });
});
