import { describe, expect, test } from "vitest";
import { InMemoryAgentTimelineStore } from "./agent-timeline-store.js";
import { projectTimelineRows } from "./timeline-projection.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import {
  buildAgentConversationIndex,
  getAgentConversationIndexVersion,
} from "./agent-conversation-index.js";

function row(seq: number, item: AgentTimelineRow["item"]): AgentTimelineRow {
  return { seq, item, timestamp: `2026-07-26T00:00:${String(seq).padStart(2, "0")}.000Z` };
}

describe("buildAgentConversationIndex", () => {
  test("跳过工具与推理投影时，跨片段拼接的摘要与原投影输出逐字一致", () => {
    const rows = [
      row(1, { type: "user_message", text: "x".repeat(500), clientMessageId: "client" }),
      row(2, { type: "assistant_message", text: "开头" }),
      row(3, { type: "assistant_message", text: "接续" }),
      row(4, { type: "reasoning", text: "忽略" }),
      row(5, {
        type: "tool_call",
        name: "Edit",
        callId: "call",
        status: "running",
        error: null,
        detail: { type: "edit", filePath: "a" },
      }),
      row(6, {
        type: "tool_call",
        name: "Edit",
        callId: "call",
        status: "completed",
        error: null,
        detail: { type: "edit", filePath: "a" },
      }),
      row(7, { type: "assistant_message", text: "![图](data:image/png;base64,AAAA)" }),
      row(8, { type: "assistant_message", text: "余".repeat(2_000) }),
      row(9, { type: "user_message", text: "下一轮" }),
    ];
    const projected = projectTimelineRows({ rows, mode: "projected" });
    const preview = projected
      .filter((entry) => entry.item.type === "assistant_message")
      .map((entry) => (entry.item.type === "assistant_message" ? entry.item.text : ""))
      .join("")
      .slice(0, 640);
    expect(buildAgentConversationIndex(rows)).toEqual([
      {
        messageId: null,
        clientMessageId: "client",
        text: "x".repeat(320),
        assistantPreview: preview,
        timestamp: rows[0].timestamp,
        seqStart: 1,
      },
      {
        messageId: null,
        clientMessageId: null,
        text: "下一轮",
        assistantPreview: "",
        timestamp: rows[8].timestamp,
        seqStart: 9,
      },
    ]);
  });

  test("按代际与修订复用完整和旧版索引，追加、原位更新与释放后重新计算", () => {
    const store = new InMemoryAgentTimelineStore();
    const rows = Array.from({ length: 55 }, (_, i) =>
      row(i + 1, {
        type: "user_message",
        text: String(i),
        clientMessageId: "msg-" + i,
      }),
    );
    store.initialize("agent", { rows, epoch: "original" });
    const state = store.getReadonlySnapshot("agent");
    const full = store.getConversationIndex("agent", true);
    const legacy = store.getConversationIndex("agent", false);
    expect(store.getReadonlySnapshot("agent").rows).toBe(state.rows);
    expect(store.getConversationIndex("agent", true)).toBe(full);
    expect(store.getConversationIndex("agent", false)).toBe(legacy);
    expect(legacy.entries).toEqual(full.entries.slice(-50));
    expect(legacy.version).toBe(
      getAgentConversationIndexVersion("original", full.entries.slice(-50)),
    );

    store.enrichSubmittedUserMessage("agent", "msg-54", "native");
    expect(store.getReadonlySnapshot("agent").revision).toBeGreaterThan(state.revision);
    expect(store.getConversationIndex("agent", true)).not.toBe(full);
    expect(store.getConversationIndex("agent", true).version).toBe(full.version);
    store.append("agent", { type: "assistant_message", text: "最新回答" });
    expect(store.getConversationIndex("agent", true).version).not.toBe(full.version);
    store.delete("agent");
    expect(() => store.getConversationIndex("agent", false)).toThrow("Unknown agent");
    store.initialize("agent", { rows, epoch: "rewound" });
    expect(store.getConversationIndex("agent", true).version).not.toBe(full.version);
  });

  test("版本包含时间线代际与正文，条数相同的原位修正仍更新版本", () => {
    const entries = buildAgentConversationIndex([row(1, { type: "user_message", text: "原问题" })]);
    const version = getAgentConversationIndexVersion("epoch-1", entries);
    expect(getAgentConversationIndexVersion("epoch-1", structuredClone(entries))).toBe(version);
    expect(getAgentConversationIndexVersion("epoch-2", entries)).not.toBe(version);
    entries[0]!.text = "修正问题";
    expect(getAgentConversationIndexVersion("epoch-1", entries)).not.toBe(version);
  });
  test("返回全部对话并合并助手摘要", () => {
    const rows = Array.from({ length: 55 }, (_, index) => [
      row(index * 2 + 1, {
        type: "user_message" as const,
        text: `问题 ${index + 1}`,
        messageId: `user-${index + 1}`,
      }),
      row(index * 2 + 2, {
        type: "assistant_message" as const,
        text: `回答 ${index + 1}`,
      }),
    ]).flat();

    const index = buildAgentConversationIndex(rows);

    expect(index).toHaveLength(55);
    expect(index[0]).toMatchObject({
      messageId: "user-1",
      text: "问题 1",
      assistantPreview: "回答 1",
      seqStart: 1,
    });
    expect(index.at(-1)).toMatchObject({ messageId: "user-55", seqStart: 109 });
  });
});
