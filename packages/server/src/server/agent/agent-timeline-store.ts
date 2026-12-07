import { randomUUID } from "node:crypto";
import { buildConversationIndexCache } from "./agent-conversation-index.js";
import type { AgentTimelineItem } from "./agent-sdk-types.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
} from "./agent-timeline-store-types.js";

export interface SeedAgentTimelineOptions {
  items?: readonly AgentTimelineItem[];
  rows?: readonly AgentTimelineRow[];
  epoch?: string;
  nextSeq?: number;
  timestamp?: string;
}

interface TimelineRows {
  epoch: string;
  rows: readonly AgentTimelineRow[];
  nextSeq: number;
}
interface AgentTimelineState extends TimelineRows {
  revision: number;
  index?: ReturnType<typeof buildConversationIndexCache>;

  rows: AgentTimelineRow[];
}

const DEFAULT_TIMELINE_FETCH_LIMIT = 200;

function cloneRow(row: AgentTimelineRow): AgentTimelineRow {
  return { ...row };
}

interface FetchContext {
  state: TimelineRows;
  direction: NonNullable<AgentTimelineFetchOptions["direction"]>;
  limit: number;
  selectAll: boolean;
  cursor: AgentTimelineFetchOptions["cursor"];
  minSeq: number;
  maxSeq: number;
  window: { minSeq: number; maxSeq: number; nextSeq: number };
  copyRow: (row: AgentTimelineRow) => AgentTimelineRow;
}

function fetchTail(ctx: FetchContext): AgentTimelineFetchResult {
  const { state, direction, limit, selectAll, minSeq, window, copyRow } = ctx;
  const selected =
    selectAll || limit >= state.rows.length
      ? state.rows
      : state.rows.slice(state.rows.length - limit);
  return {
    epoch: state.epoch,
    direction,
    reset: false,
    staleCursor: false,
    gap: false,
    window,
    hasOlder: selected.length > 0 && selected[0].seq > minSeq,
    hasNewer: false,
    rows: selected.map(copyRow),
  };
}

