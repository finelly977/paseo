import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { nativeHistoryItems } from "@/timeline/native-history";
import type { ConversationHistoryIndexEntry } from "./history-index-model";
import {
  buildConversationHistoryIndex,
  buildConversationHistoryIndexFromSummaries,
  getHistoryIndexEntryKey,
  matchesHistoryIndexEntry,
  resolveHistoryIndexWindow,
  getHistoryIndexWaveScale,
  HISTORY_INDEX_MAX_HEIGHT,
  HISTORY_INDEX_MARKER_PITCH,
  HISTORY_INDEX_WHEEL_SCALE,
  mergeConversationHistoryIndexEntries,
  buildHistoryIndexItemOwners,
  resolveHistoryIndexRailLayout,
  resolveHistoryIndexWheelDeltaPx,
} from "./history-index-model";

function loadedEntry(id: string, seq?: number): ConversationHistoryIndexEntry {
  return {
    id,
    title: `Turn ${id}`,
    preview: "",
    sourceIndex: 0,
    ...(seq === undefined ? {} : { seqStart: seq }),
  };
}

function summaryEntry(id: string, seq: number): ConversationHistoryIndexEntry {
  return { id, title: `Turn ${id}`, preview: "", sourceIndex: 0, seqStart: seq };
}

function user(id: string, text: string): StreamItem {
  return {
    kind: "user_message",
    id,
    text,
    timestamp: new Date("2026-07-24T00:00:00.000Z"),
  };
}

function assistant(id: string, text: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date("2026-07-24T00:00:01.000Z"),
  };
}

