import { describe, expect, it } from "vitest";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import {
  buildTaskBoardModel,
  DEFAULT_TASK_BOARD_FILTERS,
  deriveTaskBoardBadgeCounts,
  type TaskBoardFilters,
  type TaskBoardSessionInput,
} from "./model";

const NOW = Date.parse("2026-12-17T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function makeAgent(overrides: Partial<Agent> & { id: string }): Agent {
  const createdAt = overrides.createdAt ?? new Date(NOW - 2 * HOUR);
  const updatedAt = overrides.updatedAt ?? new Date(NOW - 10 * 60 * 1000);
  return {
    serverId: "srv-a",
    provider: "claude",
    status: "idle",
    activeTurn: null,
    createdAt,
    updatedAt,
    lastUserMessageAt: null,
    lastActivityAt: overrides.lastActivityAt ?? updatedAt,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    lastError: null,
    title: `Agent ${overrides.id}`,
    cwd: "/repo/paseo",
    model: "claude-sonnet-4-6",
    thinkingOptionId: null,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    projectPlacement: null,
    ...overrides,
  };
}

function makeWorkspace(
  overrides: Partial<WorkspaceDescriptor> & { id: string },
): WorkspaceDescriptor {
  return {
    createdAt: new Date(NOW - 5 * DAY),
    projectId: "proj-paseo",
    projectDisplayName: "Paseo",
    projectCustomName: null,
    projectRootPath: "/repo/paseo",
    workspaceDirectory: "/repo/paseo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    title: null,
    pinnedAt: null,
    status: "done",
    statusEnteredAt: null,
    activityAt: new Date(NOW),
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

function buildWith(
  sessions: TaskBoardSessionInput[],
  filterOverrides: Partial<TaskBoardFilters> = {},
) {
  return buildTaskBoardModel({
    sessions,
    filters: { ...DEFAULT_TASK_BOARD_FILTERS, ...filterOverrides },
    nowMs: NOW,
  });
}

describe("buildTaskBoardModel", () => {
  it("classifies agents into waiting, running, review, done, and archived lanes with default ordering", () => {
    const waitingOld = makeAgent({
      id: "wait-old",
      title: "Old permission",
      pendingPermissions: [
        { id: "p1", provider: "claude", name: "Bash", kind: "tool", title: "Run tests" },
      ],
      attentionTimestamp: new Date(NOW - 30 * 60 * 1000),
    });
    const waitingNew = makeAgent({
      id: "wait-new",
      title: "New question",
      pendingPermissions: [
        { id: "p2", provider: "codex", name: "Ask", kind: "question", title: "Pick option" },
      ],
      attentionTimestamp: new Date(NOW - 5 * 60 * 1000),
    });
    const runningLong = makeAgent({
      id: "run-long",
      status: "running",
      activeTurn: { turnId: "t1", startedAt: new Date(NOW - 20 * 60 * 1000) },
    });
    const runningShort = makeAgent({
      id: "run-short",
      status: "running",
      activeTurn: { turnId: "t2", startedAt: new Date(NOW - 2 * 60 * 1000) },
    });
    const reviewUnread = makeAgent({
      id: "rev-unread",
      requiresAttention: true,
      attentionReason: "finished",
      lastActivityAt: new Date(NOW - 1 * 60 * 1000),
    });
    const reviewFailed = makeAgent({
      id: "rev-failed",
      status: "error",
      lastError: "Quota exceeded",
      lastActivityAt: new Date(NOW - 10 * 60 * 1000),
    });
    const doneRecent = makeAgent({
      id: "done-recent",
      lastActivityAt: new Date(NOW - 2 * HOUR),
    });
    const archivedItem = makeAgent({
      id: "arch-1",
      archivedAt: new Date(NOW - HOUR),
      lastActivityAt: new Date(NOW - HOUR),
    });

    const session: TaskBoardSessionInput = {
      serverId: "srv-a",
      serverLabel: "Local",
      agents: new Map(
        [
          waitingNew,
          waitingOld,
          runningShort,
          runningLong,
          reviewUnread,
          reviewFailed,
          doneRecent,
          archivedItem,
        ].map((a) => [a.id, a]),
      ),
      workspaces: new Map(),
    };

    const model = buildWith([session], { showArchived: true });
    const laneIds = (id: string) =>
      model.lanes.find((l) => l.id === id)?.items.map((item) => item.agentId) ?? [];

    // Waiting: oldest waiting first
    expect(laneIds("waiting")).toEqual(["wait-old", "wait-new"]);
    // Running: longest running first
    expect(laneIds("running")).toEqual(["run-long", "run-short"]);
    // Review: failed prioritized before unread
    expect(laneIds("review")).toEqual(["rev-failed", "rev-unread"]);
    expect(laneIds("done")).toEqual(["done-recent"]);
    expect(laneIds("archived")).toEqual(["arch-1"]);
    expect(model.summary.waiting).toBe(2);
    expect(model.summary.running).toBe(2);
    expect(model.summary.review).toBe(2);
  });

  it("keeps a parent task in running while a direct subtask is active, but keeps failed parents in review", () => {
    const parentDone = makeAgent({
      id: "parent-1",
      title: "Coordinator",
      status: "idle",
      lastActivityAt: new Date(NOW - 5 * 60 * 1000),
    });
    const childRunning = makeAgent({
      id: "child-1",
      title: "Worker",
      parentAgentId: "parent-1",
      status: "running",
      activeTurn: { turnId: "t1", startedAt: new Date(NOW - 12 * 60 * 1000) },
    });
    const failedParent = makeAgent({
      id: "parent-fail",
      status: "error",
      lastError: "Crash",
    });
    const childOfFailed = makeAgent({
      id: "child-fail-parent",
      parentAgentId: "parent-fail",
      status: "running",
    });

    const model = buildWith([
      {
        serverId: "srv-a",
        serverLabel: "Local",
        agents: new Map(
          [parentDone, childRunning, failedParent, childOfFailed].map((a) => [a.id, a]),
        ),
        workspaces: new Map(),
      },
    ]);

    expect(model.allItemsByKey.get("srv-a:parent-1")?.lane).toBe("running");
    expect(model.allItemsByKey.get("srv-a:parent-1")?.subtaskCounts.running).toBe(1);
    expect(model.allItemsByKey.get("srv-a:parent-fail")?.lane).toBe("review");
  });

  it("folds non-urgent subtasks when showSubtasks is false, while keeping urgent subtasks in another lane visible", () => {
    const parent = makeAgent({
      id: "p1",
      status: "idle",
      lastActivityAt: new Date(NOW - 10 * 60 * 1000),
    });
    const childDone = makeAgent({
      id: "c-done",
      parentAgentId: "p1",
      status: "idle",
    });
    const childWaiting = makeAgent({
      id: "c-wait",
      parentAgentId: "p1",
      pendingPermissions: [{ id: "perm-1", provider: "claude", name: "Bash", kind: "tool" }],
    });

    const model = buildWith(
      [
        {
          serverId: "srv-a",
          serverLabel: "Local",
          agents: new Map([parent, childDone, childWaiting].map((a) => [a.id, a])),
          workspaces: new Map(),
        },
      ],
      { showSubtasks: false },
    );

    expect(model.visibleItemsByKey.has("srv-a:c-done")).toBe(false);
    // Parent was promoted to running while childWaiting is in waiting lane -> childWaiting stays visible
    expect(model.visibleItemsByKey.has("srv-a:c-wait")).toBe(true);
    expect(model.visibleItemsByKey.get("srv-a:p1")?.lane).toBe("running");
  });

  it("filters across multiple hosts, providers, projects, search query, and completed time windows", () => {
    const wsAlpha = makeWorkspace({
      id: "ws-alpha",
      projectId: "proj-alpha",
      projectDisplayName: "Alpha",
      name: "feat/auth",
      gitRuntime: { currentBranch: "feat/auth", isDirty: true, aheadOfOrigin: 2 },
      diffStat: { additions: 42, deletions: 7 },
    });
    const a1 = makeAgent({
      id: "a1",
      serverId: "srv-a",
      provider: "claude",
      title: "Fix OAuth callback",
      workspaceId: "ws-alpha",
      lastActivityAt: new Date(NOW - 3 * HOUR),
    });
    const a2Old = makeAgent({
      id: "a2-old",
      serverId: "srv-a",
      provider: "codex",
      title: "Old migration",
      cwd: "/repo/legacy",
      lastActivityAt: new Date(NOW - 3 * DAY),
    });
    const b1 = makeAgent({
      id: "b1",
      serverId: "srv-b",
      provider: "agy",
      title: "Deploy server",
      cwd: "/srv/backend",
      lastActivityAt: new Date(NOW - 30 * 60 * 1000),
    });

    const sessions: TaskBoardSessionInput[] = [
      {
        serverId: "srv-a",
        serverLabel: "MacBook",
        agents: new Map([
          [a1.id, a1],
          [a2Old.id, a2Old],
        ]),
        workspaces: new Map([[wsAlpha.id, wsAlpha]]),
      },
      {
        serverId: "srv-b",
        serverLabel: "Tokyo",
        agents: new Map([[b1.id, b1]]),
        workspaces: new Map(),
      },
    ];

    const window24h = buildWith(sessions, { completedWindow: "24h" });
    expect(window24h.visibleItemsByKey.has("srv-a:a2-old")).toBe(false);
    expect(window24h.lanes.find((l) => l.id === "done")?.hiddenByWindowCount).toBe(1);

    const hostFiltered = buildWith(sessions, { hostId: "srv-b", completedWindow: "all" });
    expect([...hostFiltered.visibleItemsByKey.keys()]).toEqual(["srv-b:b1"]);

    const queryFiltered = buildWith(sessions, { query: "feat/auth", completedWindow: "all" });
    expect([...queryFiltered.visibleItemsByKey.keys()]).toEqual(["srv-a:a1"]);
    expect(queryFiltered.visibleItemsByKey.get("srv-a:a1")?.ahead).toBe(2);
    expect(queryFiltered.visibleItemsByKey.get("srv-a:a1")?.hasUncommittedChanges).toBe(true);
  });

  it("derives lightweight sidebar badge counts across sessions", () => {
    const counts = deriveTaskBoardBadgeCounts({
      s1: {
        agents: new Map([
          [
            "w1",
            makeAgent({
              id: "w1",
              pendingPermissions: [{ id: "p1", provider: "claude", name: "Bash", kind: "tool" }],
            }),
          ],
          ["r1", makeAgent({ id: "r1", status: "running" })],
          ["rev1", makeAgent({ id: "rev1", requiresAttention: true })],
          ["arch", makeAgent({ id: "arch", status: "running", archivedAt: new Date(NOW) })],
        ]),
      } as unknown as Parameters<typeof deriveTaskBoardBadgeCounts>[0][string],
    });

    expect(counts).toEqual({ waiting: 1, running: 1, review: 1, activeTotal: 3 });
  });
});
