import { describe, expect, test } from "vitest";

import { InMemoryAgentTimelineStore } from "./agent-timeline-store.js";
import {
  deduplicateIdenticalToolCallRows,
  UNKNOWN_HISTORY_TIMESTAMP,
} from "./tool-snapshot-dedup.js";
import type { ToolCallTimelineItem } from "./agent-sdk-types.js";
import { reconcileProviderHistory } from "./history-reconciliation.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";

const user = (text: string, id?: string) => ({
  type: "user_message" as const,
  text,
  ...(id ? { clientMessageId: id } : {}),
});

const assistant = (text: string, messageId: string) => ({
  type: "assistant_message" as const,
  text,
  messageId,
});

describe("reconcileProviderHistory", () => {
  test("工具对账合并相同快照的元数据，不折叠内容不同的同一调用", () => {
    const first: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call",
      name: "edit",
      status: "running",
      error: null,
      detail: { type: "edit", filePath: "a" },
    };
    const done: ToolCallTimelineItem = { ...first, status: "completed" };
    const changed: ToolCallTimelineItem = {
      ...done,
      detail: { type: "edit", filePath: "a", oldString: "old", newString: "new" },
    };
    const ts = "2026-01-01T00:00:00.000Z";
    const canonical = [
      { seq: 7, item: first, timestamp: UNKNOWN_HISTORY_TIMESTAMP },
      { seq: 10, item: done, timestamp: UNKNOWN_HISTORY_TIMESTAMP },
      { seq: 13, item: done, timestamp: ts, turnId: "completed" },
      { seq: 17, item: done, timestamp: ts, turnId: "later" },
      { seq: 18, item: changed, timestamp: ts },
    ];
    expect(deduplicateIdenticalToolCallRows(canonical).map((row) => row.seq)).toEqual([7, 13, 18]);
    const output = reconcileProviderHistory(canonical, [
      { item: first, timestamp: UNKNOWN_HISTORY_TIMESTAMP, turnId: "first" },
      { item: first, timestamp: ts },
      { item: done },
      { item: done },
      { item: changed },
    ]);
    expect(output).toEqual([
      { seq: 1, item: first, timestamp: ts, turnId: "first" },
      { seq: 2, item: done, timestamp: ts, turnId: "completed" },
      { seq: 3, item: changed, timestamp: ts },
    ]);
  });

  test("冷恢复后旧客户端消息标识仍能定位到 ACP 回放的用户消息", () => {
    const store = new InMemoryAgentTimelineStore();
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: new Date(0).toISOString(),
          item: { ...user("继续", "client"), messageId: "old-id" },
        },
      ],
      [{ item: { type: "user_message", text: "继续", messageId: "agy:native:0" } }],
    );
    store.initialize("a", { rows });
    expect(rows[0].item).toMatchObject({ messageId: "old-id", clientMessageId: "client" });
    expect(store.resolveProviderMessageId("a", "old-id")).toBe("agy:native:0");
    expect(store.resolveProviderMessageId("a", "client")).toBe("agy:native:0");
  });
  test("完整原生历史提供的回合身份同时写入新行和既有匹配行", () => {
    const item = assistant("相同内容", "message");
    const canonical: AgentTimelineRow[] = [{ seq: 1, timestamp: "2026-11-08T00:00:00.000Z", item }];
    expect(reconcileProviderHistory([], [{ item, turnId: "native-turn" }])[0].turnId).toBe(
      "native-turn",
    );
    expect(reconcileProviderHistory(canonical, [{ item, turnId: "native-turn" }])[0].turnId).toBe(
      "native-turn",
    );
    expect(
      reconcileProviderHistory([{ ...canonical[0], turnId: "existing" }], [{ item }])[0].turnId,
    ).toBe("existing");
  });
  test("提供方顺序与旧规范顺序不一致时不把后续已匹配记录作为前缀再次输出", () => {
    const canonical: AgentTimelineRow[] = [
      {
        seq: 1,
        timestamp: "2026-01-01T00:00:00Z",
        item: user("第一条", "client-one"),
        turnId: "turn-one",
      },
      {
        seq: 2,
        timestamp: "2026-01-01T00:00:01Z",
        item: assistant("第一条回复", "assistant-one"),
        turnId: "turn-one",
      },
      {
        seq: 3,
        timestamp: "2026-01-01T00:00:02Z",
        item: user("第二条", "client-two"),
        turnId: "turn-two",
      },
      {
        seq: 4,
        timestamp: "2026-01-01T00:00:03Z",
        item: assistant("第二条回复", "assistant-two"),
        turnId: "turn-two",
      },
    ];
    const provider = [canonical[2], canonical[3], canonical[0], canonical[1]].map((row) => ({
      item: row.item,
      timestamp: row.timestamp,
    }));
    const result = reconcileProviderHistory(canonical, provider);
    expect(result.map((row) => row.item)).toEqual(provider.map((entry) => entry.item));
    expect(reconcileProviderHistory(result, provider)).toEqual(result);
  });

  test("重新对齐时仅删除具有同一提交身份的完全相同旧副本，保留真正重复发送", () => {
    const first: AgentTimelineRow = {
      seq: 1,
      timestamp: "2026-01-01T00:00:00Z",
      item: user("继续", "submission-one"),
      turnId: "turn-one",
    };
    const second: AgentTimelineRow = {
      seq: 3,
      timestamp: "2026-01-01T00:00:01Z",
      item: user("继续", "submission-two"),
      turnId: "turn-two",
    };
    const result = reconcileProviderHistory(
      [first, { ...first, seq: 2 }, second],
      [{ item: first.item }, { item: second.item }],
    );
    expect(result.map((row) => row.item)).toEqual([first.item, second.item]);
  });

  test("官方历史能证明是同一完整助手消息的旧副本只保留一次", () => {
    const prompt: AgentTimelineRow = {
      seq: 1,
      timestamp: "2026-01-01T00:00:00Z",
      item: user("检查", "user-one"),
      turnId: "turn-one",
    };
    const answer: AgentTimelineRow = {
      seq: 2,
      timestamp: "2026-01-01T00:00:01Z",
      item: assistant("检查完成", "native-answer"),
      turnId: "turn-one",
    };
    const tool: AgentTimelineRow = {
      seq: 3,
      timestamp: "2026-01-01T00:00:02Z",
      item: {
        type: "tool_call",
        callId: "tool-one",
        name: "test",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "test" },
      },
      turnId: "turn-one",
    };
    const result = reconcileProviderHistory(
      [prompt, answer, tool, { ...answer, seq: 4 }],
      [{ item: prompt.item }, { item: answer.item }, { item: tool.item }],
    );
    expect(result.map((row) => row.item)).toEqual([prompt.item, answer.item, tool.item]);
  });
  test("长历史索引保持重复正文的顺序和每个片段的回合归属", () => {
    const canonical: AgentTimelineRow[] = [];
    const provider = [];
    for (let index = 0; index < 500; index++) {
      const prompt = user("继续", `user-${index}`);
      canonical.push(
        {
          seq: canonical.length + 1,
          timestamp: "2026-01-01T00:00:00Z",
          item: prompt,
          turnId: `turn-${index}`,
        },
        {
          seq: canonical.length + 2,
          timestamp: "2026-01-01T00:00:00Z",
          item: assistant(`回答 ${index} `, `live-${index}`),
          turnId: `turn-${index}`,
        },
        {
          seq: canonical.length + 3,
          timestamp: "2026-01-01T00:00:00Z",
          item: assistant("完成", `live-${index}`),
          turnId: `turn-${index}`,
        },
      );
      provider.push(
        { item: prompt },
        { item: assistant(`回答 ${index} 完成`, `official-${index}`) },
      );
    }
    expect(reconcileProviderHistory(canonical, provider)).toEqual(canonical);
  });
  test("puts missing provider prefix before a newer durable suffix while preserving suffix metadata", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 2,
          timestamp: "2026-01-02T00:00:00.000Z",
          item: user("suffix", "suffix"),
          turnId: "turn-1",
          providerMessageId: "p-suffix",
        },
      ],
      [
        { item: user("prefix"), timestamp: "2026-01-01T00:00:00.000Z" },
        { item: user("suffix"), timestamp: "2026-01-02T00:00:00.000Z" },
      ],
    );
    expect(rows).toMatchObject([
      { seq: 1, item: { text: "prefix" } },
      {
        seq: 2,
        turnId: "turn-1",
        providerMessageId: "p-suffix",
        item: { text: "suffix", clientMessageId: "suffix" },
      },
    ]);
  });

  test("pairs repeated identical user text by ordered occurrence", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("same", "one"),
          turnId: "turn-1",
        },
        {
          seq: 2,
          timestamp: "2026-01-02T00:00:00.000Z",
          item: user("same", "two"),
          turnId: "turn-2",
        },
      ],
      [{ item: user("same") }, { item: user("same") }],
    );
    expect(
      rows.map((row) => [
        row.item.type === "user_message" ? row.item.clientMessageId : null,
        row.turnId,
      ]),
    ).toEqual([
      ["one", "turn-1"],
      ["two", "turn-2"],
    ]);
  });

  test("restores explicit turn roles onto legacy canonical user rows", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("first", "first-client"),
          turnId: "codex-turn-0",
        },
        {
          seq: 2,
          timestamp: "2026-01-02T00:00:00.000Z",
          item: user("second", "second-client"),
          turnId: "codex-turn-0",
        },
      ],
      [
        { item: { type: "user_message", text: "first", turnRole: "start" } },
        { item: { type: "user_message", text: "second", turnRole: "start" } },
      ],
    );

    expect(rows).toMatchObject([
      { item: { clientMessageId: "first-client", turnRole: "start" } },
      { item: { clientMessageId: "second-client", turnRole: "start" } },
    ]);
  });

  test("retains a canonical steer role when provider history omits the new metadata", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: { ...user("steer", "steer-client"), turnRole: "steer" },
          turnId: "turn-1",
        },
      ],
      [{ item: user("steer") }],
    );

    expect(rows).toMatchObject([
      { item: { clientMessageId: "steer-client", turnRole: "steer" }, turnId: "turn-1" },
    ]);
  });

  test("retains a canonical suffix when provider history is lagging", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("initial", "initial"),
          turnId: "turn-1",
        },
        {
          seq: 2,
          timestamp: "2026-01-02T00:00:00.000Z",
          item: user("hello", "hello"),
          turnId: "turn-1",
        },
      ],
      [{ item: user("initial") }],
    );

    expect(rows).toMatchObject([
      { seq: 1, item: { text: "initial", clientMessageId: "initial" }, turnId: "turn-1" },
      { seq: 2, item: { text: "hello", clientMessageId: "hello" }, turnId: "turn-1" },
    ]);
  });

  test("does not transfer provider identity between ambiguous repeated prompts", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("same", "one"),
          turnId: "turn-1",
        },
        {
          seq: 2,
          timestamp: "2026-01-02T00:00:00.000Z",
          item: user("same", "two"),
          turnId: "turn-2",
        },
      ],
      [{ item: { type: "user_message", text: "same", messageId: "provider-two" } }],
    );

    expect(rows).toMatchObject([
      { item: { clientMessageId: "one" }, turnId: "turn-1" },
      { item: { clientMessageId: "two" }, turnId: "turn-2" },
    ]);
    expect(rows.some((row) => row.providerMessageId === "provider-two")).toBe(false);
  });

  test("does not invent turn membership for provider-only rows", () => {
    expect(
      reconcileProviderHistory([], [{ item: { type: "assistant_message", text: "provider" } }])[0]
        ?.turnId,
    ).toBeUndefined();
  });

  test("clears unmatched rows for an authoritative forced history", () => {
    expect(
      reconcileProviderHistory(
        [{ seq: 1, timestamp: "now", item: user("old", "old"), turnId: "turn-1" }],
        [],
        { mode: "force" },
      ),
    ).toEqual([]);
  });

  test("将提供方完整助手消息与同一条实时流式片段对齐", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("开始", "client-user"),
          turnId: "turn-1",
        },
        {
          seq: 2,
          timestamp: "2026-01-01T00:00:01.000Z",
          item: assistant("\n\n---\n\n正在", "live-assistant"),
          turnId: "turn-1",
        },
        {
          seq: 3,
          timestamp: "2026-01-01T00:00:01.100Z",
          item: assistant("处理", "live-assistant"),
          turnId: "turn-1",
        },
      ],
      [
        { item: { type: "user_message", text: "开始", messageId: "provider-user" } },
        { item: assistant("正在处理", "provider-assistant") },
      ],
    );

    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.item)).toEqual([
      expect.objectContaining({ type: "user_message", text: "开始" }),
      assistant("\n\n---\n\n正在", "live-assistant"),
      assistant("处理", "live-assistant"),
    ]);
    expect(rows.slice(1).map((row) => row.turnId)).toEqual(["turn-1", "turn-1"]);
  });

  test("再次恢复时清理同一回合中旧版本写入的助手消息副本", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("开始", "client-user"),
          turnId: "turn-1",
        },
        {
          seq: 2,
          timestamp: "2026-01-01T00:00:03.000Z",
          item: assistant("正在处理", "provider-assistant"),
        },
        {
          seq: 3,
          timestamp: "2026-01-01T00:00:01.000Z",
          item: assistant("正在", "live-assistant"),
          turnId: "turn-1",
        },
        {
          seq: 4,
          timestamp: "2026-01-01T00:00:01.100Z",
          item: assistant("处理", "live-assistant"),
          turnId: "turn-1",
        },
      ],
      [
        { item: { type: "user_message", text: "开始", messageId: "provider-user" } },
        { item: assistant("正在处理", "provider-assistant") },
      ],
    );

    expect(rows).toHaveLength(3);
    expect(
      rows.filter(
        (row) =>
          row.item.type === "assistant_message" && row.item.messageId === "provider-assistant",
      ),
    ).toEqual([]);
    expect(rows.slice(1).map((row) => row.item)).toEqual([
      assistant("正在", "live-assistant"),
      assistant("处理", "live-assistant"),
    ]);
  });

  test("相同助手正文出现在不同用户回合时仍按原顺序逐轮对齐", () => {
    const rows = reconcileProviderHistory(
      [
        {
          seq: 1,
          timestamp: "2026-01-01T00:00:00.000Z",
          item: user("第一轮", "client-user-1"),
          turnId: "turn-1",
        },
        {
          seq: 2,
          timestamp: "2026-01-01T00:00:01.000Z",
          item: assistant("完成", "provider-assistant-1"),
        },
        {
          seq: 3,
          timestamp: "2026-01-01T00:00:02.000Z",
          item: user("第二轮", "client-user-2"),
          turnId: "turn-2",
        },
        {
          seq: 4,
          timestamp: "2026-01-01T00:00:03.000Z",
          item: assistant("完成", "live-assistant-2"),
          turnId: "turn-2",
        },
      ],
      [
        { item: { type: "user_message", text: "第一轮", messageId: "provider-user-1" } },
        { item: assistant("完成", "provider-assistant-1") },
        { item: { type: "user_message", text: "第二轮", messageId: "provider-user-2" } },
        { item: assistant("完成", "provider-assistant-2") },
      ],
    );

    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.item.type)).toEqual([
      "user_message",
      "assistant_message",
      "user_message",
      "assistant_message",
    ]);
    expect(rows[1]?.item).toEqual(assistant("完成", "provider-assistant-1"));
    expect(rows[3]).toMatchObject({
      turnId: "turn-2",
      item: assistant("完成", "live-assistant-2"),
    });
  });
});
