import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import pino from "pino";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@getpaseo/protocol/binary-frames/index";
import {
  WorkspaceFilesSession,
  type WorkspaceFilesSessionHost,
} from "./workspace-files-session.js";
import { DownloadTokenStore } from "../../file-download/token-store.js";
import type {
  FileChange,
  FileObserver,
  FileObserverCallback,
  FileObserverDiagnostics,
} from "../../file-observer/index.js";
import type { SessionOutboundMessage } from "../../messages.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeSubsystem(
  options: {
    hasBinaryChannel?: boolean;
    emitBinary?: (frame: Uint8Array) => Promise<void> | void;
    directoryObserver?: FileObserver;
    resolveIgnoredDirectories?: (cwd: string) => Promise<string[]>;
  } = {},
) {
  const emitted: SessionOutboundMessage[] = [];
  const binary: Uint8Array[] = [];
  let hasBinary = options.hasBinaryChannel ?? false;
  const host: WorkspaceFilesSessionHost = {
    emit: (msg) => emitted.push(msg),
    emitBinary: async (frame) => {
      binary.push(frame);
      await options.emitBinary?.(frame);
    },
    hasBinaryChannel: () => hasBinary,
  };
  const paseoHome = makeDir("workspace-files-home-");
  const subsystem = new WorkspaceFilesSession({
    host,
    downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
    paseoHome,
    logger: pino({ level: "silent" }),
    directoryObserver: options.directoryObserver,
    resolveIgnoredDirectories: options.resolveIgnoredDirectories ?? (async () => []),
  });
  return {
    subsystem,
    emitted,
    binary,
    paseoHome,
    setHasBinary: (value: boolean) => {
      hasBinary = value;
    },
  };
}

class TestDirectoryObserver implements FileObserver {
  private callback: FileObserverCallback | null = null;
  unsubscribeCount = 0;
  closeCount = 0;

  ignore?: string[];
  readonly updateIgnore = vi.fn(async (_ignore: string[]) => undefined);

  async subscribe(
    _directory: string,
    callback: FileObserverCallback,
    options?: { ignore?: string[] },
  ) {
    this.callback = callback;
    this.ignore = options?.ignore;
    return {
      updateIgnore: this.updateIgnore,
      unsubscribe: async () => {
        this.unsubscribeCount += 1;
      },
    };
  }

  emit(events: FileChange[]): void {
    if (!this.callback) throw new Error("目录观察器尚未订阅");
    this.callback(null, events);
  }

  getDiagnostics(): FileObserverDiagnostics {
    return {
      activeObservationCount: 0,
      nativeHandleCount: 0,
      nativeTrackedFileCount: 0,
      pendingEventCount: 0,
      pendingReconciliationWorkCount: 0,
      reconciliationInFlightCount: 0,
      reconciliationCount: 0,
      scopedReconciliationCount: 0,
      fullReconciliationCount: 0,
      reconciliationFailureCount: 0,
      observerFailureCount: 0,
      directoryLimitFailureCount: 0,
      nativeEventCount: 0,
      nativeChangeEventCount: 0,
      nativeRenameEventCount: 0,
      nativePathlessEventCount: 0,
      nativeClassificationCount: 0,
      nativeShallowScanCount: 0,
      lastReconciliationDurationMs: 0,
      maxReconciliationDurationMs: 0,
    };
  }

  async close(): Promise<void> {
    this.closeCount += 1;
  }
}

function uploadFrame(args: Parameters<typeof encodeFileTransferFrame>[0]): FileTransferFrame {
  const frame = decodeFileTransferFrame(encodeFileTransferFrame(args));
  if (!frame) {
    throw new Error("Expected a file transfer frame");
  }
  return frame;
}

