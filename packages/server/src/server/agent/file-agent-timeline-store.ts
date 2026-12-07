import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Logger } from "pino";
import { z } from "zod";

import { deduplicateIdenticalToolCallRows } from "./tool-snapshot-dedup.js";
import { writeCompactJsonFileAtomic } from "../atomic-file.js";
import type { AgentTimelineItem } from "./agent-sdk-types.js";
import { selectTimelineRows } from "./agent-timeline-store.js";
import { AgentTimelineItemPayloadSchema } from "@getpaseo/protocol/messages";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineSnapshot,
  AgentTimelineStore,
} from "./agent-timeline-store-types.js";

const TimelineSequenceSchema = z.number().int().positive();

const TimelineRowSchema: z.ZodType<AgentTimelineRow, unknown> = z.object({
  seq: TimelineSequenceSchema,
  timestamp: z.string(),
  item: AgentTimelineItemPayloadSchema,
  turnId: z.string().optional(),
  providerMessageId: z.string().optional(),
});

const TimelineDocumentSchema = z.object({
  version: z.literal(1),
  epoch: z.string(),
  nextSeq: TimelineSequenceSchema,
  rows: z.array(TimelineRowSchema),
  // Documents written before history completeness existed are intentionally incomplete.
  historyComplete: z.boolean().optional().default(false),
});

type TimelineDocument = z.infer<typeof TimelineDocumentSchema>;
const TimelineDeltaSchema = z.object({ epoch: z.string(), row: z.unknown() });

export interface FileAgentTimelineStoreOptions {
  logger?: Logger;
  maxCacheBytes?: number;
  maxCachedDocuments?: number;
  writeJson?: (filePath: string, value: unknown) => Promise<void>;
}

function cloneRow(row: AgentTimelineRow): AgentTimelineRow {
  return { ...row, item: structuredClone(row.item) };
}

function validateOrder(document: TimelineDocument): void {
  let previousSeq = 0;
  for (const row of document.rows) {
    if (row.seq <= previousSeq) {
      throw new Error("Timeline rows must have strictly increasing sequence numbers");
    }
    previousSeq = row.seq;
  }
  if (document.nextSeq <= previousSeq) {
    throw new Error("Timeline nextSeq must be greater than every row sequence number");
  }
}

function emptyDocument(): TimelineDocument {
  return { version: 1, epoch: randomUUID(), nextSeq: 1, rows: [], historyComplete: false };
}

function fileNameForAgent(agentId: string): string {
  return `agent-${Buffer.from(agentId, "utf8").toString("base64url")}.json`;
}

interface CachedDocument {
  document: TimelineDocument;
  seqIndex: Map<number, number>;
  bytes: number;
  baseExists: boolean;
  deltaBytes: number;
  deltaRows: number;
  compactBeforeAppend: boolean;
}

const MAX_DELTA_ROWS = 256;
const MAX_DELTA_BYTES = 2 * 1024 * 1024;
function seqIndex(rows: AgentTimelineRow[]) {
  return new Map(rows.map((row, i) => [row.seq, i]));
}
async function readOptional(file: string) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function isTruncatedDeltaLine(line: string, error: unknown): boolean {
  // appendFile 只会留下本格式的前缀；有换行的坏记录仍按损坏处理。
  const prefix = '{"epoch":';
  if (!(line.startsWith(prefix) || prefix.startsWith(line)) || !(error instanceof SyntaxError)) {
    return false;
  }
  if (/Unexpected end of JSON input|Unterminated string/.test(error.message)) return true;
  const position = /at position (\d+)/.exec(error.message);
  return position !== null && Number(position[1]) === line.length;
}