function lowerBound(rows: readonly AgentTimelineRow[], seq: number, exclusive = false): number {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (rows[mid].seq < seq || (exclusive && rows[mid].seq === seq)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function fetchAfter(ctx: FetchContext): AgentTimelineFetchResult {
  const { state, direction, limit, selectAll, cursor, minSeq, maxSeq, window, copyRow } = ctx;
  const baseSeq = cursor?.seq ?? 0;
  const startIdx = lowerBound(state.rows, baseSeq, true);
  if (startIdx === state.rows.length) {
    return {
      epoch: state.epoch,
      direction,
      reset: false,
      staleCursor: false,
      gap: false,
      window,
      hasOlder: baseSeq >= minSeq,
      hasNewer: false,
      rows: [],
    };
  }

  const selected = selectAll
    ? state.rows.slice(startIdx)
    : state.rows.slice(startIdx, startIdx + limit);
  const lastSelected = selected[selected.length - 1];
  return {
    epoch: state.epoch,
    direction,
    reset: false,
    staleCursor: false,
    gap: false,
    window,
    hasOlder: selected[0].seq > minSeq,
    hasNewer: lastSelected !== null && lastSelected !== undefined && lastSelected.seq < maxSeq,
    rows: selected.map(copyRow),
  };
}

function fetchBefore(ctx: FetchContext): AgentTimelineFetchResult {
  const { state, direction, limit, selectAll, cursor, minSeq, window, copyRow } = ctx;
  const beforeSeq = cursor?.seq ?? state.nextSeq;
  const endExclusive = lowerBound(state.rows, beforeSeq);
  const selected = state.rows.slice(
    selectAll ? 0 : Math.max(0, endExclusive - limit),
    endExclusive,
  );
  return {
    epoch: state.epoch,
    direction,
    reset: false,
    staleCursor: false,
    gap: false,
    window,
    hasOlder: selected.length > 0 && selected[0].seq > minSeq,
    hasNewer: endExclusive < state.rows.length,
    rows: selected.map(copyRow),
  };
}

function fetchReset(
  ctx: FetchContext,
  flags: { staleCursor: boolean; gap: boolean },
): AgentTimelineFetchResult {
  const { state, direction, limit, selectAll, minSeq, window, copyRow } = ctx;
  const rows =
    selectAll || limit >= state.rows.length
      ? state.rows.map(copyRow)
      : state.rows.slice(state.rows.length - limit).map(copyRow);
  return {
    epoch: state.epoch,
    direction,
    reset: true,
    staleCursor: flags.staleCursor,
    gap: flags.gap,
    window,
    hasOlder: rows.length > 0 && rows[0].seq > minSeq,
    hasNewer: false,
    rows,
  };
}

export function selectTimelineRows(
  state: TimelineRows,
  options?: AgentTimelineFetchOptions,
  copyRow = cloneRow,
): AgentTimelineFetchResult {
  const direction = options?.direction ?? "tail";
  const requestedLimit = options?.limit;
  const limit =
    requestedLimit === undefined
      ? DEFAULT_TIMELINE_FETCH_LIMIT
      : Math.max(0, Math.floor(requestedLimit));
  const cursor = options?.cursor;
  const minSeq = state.rows.length ? state.rows[0].seq : 0;
  const maxSeq = state.rows.length ? state.rows[state.rows.length - 1].seq : 0;
  const selectAll = limit === 0;

  const window = {
    minSeq,
    maxSeq,
    nextSeq: state.nextSeq,
  };

  const ctx: FetchContext = {
    state,
    direction,
    limit,
    selectAll,
    cursor,
    minSeq,
    maxSeq,
    window,
    copyRow,
  };

  if (cursor && typeof cursor.epoch === "string" && cursor.epoch !== state.epoch) {
    return fetchReset(ctx, { staleCursor: true, gap: false });
  }

  if (direction === "after" && cursor && state.rows.length > 0 && cursor.seq < minSeq - 1) {
    return fetchReset(ctx, { staleCursor: false, gap: true });
  }

  if (state.rows.length === 0) {
    return {
      epoch: state.epoch,
      direction,
      reset: false,
      staleCursor: false,
      gap: false,
      window,
      hasOlder: false,
      hasNewer: false,
      rows: [],
    };
  }

  if (direction === "tail") {
    return fetchTail(ctx);
  }
  if (direction === "after") {
    return fetchAfter(ctx);
  }
  return fetchBefore(ctx);
}

export class InMemoryAgentTimelineStore {
  private readonly states = new Map<string, AgentTimelineState>();

  has(agentId: string): boolean {
    return this.states.has(agentId);
  }

  initialize(agentId: string, options?: SeedAgentTimelineOptions): void {
    const timestamp = options?.timestamp ?? new Date().toISOString();
    const rows = options?.rows?.length
      ? options.rows.map(cloneRow)
      : this.buildRowsFromItems(options?.items ?? [], options?.nextSeq ?? 1, timestamp);
    const nextSeq = options?.nextSeq ?? (rows.length ? rows[rows.length - 1].seq + 1 : 1);
    this.states.set(agentId, {
      revision: (this.states.get(agentId)?.revision ?? 0) + 1,
      epoch: options?.epoch ?? randomUUID(),
      rows,
      nextSeq,
    });
  }

  delete(agentId: string): void {
    this.states.delete(agentId);
  }

  getItems(agentId: string): AgentTimelineItem[] {
    return this.requireState(agentId).rows.map((row) => row.item);
  }

  getRows(agentId: string): AgentTimelineRow[] {
    return this.requireState(agentId).rows.map(cloneRow);
  }

  getSubmittedUserMessage(agentId: string, clientMessageId: string): AgentTimelineRow | null {
    const row = this.requireState(agentId).rows.find(
      (candidate) =>
        candidate.item.type === "user_message" &&
        candidate.item.clientMessageId === clientMessageId,
    );
    return row ? cloneRow(row) : null;
  }

  resolveProviderMessageId(agentId: string, messageId: string): string {
    for (const row of this.requireState(agentId).rows) {
      const item = row.item;
      if (
        item.type === "user_message" &&
        (item.messageId === messageId || item.clientMessageId === messageId)
      ) {
        return row.providerMessageId ?? item.messageId ?? messageId;
      }
    }
    // 导入历史可直接使用原生标识，不要求存在客户端消息映射。
    return messageId;
  }

  enrichSubmittedUserMessage(
    agentId: string,
    clientMessageId: string,
    providerMessageId: string,
  ): AgentTimelineRow | null {
    const state = this.requireState(agentId);
    const index = state.rows.findIndex(
      (candidate) =>
        candidate.item.type === "user_message" &&
        candidate.item.clientMessageId === clientMessageId,
    );
    const row = state.rows[index];
    if (!row || row.item.type !== "user_message") return null;
    const enriched: AgentTimelineRow = { ...row, providerMessageId };
    state.rows[index] = enriched;
    state.revision++;
    return cloneRow(enriched);
  }

  // 只供当前同步读取阶段；rows 是实时只读视图。
  getReadonlySnapshot(agentId: string) {
    const { epoch, revision, rows, nextSeq } = this.requireState(agentId);
    return {
      epoch,
      revision,
      rows: rows as readonly Readonly<AgentTimelineRow>[],
      window: { minSeq: rows[0]?.seq ?? 0, maxSeq: rows.at(-1)?.seq ?? 0, nextSeq },
    };
  }

  getConversationIndex(agentId: string, full: boolean) {
    const state = this.requireState(agentId);
    if (
      !state.index ||
      state.index.epoch !== state.epoch ||
      state.index.revision !== state.revision
    )
      state.index = buildConversationIndexCache(state.epoch, state.revision, state.rows);
    return full ? state.index.full : state.index.legacy;
  }

  getEpoch(agentId: string): string {
    return this.requireState(agentId).epoch;
  }

  fetch(agentId: string, options?: AgentTimelineFetchOptions): AgentTimelineFetchResult {
    const state = this.requireState(agentId);
    return selectTimelineRows(state, options);
  }

  append(
    agentId: string,
    item: AgentTimelineItem,
    options?: { timestamp?: string; providerMessageId?: string; turnId?: string },
  ): AgentTimelineRow {
    const state = this.requireState(agentId);
    const row: AgentTimelineRow = {
      seq: state.nextSeq,
      timestamp: options?.timestamp ?? new Date().toISOString(),
      item,
      ...(options?.turnId ? { turnId: options.turnId } : {}),
      ...(options?.providerMessageId ? { providerMessageId: options.providerMessageId } : {}),
    };
    state.nextSeq += 1;
    state.rows.push(row);
    state.revision++;
    return cloneRow(row);
  }

  getLastItem(agentId: string): AgentTimelineItem | null {
    const state = this.requireState(agentId);
    return state.rows[state.rows.length - 1]?.item ?? null;
  }

  getLastAssistantMessage(agentId: string): string | null {
    const rows = this.requireState(agentId).rows;
    const chunks: string[] = [];
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const item = rows[i].item;
      if (item.type !== "assistant_message") {
        if (chunks.length > 0) {
          break;
        }
        continue;
      }
      chunks.push(item.text);
    }

    if (chunks.length === 0) {
      return null;
    }

    return chunks.toReversed().join("");
  }

  private requireState(agentId: string): AgentTimelineState {
    const state = this.states.get(agentId);
    if (!state) {
      throw new Error(`Unknown agent '${agentId}'`);
    }
    return state;
  }

  private buildRowsFromItems(
    items: readonly AgentTimelineItem[],
    startSeq: number,
    timestamp: string,
  ): AgentTimelineRow[] {
    let nextSeq = startSeq;
    return items.map((item) => {
      const row: AgentTimelineRow = {
        seq: nextSeq,
        timestamp,
        item,
      };
      nextSeq += 1;
      return row;
    });
  }
}