describe("WorkspaceFilesSession", () => {
  test("跳过 Git 忽略目录，但手动展开时仍能浏览；合并在途规则刷新", async () => {
    const cwd = makeDir("workspace-ignore-");
    const ignored = join(cwd, "build cache");
    mkdirSync(ignored);
    writeFileSync(join(ignored, "output.txt"), "generated");
    const directoryObserver = new TestDirectoryObserver();
    const pending = Promise.withResolvers<string[]>();
    const updated = join(cwd, "out");
    const resolveIgnoredDirectories = vi
      .fn(async () => [ignored])
      .mockResolvedValueOnce([ignored, join(cwd, "node_modules")])
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce([updated]);
    const { subsystem, emitted } = makeSubsystem({ directoryObserver, resolveIgnoredDirectories });
    const base = [join(cwd, ".git"), join(cwd, "node_modules")];
    await subsystem.handleDirectorySubscribeRequest({
      type: "fs.directory.subscribe.request",
      cwd,
      subscriptionId: "dir",
      requestId: "subscribe",
    });
    expect(directoryObserver.ignore).toEqual([...base, ignored]);
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "build cache",
      mode: "list",
      requestId: "expand",
    });
    expect(emitted.at(-1)).toMatchObject({
      type: "file_explorer_response",
      payload: {
        error: null,
        directory: { entries: [expect.objectContaining({ name: "output.txt" })] },
      },
    });

    const change: FileChange = { type: "update", path: join(cwd, ".gitignore") };
    directoryObserver.emit([change]);
    directoryObserver.emit([change]);
    directoryObserver.emit([change]);
    expect(resolveIgnoredDirectories).toHaveBeenCalledTimes(2);
    pending.resolve([ignored]);
    await vi.waitFor(() => expect(directoryObserver.updateIgnore).toHaveBeenCalledTimes(2));
    expect(resolveIgnoredDirectories).toHaveBeenCalledTimes(3);
    expect(directoryObserver.updateIgnore).toHaveBeenLastCalledWith([...base, updated]);
    await subsystem.dispose();
  });

  test("取消订阅后，已在途的忽略规则不应用到已关闭的观察器", async () => {
    const cwd = makeDir("workspace-ignore-cancel-");
    const directoryObserver = new TestDirectoryObserver();
    const pending = Promise.withResolvers<string[]>();
    const resolveIgnoredDirectories = vi
      .fn(() => pending.promise)
      .mockRejectedValueOnce(new Error("not a git repo"));
    const { subsystem } = makeSubsystem({ directoryObserver, resolveIgnoredDirectories });
    await subsystem.handleDirectorySubscribeRequest({
      type: "fs.directory.subscribe.request",
      cwd,
      subscriptionId: "dir",
      requestId: "subscribe",
    });
    expect(directoryObserver.ignore).toEqual([join(cwd, ".git"), join(cwd, "node_modules")]);
    directoryObserver.emit([{ type: "update", path: join(cwd, ".gitignore") }]);
    expect(resolveIgnoredDirectories).toHaveBeenCalledTimes(2);
    await subsystem.handleDirectoryUnsubscribeRequest({
      type: "fs.directory.unsubscribe.request",
      subscriptionId: "dir",
      requestId: "unsubscribe",
    });
    pending.resolve([join(cwd, "out")]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(directoryObserver.updateIgnore).not.toHaveBeenCalled();
    await subsystem.dispose();
  });

  test("batches directory changes and stops updates after unsubscribe", async () => {
    vi.useFakeTimers();
    const cwd = makeDir("workspace-directory-observation-");
    const directoryObserver = new TestDirectoryObserver();
    const { subsystem, emitted } = makeSubsystem({ directoryObserver });

    await subsystem.handleDirectorySubscribeRequest({
      type: "fs.directory.subscribe.request",
      cwd,
      subscriptionId: "directory-1",
      requestId: "request-subscribe",
    });
    expect(emitted).toEqual([
      {
        type: "fs.directory.subscribe.response",
        payload: {
          status: "subscribed",
          subscriptionId: "directory-1",
          requestId: "request-subscribe",
        },
      },
    ]);

    directoryObserver.emit([
      { type: "create", path: join(cwd, "first.txt") },
      { type: "update", path: join(cwd, "src", "nested", "second.txt") },
    ]);
    await vi.advanceTimersByTimeAsync(100);
    directoryObserver.emit([{ type: "update", path: join(cwd, "third.txt") }]);
    await vi.advanceTimersByTimeAsync(50);
    expect(emitted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(emitted.at(-1)).toEqual({
      type: "fs.directory.update",
      payload: {
        status: "changed",
        subscriptionId: "directory-1",
        paths: ["first.txt", "src/nested/second.txt", "third.txt"],
      },
    });

    await subsystem.handleDirectoryUnsubscribeRequest({
      type: "fs.directory.unsubscribe.request",
      subscriptionId: "directory-1",
      requestId: "request-unsubscribe",
    });
    expect(directoryObserver.unsubscribeCount).toBe(1);
    directoryObserver.emit([{ type: "delete", path: join(cwd, "first.txt") }]);
    await vi.advanceTimersByTimeAsync(150);
    expect(emitted.at(-1)).toEqual({
      type: "fs.directory.unsubscribe.response",
      payload: {
        status: "unsubscribed",
        subscriptionId: "directory-1",
        requestId: "request-unsubscribe",
      },
    });

    await subsystem.dispose();
    expect(directoryObserver.closeCount).toBe(1);
  });

  test("持续发生目录变化时最迟一秒发送一次更新", async () => {
    vi.useFakeTimers();
    const cwd = makeDir("workspace-directory-max-wait-");
    const directoryObserver = new TestDirectoryObserver();
    const { subsystem, emitted } = makeSubsystem({ directoryObserver });

    await subsystem.handleDirectorySubscribeRequest({
      type: "fs.directory.subscribe.request",
      cwd,
      subscriptionId: "directory-sustained",
      requestId: "request-sustained",
    });

    directoryObserver.emit([{ type: "create", path: join(cwd, "first.txt") }]);
    for (let index = 1; index <= 9; index += 1) {
      await vi.advanceTimersByTimeAsync(100);
      directoryObserver.emit([{ type: "update", path: join(cwd, `${index}.txt`) }]);
    }
    await vi.advanceTimersByTimeAsync(99);
    expect(emitted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(emitted.at(-1)).toEqual({
      type: "fs.directory.update",
      payload: {
        status: "changed",
        subscriptionId: "directory-sustained",
        paths: [
          "first.txt",
          "1.txt",
          "2.txt",
          "3.txt",
          "4.txt",
          "5.txt",
          "6.txt",
          "7.txt",
          "8.txt",
          "9.txt",
        ],
      },
    });

    await subsystem.dispose();
  });

  test("lists directory entries", async () => {
    const cwd = makeDir("workspace-files-list-");
    writeFileSync(join(cwd, "a.txt"), "alpha");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-list",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.directory).not.toBeNull();
  });

  test("reads file content inline when the client has no binary channel", async () => {
    const cwd = makeDir("workspace-files-read-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: false });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read",
      acceptBinary: true,
    });

    expect(binary).toEqual([]);
    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.file).not.toBeNull();
  });

  test("streams binary frames when the client accepts binary and has a channel", async () => {
    const cwd = makeDir("workspace-files-binary-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-binary",
      acceptBinary: true,
    });

    expect(emitted).toEqual([]);
    expect(binary).toHaveLength(3);
    const opcodes = binary.map((frame) => decodeFileTransferFrame(frame)?.opcode);
    expect(opcodes).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
      FileTransferOpcode.FileEnd,
    ]);
  });

  test("rejects an over-budget file before opening a binary transfer", async () => {
    const cwd = makeDir("workspace-files-read-budget-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read-budget",
      acceptBinary: true,
      maxBytes: 5,
    });

    expect(binary).toEqual([]);
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ error: "文件过大，无法显示" }),
      }),
    ]);
  });

  test("streams a real file larger than the socket limit as paced ordered chunks", async () => {
    const cwd = makeDir("workspace-files-large-binary-");
    const fileBytes = Buffer.alloc(8 * 1024 * 1024 + 123);
    for (let index = 0; index < fileBytes.length; index += 1) {
      fileBytes[index] = index % 251;
    }
    writeFileSync(join(cwd, "large.bin"), fileBytes);

    let releaseFirstChunk: (() => void) | undefined;
    const firstChunkSent = new Promise<void>((resolve) => {
      releaseFirstChunk = resolve;
    });
    let chunkSends = 0;
    const { subsystem, emitted, binary } = makeSubsystem({
      hasBinaryChannel: true,
      emitBinary: async (frame) => {
        if (decodeFileTransferFrame(frame)?.opcode !== FileTransferOpcode.FileChunk) return;
        chunkSends += 1;
        if (chunkSends === 1) await firstChunkSent;
      },
    });

    const transfer = subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "large.bin",
      mode: "file",
      requestId: "req-large-binary",
      acceptBinary: true,
    });

    await expect.poll(() => chunkSends).toBe(1);
    expect(binary.map((frame) => decodeFileTransferFrame(frame)?.opcode)).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
    ]);

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-unrelated-list",
    });
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ requestId: "req-unrelated-list", error: null }),
      }),
    ]);

    releaseFirstChunk?.();
    await transfer;

    const frames = binary.map((frame) => decodeFileTransferFrame(frame));
    const chunks = frames.flatMap((frame) =>
      frame?.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [],
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.byteLength <= 256 * 1024)).toBe(true);
    expect(
      Buffer.compare(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), fileBytes),
    ).toBe(0);
    expect(frames.at(0)?.opcode).toBe(FileTransferOpcode.FileBegin);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
    expect(emitted).toHaveLength(1);
  }, 30_000);

  test("rejects an empty file-explorer cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: "  ",
      path: ".",
      mode: "list",
      requestId: "req-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          error: "cwd is required",
          directory: null,
          file: null,
          requestId: "req-empty",
        }),
      },
    ]);
  });

  test("issues a download token for a real file", async () => {
    const cwd = makeDir("workspace-files-token-");
    writeFileSync(join(cwd, "report.txt"), "hello world");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd,
      path: "report.txt",
      requestId: "req-token",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_download_token_response") {
      throw new Error(`expected file_download_token_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(typeof message.payload.token).toBe("string");
    expect(message.payload.fileName).toBe("report.txt");
    expect(message.payload.size).toBe(11);
  });

  test("rejects an empty download-token cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd: "",
      path: "report.txt",
      requestId: "req-token-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_download_token_response",
        payload: expect.objectContaining({
          token: null,
          error: "cwd is required",
          requestId: "req-token-empty",
        }),
      },
    ]);
  });

  test("responds to a project icon request", async () => {
    const cwd = makeDir("workspace-files-icon-");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleProjectIconRequest({
      type: "project_icon_request",
      cwd,
      requestId: "req-icon",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "project_icon_response") {
      throw new Error(`expected project_icon_response, got ${message.type}`);
    }
    expect(message.payload.cwd).toBe(cwd);
    expect(message.payload.error).toBeNull();
  });

  test("round-trips an upload through transfer frames", async () => {
    const { subsystem, emitted, paseoHome } = makeSubsystem();

    subsystem.handleFileUploadRequest({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    });
    await subsystem.handleFileTransferFrame(
      uploadFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId: "req-upload",
        metadata: {
          mime: "text/plain",
          size: 11,
          encoding: "binary",
          modifiedAt: "2026-05-02T00:00:00.000Z",
          fileName: "notes.txt",
        },
      }),
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({
        opcode: FileTransferOpcode.FileChunk,
        requestId: "req-upload",
        payload: new TextEncoder().encode("hello world"),
      }),
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-upload" }),
    );

    const message = emitted.find((entry) => entry.type === "file.upload.response");
    if (message?.type !== "file.upload.response") {
      throw new Error("expected a file.upload.response message");
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.file?.fileName).toBe("notes.txt");
    expect(readFileSync(join(paseoHome, "uploads", "upload_req-upload", "notes.txt"), "utf8")).toBe(
      "hello world",
    );
  });
});