function replayDelta(document: TimelineDocument, delta: string | null) {
  if (!delta) return { deltaRows: 0, unfinishedTail: false };
  const unfinishedTail = !delta.endsWith("\n");
  const lines = delta.split("\n");
  if (!unfinishedTail) lines.pop();
  let deltaRows = 0;
  let lastSeq = document.rows.at(-1)?.seq ?? 0;
  for (const [index, line] of lines.entries()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      if (unfinishedTail && index === lines.length - 1 && isTruncatedDeltaLine(line, error)) break;
      throw error;
    }
    deltaRows++;
    const entry = TimelineDeltaSchema.parse(parsed);
    if (entry.epoch !== document.epoch) continue;
    const row = TimelineRowSchema.parse(entry.row);
    if (row.seq <= lastSeq) continue;
    document.rows.push(row);
    lastSeq = row.seq;
    document.nextSeq = Math.max(document.nextSeq, TimelineSequenceSchema.parse(row.seq + 1));
  }
  return { deltaRows, unfinishedTail };
}

export class FileAgentTimelineStore implements AgentTimelineStore {
  private readonly documents = new Map<string, CachedDocument>();
  private readonly loading = new Map<string, Promise<CachedDocument>>();
  private readonly mutationTails = new Map<string, Promise<void>>();
  private bytes = 0;
  private newest?: string;
  constructor(
    private readonly directory: string,
    private readonly options: FileAgentTimelineStoreOptions = {},
  ) {}
  async appendCommitted(
    agentId: string,
    item: AgentTimelineItem,
    options?: { timestamp?: string; turnId?: string },
  ): Promise<AgentTimelineRow> {
    return this.runMutation(agentId, async () => {
      const current = await this.getDocument(agentId);
      const row = cloneRow(
        TimelineRowSchema.parse({
          seq: current.document.nextSeq,
          timestamp: options?.timestamp ?? new Date().toISOString(),
          item,
          ...(options?.turnId ? { turnId: options.turnId } : {}),
        }),
      );
      await this.insert(agentId, current, [row]);
      return cloneRow(row);
    });
  }

  async fetchCommitted(
    agentId: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineFetchResult> {
    return selectTimelineRows((await this.getDocument(agentId)).document, options, cloneRow);
  }

  async getLatestCommittedSeq(agentId: string): Promise<number> {
    return (await this.getDocument(agentId)).document.rows.at(-1)?.seq ?? 0;
  }

  async getCommittedRows(agentId: string): Promise<AgentTimelineRow[]> {
    return (await this.getDocument(agentId)).document.rows.map(cloneRow);
  }

  async getCommittedSnapshot(agentId: string): Promise<AgentTimelineSnapshot> {
    const { document } = await this.getDocument(agentId);
    return { rows: document.rows.map(cloneRow), historyComplete: document.historyComplete };
  }

  async getLastItem(agentId: string): Promise<AgentTimelineItem | null> {
    const item = (await this.getDocument(agentId)).document.rows.at(-1)?.item;
    return item ? structuredClone(item) : null;
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    const rows = (await this.getDocument(agentId)).document.rows;
    const chunks: string[] = [];
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const item = rows[index]!.item;
      if (item.type !== "assistant_message") {
        if (chunks.length > 0) break;
        continue;
      }
      chunks.push(item.text);
    }
    return chunks.length > 0 ? chunks.toReversed().join("") : null;
  }

  async deleteAgent(agentId: string): Promise<void> {
    await this.runMutation(agentId, async () => {
      await this.loading.get(agentId);
      const file = this.filePath(agentId);
      await fs.rm(file, { force: true });
      this.evict(agentId);
      await fs.rm(this.deltaPath(file), { force: true });
    });
  }

  async release(agentId: string): Promise<void> {
    await this.runMutation(agentId, async () => {
      await this.loading.get(agentId);
      this.evict(agentId);
    });
  }

  async bulkInsert(agentId: string, rows: readonly AgentTimelineRow[]): Promise<void> {
    await this.runMutation(agentId, async () => {
      const current = await this.getDocument(agentId);
      const added = new Map<number, AgentTimelineRow>();
      for (const input of rows) {
        const row = TimelineRowSchema.parse(input);
        const i = current.seqIndex.get(row.seq);
        const prior = i === undefined ? added.get(row.seq) : current.document.rows[i];
        if (!prior) added.set(row.seq, cloneRow(row));
        else if (!isDeepStrictEqual(prior, row))
          throw new Error(`Conflicting timeline row sequence ${row.seq}`);
      }
      if (added.size) await this.insert(agentId, current, Array.from(added.values()));
    });
  }

