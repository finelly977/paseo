import { describe, expect, test } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSideConnection,
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from "@agentclientprotocol/sdk";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ensureAgentLoaded } from "../agent-loading.js";
import { buildStoredAgentPayload } from "../agent-projections.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { FileAgentTimelineStore } from "../file-agent-timeline-store.js";
import type { AgentClient, AgentSession, AgentSessionConfig } from "../agent-sdk-types.js";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";
import type { AgyACPAgentSessionOptions } from "../providers/agy-acp-agent.js";
import { AgyACPAgentClient, AgyACPAgentSession } from "../providers/agy-acp-agent.js";
import type { RewindMode } from "./rewind.js";
import { FakeRewindSession, REWIND_TEST_CAPABILITIES } from "./test-rewind-session.js";

class FakeRewindClient implements AgentClient {
  readonly provider = "claude";
  readonly capabilities = REWIND_TEST_CAPABILITIES;

  constructor(readonly session: FakeRewindSession) {}

  async createSession(_config: AgentSessionConfig): Promise<AgentSession> {
    return this.session;
  }

  async resumeSession(): Promise<AgentSession> {
    return this.session;
  }

  async fetchCatalog() {
    return { models: [], modes: [] };
  }

  async isAvailable() {
    return true;
  }
}

class RewindHistoryGate {
  private gate: Promise<void> | null = null;
  private releaseGate: (() => void) | null = null;

  hold(): void {
    this.gate = new Promise<void>((resolve) => {
      this.releaseGate = resolve;
    });
  }

  release(): void {
    this.releaseGate?.();
    this.releaseGate = null;
    this.gate = null;
  }

  async wait(): Promise<void> {
    await this.gate;
  }
}

// 仅替代原生进程：旧会话会回放两轮历史，撤回创建的新会话没有原生消息。
class RewindACPSession extends AgyACPAgentSession {
  protected override async spawnProcess() {
    const requests = new TransformStream<Uint8Array, Uint8Array>();
    const responses = new TransformStream<Uint8Array, Uint8Array>();
    const modes = { currentModeId: "default", availableModes: [{ id: "default", name: "默认" }] };
    const peer = new AgentSideConnection(
      () => ({
        async initialize() {
          return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: true } };
        },
        async authenticate() {
          return {};
        },
        async newSession() {
          return { sessionId: "native-rewound", modes };
        },
        async loadSession({ sessionId }) {
          if (sessionId === "native-original") {
            for (const text of ["第一问", "第二问"]) {
              await peer.sessionUpdate({
                sessionId,
                update: {
                  sessionUpdate: "user_message_chunk",
                  content: { type: "text", text },
                },
              });
              await peer.sessionUpdate({
                sessionId,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: `答：${text}` },
                },
              });
            }
          } else if (sessionId !== "native-rewound") {
            throw new Error(`未知的原生会话：${sessionId}`);
          }
          return { modes };
        },
        async cancel() {},
        async prompt({ sessionId }) {
          if (sessionId !== "native-original") throw new Error("撤回后不应发送新消息");
          return { stopReason: "end_turn" };
        },
      }),
      ndJsonStream(responses.writable, requests.readable),
    );
    const connection = new ClientSideConnection(
      () => this,
      ndJsonStream(requests.writable, responses.readable),
    );
    return {
      child: null,
      connection,
      initialize: await this.initializeSessionConnection(connection),
    };
  }
}

function openRewindTestManager(directory: string) {
  const rewindPrefixDir = join(directory, "agy-rewind-prefixes");
  class Client extends AgyACPAgentClient {
    override async isAvailable() {
      return true;
    }
    override async fetchCatalog() {
      return { models: [], modes: [] };
    }
    protected override createSessionInstance(
      config: AgentSessionConfig,
      options: AgyACPAgentSessionOptions,
    ) {
      return new RewindACPSession(config, { ...options, rewindPrefixDir });
    }
  }
  const logger = createTestLogger();
  const agentStorage = new AgentStorage(join(directory, "agents"), logger);
  const durableTimelineStore = new FileAgentTimelineStore(join(directory, "agent-timelines"));
  const agentManager = new AgentManager({
    clients: { agy: new Client({ logger, rewindPrefixDir }) },
    registry: agentStorage,
    durableTimelineStore,
    logger,
  });
  return { agentManager, agentStorage, durableTimelineStore, logger };
}

