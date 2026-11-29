import * as nodeFs from "node:fs";
import { createRequire } from "node:module";

export type WorkspaceFsModule = typeof nodeFs;

function isWorkspaceFsModule(value: unknown): value is WorkspaceFsModule {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<WorkspaceFsModule>;
  return (
    typeof candidate.watch === "function" &&
    typeof candidate.promises === "object" &&
    candidate.promises !== null &&
    typeof candidate.promises.readdir === "function" &&
    typeof candidate.promises.stat === "function"
  );
}

/**
 * 解析面向用户工作区的文件系统实现。
 * 桌面端守护进程以 `ELECTRON_RUN_AS_NODE=1` 运行在 Electron 中时，默认 `node:fs` 仍启用
 * ASAR 虚拟文件系统补丁：扫描、stat 或读取工作区里的任意 `*.asar`（如 Electron 打包产物
 * `app.asar`）时会将其当作目录打开并常驻缓存句柄，导致 Windows 下无法删除或重新打包。
 * 优先使用 Electron 提供的未打补丁 `original-fs`，非 Electron 环境自动回退标准 `node:fs`。
 */
export function resolveWorkspaceFs(options?: {
  isElectron?: boolean;
  loadOriginalFs?: () => unknown;
}): WorkspaceFsModule {
  const isElectron = options?.isElectron ?? typeof process.versions.electron === "string";
  if (!isElectron) {
    return nodeFs;
  }
  try {
    const loaded = options?.loadOriginalFs
      ? options.loadOriginalFs()
      : createRequire(import.meta.url)("original-fs");
    if (isWorkspaceFsModule(loaded)) {
      return loaded;
    }
  } catch {
    // 非打包或精简运行时未内置 original-fs 时回退标准 node:fs。
  }
  return nodeFs;
}

export const workspaceFs: WorkspaceFsModule = resolveWorkspaceFs();
export const workspaceFsPromises: WorkspaceFsModule["promises"] = workspaceFs.promises;