  private async insert(id: string, current: CachedDocument, added: AgentTimelineRow[]) {
    const doc = current.document;
    const rows = [...doc.rows, ...added];
    const ordered = added.every(
      (r, i) => r.seq > (i ? added[i - 1].seq : (doc.rows.at(-1)?.seq ?? 0)),
    );
    if (!ordered) rows.sort((a, b) => a.seq - b.seq);
    const proposed = {
      ...doc,
      rows,
      nextSeq: TimelineSequenceSchema.parse(Math.max(doc.nextSeq, rows[rows.length - 1].seq + 1)),
    };
    if (
      ordered &&
      current.baseExists &&
      !this.options.writeJson &&
      !current.compactBeforeAppend &&
      current.deltaRows + added.length < MAX_DELTA_ROWS
    ) {
      const chunk = added.map((row) => JSON.stringify({ epoch: doc.epoch, row }) + "\n").join("");
      const bytes = Buffer.byteLength(chunk);
      if (current.deltaBytes + bytes < MAX_DELTA_BYTES) {
        await this.appendDelta(id, chunk, current);
        added.forEach((row, i) => current.seqIndex.set(row.seq, doc.rows.length + i));
        this.cache(id, {
          ...current,
          document: proposed,
          bytes: current.bytes + bytes,
          deltaRows: current.deltaRows + added.length,
          deltaBytes: current.deltaBytes + bytes,
        });
        return;
      }
    }
    await this.writeBase(
      id,
      proposed,
      current,
      ordered ? current.seqIndex : seqIndex(rows),
      ordered ? added : [],
    );
  }

  private async appendDelta(agentId: string, chunk: string, current: CachedDocument) {
    const file = this.deltaPath(this.filePath(agentId));
    try {
      await fs.appendFile(file, chunk);
    } catch (error) {
      // 即使系统只写入部分数据，也不能让后一次重试接在残行之后。
      try {
        if (current.deltaBytes) await fs.truncate(file, current.deltaBytes);
        else await fs.rm(file, { force: true });
      } catch (rollbackError) {
        current.compactBeforeAppend = true;
        this.logCleanupError(agentId, rollbackError);
      }
      throw error;
    }
  }

  async replaceCommittedSnapshot(id: string, snapshot: AgentTimelineSnapshot) {
    await this.runMutation(id, async () => {
      const current = await this.getDocument(id);
      const rows = snapshot.rows.map((row) => cloneRow(TimelineRowSchema.parse(row)));
      const proposed = {
        ...current.document,
        rows,
        historyComplete: snapshot.historyComplete,
        nextSeq: TimelineSequenceSchema.parse((rows.at(-1)?.seq ?? 0) + 1),
      };
      validateOrder(proposed);
      await this.writeBase(id, proposed, current, seqIndex(rows));
    });
  }

  async updateCommittedRow(id: string, input: AgentTimelineRow) {
    await this.runMutation(id, async () => {
      const current = await this.getDocument(id);
      const row = cloneRow(TimelineRowSchema.parse(input));
      const i = current.seqIndex.get(row.seq);
      if (i === undefined)
        throw new Error(`Cannot update missing timeline row sequence ${row.seq}`);
      const rows = current.document.rows.slice();
      rows[i] = row;
      await this.writeBase(id, { ...current.document, rows }, current, current.seqIndex);
    });
  }

  private async writeBase(
    id: string,
    document: TimelineDocument,
    current: CachedDocument,
    index: Map<number, number>,
    added: AgentTimelineRow[] = [],
  ) {
    // 撤回或去重可能移除尾行。旧日志还在时，新代际防止这些行再次回放。
    if (
      (current.deltaBytes > 0 || current.compactBeforeAppend) &&
      (document.rows.at(-1)?.seq ?? 0) < current.document.nextSeq - 1
    ) {
      document = { ...document, epoch: randomUUID() };
    }
    const file = this.filePath(id);
    let bytes: number;
    let compactBeforeAppend = false;
    if (this.options.writeJson) {
      bytes = Buffer.byteLength(JSON.stringify(document));
      await this.options.writeJson(file, document);
    } else {
      bytes = await writeCompactJsonFileAtomic(file, document);
      try {
        await fs.rm(this.deltaPath(file), { force: true });
      } catch (error) {
        // 基础文档已提交，旧日志不会被重放。清理成功前不可继续追加到旧日志。
        compactBeforeAppend = true;
        this.logCleanupError(id, error);
      }
    }
    added.forEach((row, i) => index.set(row.seq, document.rows.length - added.length + i));
    this.cache(id, {
      document,
      seqIndex: index,
      bytes,
      baseExists: true,
      deltaBytes: 0,
      deltaRows: 0,
      compactBeforeAppend,
    });
  }

