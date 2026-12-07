import { promises as fs } from "node:fs";
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeJsonFileAtomic } from "../atomic-file.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentStorage } from "./agent-storage.js";
import { FileAgentTimelineStore } from "./file-agent-timeline-store.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";

const user = (text: string) => ({ type: "user_message" as const, text });

const directories: string[] = [];
const timestamp = "2026-01-01T00:00:00.000Z";
const userRow = (seq: number): AgentTimelineRow => ({ seq, timestamp, item: user(String(seq)) });

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function storeDirectory(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-timeline-"));
  directories.push(dir);
  return dir;
}

function deltaPath(directory: string, agentId = "agent"): string {
  return filePath(directory, agentId).replace(/\.json$/, ".delta.jsonl");
}

function filePath(directory: string, agentId: string): string {
  return path.join(directory, `agent-${Buffer.from(agentId, "utf8").toString("base64url")}.json`);
}

function document(rows: AgentTimelineRow[], nextSeq: number) {
  return { version: 1, epoch: "epoch-1", nextSeq, rows };
}

describe("FileAgentTimelineStore", () => {
  it("只追加日志，重载后仍可按稀疏序号取页，乱序插入和更新压实基础文件", async () => {
    const directory = await storeDirectory();
    const store = new FileAgentTimelineStore(directory);
    const base = filePath(directory, "agent");
    const delta = deltaPath(directory);
    await store.bulkInsert("agent", [userRow(1)]);
    const original = await readFile(base, "utf8");
    expect(original).not.toContain("\n");
    await store.bulkInsert("agent", [userRow(3), userRow(6)]);
    expect(await readFile(base, "utf8")).toBe(original);
    expect(
      (await readFile(delta, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).row.seq),
    ).toEqual([3, 6]);
    const reopened = new FileAgentTimelineStore(directory);
    const { epoch } = await reopened.fetchCommitted("agent", { limit: 1 });
    const page = await reopened.fetchCommitted("agent", {
      direction: "after",
      cursor: { epoch, seq: 2 },
      limit: 1,
    });
    expect(page.rows).toEqual([userRow(3)]);
    Object.assign(page.rows[0].item, { text: "changed" });
    expect(
      (
        await reopened.fetchCommitted("agent", {
          direction: "before",
          cursor: { epoch, seq: 6 },
          limit: 1,
        })
      ).rows,
    ).toEqual([userRow(3)]);

    await reopened.bulkInsert("agent", [userRow(4), userRow(2)]);
    await expect(readFile(delta, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await reopened.bulkInsert("agent", [userRow(7)]);
    await reopened.updateCommittedRow("agent", { ...userRow(7), turnId: "turn-7" });
    expect(
      (await new FileAgentTimelineStore(directory).getCommittedRows("agent")).map((row) => [
        row.seq,
        row.turnId,
      ]),
    ).toEqual([
      [1, undefined],
      [2, undefined],
      [3, undefined],
      [4, undefined],
      [6, undefined],
      [7, "turn-7"],
    ]);
    await reopened.bulkInsert("agent", [userRow(8)]);
    await reopened.deleteAgent("agent");
    expect(await readdir(directory)).toEqual([]);
  });

  it.each(["rows", "bytes"])("日志达到 %s 阈值时原子压实", async (threshold) => {
    const directory = await storeDirectory();
    const store = new FileAgentTimelineStore(directory);
    await store.bulkInsert("agent", [userRow(1)]);
    await store.bulkInsert(
      "agent",
      Array.from({ length: 255 }, (_, i) => userRow(i + 2)),
    );
    expect(await readdir(directory)).toContain(path.basename(deltaPath(directory)));
    const last = {
      ...userRow(257),
      item: user(threshold === "rows" ? "257" : "a".repeat(2 * 1024 * 1024)),
    };
    if (threshold === "bytes") {
      // 先压实行数，再单独验证一行超过字节阈值。
      await store.updateCommittedRow("agent", userRow(1));
    }
    await store.bulkInsert("agent", [last]);
    await expect(readFile(deltaPath(directory), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (await new FileAgentTimelineStore(directory).fetchCommitted("agent", { limit: 1 })).rows,
    ).toEqual([last]);
  });

  it("只忽略最后一条未完成日志，重写后不保留残行或撤回前的旧代际", async () => {
    const directory = await storeDirectory();
    const store = new FileAgentTimelineStore(directory);
    await store.bulkInsert("agent", [userRow(1)]);
    await store.bulkInsert("agent", [userRow(2)]);
    const delta = deltaPath(directory);
    const oldLog = await readFile(delta, "utf8");
    const partial = oldLog.trimEnd().slice(0, -5);
    await appendFile(delta, partial);
    const reopened = new FileAgentTimelineStore(directory);
    expect(await reopened.getCommittedRows("agent")).toEqual([userRow(1), userRow(2)]);
    await reopened.bulkInsert("agent", [userRow(3)]);
    await expect(readFile(delta, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    await reopened.bulkInsert("agent", [userRow(4), userRow(5)]);
    const staleLog = await readFile(delta, "utf8");
    await reopened.replaceCommittedSnapshot("agent", { rows: [userRow(1)], historyComplete: true });
    // 模拟基础文件提交后、删除日志前进程退出。
    await writeFile(delta, staleLog);
    expect(await new FileAgentTimelineStore(directory).getCommittedRows("agent")).toEqual([
      userRow(1),
    ]);
    await writeFile(delta, partial + "\n");
    await expect(new FileAgentTimelineStore(directory).getCommittedRows("agent")).rejects.toThrow(
      SyntaxError,
    );
  });

  it("增量按最后一行序号接续，不覆盖基础文件保留的 nextSeq", async () => {
    const directory = await storeDirectory();
    await writeJsonFileAtomic(filePath(directory, "agent"), document([userRow(1)], 100));
    const store = new FileAgentTimelineStore(directory);
    await store.bulkInsert("agent", [userRow(2), userRow(8)]);
    expect((await readFile(deltaPath(directory), "utf8")).trimEnd().split("\n")).toHaveLength(2);
    const reopened = new FileAgentTimelineStore(directory);
    const { window, rows } = await reopened.fetchCommitted("agent", { limit: 0 });
    expect(rows).toEqual([userRow(1), userRow(2), userRow(8)]);
    expect(window.nextSeq).toBe(100);
  });

  it("追加部分落盘失败时回滚，重试沿用原来的序号", async () => {
    const directory = await storeDirectory();
    const store = new FileAgentTimelineStore(directory);
    await store.bulkInsert("agent", [userRow(1)]);
    await store.bulkInsert("agent", [userRow(2)]);
    const delta = deltaPath(directory);
    const prior = await readFile(delta, "utf8");
    const originalAppend = fs.appendFile;
    vi.spyOn(fs, "appendFile").mockImplementationOnce(async (file) => {
      await originalAppend(file, '{"epoch":');
      throw new Error("disk full");
    });
    await expect(store.bulkInsert("agent", [userRow(3)])).rejects.toThrow("disk full");
    expect(await readFile(delta, "utf8")).toBe(prior);
    expect(await store.getLatestCommittedSeq("agent")).toBe(2);
    await expect(store.appendCommitted("agent", user("saved"))).resolves.toMatchObject({ seq: 3 });
    expect(await new FileAgentTimelineStore(directory).getLatestCommittedSeq("agent")).toBe(3);
  });

  it.each([{ maxCachedDocuments: 2 }, { maxCacheBytes: 400 }])(
    "缓存按 LRU 淘汰空闲文档：%j",
    async (options) => {
      const directory = await storeDirectory();
      const store = new FileAgentTimelineStore(directory, options);
      await store.bulkInsert("a", [userRow(1)]);
      await store.bulkInsert("b", [userRow(1)]);
      await store.getCommittedRows("a");
      await store.bulkInsert("c", [userRow(1)]);
      for (const id of ["a", "b", "c"]) {
        await writeJsonFileAtomic(filePath(directory, id), document([userRow(9)], 10));
      }
      expect(await store.getLatestCommittedSeq("c")).toBe(1);
      expect(await store.getLatestCommittedSeq("a")).toBe(1);
      expect(await store.getLatestCommittedSeq("b")).toBe(9);
    },
  );

  it("LRU 超限时不淘汰正在写入的文档，并在写入完成后恢复上限", async () => {
    const directory = await storeDirectory();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const aFile = filePath(directory, "a");
    const store = new FileAgentTimelineStore(directory, {
      maxCachedDocuments: 1,
      writeJson: async (file, value) => {
        if (file === aFile) {
          entered.resolve();
          await release.promise;
        }
        await writeJsonFileAtomic(file, value);
      },
    });
    const write = store.bulkInsert("a", [userRow(1)]);
    try {
      await entered.promise;
      await store.bulkInsert("b", [userRow(1)]);
      await writeJsonFileAtomic(aFile, document([userRow(9)], 10));
      // 即使磁盘文件变化，仍读取写入开始时的已提交视图，而不会淘汰并重载。
      expect(await store.getLatestCommittedSeq("a")).toBe(0);
    } finally {
      release.resolve();
      await write;
    }
    await writeJsonFileAtomic(filePath(directory, "b"), document([userRow(9)], 10));
    expect(await store.getLatestCommittedSeq("b")).toBe(9);
  });

  it("加载时异步清理完全重复的工具记录，不重新编号或截断文件编辑内容", async () => {
    const directory = await storeDirectory();
    const item: AgentTimelineRow["item"] = {
      type: "tool_call",
      callId: "edit-1",
      name: "edit",
      status: "completed",
      error: null,
      detail: {
        type: "edit",
        filePath: "a.ts",
        oldString: "old".repeat(20_000),
        newString: "new".repeat(20_000),
      },
    };
    const duplicates: AgentTimelineRow[] = Array.from({ length: 17 }, (_, i) => ({
      seq: i + 2,
      timestamp: new Date(0).toISOString(),
      item,
    }));
    const running: AgentTimelineRow = { seq: 1, timestamp, item: { ...item, status: "running" } };
    const preferred = { seq: 22, timestamp, turnId: "turn", item };
    const base = filePath(directory, "agent");
    await writeJsonFileAtomic(base, document([running, ...duplicates, preferred], 30));
    const store = new FileAgentTimelineStore(directory);
    const window = await store.fetchCommitted("agent", { limit: 0 });
    expect(window.rows).toEqual([running, preferred]);
    expect(window.window.nextSeq).toBe(30);
    await store.release("agent"); // 等待异步压实经过同一写入队列。
    expect(JSON.parse(await readFile(base, "utf8"))).toMatchObject({
      nextSeq: 30,
      rows: [running, preferred],
    });
    await expect(store.appendCommitted("agent", user("later"))).resolves.toMatchObject({ seq: 30 });
  });

  it("释放等待在途写入完成后再清除文档缓存", async () => {
    const directory = await storeDirectory();
    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const store = new FileAgentTimelineStore(directory, {
      writeJson: async (file, value) => {
        started.resolve();
        await held.promise;
        await writeJsonFileAtomic(file, value);
      },
    });
    const write = store.appendCommitted("agent", user("在途写入"));
    await started.promise;
    let released = false;
    const release = store.release("agent").then(() => {
      released = true;
      return undefined;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    held.resolve();
    await Promise.all([write, release]);
    expect(
      (await new FileAgentTimelineStore(directory).getCommittedRows("agent")).map(
        (row) => row.item,
      ),
    ).toEqual([user("在途写入")]);
  });
  it("释放缓存保留磁盘历史，下次读取重新载入原子文档", async () => {
    const directory = await storeDirectory();
    const store = new FileAgentTimelineStore(directory);
    await store.appendCommitted("agent", user("释放前"));
    await store.release("agent");
    const disk = await new FileAgentTimelineStore(directory).getCommittedSnapshot("agent");
    expect(disk.rows.map((row) => row.item)).toEqual([user("释放前")]);
    await writeJsonFileAtomic(filePath(directory, "agent"), {
      version: 1,
      epoch: "reloaded-epoch",
      nextSeq: 2,
      historyComplete: true,
      rows: [{ seq: 1, timestamp: "2026-01-01T00:00:00.000Z", item: user("磁盘已更新") }],
    });
    expect((await store.getCommittedRows("agent")).map((row) => row.item)).toEqual([
      user("磁盘已更新"),
    ]);
  });

  it("loads a missing agent file as an empty timeline", async () => {
    const store = new FileAgentTimelineStore(await storeDirectory());
    expect(await store.getCommittedRows("agent")).toEqual([]);
  });

  it("loads legacy rows without turnId", async () => {
    const directory = await storeDirectory();
    await writeJsonFileAtomic(
      filePath(directory, "agent"),
      document([{ seq: 1, timestamp: "2026-01-01T00:00:00.000Z", item: user("old") }], 2),
    );

    expect(
      (await new FileAgentTimelineStore(directory).getCommittedRows("agent"))[0]?.turnId,
    ).toBeUndefined();
  });

  it("treats existing rows as incomplete until an atomic history snapshot commits", async () => {
    const directory = await storeDirectory();
    const store = new FileAgentTimelineStore(directory);
    const row = { seq: 1, timestamp: "2026-01-01T00:00:00.000Z", item: user("old") };

    await store.bulkInsert("agent", [row]);
    expect((await store.getCommittedSnapshot("agent")).historyComplete).toBe(false);

    await store.replaceCommittedSnapshot("agent", { rows: [row], historyComplete: true });
    expect(await new FileAgentTimelineStore(directory).getCommittedSnapshot("agent")).toEqual({
      rows: [row],
      historyComplete: true,
    });
  });

  it("round-trips supplied canonical rows without changing sequence or identity", async () => {
    const directory = await storeDirectory();
    const row: AgentTimelineRow = {
      seq: 7,
      timestamp: "2026-01-01T00:00:00.000Z",
      item: { type: "user_message", text: "hello", clientMessageId: "hello-client" },
      turnId: "turn-1",
      providerMessageId: "provider-hello",
    };

    await new FileAgentTimelineStore(directory).bulkInsert("agent", [row]);
    const reopened = new FileAgentTimelineStore(directory);
    expect(await reopened.getCommittedRows("agent")).toEqual([row]);
    expect((await reopened.fetchCommitted("agent", { limit: 0 })).window.nextSeq).toBe(8);
  });

  it("treats duplicate supplied rows as idempotent and rejects conflicting sequence reuse", async () => {
    const directory = await storeDirectory();
    let writeCount = 0;
    const store = new FileAgentTimelineStore(directory, {
      writeJson: async (file, value) => {
        writeCount += 1;
        await writeJsonFileAtomic(file, value);
      },
    });
    const row: AgentTimelineRow = {
      seq: 3,
      timestamp: "2026-01-01T00:00:00.000Z",
      item: user("hello"),
      providerMessageId: "provider-hello",
      turnId: "turn-1",
    };

    await store.bulkInsert("agent", [row]);
    await store.bulkInsert("agent", [row]);
    expect(writeCount).toBe(1);
    await expect(store.bulkInsert("agent", [{ ...row, item: user("different") }])).rejects.toThrow(
      "Conflicting timeline row sequence 3",
    );
    expect(await store.getCommittedRows("agent")).toEqual([row]);
  });

  it("serializes concurrent mutations for one agent without losing rows", async () => {
    const store = new FileAgentTimelineStore(await storeDirectory());
    await Promise.all([
      store.appendCommitted("agent", user("one")),
      store.appendCommitted("agent", user("two")),
    ]);
    expect((await store.getCommittedRows("agent")).map((row) => row.seq)).toEqual([1, 2]);
  });

  it("updates an existing row exactly and rejects a missing row sequence", async () => {
    const store = new FileAgentTimelineStore(await storeDirectory());
    await store.bulkInsert("agent", [
      { seq: 1, timestamp: "2026-01-01T00:00:00.000Z", item: user("before") },
    ]);
    const replacement: AgentTimelineRow = {
      seq: 1,
      timestamp: "2026-01-01T00:00:01.000Z",
      item: user("after"),
      turnId: "turn-1",
      providerMessageId: "provider-1",
    };

    await store.updateCommittedRow("agent", replacement);
    expect(await store.getCommittedRows("agent")).toEqual([replacement]);
    await expect(store.updateCommittedRow("agent", { ...replacement, seq: 2 })).rejects.toThrow(
      "Cannot update missing timeline row sequence 2",
    );
  });

  it("recovers an agent mutation lane after a rejected write without committing the failed row", async () => {
    const directory = await storeDirectory();
    let writeCount = 0;
    const store = new FileAgentTimelineStore(directory, {
      writeJson: async (file, value) => {
        writeCount += 1;
        if (writeCount === 1) throw new Error("disk full");
        await writeJsonFileAtomic(file, value);
      },
    });

    await expect(store.appendCommitted("agent", user("lost"))).rejects.toThrow("disk full");
    expect(await store.getCommittedRows("agent")).toEqual([]);
    await expect(store.appendCommitted("agent", user("saved"))).resolves.toMatchObject({ seq: 1 });
    expect(await store.getCommittedRows("agent")).toEqual([
      expect.objectContaining({ seq: 1, item: user("saved") }),
    ]);
  });

  it("isolates corrupt files and failed mutation lanes to their own agent", async () => {
    const directory = await storeDirectory();
    await writeFile(filePath(directory, "broken"), "not json");
    const store = new FileAgentTimelineStore(directory, {
      writeJson: async (file, value) => {
        if (file === filePath(directory, "failing")) throw new Error("failing agent write");
        await writeJsonFileAtomic(file, value);
      },
    });

    await expect(store.getCommittedRows("broken")).rejects.toThrow();
    await expect(store.appendCommitted("valid", user("works"))).resolves.toMatchObject({ seq: 1 });
    await expect(store.appendCommitted("failing", user("fails"))).rejects.toThrow(
      "failing agent write",
    );
    await expect(store.appendCommitted("valid", user("still works"))).resolves.toMatchObject({
      seq: 2,
    });
  });

  it("does not serialize agent B behind a held agent A write", async () => {
    const directory = await storeDirectory();
    let releaseA!: () => void;
    const aWrite = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const store = new FileAgentTimelineStore(directory, {
      writeJson: async (file, value) => {
        if (file === filePath(directory, "agent-a")) await aWrite;
        await writeJsonFileAtomic(file, value);
      },
    });

    const appendA = store.appendCommitted("agent-a", user("held"));
    await expect(store.appendCommitted("agent-b", user("independent"))).resolves.toMatchObject({
      seq: 1,
    });
    releaseA();
    await expect(appendA).resolves.toMatchObject({ seq: 1 });
  });

  it.each([
    {
      name: "invalid timeline item",
      value: document([{ seq: 1, timestamp: "now", item: { type: "not-a-timeline-item" } }], 2),
    },
    {
      name: "out-of-order rows",
      value: document(
        [
          { seq: 2, timestamp: "now", item: user("two") },
          { seq: 1, timestamp: "now", item: user("one") },
        ],
        3,
      ),
    },
    {
      name: "next sequence at the committed maximum",
      value: document([{ seq: 1, timestamp: "now", item: user("one") }], 1),
    },
  ])("rejects persisted $name", async ({ value }) => {
    const directory = await storeDirectory();
    await writeJsonFileAtomic(filePath(directory, "agent"), value);
    await expect(new FileAgentTimelineStore(directory).getCommittedRows("agent")).rejects.toThrow();
  });

  it("writes outside AgentStorage discovery", async () => {
    const root = await storeDirectory();
    const agentStorageDirectory = path.join(root, "agents");
    const timelineDirectory = path.join(root, "timelines");
    const store = new FileAgentTimelineStore(timelineDirectory);

    await store.appendCommitted("agent", user("hello"));

    expect(await readdir(timelineDirectory)).toEqual(["agent-YWdlbnQ.json"]);
    expect(await new AgentStorage(agentStorageDirectory, createTestLogger()).list()).toEqual([]);
  });
});
