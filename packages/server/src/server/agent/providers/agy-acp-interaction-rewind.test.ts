import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSideConnection,
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type NewSessionRequest,
  type SessionUpdate,
} from "@agentclientprotocol/sdk";
import { describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type {
  AgentPersistenceHandle,
  AgentStreamEvent,
  AgentTimelineItem,
} from "../agent-sdk-types.js";
import { AgyACPAgentClient, AgyACPAgentSession } from "./agy-acp-agent.js";
import { readAgyPrefix, writeAgyPrefix } from "./agy-rewind-prefix-store.js";

const config = {
  provider: "agy",
  cwd: process.cwd(),
  systemPrompt: "项目提示",
  daemonAppendSystemPrompt: "主机提示",
  modeId: "allow-all",
  model: "custom",
  thinkingOptionId: "high",
  mcpServers: { test: { type: "stdio" as const, command: "test" } },
};
const caps = new AgyACPAgentClient({ logger: createTestLogger() }).capabilities;
function harness(
  handle?: AgentPersistenceHandle,
  replay: SessionUpdate[] = [],
  rejectRebuild = false,
  rewindPrefixDir?: string,
  initialRewindPrefix?: AgentTimelineItem[],
) {
  const c2a = new TransformStream<Uint8Array, Uint8Array>();
  const a2c = new TransformStream<Uint8Array, Uint8Array>();
  const created: NewSessionRequest[] = [];
  const closed: string[] = [];
  let model = "base";
  let thinking = "low";
  function state() {
    return {
      modes: { availableModes: [{ id: "default", name: "Default" }], currentModeId: "default" },
      configOptions: [
        {
          type: "select" as const,
          category: "model",
          id: "model",
          name: "模型",
          currentValue: model,
          options: ["base", "custom"].map((value) => ({ name: value, value })),
        },
        {
          type: "select" as const,
          category: "thought_level",
          id: "thought_level",
          name: "思考",
          currentValue: thinking,
          options: ["low", "high"].map((value) => ({ name: value, value })),
        },
      ],
    };
  }
  const wire = new AgentSideConnection(
    (conn) => ({
      async initialize(params) {
        expect(params.clientCapabilities?.elicitation).toEqual({ form: {} });
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
        };
      },
      async authenticate() {
        return {};
      },
      async newSession(params) {
        if (rejectRebuild && created.length) throw new Error("session/new failed");
        created.push(params);
        model = "base";
        thinking = "low";
        return { sessionId: "native-" + created.length, ...state() };
      },
      async loadSession({ sessionId }) {
        for (const update of replay) await conn.sessionUpdate({ sessionId, update });
        return state();
      },
      async unstable_closeSession({ sessionId }) {
        closed.push(sessionId);
        return {};
      },
      async setSessionMode() {
        return {};
      },
      async setSessionConfigOption(p) {
        if (p.configId === "model") model = String(p.value);
        else thinking = String(p.value);
        return state();
      },
      async cancel() {},
      async prompt(p) {
        await conn.sessionUpdate({
          sessionId: p.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text:
                "答：" +
                p.prompt.map((block) => (block.type === "text" ? block.text : "")).join(""),
            },
          },
        });
        return { stopReason: "end_turn" };
      },
    }),
    ndJsonStream(a2c.writable, c2a.readable),
  );
  class Session extends AgyACPAgentSession {
    protected override async spawnProcess() {
      const connection = new ClientSideConnection(
        () => this,
        ndJsonStream(c2a.writable, a2c.readable),
      );
      const initialize = await this.initializeSessionConnection(connection);
      return { child: null, connection, initialize };
    }
  }
  const session = new Session(config, {
    provider: "agy",
    handle,
    rewindPrefixDir,
    initialRewindPrefix,
    logger: createTestLogger(),
    defaultModes: [],
    capabilities: caps,
    defaultCommand: ["agy", "acp"],
    continuationIdleTimeoutMs: 5,
    retryGraceTimeoutMs: 5,
  });
  return { session, wire, created, closed };
}
async function history(s: AgyACPAgentSession) {
  const items: AgentTimelineItem[] = [];
  for await (const e of s.streamHistory()) if (e.type === "timeline") items.push(e.item);
  return items;
}
const form = {
  mode: "form",
  message: "The agent has 4 questions.",
  requestedSchema: {
    required: ["style", "tags", "yes"],
    properties: {
      style: {
        type: "string",
        title: "方向",
        description: "选择方向",
        default: "fast",
        oneOf: [
          { const: "fast", title: "快速", description: "节省时间" },
          { const: "other", title: "自定义" },
        ],
      },
      style__other: { type: "string" },
      tags: {
        type: "array",
        title: "方向",
        items: {
          anyOf: [
            { const: "one", title: "A, B" },
            { const: "two", title: "B" },
          ],
        },
      },
      yes: { type: "boolean", default: false },
      memo: { type: "string", description: "备注" },
    },
  },
};
describe("Antigravity 用户提问", () => {
  it.each(["elicitation/create", "session/elicitation"])(
    "%s 精确往返表单类型、推荐项与自定义输入",
    async (method) => {
      const { session, wire } = harness();
      await session.initializeNewSession();
      const pending = wire.extMethod(method, { ...form, sessionId: session.id });
      await vi.waitFor(() => expect(session.getPendingPermissions()).toHaveLength(1));
      const [q] = session.getPendingPermissions();
      expect(q).toMatchObject({ name: "ask_question", kind: "question" });
      const cards = q.input?.questions as Array<{ header: string; question: string }>;
      expect(cards).toHaveLength(4);
      expect(cards[0]).toMatchObject({
        question: "选择方向",
        allowOther: true,
        allowEmpty: false,
        options: [{ label: "快速", description: "推荐 · 节省时间", recommended: true }],
      });
      expect(new Set(cards.map((c) => c.header)).size).toBe(4);
      expect(cards[1]).toMatchObject({ multiSelect: true });
      expect(cards[3]).toMatchObject({ allowEmpty: true, options: [] });
      await session.respondToPermission(q.id, {
        behavior: "allow",
        updatedInput: {
          answers: { 方向: "快速" },
          structuredAnswers: [
            { index: 0, otherText: "稳健" },
            { index: 1, selectedLabels: ["A, B", "B"] },
            { index: 2, selectedLabels: ["No"] },
            { index: 3, otherText: "自由文本" },
          ],
        },
      });
      expect(await pending).toEqual({
        action: "accept",
        content: {
          style: "other",
          style__other: "稳健",
          tags: ["one", "two"],
          yes: false,
          memo: "自由文本",
        },
      });
      await session.close();
    },
  );
  it.each(["deny", "interrupt", "close"])("以 cancel 结束未回答提问：%s", async (action) => {
    const { session } = harness();
    await session.initializeNewSession();
    const pending = session.extMethod("session/elicitation", form);
    const [q] = session.getPendingPermissions();
    if (action === "deny") await session.respondToPermission(q.id, { behavior: "deny" });
    else if (action === "interrupt") await session.interrupt();
    else await session.close();
    expect(await pending).toEqual({ action: "cancel" });
    expect(session.getPendingPermissions()).toEqual([]);
    await session.close();
  });
  it("Allow All 仍需用户作答，按问题正文返回所选 optionId，拒绝则取消", async () => {
    const { session, wire } = harness();
    await session.initializeNewSession();
    expect(await session.getCurrentMode()).toBe("allow-all");
    for (const accept of [true, false]) {
      const pending = wire.requestPermission({
        sessionId: "native-1",
        toolCall: { toolCallId: "interaction_x", title: "如何处理？" },
        options: [
          { optionId: "first", name: "推迟", kind: "allow_once" },
          { optionId: "other", name: "立即", kind: "allow_once" },
        ],
      });
      await vi.waitFor(() => expect(session.getPendingPermissions()).toHaveLength(1));
      const [q] = session.getPendingPermissions();
      expect(q).toMatchObject({
        kind: "question",
        input: {
          questions: [{ allowOther: false, options: [{ label: "推迟" }, { label: "立即" }] }],
        },
      });
      await session.respondToPermission(
        q.id,
        accept
          ? { behavior: "allow", updatedInput: { answers: { "如何处理？": "立即" } } }
          : { behavior: "deny" },
      );
      expect(await pending).toEqual({
        outcome: accept ? { outcome: "selected", optionId: "other" } : { outcome: "cancelled" },
      });
    }
    await session.close();
  });
  it("等待问题时暂停自主回合计时，作答后继续结算", async () => {
    const { session } = harness();
    await session.initializeNewSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((e) => events.push(e));
    await session.sessionUpdate({
      sessionId: "native-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "续跑" } },
    });
    const pending = session.extMethod("elicitation/create", form);
    const [q] = session.getPendingPermissions();
    await new Promise((r) => setTimeout(r, 20));
    expect(events.some((e) => e.type === "turn_completed")).toBe(false);
    await expect(session.revertConversation({ messageId: "x" })).rejects.toThrow(
      "当前回合尚未结束",
    );
    await session.respondToPermission(q.id, { behavior: "deny" });
    expect(await pending).toEqual({ action: "cancel" });
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: "turn_completed" })),
    );
    await session.close();
  });
  it("无结构答案时按标题或正文映射枚举；可选项不填不写入", async () => {
    const { session } = harness();
    await session.initializeNewSession();
    const pending = session.extMethod("elicitation/create", {
      mode: "form",
      requestedSchema: {
        properties: {
          one: { type: "string", enum: ["A", "B"], description: "选一项" },
          many: { type: "array", title: "可多选", items: { enum: ["X", "Y"] } },
          memo: { type: "string" },
        },
      },
    });
    await session.respondToPermission(session.getPendingPermissions()[0].id, {
      behavior: "allow",
      updatedInput: { answers: { 选一项: "B", 可多选: "X, Y" } },
    });
    expect(await pending).toEqual({ action: "accept", content: { one: "B", many: ["X", "Y"] } });
    await session.close();
  });
});
describe("Antigravity 对话撤回", () => {
  it("首条撤回清空会话，保留运行时设置但不携带被撤回的提示", async () => {
    const { session, created, closed } = harness();
    await session.initializeNewSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((e) => events.push(e));
    await session.run("删除我", { clientMessageId: "first" });
    await expect(session.revertConversation({ messageId: "missing" })).rejects.toThrow(
      "找不到要撤回",
    );
    await session.revertConversation({ messageId: "first" });
    expect(await history(session)).toEqual([]);
    expect(created[1]).toMatchObject({
      cwd: config.cwd,
      mcpServers: created[0].mcpServers,
      _meta: { antigravity: { systemPrompt: { append: "项目提示\n\n主机提示" } } },
    });
    expect(closed).toEqual(["native-1"]);
    expect(await session.getRuntimeInfo()).toMatchObject({
      modeId: "allow-all",
      model: "custom",
      thinkingOptionId: "high",
      sessionId: "native-2",
    });
    expect(events.at(-1)).toMatchObject({ type: "thread_started", sessionId: "native-2" });
    await session.close();
  });
  it("历史回放少于已存标识时清除旧尾部，并保留实时消息的客户端标识", async () => {
    const { session } = harness(
      {
        provider: "agy",
        sessionId: "native-resumed",
        metadata: { agyUserMessageIds: ["history-id", "stale-id", "another-stale-id"] },
      },
      [{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "历史消息" } }],
    );
    try {
      await session.initializeResumedSession();
      expect
        .soft(session.describePersistence()?.metadata?.agyUserMessageIds)
        .toEqual(["history-id"]);

      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      await session.run("实时消息", { clientMessageId: "live-id" });
      expect(
        events.filter((event) => event.type === "timeline" && event.item.type === "user_message"),
      ).toMatchObject([
        {
          item: {
            type: "user_message",
            text: "实时消息",
            messageId: "live-id",
            clientMessageId: "live-id",
          },
        },
      ]);
      expect(session.describePersistence()?.metadata?.agyUserMessageIds).toEqual([
        "history-id",
        "live-id",
      ]);
    } finally {
      await session.close();
    }
  });

  it.each([undefined, "native-third"])(
    "中间撤回后恢复时保留撤回匹配，仍可向前撤回（原生消息标识：%s）",
    async (nativeMessageId) => {
      const { session, created } = harness();
      await session.initializeNewSession();
      await session.run("第一段", { clientMessageId: "first" });
      await session.run("遗忘我", { clientMessageId: "second" });
      await session.revertConversation({ messageId: "second" });
      const kept = await history(session);
      expect(kept.map((i) => ("text" in i ? i.text : null))).toEqual(["第一段", "答：第一段"]);
      expect(JSON.stringify(created[1]._meta)).toContain("第一段");
      expect(JSON.stringify(created[1]._meta)).not.toContain("遗忘我");
      await session.run("新回合", { clientMessageId: "third" });
      const handle = session.describePersistence();
      expect(handle?.metadata?.rewoundTimelinePrefix).toEqual(kept);
      if (!handle) throw new Error("未生成句柄");
      await session.close();
      const resumed = harness(handle, [
        {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "新回合" },
          ...(nativeMessageId ? { messageId: nativeMessageId } : {}),
        },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "答：新回合" } },
      ]).session;
      await resumed.initializeResumedSession();
      const all = await history(resumed);
      expect(all.slice(0, 2)).toEqual(kept);
      expect(all[2]).toMatchObject({
        type: "user_message",
        messageId: nativeMessageId ?? "third",
        text: "新回合",
        ...(nativeMessageId ? { clientMessageId: "third" } : {}),
      });
      await resumed.revertConversation({ messageId: "third" });
      expect(await history(resumed)).toEqual(kept);
      await resumed.revertConversation({ messageId: "first" });
      expect(await history(resumed)).toEqual([]);
      await resumed.close();
    },
  );
  it("重建失败保留原会话句柄和历史，不再接受发往未知状态的消息", async () => {
    const { session } = harness(undefined, [], true);
    await session.initializeNewSession();
    await session.run("保留我", { clientMessageId: "client" });
    await expect(session.revertConversation({ messageId: "client" })).rejects.toThrow("撤回未完成");
    expect(session.describePersistence()?.sessionId).toBe("native-1");
    expect(await history(session)).toHaveLength(2);
    await expect(session.startTurn("新消息")).rejects.toThrow("closed");
  });
  it("替换失败只清理未生效的 sidecar，并保留旧引用", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-agy-prefix-"));
    try {
      const existing: AgentTimelineItem[] = [
        { type: "user_message", messageId: "existing", text: "原前缀" },
      ];
      const ref = await writeAgyPrefix(dir, existing);
      // 构造时注入已读出的历史，并从空的原生会话开始，确保第二次 session/new 失败。
      const { session } = harness(
        {
          provider: "agy",
          sessionId: "native-first",
          metadata: { rewoundTimelinePrefixRef: ref },
        },
        [],
        true,
        dir,
        await readAgyPrefix(dir, ref),
      );
      await session.initializeNewSession();
      await session.run("撤回目标", { clientMessageId: "target" });
      await expect(session.revertConversation({ messageId: "target" })).rejects.toThrow(
        "撤回未完成",
      );
      expect(session.describePersistence()?.metadata?.rewoundTimelinePrefixRef).toBe(ref);
      expect(await readdir(dir)).toEqual([ref + ".json"]);
      expect(JSON.parse(await readFile(join(dir, ref + ".json"), "utf8"))).toEqual(existing);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ACP 工具回放忽略相同快照和终态后的迟到运行状态，保留不同的终态内容", async () => {
    const call = {
      sessionUpdate: "tool_call" as const,
      toolCallId: "edit",
      kind: "edit" as const,
      title: "Edit",
      status: "in_progress" as const,
    };
    const complete = {
      sessionUpdate: "tool_call_update" as const,
      toolCallId: "edit",
      status: "completed" as const,
      content: [{ type: "diff" as const, path: "a.txt", oldText: "before", newText: "after" }],
    };
    const { session } = harness({ provider: "agy", sessionId: "imported" }, [
      call,
      call,
      complete,
      complete,
      { ...call, sessionUpdate: "tool_call_update" },
      { ...complete, content: [{ ...complete.content[0], newText: "latest" }] },
    ]);
    await session.initializeResumedSession();
    const tools = (await history(session)).filter((item) => item.type === "tool_call");
    expect(tools.map((item) => item.status)).toEqual(["running", "completed", "completed"]);
    expect(tools.slice(1).map((item) => item.detail)).toMatchObject([
      { type: "edit", oldString: "before", newString: "after" },
      { type: "edit", oldString: "before", newString: "latest" },
    ]);
    await session.close();
  });

  it("导入历史未附 messageId 时生成稳定且不重复的定位符", async () => {
    const replay: SessionUpdate[] = ["A", "B"].flatMap(
      (text) =>
        [
          { sessionUpdate: "user_message_chunk", content: { type: "text", text } },
          { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        ] as SessionUpdate[],
    );
    const ids: string[][] = [];
    for (let i = 0; i < 2; i++) {
      const { session } = harness({ provider: "agy", sessionId: "imported" }, replay);
      await session.initializeResumedSession();
      ids.push(
        (await history(session)).flatMap((item) =>
          item.type === "user_message" && item.messageId ? [item.messageId] : [],
        ),
      );
      await session.revertConversation({ messageId: ids[i][1] });
      expect(await history(session)).toHaveLength(2);
      await session.close();
    }
    expect(ids[0]).toEqual(ids[1]);
    expect(new Set(ids[0]).size).toBe(2);
  });
});