  private logCleanupError(agentId: string, error: unknown) {
    if (this.options.logger) {
      this.options.logger.error({ err: error, agentId }, "Failed to clean up timeline delta");
    } else {
      console.error("Failed to clean up timeline delta for", agentId, error);
    }
  }

  private deltaPath(file: string) {
    return file.slice(0, -".json".length) + ".delta.jsonl";
  }
  private evict(id: string) {
    const current = this.documents.get(id);
    if (current) {
      this.bytes -= current.bytes;
      this.documents.delete(id);
    }
  }
  private cache(id: string, entry: CachedDocument) {
    this.newest = id;
    this.evict(id);
    this.documents.set(id, entry);
    this.bytes += entry.bytes;
    this.trim();
  }
  private trim() {
    for (const id of this.documents.keys()) {
      if (
        this.documents.size <= 1 ||
        (this.documents.size <= (this.options.maxCachedDocuments ?? 32) &&
          this.bytes <= (this.options.maxCacheBytes ?? 64 * 1024 * 1024))
      )
        break;
      if (this.mutationTails.has(id) || this.loading.has(id)) continue;
      // 最新访问项保留，即使较旧文档全在写入中。
      if (id === this.newest) break;
      this.evict(id);
    }
  }

  private async getDocument(id: string) {
    const cached = this.documents.get(id);
    if (cached) {
      this.cache(id, cached);
      return cached;
    }
    let load = this.loading.get(id);
    if (!load) {
      load = this.loadDocument(id)
        .then((entry) => {
          this.cache(id, entry);
          return entry;
        })
        .finally(() => {
          this.loading.delete(id);
          this.trim();
        });
      this.loading.set(id, load);
    }
    return load;
  }

  private async loadDocument(id: string): Promise<CachedDocument> {
    const file = this.filePath(id);
    const source = await readOptional(file);
    const document =
      source === null ? emptyDocument() : TimelineDocumentSchema.parse(JSON.parse(source));
    validateOrder(document);
    const delta = source === null ? null : await readOptional(this.deltaPath(file));
    const deltaBytes = Buffer.byteLength(delta ?? "");
    const { deltaRows, unfinishedTail } = replayDelta(document, delta);
    const lastSeq = document.rows.at(-1)?.seq ?? 0;
    const count = document.rows.length;
    document.rows = deduplicateIdenticalToolCallRows(document.rows);
    const entry = {
      document,
      seqIndex: seqIndex(document.rows),
      baseExists: source !== null,
      bytes: Buffer.byteLength(source ?? "") + deltaBytes,
      deltaRows,
      deltaBytes,
      compactBeforeAppend:
        unfinishedTail || (deltaRows > 0 && lastSeq > (document.rows.at(-1)?.seq ?? 0)),
    };
    if (count - document.rows.length >= 16 && !this.options.writeJson) {
      entry.compactBeforeAppend = true;
      void this.runMutation(id, async () => {
        await this.loading.get(id);
        if (this.documents.get(id) === entry)
          await this.writeBase(id, document, entry, entry.seqIndex);
      }).catch((error) => this.logCleanupError(id, error));
    }
    return entry;
  }

  private async runMutation<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTails.get(agentId) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.mutationTails.set(agentId, tail);
    void tail.finally(() => {
      if (this.mutationTails.get(agentId) === tail) {
        this.mutationTails.delete(agentId);
        this.trim();
      }
    });
    return result;
  }

  private filePath(agentId: string): string {
    return path.join(this.directory, fileNameForAgent(agentId));
  }
}
