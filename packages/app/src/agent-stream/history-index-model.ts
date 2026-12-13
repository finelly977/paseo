import { i18n } from "@/i18n/i18next";
import type { StreamItem } from "@/types/stream";

/** 波浪半径占可见轨道高度的比例：轨道内容再长也只按可见范围形成局部山峰。 */
const HISTORY_INDEX_WAVE_RADIUS_RATIO = 0.14;
/** 波浪半径下限，防止轨道过矮时山峰窄得只剩一根刻度。 */
const HISTORY_INDEX_WAVE_MIN_RADIUS_PX = 16;
const HISTORY_INDEX_WAVE_PEAK_SCALE = 2.75;

export function getStreamItemDomId(itemId: string): string {
  return `paseo-stream-item-${encodeURIComponent(itemId)}`;
}

export interface ConversationHistoryIndexEntry {
  id: string;
  title: string;
  preview: string;
  sourceIndex: number;
  seqStart?: number;
  messageId?: string;
  clientMessageId?: string;
  loadedId?: string;
  nativeTurnId?: string;
}

export function getHistoryIndexEntryKey(entry: ConversationHistoryIndexEntry): string {
  return entry.seqStart === undefined ? entry.id : `timeline-${entry.seqStart}`;
}

export function matchesHistoryIndexEntry(
  candidate: ConversationHistoryIndexEntry,
  target: ConversationHistoryIndexEntry,
): boolean {
  if (target.seqStart === undefined) return candidate.id === target.id;
  if (candidate.seqStart === undefined) return target.loadedId === candidate.id;
  return candidate.seqStart === target.seqStart;
}

export interface ConversationHistoryIndexSummary {
  messageId: string | null;
  clientMessageId: string | null;
  text: string;
  assistantPreview: string;
  seqStart: number;
}