async function createRewindHarness(options: { historyGate?: RewindHistoryGate } = {}) {
  const session = new FakeRewindSession(options.historyGate?.wait.bind(options.historyGate));
  const manager = new AgentManager({
    clients: { claude: new FakeRewindClient(session) },
    logger: createTestLogger(),
    idFactory: () => "00000000-0000-4000-8000-000000000901",
  });
  const agent = await manager.createAgent(
    {
      provider: "claude",
      cwd: process.cwd(),
    },
    undefined,
    { workspaceId: undefined },
  );
  return { manager, session, agentId: agent.id };
}

describe("AgentManager rewind", () => {
  test("agy 原生回放缺少旧轮次时，恢复后的新提交只记录一条用户消息", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-agy-echo-"));
    const { agentManager, durableTimelineStore } = openRewindTestManager(directory);
    const id = "00000000-0000-4000-8000-000000000904";
    const text = "恢复后发送的新问题";
    const clientMessageId = "msg_1796694476418_rewindtest";
    try {
      await agentManager.resumeAgentFromPersistence(
        {
          provider: "agy",
          sessionId: "native-original",
          metadata: {
            cwd: directory,
            modeId: "default",
            agyUserMessageIds: ["first", "second", "unreplayed-id"],
          },
        },
        undefined,
        id,
      );
      await agentManager.hydrateTimelineFromProvider(id);
      await agentManager.runAgent(id, text, { clientMessageId });
      await agentManager.flush();

      const timeline = agentManager.fetchTimeline(id, { limit: 0 }).rows;
      const isSubmittedMessage = ({ item }: AgentTimelineRow) =>
        item.type === "user_message" && item.text === text;
      const user = [
        { item: { type: "user_message", text, messageId: clientMessageId, clientMessageId } },
      ];
      expect(timeline.filter(isSubmittedMessage)).toMatchObject(user);
      expect(
        (await durableTimelineStore.getCommittedRows(id)).filter(isSubmittedMessage),
      ).toMatchObject(user);
    } finally {
      try {
        if (agentManager.getAgent(id)) await agentManager.closeAgent(id);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  test.each([
    { target: "second", retained: 2 },
    { target: "first", retained: 0 },
  ])(
    "agy 撤回到 $target 后立即重启，只恢复保留的 $retained 条消息",
    async ({ target, retained }) => {
      const directory = await mkdtemp(join(tmpdir(), "paseo-agy-rewind-"));
      const first = openRewindTestManager(directory);
      const id = "00000000-0000-4000-8000-000000000904";
      let restarted: ReturnType<typeof openRewindTestManager> | undefined;
      try {
        await first.agentManager.resumeAgentFromPersistence(
          {
            provider: "agy",
            sessionId: "native-original",
            metadata: {
              cwd: directory,
              modeId: "default",
              agyUserMessageIds: ["first", "second"],
              rewoundTimelinePrefix: [],
            },
          },
          undefined,
          id,
        );
        await first.agentManager.hydrateTimelineFromProvider(id);
        const original = first.agentManager.getTimeline(id);
        expect(original).toMatchObject([
          { type: "user_message", text: "第一问", messageId: "first" },
          { type: "assistant_message", text: "答：第一问" },
          { type: "user_message", text: "第二问", messageId: "second" },
          { type: "assistant_message", text: "答：第二问" },
        ]);
        const prefix = original.slice(0, retained);
        await first.agentManager.rewind(id, target, "conversation");

        // 不关闭旧管理器，也不刷新写入队列：撤回返回时磁盘就必须可以独立恢复。
        restarted = openRewindTestManager(directory);
        const snapshot = await restarted.agentStorage.get(id);
        const rows = await restarted.durableTimelineStore.getCommittedRows(id);
        expect(rows.map((row) => row.item)).toEqual(prefix);
        const restored = await ensureAgentLoaded(id, restarted);
        expect(restarted.agentManager.getTimeline(id)).toEqual(prefix);
        const expected = {
          runtimeInfo: { sessionId: "native-rewound" },
          persistence: {
            provider: "agy",
            sessionId: "native-rewound",
            metadata: {
              cwd: directory,
              agyUserMessageIds: [],
            },
          },
        };
        expect(snapshot).toMatchObject(expected);
        expect(restored).toMatchObject(expected);
        if (!snapshot) throw new Error("未恢复智能体记录");
        expect(buildStoredAgentPayload(snapshot, ["agy"]).persistence?.metadata).not.toHaveProperty(
          "rewoundTimelinePrefixRef",
        );
        const metadata = snapshot.persistence?.metadata;
        expect(metadata).not.toHaveProperty("rewoundTimelinePrefix");
        const agentsDir = join(directory, "agents");
        const [project] = await readdir(agentsDir);
        const raw = await readFile(join(agentsDir, project, id + ".json"), "utf8");
        expect(raw).not.toContain('"rewoundTimelinePrefix"');
        const ref = metadata?.rewoundTimelinePrefixRef;
        if (retained !== 0) {
          expect(metadata, raw).toHaveProperty("rewoundTimelinePrefixRef", expect.any(String));
          const sidecar = join(directory, "agy-rewind-prefixes", String(ref) + ".json");
          expect(JSON.parse(await readFile(sidecar, "utf8"))).toEqual(prefix);
          expect(restored.persistence?.metadata?.rewoundTimelinePrefixRef).toBe(ref);
          await restarted.agentManager.rewind(id, "first", "conversation");
          await expect(readFile(sidecar, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
          expect((await restarted.agentStorage.get(id))?.persistence?.metadata).not.toHaveProperty(
            "rewoundTimelinePrefixRef",
          );
        } else {
          expect(metadata).not.toHaveProperty("rewoundTimelinePrefixRef");
        }
      } finally {
        try {
          if (restarted?.agentManager.getAgent(id)) await restarted.agentManager.closeAgent(id);
          if (first.agentManager.getAgent(id)) await first.agentManager.closeAgent(id);
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    },
  );

  test.each<RewindMode>(["conversation", "files", "both"])(
    "Claude %s 回退把界面消息标识转换为已记录的原生标识",
    async (mode) => {
      const { manager, session, agentId } = await createRewindHarness();
      const clientMessageId = "msg_1788661750255_9ol1iqhk8";
      const providerMessageId = "bb9c74a3-2db4-4137-aa2f-848f7b49e9b7";
      try {
        session.emit({
          type: "timeline",
          provider: "claude",
          turnId: "foreground-turn-1",
          item: {
            type: "user_message",
            text: "检查项目",
            clientMessageId,
            messageId: providerMessageId,
          },
        });
        await manager.flush();
        expect(manager.fetchTimeline(agentId, { limit: 0 }).rows).toEqual([
          expect.objectContaining({
            item: expect.objectContaining({ messageId: clientMessageId, clientMessageId }),
            providerMessageId,
          }),
        ]);

        await manager.rewind(agentId, clientMessageId, mode);

        expect(session.recordedRewinds).toEqual([{ mode, messageId: providerMessageId }]);
      } finally {
        await manager.closeAgent(agentId);
      }
    },
  );

  test("从磁盘恢复的旧会话保留回退映射，文件回退不改写界面消息标识", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-claude-rewind-"));
    const agentId = "00000000-0000-4000-8000-000000000903";
    const clientMessageId = "msg-reopened";
    const providerMessageId = "claude-native-message";
    const row: AgentTimelineRow = {
      seq: 1,
      timestamp: "2026-09-06T02:29:11.203Z",
      item: {
        type: "user_message",
        text: "检查项目",
        messageId: clientMessageId,
        clientMessageId,
        turnRole: "start",
      },
      turnId: "foreground-turn-1",
      providerMessageId,
    };
    const session = new FakeRewindSession();
    session.history = [{ type: "user_message", text: "检查项目", messageId: providerMessageId }];
    const manager = new AgentManager({
      clients: { claude: new FakeRewindClient(session) },
      logger: createTestLogger(),
      durableTimelineStore: new FileAgentTimelineStore(directory),
    });
    try {
      await new FileAgentTimelineStore(directory).replaceCommittedSnapshot(agentId, {
        rows: [row],
        historyComplete: true,
      });
      await manager.resumeAgentFromPersistence(
        { provider: "claude", sessionId: session.id },
        { cwd: directory },
        agentId,
      );
      await manager.hydrateTimelineFromProvider(agentId);

      await manager.rewind(agentId, clientMessageId, "files");

      expect(session.recordedRewinds).toEqual([{ mode: "files", messageId: providerMessageId }]);
      expect(manager.fetchTimeline(agentId, { limit: 0 }).rows).toEqual([row]);
    } finally {
      try {
        if (manager.getAgent(agentId)) await manager.closeAgent(agentId);
        await manager.flush();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  test("rewinds the conversation and rehydrates the timeline", async () => {
    const { manager, session, agentId } = await createRewindHarness();

    await manager.rewind(agentId, "message-1", "conversation");

    expect(session.recordedRewinds).toEqual([{ mode: "conversation", messageId: "message-1" }]);
    expect(session.historyReadCount).toBe(1);
    expect(manager.fetchTimeline(agentId, { limit: 0 }).rows.map((row) => row.item)).toEqual([
      { type: "user_message", text: "before", messageId: "message-1" },
    ]);
  });

  test("替换权威时间线版本而不重放重建行", async () => {
    const { manager, session, agentId } = await createRewindHarness();
    session.history = Array.from({ length: 250 }, (_, index) => ({
      type: "assistant_message" as const,
      text: `rewound ${index}`,
    }));
    const epochBefore = manager.fetchTimeline(agentId, { limit: 0 }).epoch;
    const events: string[] = [];
    const unsubscribe = manager.subscribe((event) => events.push(event.type), {
      replayState: false,
    });

    await manager.rewind(agentId, "message-1", "conversation");
    unsubscribe();

    const replacement = manager.fetchTimeline(agentId, { limit: 0 });
    expect(replacement.epoch).not.toBe(epochBefore);
    expect(replacement.rows).toHaveLength(250);
    expect(events.filter((type) => type === "agent_stream")).toEqual([]);
    expect(events.filter((type) => type === "timeline_replacement")).toEqual([
      "timeline_replacement",
    ]);
  });

  test("rewinds files without rehydrating the conversation timeline", async () => {
    const { manager, session, agentId } = await createRewindHarness();

    await manager.rewind(agentId, "message-1", "files");

    expect(session.recordedRewinds).toEqual([{ mode: "files", messageId: "message-1" }]);
    expect(session.historyReadCount).toBe(0);
  });

  test("aborts an in-flight turn before rewinding", async () => {
    const { manager, session, agentId } = await createRewindHarness();
    const run = manager.streamAgent(agentId, "keep working");
    await run.next();

    await manager.rewind(agentId, "message-1", "files");

    expect(session.aborted).toBe(true);
    expect(session.recordedRewinds).toEqual([{ mode: "files", messageId: "message-1" }]);
  });

  test("does not rewind when the in-flight turn rejects cancellation", async () => {
    class RejectingInterruptSession extends FakeRewindSession {
      override async interrupt(): Promise<void> {
        throw new Error("provider still owns the active turn");
      }
    }

    const session = new RejectingInterruptSession();
    const manager = new AgentManager({
      clients: { claude: new FakeRewindClient(session) },
      logger: createTestLogger(),
      idFactory: () => "00000000-0000-4000-8000-000000000902",
    });
    const agent = await manager.createAgent({ provider: "claude", cwd: process.cwd() }, undefined, {
      workspaceId: undefined,
    });
    const run = manager.streamAgent(agent.id, "keep working");
    await run.next();

    await expect(manager.rewind(agent.id, "message-1", "files")).rejects.toThrow(
      `Cannot rewind agent ${agent.id} because its active run cancellation was not acknowledged`,
    );
    expect(session.recordedRewinds).toEqual([]);
    expect(manager.getAgent(agent.id)).toMatchObject({
      lifecycle: "running",
      activeForegroundTurnId: "turn-1",
    });
  });

  test("blocks new prompts until the rehydrate epoch broadcasts", async () => {
    const historyGate = new RewindHistoryGate();
    historyGate.hold();
    const { manager, agentId } = await createRewindHarness({ historyGate });

    const rewind = manager.rewind(agentId, "message-1", "both");

    expect(() => manager.streamAgent(agentId, "too early")).toThrow(
      "Agent 00000000-0000-4000-8000-000000000901 already has an active run",
    );

    historyGate.release();
    await rewind;
  });
});