describe("conversation history index model", () => {
  it("原生历史有 35 轮、增量索引只有最后两轮时，刻度按正文顺序排列", () => {
    const turns = Array.from({ length: 35 }, (_, i) => {
      const n = i + 1;
      return {
        id: `turn-${n}`,
        status: "completed" as const,
        startedAt: n,
        durationMs: 100,
        error: null,
        items: [
          {
            type: "user_message" as const,
            messageId: `native-${n}`,
            clientMessageId: `submit-${n}`,
            text: `问题 ${n}`,
          },
          { type: "assistant_message" as const, messageId: `reply-${n}`, text: `回答 ${n}` },
        ],
      };
    });
    const items = nativeHistoryItems(
      { readId: "thread", cursor: null, nextCursor: null, turns },
      null,
    );
    const loaded = buildConversationHistoryIndex(items);
    const summaries = buildConversationHistoryIndexFromSummaries(
      [34, 35].map((n) => ({
        messageId: `submit-${n}`,
        clientMessageId: `submit-${n}`,
        seqStart: n * 100,
        text: `问题 ${n}`,
        assistantPreview: `回答 ${n}`,
      })),
    );
    const entries = mergeConversationHistoryIndexEntries({ loaded, summaries });
    expect(entries.map((entry) => entry.title)).toEqual(loaded.map((entry) => entry.title));
    const owners = buildHistoryIndexItemOwners(items, entries);
    for (const n of [33, 34, 35]) {
      const marker = entries[n - 1];
      expect(marker.sourceIndex).toBe(n - 1);
      expect(owners.get(`reply-${n}`)).toBe(marker);
      expect(matchesHistoryIndexEntry(loaded[n - 1], marker)).toBe(true);
    }
    expect(entries[34]).toMatchObject({ seqStart: 3500, loadedId: "native-35" });
  });

  it("带游标的实时消息不挤掉之前的原生轮次，补页与待确认输入仍按顺序保留", () => {
    const loaded = buildConversationHistoryIndex([
      { ...user("native", "原生轮次"), nativeTurnId: "thread-turn" },
      assistant("answer", "原生回答"),
      { ...user("live", "已确认"), timelineCursor: { epoch: "epoch", seq: 42 } },
      user("pending", "待确认"),
    ]);
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [summaryEntry("unloaded", 3), summaryEntry("live", 42)],
      loaded,
    });
    expect(merged.map((entry) => entry.id)).toEqual(["unloaded", "native", "live", "pending"]);
    expect(merged.map((entry) => entry.sourceIndex)).toEqual([0, 1, 2, 3]);
    expect(
      mergeConversationHistoryIndexEntries({ summaries: [], loaded }).map(
        (entry) => entry.sourceIndex,
      ),
    ).toEqual([0, 1, 2]);
  });

  it("长过程正文归属本轮刻度，用户气泡不在虚拟窗口时也不跳过多轮", () => {
    const items: StreamItem[] = [
      user("first", "第一轮"),
      { kind: "assistant_message", id: "reply", text: "长过程", timestamp: new Date() },
      user("second", "第二轮"),
    ];
    const entries = buildConversationHistoryIndex(items);
    expect(buildHistoryIndexItemOwners(items, entries).get("reply")).toBe(entries[0]);
    expect(buildHistoryIndexItemOwners(items, entries).get("second")).toBe(entries[1]);
  });

  it("首屏仅加载长回合尾部或从上一轮中途切入时，仍将可见正文归属到正确轮次而非留空或落回首轮", () => {
    const entries: ConversationHistoryIndexEntry[] = Array.from({ length: 20 }, (_, index) => ({
      id: `reused-msg-1`,
      title: `Turn ${index}`,
      preview: "",
      sourceIndex: index,
      seqStart: index * 10 + 1,
      ...(index === 19 ? { loadedId: "loaded-user-19" } : {}),
    }));

    // 场景 A：仅加载最新第 19 轮末尾助手正文（该轮用户消息因超过 40 条投影记录尚未加载）
    const tailOnlyItems: StreamItem[] = [
      {
        kind: "assistant_message",
        id: "reused-msg-1",
        text: "超长诊断报告与表格",
        timestamp: new Date(),
        timelineCursor: { epoch: "e1", seq: 198 },
      },
    ];
    const tailOwners = buildHistoryIndexItemOwners(tailOnlyItems, entries);
    expect(tailOwners.get("reused-msg-1")).toBe(entries[19]);

    // 场景 B：无 timelineCursor 的原生分页从第 18 轮回复中途开始，紧跟第 19 轮用户消息
    const nativeItems: StreamItem[] = [
      assistant("assistant-18", "第 18 轮回复"),
      user("loaded-user-19", "第 19 轮提问"),
      assistant("assistant-19", "第 19 轮长回复"),
    ];
    const nativeOwners = buildHistoryIndexItemOwners(nativeItems, entries);
    expect(nativeOwners.get("assistant-18")).toBe(entries[18]);
    expect(nativeOwners.get("loaded-user-19")).toBe(entries[19]);
    expect(nativeOwners.get("assistant-19")).toBe(entries[19]);
  });
  it("重复提供方标识不覆盖不同历史位置，跳转只匹配目标位置", () => {
    const first = summaryEntry("reused-provider-id", 1);
    const second = summaryEntry("reused-provider-id", 20);
    expect(getHistoryIndexEntryKey(first)).not.toBe(getHistoryIndexEntryKey(second));
    expect(matchesHistoryIndexEntry(first, second)).toBe(false);
    expect(matchesHistoryIndexEntry(loadedEntry("loaded-id", 20), second)).toBe(true);
    expect(matchesHistoryIndexEntry(loadedEntry("reused-provider-id"), second)).toBe(false);
  });

  it("三千轮只取可见窗口与预渲染边界，仍可定位第一轮和最后一轮", () => {
    expect(resolveHistoryIndexWindow({ entryCount: 3000, scrollTop: 0, railHeight: 480 })).toEqual({
      start: 0,
      end: 68,
    });
    expect(
      resolveHistoryIndexWindow({ entryCount: 3000, scrollTop: 23524, railHeight: 480 }),
    ).toEqual({ start: 2932, end: 3000 });
    expect(resolveHistoryIndexWindow({ entryCount: 0, scrollTop: 0, railHeight: 480 })).toEqual({
      start: 0,
      end: 0,
    });
  });
  it("builds a prompt title and assistant preview for each turn", () => {
    const entries = buildConversationHistoryIndex([
      user("u1", "提交推送\n请检查状态"),
      assistant("a1", "**已提交**并推送到 `origin/main`。"),
      user("u2", "继续检查"),
    ]);

    expect(entries).toEqual([
      {
        id: "u1",
        title: "提交推送",
        preview: "已提交并推送到 origin/main。",
        sourceIndex: 0,
      },
      { id: "u2", title: "继续检查", preview: "", sourceIndex: 2 },
    ]);
  });

  it("builds lightweight entries from the server conversation index", () => {
    expect(
      buildConversationHistoryIndexFromSummaries([
        {
          messageId: "user-42",
          clientMessageId: null,
          text: "检查历史索引\n只保留首行标题",
          assistantPreview: "已经完成 **检查**。",
          seqStart: 420,
        },
      ]),
    ).toEqual([
      {
        id: "user-42",
        messageId: "user-42",
        title: "检查历史索引",
        preview: "已经完成 检查。",
        sourceIndex: 0,
        seqStart: 420,
      },
    ]);
  });

  it("同一提交在原生历史与规范索引中采用不同展示标识时只占一个刻度", () => {
    const loaded = {
      ...loadedEntry("native-user"),
      messageId: "provider-user",
      clientMessageId: "submission",
    };
    const entries = mergeConversationHistoryIndexEntries({
      summaries: [
        {
          ...summaryEntry("provider-user", 42),
          messageId: "provider-user",
          clientMessageId: "submission",
        },
      ],
      loaded: [loaded],
    });
    expect(entries.map((entry) => entry.id)).toEqual(["native-user"]);
    expect(matchesHistoryIndexEntry(loaded, entries[0])).toBe(true);
  });

  it("提供方重复标识对应不同历史位置时不猜测无游标记录的归属", () => {
    const entries = mergeConversationHistoryIndexEntries({
      summaries: [summaryEntry("reused", 1), summaryEntry("reused", 20)],
      loaded: [loadedEntry("reused")],
    });
    expect(entries.map((entry) => entry.seqStart)).toEqual([1, 20]);
    expect(matchesHistoryIndexEntry(loadedEntry("reused"), entries[0])).toBe(false);
  });

  it("keeps a short history compact instead of spreading it over the rail", () => {
    // Four turns in a tall viewport stay at the fixed pitch rather than being spaced
    // ~120px apart, and the rail is centred on a whole pixel.
    expect(
      resolveHistoryIndexRailLayout({ entryCount: 4, availableHeight: 400, markerHeight: 12 }),
    ).toEqual({
      markerCount: 4,
      markerPitch: HISTORY_INDEX_MARKER_PITCH,
      railHeight: 3 * HISTORY_INDEX_MARKER_PITCH + 12,
      contentHeight: 3 * HISTORY_INDEX_MARKER_PITCH + 12,
      railTop: 182,
    });
  });

  it("保持固定刻度并限制轨道高度", () => {
    const layout = resolveHistoryIndexRailLayout({
      entryCount: 200,
      availableHeight: 100,
      markerHeight: 12,
    });
    expect(layout.markerCount).toBe(200);
    expect(layout.markerPitch).toBe(HISTORY_INDEX_MARKER_PITCH);
    expect(layout.contentHeight).toBe(199 * HISTORY_INDEX_MARKER_PITCH + 12);
    expect(layout.railHeight).toBe(100);
  });

  it("长索引不超过固定最大高度", () => {
    const layout = resolveHistoryIndexRailLayout({
      entryCount: 200,
      availableHeight: 1000,
      markerHeight: 12,
    });

    expect(layout.railHeight).toBe(HISTORY_INDEX_MAX_HEIGHT);
    expect(layout.railTop).toBe((1000 - HISTORY_INDEX_MAX_HEIGHT) / 2);
  });

  it("reports an empty rail before the band has been measured", () => {
    expect(
      resolveHistoryIndexRailLayout({ entryCount: 10, availableHeight: 0, markerHeight: 12 }),
    ).toEqual({ markerCount: 0, markerPitch: 0, railHeight: 0, contentHeight: 0, railTop: 0 });
  });

  it("creates a smooth local wave around the pointer", () => {
    // 指针未悬停：无波浪
    expect(getHistoryIndexWaveScale(100, null, 480)).toBe(1);
    // 指针正好在刻度上：最大缩放；半径按可见高度 480px 的 0.14 ≈ 67px
    expect(getHistoryIndexWaveScale(100, 100, 480)).toBe(2.75);
    expect(getHistoryIndexWaveScale(100, 140, 480)).toBeGreaterThan(1);
    // 半径外：无波浪
    expect(getHistoryIndexWaveScale(100, 200, 480)).toBe(1);
    // 对称性
    expect(getHistoryIndexWaveScale(100, 140, 480)).toBeCloseTo(
      getHistoryIndexWaveScale(100, 60, 480),
    );
  });

  it("scales the wave by the visible rail height, not the full content height", () => {
    // 可见高度 1604px → 半径 ≈ 225px：200px 距离仍在波浪内
    expect(getHistoryIndexWaveScale(0, 200, 1604)).toBeGreaterThan(1);
    // 可见高度 480px → 半径 ≈ 67px：200px 距离已在波浪外
    expect(getHistoryIndexWaveScale(0, 200, 480)).toBe(1);
    // 同一物理距离下，可见高度越大半径越大，刻度离波峰中心越近、缩放越大
    expect(getHistoryIndexWaveScale(0, 50, 1604)).toBeGreaterThan(
      getHistoryIndexWaveScale(0, 50, 480),
    );
  });

  it("merge 本地与索引完全同步时只保留索引条目", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [summaryEntry("a", 1), summaryEntry("b", 2), summaryEntry("c", 3)],
      loaded: [loadedEntry("a", 1), loadedEntry("b", 2), loadedEntry("c", 3)],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(merged.map((entry) => entry.sourceIndex)).toEqual([0, 1, 2]);
  });

  it("merge 索引滞后时把本地更新的消息追加到尾部", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [summaryEntry("a", 1), summaryEntry("b", 2)],
      loaded: [loadedEntry("a", 1), loadedEntry("b", 2), loadedEntry("c", 3)],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(merged[2]?.seqStart).toBe(3);
  });

  it("merge 对话进行中未确认的投影消息（无游标）保留在尾部", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [summaryEntry("a", 1), summaryEntry("b", 2)],
      loaded: [loadedEntry("a", 1), loadedEntry("b", 2), loadedEntry("proj-c")],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["a", "b", "proj-c"]);
  });

  it("merge 投影消息已被索引采用时不重复追加", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [summaryEntry("a", 1), summaryEntry("b", 2), summaryEntry("c", 3)],
      loaded: [loadedEntry("a", 1), loadedEntry("b", 2), loadedEntry("c")],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(merged).toHaveLength(3);
  });

  it("merge 切回会话时索引已含最新消息、本地尾部无游标也不重复", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [
        summaryEntry("a", 1),
        summaryEntry("b", 2),
        summaryEntry("c", 3),
        summaryEntry("d", 4),
      ],
      loaded: [loadedEntry("a", 1), loadedEntry("b", 2), loadedEntry("c", 3), loadedEntry("d")],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["a", "b", "c", "d"]);
    expect(merged).toHaveLength(4);
  });

  it("merge 旧历史无游标且已被索引采用时跳过，不会出现在尾部", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [
        summaryEntry("old-a", 1),
        summaryEntry("b", 2),
        summaryEntry("c", 3),
        summaryEntry("d", 4),
      ],
      loaded: [loadedEntry("old-a"), loadedEntry("b", 2), loadedEntry("c", 3), loadedEntry("d", 4)],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["old-a", "b", "c", "d"]);
    expect(merged.at(-1)?.id).toBe("d");
  });

  it("merge 索引为空时直接返回本地条目", () => {
    const merged = mergeConversationHistoryIndexEntries({
      summaries: [],
      loaded: [loadedEntry("a", 1), loadedEntry("proj-b")],
    });
    expect(merged.map((entry) => entry.id)).toEqual(["a", "proj-b"]);
  });

  it("按 8px 刻度密度缩放滚轮增量并限制单次最大位移", () => {
    expect(resolveHistoryIndexWheelDeltaPx({ deltaY: 0, deltaMode: 0, railHeight: 480 })).toBe(0);
    expect(
      resolveHistoryIndexWheelDeltaPx({ deltaY: Number.NaN, deltaMode: 0, railHeight: 480 }),
    ).toBe(0);
    // 典型 Windows 鼠标滚轮一格 100px 缩放后约 28px（约 3.5 轮）
    expect(
      resolveHistoryIndexWheelDeltaPx({ deltaY: -100, deltaMode: 0, railHeight: 480 }),
    ).toBeCloseTo(-100 * HISTORY_INDEX_WHEEL_SCALE);
    // 行模式（deltaMode=1）按 16px/行换算后再缩放
    expect(
      resolveHistoryIndexWheelDeltaPx({ deltaY: -3, deltaMode: 1, railHeight: 480 }),
    ).toBeCloseTo(-3 * 16 * HISTORY_INDEX_WHEEL_SCALE);
    // 单次超大滚轮或页模式（deltaMode=2）限制在轨道高度的 25%（120px）以内
    expect(resolveHistoryIndexWheelDeltaPx({ deltaY: -2000, deltaMode: 0, railHeight: 480 })).toBe(
      -120,
    );
    expect(resolveHistoryIndexWheelDeltaPx({ deltaY: -1, deltaMode: 2, railHeight: 480 })).toBe(
      -120,
    );
  });
});