function normalizePreviewText(text: string): string {
  let normalized = text.replace(/\r\n/g, "\n");
  normalized = normalized.replace(/^\s*```[^\n]*$/gm, "");
  normalized = normalized.replace(/^\s*~~~[^\n]*$/gm, "");
  normalized = normalized.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  normalized = normalized.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  normalized = normalized.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  normalized = normalized.replace(/^\s{0,3}>+\s?/gm, "");
  normalized = normalized.replace(/^\s{0,3}(?:[*+-]|\d+\.)\s+/gm, "");
  normalized = normalized.replace(/`([^`]+)`/g, "$1");
  normalized = normalized.replace(/\*\*([^*]+)\*\*/g, "$1");
  normalized = normalized.replace(/__([^_]+)__/g, "$1");
  normalized = normalized.replace(/\*([^*\n]+)\*/g, "$1");
  normalized = normalized.replace(/_([^_\n]+)_/g, "$1");
  normalized = normalized.replace(/~~([^~]+)~~/g, "$1");
  return normalized.replace(/\s+/g, " ").trim();
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function getUserTitle(item: Extract<StreamItem, { kind: "user_message" }>): string {
  const firstLine = item.text.split(/\r?\n/u).find((line) => line.trim().length > 0) ?? "";
  return (
    truncate(normalizePreviewText(firstLine), 72) || i18n.t("agentStream.historyIndex.untitled")
  );
}

function getTurnPreview(items: readonly StreamItem[], userIndex: number): string {
  const parts: string[] = [];
  for (let index = userIndex + 1; index < items.length; index += 1) {
    const item = items[index];
    if (item?.kind === "user_message") {
      break;
    }
    if (item?.kind === "assistant_message" && item.text.trim()) {
      parts.push(normalizePreviewText(item.text));
      if (parts.join(" ").length >= 220) {
        break;
      }
    }
  }
  return truncate(parts.join(" ").trim(), 220);
}

export function buildConversationHistoryIndex(
  items: readonly StreamItem[],
): ConversationHistoryIndexEntry[] {
  const entries: ConversationHistoryIndexEntry[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item?.kind !== "user_message") {
      continue;
    }
    entries.push({
      id: item.id,
      title: getUserTitle(item),
      preview: getTurnPreview(items, index),
      sourceIndex: index,
      ...(item.messageId ? { messageId: item.messageId } : {}),
      ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
      ...(item.timelineCursor ? { seqStart: item.timelineCursor.seq } : {}),
      ...(item.nativeTurnId !== undefined ? { nativeTurnId: item.nativeTurnId } : {}),
    });
  }
  return entries;
}

function findLatestEntryAtOrBeforeSeq(
  sequencedEntries: readonly ConversationHistoryIndexEntry[],
  seq: number,
): ConversationHistoryIndexEntry | undefined {
  let low = 0;
  let high = sequencedEntries.length - 1;
  let best: ConversationHistoryIndexEntry | undefined;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const candidate = sequencedEntries[mid];
    if (candidate && candidate.seqStart !== undefined && candidate.seqStart <= seq) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function indexEntriesForOwnership(entries: readonly ConversationHistoryIndexEntry[]) {
  const entriesBySeq = new Map<number, ConversationHistoryIndexEntry>();
  const entriesByLoadedId = new Map<string, ConversationHistoryIndexEntry>();
  const entriesById = new Map<string, ConversationHistoryIndexEntry>();
  const sequencedEntries: ConversationHistoryIndexEntry[] = [];

  for (const entry of entries) {
    if (entry.seqStart !== undefined) {
      entriesBySeq.set(entry.seqStart, entry);
      sequencedEntries.push(entry);
    }
    if (entry.loadedId) {
      entriesByLoadedId.set(entry.loadedId, entry);
    }
    if (entry.loadedId || entry.seqStart === undefined || !entriesById.has(entry.id)) {
      entriesById.set(entry.id, entry);
    }
  }
  sequencedEntries.sort((a, b) => (a.seqStart ?? 0) - (b.seqStart ?? 0));

  const matchUserEntry = (item: StreamItem): ConversationHistoryIndexEntry | undefined => {
    if (item.timelineCursor?.seq !== undefined) {
      const bySeq = entriesBySeq.get(item.timelineCursor.seq);
      if (bySeq) return bySeq;
    }
    return entriesByLoadedId.get(item.id) ?? entriesById.get(item.id);
  };

  return { matchUserEntry, sequencedEntries };
}

function resolveFallbackLeadingOwner(
  items: readonly StreamItem[],
  entries: readonly ConversationHistoryIndexEntry[],
  matchUserEntry: (item: StreamItem) => ConversationHistoryIndexEntry | undefined,
): ConversationHistoryIndexEntry | undefined {
  let firstMatchedEntryIndex = -1;
  for (const item of items) {
    if (item.kind !== "user_message") continue;
    const matched = matchUserEntry(item);
    if (matched) {
      firstMatchedEntryIndex = entries.indexOf(matched);
      break;
    }
  }
  if (firstMatchedEntryIndex > 0) {
    return entries[firstMatchedEntryIndex - 1];
  }
  if (firstMatchedEntryIndex < 0) {
    return entries[entries.length - 1];
  }
  return undefined;
}

/** 用户气泡被虚拟化卸载或首屏仅加载长回合尾部时，当前可见正文仍归属所属轮次刻度。 */
export function buildHistoryIndexItemOwners(
  items: readonly StreamItem[],
  entries: readonly ConversationHistoryIndexEntry[],
): Map<string, ConversationHistoryIndexEntry> {
  const owners = new Map<string, ConversationHistoryIndexEntry>();
  if (items.length === 0 || entries.length === 0) {
    return owners;
  }

  const { matchUserEntry, sequencedEntries } = indexEntriesForOwnership(entries);
  const fallbackLeadingOwner = resolveFallbackLeadingOwner(items, entries, matchUserEntry);

  let current: ConversationHistoryIndexEntry | undefined;
  for (const item of items) {
    if (item.kind === "user_message") {
      current = matchUserEntry(item) ?? current;
    }
    const seqOwner =
      !current && item.timelineCursor?.seq !== undefined
        ? findLatestEntryAtOrBeforeSeq(sequencedEntries, item.timelineCursor.seq)
        : undefined;
    const owner = current ?? seqOwner ?? fallbackLeadingOwner;
    if (owner) {
      owners.set(item.id, owner);
    }
  }
  return owners;
}

export function buildConversationHistoryIndexFromSummaries(
  summaries: readonly ConversationHistoryIndexSummary[],
): ConversationHistoryIndexEntry[] {
  return summaries.map((summary, index) => ({
    id: summary.messageId ?? summary.clientMessageId ?? `timeline-user-${summary.seqStart}`,
    title:
      truncate(normalizePreviewText(summary.text.split(/\r?\n/u)[0] ?? ""), 72) ||
      i18n.t("agentStream.historyIndex.untitled"),
    preview: truncate(normalizePreviewText(summary.assistantPreview), 220),
    sourceIndex: index,
    seqStart: summary.seqStart,
    ...(summary.messageId ? { messageId: summary.messageId } : {}),
    ...(summary.clientMessageId ? { clientMessageId: summary.clientMessageId } : {}),
  }));
}

const historyAliases = (entry: ConversationHistoryIndexEntry) =>
  new Set([
    entry.id,
    ...(entry.messageId ? [entry.messageId] : []),
    ...(entry.clientMessageId ? [entry.clientMessageId] : []),
  ]);

function indexUnsequencedHistory(
  summaries: readonly ConversationHistoryIndexEntry[],
  loaded: readonly ConversationHistoryIndexEntry[],
) {
  const summaryAliasCount = new Map<string, number>();
  for (const entry of summaries) {
    for (const alias of historyAliases(entry))
      summaryAliasCount.set(alias, (summaryAliasCount.get(alias) ?? 0) + 1);
  }
  const unsequencedByAlias = new Map<string, ConversationHistoryIndexEntry[]>();
  for (const entry of loaded) {
    if (entry.seqStart !== undefined) continue;
    for (const alias of historyAliases(entry)) {
      const matches = unsequencedByAlias.get(alias) ?? [];
      matches.push(entry);
      unsequencedByAlias.set(alias, matches);
    }
  }
  return { summaryAliasCount, unsequencedByAlias };
}

function matchHistoryIndexSummaries(params: {
  summaries: readonly ConversationHistoryIndexEntry[];
  loaded: readonly ConversationHistoryIndexEntry[];
}) {
  const loadedBySeq = new Map(
    params.loaded.flatMap((entry) =>
      entry.seqStart === undefined ? [] : ([[entry.seqStart, entry]] as const),
    ),
  );
  const indexed: ConversationHistoryIndexEntry[] = [];
  const { summaryAliasCount, unsequencedByAlias } = indexUnsequencedHistory(
    params.summaries,
    params.loaded,
  );
  const adopted = new Map<ConversationHistoryIndexEntry, number>();
  for (const entry of params.summaries) {
    let loaded = entry.seqStart === undefined ? undefined : loadedBySeq.get(entry.seqStart);
    if (!loaded) {
      for (const alias of historyAliases(entry)) {
        const matches = unsequencedByAlias.get(alias);
        if (
          summaryAliasCount.get(alias) === 1 &&
          matches?.length === 1 &&
          !adopted.has(matches[0])
        ) {
          loaded = matches[0];
          break;
        }
      }
    }
    if (loaded) adopted.set(loaded, indexed.length);
    indexed.push(loaded ? { ...entry, id: loaded.id, loadedId: loaded.id } : entry);
  }
  return { indexed, adopted };
}

/** 原生分页与规范增量的覆盖范围不同，用双方都能定位的消息对齐顺序。 */
export function mergeConversationHistoryIndexEntries(params: {
  summaries: readonly ConversationHistoryIndexEntry[];
  loaded: readonly ConversationHistoryIndexEntry[];
}): ConversationHistoryIndexEntry[] {
  if (params.summaries.length === 0) {
    return params.loaded.map((entry, sourceIndex) => Object.assign({}, entry, { sourceIndex }));
  }
  const { indexed, adopted } = matchHistoryIndexSummaries(params);
  const newestIndexedSeq = indexed.at(-1)?.seqStart ?? -1;
  const indexedIds = new Set(indexed.map((entry) => entry.id));

  // 从尾部往前归并：服务端可能只有最近几轮，早于匹配点的原生消息不能排到它们后面。
  const reversed: ConversationHistoryIndexEntry[] = [];
  let nextSummary = indexed.length - 1;
  let insideIndexedRange = false;
  for (let i = params.loaded.length - 1; i >= 0; i--) {
    const entry = params.loaded[i];
    if (entry.seqStart !== undefined && entry.seqStart <= newestIndexedSeq) {
      insideIndexedRange = true;
    }
    const matched = adopted.get(entry);
    if (matched !== undefined) {
      while (nextSummary >= matched) reversed.push(indexed[nextSummary--]);
    } else if (entry.seqStart !== undefined) {
      if (entry.seqStart > newestIndexedSeq) reversed.push(entry);
    } else if (
      !indexedIds.has(entry.id) &&
      (entry.nativeTurnId !== undefined || !insideIndexedRange)
    ) {
      // 原生页没有规范游标；其他无游标项仍只接纳尾部尚未确认的输入。
      reversed.push(entry);
    }
  }
  while (nextSummary >= 0) reversed.push(indexed[nextSummary--]);
  const ordered: ConversationHistoryIndexEntry[] = [];
  for (let i = reversed.length - 1; i >= 0; i--) {
    ordered.push({ ...reversed[i], sourceIndex: ordered.length });
  }
  return ordered;
}

/** 相邻刻度的固定像素间距：与历史条数无关，短会话也保持紧凑。 */
export const HISTORY_INDEX_MARKER_PITCH = 8;
export const HISTORY_INDEX_MAX_HEIGHT = 480;
/**
 * 轨道刻度间距仅 8px，浏览器默认每格滚轮（约 100px）会一次跨过 12 轮以上。
 * 按比例缩放滚轮增量并限制单次最大位移，使每次上滑都能精细停留在临近轮次。
 */
export const HISTORY_INDEX_WHEEL_SCALE = 0.28;
const HISTORY_INDEX_WHEEL_LINE_PX = 16;
const HISTORY_INDEX_WHEEL_MIN_CAP_TURNS = 6;
const HISTORY_INDEX_WHEEL_MAX_RAIL_RATIO = 0.25;

export function resolveHistoryIndexWheelDeltaPx(input: {
  deltaY: number;
  deltaMode: number;
  railHeight: number;
}): number {
  if (!Number.isFinite(input.deltaY) || input.deltaY === 0) {
    return 0;
  }
  let rawPx = input.deltaY;
  if (input.deltaMode === 1) {
    rawPx = input.deltaY * HISTORY_INDEX_WHEEL_LINE_PX;
  } else if (input.deltaMode === 2) {
    rawPx = input.deltaY * Math.max(input.railHeight, HISTORY_INDEX_MARKER_PITCH);
  }
  const scaled = rawPx * HISTORY_INDEX_WHEEL_SCALE;
  const maxStep = Math.max(
    HISTORY_INDEX_MARKER_PITCH * HISTORY_INDEX_WHEEL_MIN_CAP_TURNS,
    input.railHeight * HISTORY_INDEX_WHEEL_MAX_RAIL_RATIO,
  );
  return Math.max(-maxStep, Math.min(maxStep, scaled));
}

interface HistoryIndexWindow {
  start: number;
  end: number;
}

export function resolveHistoryIndexWindow(input: {
  entryCount: number;
  scrollTop: number;
  railHeight: number;
}): HistoryIndexWindow {
  if (input.railHeight <= 0 || input.entryCount === 0) return { start: 0, end: 0 };
  const overscan = 8;
  const start = Math.max(0, Math.floor(input.scrollTop / HISTORY_INDEX_MARKER_PITCH) - overscan);
  const end = Math.min(
    input.entryCount,
    Math.ceil((input.scrollTop + input.railHeight) / HISTORY_INDEX_MARKER_PITCH) + overscan,
  );
  return { start: Math.min(start, end), end };
}

export interface HistoryIndexRailLayout {
  markerCount: number;
  markerPitch: number;
  railHeight: number;
  contentHeight: number;
  railTop: number;
}

/**
 * 刻度间距固定，索引过长时由视图在固定最大高度内滚动，不压缩刻度，也不丢弃任何一轮对话。
 */
export function resolveHistoryIndexRailLayout(input: {
  entryCount: number;
  availableHeight: number;
  markerHeight: number;
}): HistoryIndexRailLayout {
  if (input.entryCount <= 0 || input.availableHeight <= 0) {
    return { markerCount: 0, markerPitch: 0, railHeight: 0, contentHeight: 0, railTop: 0 };
  }
  const markerCount = input.entryCount;
  const markerPitch = markerCount === 1 ? 0 : HISTORY_INDEX_MARKER_PITCH;
  const contentHeight = (markerCount - 1) * markerPitch + input.markerHeight;
  const railHeight = Math.min(input.availableHeight, HISTORY_INDEX_MAX_HEIGHT, contentHeight);
  return {
    markerCount,
    markerPitch,
    railHeight,
    contentHeight,
    // 居中偏移也取整，避免容器原点的小数像素让所有整数刻度重新落到半像素上。
    railTop: Math.round((input.availableHeight - railHeight) / 2),
  };
}

/**
 * 刻度与指针的距离按内容像素计算，但波浪半径只由可见轨道高度决定。
 * 轨道可滚动时内容高度远大于可见高度，若半径按全部内容比例计算，
 * 可见区域会被整体压进同一个波浪里，山峰动画因此不可见。
 */
export function getHistoryIndexWaveScale(
  markerOffsetPx: number,
  pointerOffsetPx: number | null,
  visiblePixelHeight: number,
): number {
  if (pointerOffsetPx === null || visiblePixelHeight <= 0) {
    return 1;
  }
  const distancePx = Math.abs(markerOffsetPx - pointerOffsetPx);
  const radiusPx = Math.max(
    HISTORY_INDEX_WAVE_MIN_RADIUS_PX,
    visiblePixelHeight * HISTORY_INDEX_WAVE_RADIUS_RATIO,
  );
  if (distancePx >= radiusPx) {
    return 1;
  }
  const normalizedDistance = distancePx / radiusPx;
  const influence = (Math.cos(normalizedDistance * Math.PI) + 1) / 2;
  return 1 + (HISTORY_INDEX_WAVE_PEAK_SCALE - 1) * influence;
}
