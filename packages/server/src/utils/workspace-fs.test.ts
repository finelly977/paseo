import * as nodeFs from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { resolveWorkspaceFs, type WorkspaceFsModule } from "./workspace-fs.js";

describe("resolveWorkspaceFs", () => {
  test("非 Electron 运行时直接返回标准 node:fs 且不尝试加载 original-fs", () => {
    const loadOriginalFs = vi.fn();
    const resolved = resolveWorkspaceFs({ isElectron: false, loadOriginalFs });
    expect(resolved).toBe(nodeFs);
    expect(loadOriginalFs).not.toHaveBeenCalled();
  });

  test("Electron 运行时优先返回未打 ASAR 补丁的 original-fs", () => {
    const fakeOriginalFs = {
      watch: vi.fn(),
      promises: {
        readdir: vi.fn(),
        stat: vi.fn(),
      },
    } as unknown as WorkspaceFsModule;

    const resolved = resolveWorkspaceFs({
      isElectron: true,
      loadOriginalFs: () => fakeOriginalFs,
    });
    expect(resolved).toBe(fakeOriginalFs);
  });

  test("加载 original-fs 抛错或模块不完整时安全回退标准 node:fs", () => {
    expect(
      resolveWorkspaceFs({
        isElectron: true,
        loadOriginalFs: () => {
          throw new Error("MODULE_NOT_FOUND");
        },
      }),
    ).toBe(nodeFs);

    expect(
      resolveWorkspaceFs({
        isElectron: true,
        loadOriginalFs: () => ({}),
      }),
    ).toBe(nodeFs);
  });
});
