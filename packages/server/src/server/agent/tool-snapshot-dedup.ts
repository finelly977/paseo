import { isDeepStrictEqual } from "node:util";
import type { AgentTimelineItem } from "./agent-sdk-types.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";

interface Entry {
  item: AgentTimelineItem;
  timestamp?: string;
  turnId?: string;
}
export const UNKNOWN_HISTORY_TIMESTAMP = "1970-01-01T00:00:00.000Z";

function hasTimestamp(entry: Entry) {
  return entry.timestamp !== undefined && entry.timestamp !== UNKNOWN_HISTORY_TIMESTAMP;
}

function metadataScore(entry: Entry) {
  return Number(entry.turnId !== undefined) + Number(hasTimestamp(entry));
}

function deduplicate<T extends Entry>(entries: readonly T[], keepRowPosition: boolean): T[] {
  const snapshotsByCall = new Map<string, Array<{ entry: T; index: number }>>();
  const kept: Array<T | undefined> = [];
  for (const entry of entries) {
    if (entry.item.type === "tool_call") {
      const callId = entry.item.callId;
      let snapshots = snapshotsByCall.get(callId);
      if (!snapshots) {
        snapshots = [];
        snapshotsByCall.set(callId, snapshots);
      }
      const match = snapshots.find((snapshot) =>
        isDeepStrictEqual(snapshot.entry.item, entry.item),
      );
      if (match) {
        const prior = match.entry;
        if (!keepRowPosition) {
          match.entry = {
            ...prior,
            ...(prior.turnId === undefined && entry.turnId !== undefined
              ? { turnId: entry.turnId }
              : {}),
            ...(!hasTimestamp(prior) && hasTimestamp(entry) ? { timestamp: entry.timestamp } : {}),
          };
          kept[match.index] = match.entry;
          continue;
        }
        if (metadataScore(entry) <= metadataScore(prior)) continue;
        kept[match.index] = undefined;
        match.entry = entry;
        match.index = kept.length;
      } else {
        snapshots.push({ entry, index: kept.length });
      }
    }
    kept.push(entry);
  }
  return kept.filter((entry) => entry !== undefined);
}

export function deduplicateIdenticalToolCallRows(rows: readonly AgentTimelineRow[]) {
  return deduplicate(rows, true);
}

export function deduplicateToolHistory<T extends Entry>(entries: readonly T[]) {
  return deduplicate(entries, false);
}

export function deduplicateToolItems(items: readonly AgentTimelineItem[]) {
  return deduplicateToolHistory(items.map((item) => ({ item }))).map((entry) => entry.item);
}
