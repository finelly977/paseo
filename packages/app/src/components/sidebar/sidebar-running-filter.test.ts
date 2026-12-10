import { describe, expect, it } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  areSidebarWorkspaceEntryListsEqual,
  isRunningSidebarWorkspace,
  selectRunningSidebarWorkspaces,
} from "./sidebar-running-filter";

function makeEntry(
  id: string,
  overrides: Partial<SidebarWorkspaceEntry> = {},
): SidebarWorkspaceEntry {
  return {
    workspaceKey: `srv:${id}`,
    serverId: "srv",
    workspaceId: id,
    projectKey: "project-a",
    projectName: "Alpha",
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    providerSessionId: null,
    agentProvider: "codex",
    title: null,
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    ...overrides,
  };
}

describe("sidebar running filter", () => {
  it("只筛选未在归档中的运行中会话，且包含全局置顶会话", () => {
    const runningPinned = makeEntry("running-pinned", {
      statusBucket: "running",
      pinnedAt: "2026-12-08T01:00:00.000Z",
      statusEnteredAt: new Date("2026-12-08T01:05:00.000Z"),
    });
    const runningNormal = makeEntry("running-normal", {
      statusBucket: "running",
      statusEnteredAt: new Date("2026-12-08T01:10:00.000Z"),
    });
    const archivingRunning = makeEntry("archiving-running", {
      statusBucket: "running",
      archivingAt: "2026-12-08T01:11:00.000Z",
    });
    const needsInput = makeEntry("needs-input", { statusBucket: "needs_input" });
    const attention = makeEntry("attention", { statusBucket: "attention" });
    const failed = makeEntry("failed", { statusBucket: "failed" });
    const done = makeEntry("done", { statusBucket: "done" });

    expect(isRunningSidebarWorkspace(runningPinned)).toBe(true);
    expect(isRunningSidebarWorkspace(archivingRunning)).toBe(false);
    expect(isRunningSidebarWorkspace(needsInput)).toBe(false);

    const selected = selectRunningSidebarWorkspaces(
      new Map([
        [runningPinned.workspaceKey, runningPinned],
        [runningNormal.workspaceKey, runningNormal],
        [archivingRunning.workspaceKey, archivingRunning],
        [needsInput.workspaceKey, needsInput],
        [attention.workspaceKey, attention],
        [failed.workspaceKey, failed],
        [done.workspaceKey, done],
      ]),
      new Map([["project-a", "Alpha"]]),
    );

    expect(selected.map((entry) => entry.workspaceId)).toEqual([
      "running-normal",
      "running-pinned",
    ]);
  });

  it("按进入运行态时间倒序排列，无时间或同时间按项目名与会话名稳定排序", () => {
    const newer = makeEntry("ws-newer", {
      projectKey: "project-b",
      projectName: "Beta",
      statusBucket: "running",
      statusEnteredAt: new Date("2026-12-08T02:00:00.000Z"),
    });
    const older = makeEntry("ws-older", {
      projectKey: "project-a",
      projectName: "Alpha",
      statusBucket: "running",
      statusEnteredAt: new Date("2026-12-08T01:00:00.000Z"),
    });
    const noTimeB = makeEntry("ws-b", {
      projectKey: "project-b",
      projectName: "Beta",
      statusBucket: "running",
      statusEnteredAt: null,
    });
    const noTimeA = makeEntry("ws-a", {
      projectKey: "project-a",
      projectName: "Alpha",
      statusBucket: "running",
      statusEnteredAt: null,
    });

    const selected = selectRunningSidebarWorkspaces(
      new Map([
        [noTimeB.workspaceKey, noTimeB],
        [older.workspaceKey, older],
        [noTimeA.workspaceKey, noTimeA],
        [newer.workspaceKey, newer],
      ]),
      new Map([
        ["project-a", "Alpha"],
        ["project-b", "Beta"],
      ]),
    );

    expect(selected.map((entry) => entry.workspaceId)).toEqual([
      "ws-newer",
      "ws-older",
      "ws-a",
      "ws-b",
    ]);
  });

  it("按引用比较列表稳定性", () => {
    const a = makeEntry("a", { statusBucket: "running" });
    const b = makeEntry("b", { statusBucket: "running" });
    expect(areSidebarWorkspaceEntryListsEqual([a, b], [a, b])).toBe(true);
    expect(areSidebarWorkspaceEntryListsEqual([a, b], [b, a])).toBe(false);
    expect(areSidebarWorkspaceEntryListsEqual([a], [a, b])).toBe(false);
  });
});
