import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { buildTaskBoardModel, DEFAULT_TASK_BOARD_FILTERS } from "./model";
import { TaskCard } from "./task-card";
import { TaskDetailPanel } from "./task-detail-panel";
import { resolveToolCallIcon } from "@/utils/tool-call-icon";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (params && "count" in params) return `${key}:${String(params.count)}`;
      if (params && "time" in params) return `${key}:${String(params.time)}`;
      return key;
    },
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({
    children,
    onPress,
    testID,
  }: {
    children: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <div data-testid={testID} onClick={onPress}>
      {children}
    </div>
  ),
  ContextMenuContent: () => null,
  ContextMenuItem: () => null,
  ContextMenuSeparator: () => null,
}));

vi.mock("@/hooks/use-project-icon-query", () => ({
  useProjectIconQuery: () => ({ icon: null, isLoading: false, isError: false }),
  projectIconToDataUri: () => null,
}));

const MD_BODY_STYLE: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 8 };
const MD_BLOCK_STYLE: React.CSSProperties = { flexShrink: 1, lineHeight: "20px", fontSize: 13 };

vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => (
    <div data-testid="markdown-body" style={MD_BODY_STYLE}>
      {text.split("\n\n").map((block, index) => (
        <div key={block.slice(0, 24)} data-testid={`md-block-${index}`} style={MD_BLOCK_STYLE}>
          {block}
        </div>
      ))}
    </div>
  ),
}));

vi.mock("@/components/synced-loader", () => ({
  SyncedLoader: () => <span data-testid="synced-loader" />,
}));

vi.mock("./use-tasks-board", () => ({
  useTaskTimelinePreview: () => ({
    firstPrompt: "请排查构建失败并修复单测",
    latestReply: [
      "已修复类型错误并通过全部测试，这里是一段足够长的首段总结用于触发折叠预览并验证多段排版在受限高度下不会彼此压缩重叠。",
      "### 1. 任务看板（/tasks）",
      "• 左侧栏顶部快捷导航新增任务入口，并同步接入 Command Center 与全局快捷键。",
      "• 宽屏空列自动收窄，保证有卡片的列始终完整显示不被裁切。",
    ].join("\n\n"),
    loading: false,
    error: null,
  }),
}));

const NOW = Date.parse("2026-12-17T12:00:00Z");

const LAYOUT_STYLE: React.CSSProperties = { display: "flex", gap: 16 };
const CARD_COL_STYLE: React.CSSProperties = { width: 320 };
const DETAIL_COL_STYLE: React.CSSProperties = { width: 380 };

function makeAgent(overrides: Partial<Agent> & { id: string }): Agent {
  const createdAt = overrides.createdAt ?? new Date(NOW - 3_600_000);
  const updatedAt = overrides.updatedAt ?? new Date(NOW - 120_000);
  return {
    serverId: "srv-local",
    provider: "claude",
    status: "idle",
    activeTurn: null,
    createdAt,
    updatedAt,
    lastUserMessageAt: new Date(NOW - 180_000),
    lastActivityAt: overrides.lastActivityAt ?? updatedAt,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "auto",
    availableModes: [{ id: "auto", label: "Auto" }],
    pendingPermissions: [],
    persistence: null,
    lastUsage: {
      inputTokens: 12_000,
      cachedInputTokens: 4_000,
      outputTokens: 1_800,
      totalCostUsd: 0.14,
      contextWindowMaxTokens: 200_000,
      contextWindowUsedTokens: 160_000,
    },
    lastError: null,
    title: `Task ${overrides.id}`,
    cwd: "E:/paseo",
    workspaceId: "ws-1",
    model: "claude-sonnet-4-6",
    thinkingOptionId: "high",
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

function makeWorkspace(): WorkspaceDescriptor {
  return {
    id: "ws-1",
    createdAt: new Date(NOW - 86_400_000),
    projectId: "proj-paseo",
    projectDisplayName: "Paseo",
    projectCustomName: null,
    projectRootPath: "E:/paseo",
    workspaceDirectory: "E:/paseo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "feat/tasks-board",
    title: "feat/tasks-board",
    pinnedAt: null,
    status: "running",
    statusEnteredAt: null,
    activityAt: new Date(NOW),
    archivingAt: null,
    diffStat: { additions: 120, deletions: 18 },
    scripts: [],
    gitRuntime: {
      currentBranch: "feat/tasks-board",
      isDirty: true,
      aheadOfOrigin: 3,
      behindOfOrigin: 1,
    },
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function flushRender(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 40));
}

afterEach(() => {
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
});

describe("Tasks Board UI & Tool Icons (Chromium)", () => {
  it("renders waiting task card with inline permission approval and detail panel", async () => {
    const waitingAgent = makeAgent({
      id: "agent-wait-1",
      title: "部署构建检查",
      pendingPermissions: [
        {
          id: "perm-bash-1",
          provider: "claude",
          name: "Bash",
          kind: "tool",
          title: "Run npm test",
          description: "npm test --workspace=@getpaseo/app",
        },
      ],
      attentionTimestamp: new Date(NOW - 45_000),
    });

    const model = buildTaskBoardModel({
      sessions: [
        {
          serverId: "srv-local",
          serverLabel: "Windows Host",
          agents: new Map([[waitingAgent.id, waitingAgent]]),
          workspaces: new Map([["ws-1", makeWorkspace()]]),
        },
      ],
      filters: DEFAULT_TASK_BOARD_FILTERS,
      nowMs: NOW,
    });

    const item = model.allItemsByKey.get("srv-local:agent-wait-1");
    expect(item).toBeDefined();
    if (!item) return;

    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const onRespondPermission = vi.fn();
    const queryClient = new QueryClient();

    host = document.createElement("div");
    host.style.width = "1000px";
    document.body.appendChild(host);
    root = createRoot(host);

    root.render(
      <QueryClientProvider client={queryClient}>
        <div style={LAYOUT_STYLE}>
          <div style={CARD_COL_STYLE}>
            <TaskCard
              item={item}
              nowMs={NOW}
              selected
              highlighted={false}
              compact={false}
              showHostLabel
              pendingActions={new Set()}
              onSelect={onSelect}
              onOpen={onOpen}
              onOpenParent={vi.fn()}
              onLocateTask={vi.fn()}
              onStop={vi.fn()}
              onMarkRead={vi.fn()}
              onArchive={vi.fn()}
              onRequestRename={vi.fn()}
              onRespondPermission={onRespondPermission}
              onFilterByProject={vi.fn()}
              onFilterByProvider={vi.fn()}
            />
          </div>
          <div style={DETAIL_COL_STYLE}>
            <TaskDetailPanel
              item={item}
              model={model}
              filters={DEFAULT_TASK_BOARD_FILTERS}
              nowMs={NOW}
              showHostInfo
              isOverlay={false}
              pendingActions={new Set()}
              canStepPrev={false}
              canStepNext={false}
              onStepPrev={vi.fn()}
              onStepNext={vi.fn()}
              onClose={vi.fn()}
              onOpen={onOpen}
              onOpenParent={vi.fn()}
              onLocateTask={vi.fn()}
              onStop={vi.fn()}
              onMarkRead={vi.fn()}
              onArchive={vi.fn()}
              onRequestRename={vi.fn()}
              onRespondPermission={onRespondPermission}
              onToggleHostFilter={vi.fn()}
              onToggleProviderFilter={vi.fn()}
              onToggleProjectFilter={vi.fn()}
            />
          </div>
        </div>
      </QueryClientProvider>,
    );

    await flushRender();

    expect(host.textContent).toContain("部署构建检查");
    expect(host.textContent).toContain("Paseo");
    expect(host.textContent).toContain("feat/tasks-board");
    expect(host.textContent).toContain("Windows Host");
    expect(host.textContent).toContain("Run npm test");
    expect(host.textContent).toContain("请排查构建失败并修复单测");
    expect(host.textContent).toContain("已修复类型错误并通过全部测试");

    // Verify collapsed multi-paragraph markdown blocks never overlap vertically under flex layout
    const mdBlocks = Array.from(host.querySelectorAll('[data-testid^="md-block-"]')).filter((el) =>
      el.closest('[data-testid="detail-markdown-content"]')?.textContent?.includes("任务看板"),
    );
    expect(mdBlocks.length).toBeGreaterThanOrEqual(2);
    const firstRect = mdBlocks[0]?.getBoundingClientRect();
    const secondRect = mdBlocks[1]?.getBoundingClientRect();
    expect(firstRect && secondRect && secondRect.top >= firstRect.bottom - 1).toBe(true);

    const allowBtn = host.querySelector('[data-testid="task-perm-allow"]') as HTMLElement | null;
    expect(allowBtn).not.toBeNull();
    allowBtn?.click();
    await flushRender();

    expect(onRespondPermission).toHaveBeenCalledTimes(1);
    expect(onRespondPermission).toHaveBeenCalledWith(item, "perm-bash-1", {
      behavior: "allow",
    });
  });

  it("resolves distinct brand icon components for shell programs and MCP services and renders overview facets", async () => {
    const GitIcon = resolveToolCallIcon("shell", { type: "shell", command: "git status" });
    const DockerIcon = resolveToolCallIcon("shell", { type: "shell", command: "docker ps" });
    const FeishuIcon = resolveToolCallIcon("mcp__feishu__read_doc");
    const PythonIcon = resolveToolCallIcon("shell", { type: "shell", command: "python3 app.py" });
    const FallbackIcon = resolveToolCallIcon("shell", {
      type: "shell",
      command: "custom_unlisted_tool",
    });

    expect(GitIcon).not.toBe(FallbackIcon);
    expect(DockerIcon).not.toBe(FallbackIcon);
    expect(FeishuIcon).not.toBe(FallbackIcon);
    expect(PythonIcon).not.toBe(FallbackIcon);
    expect(new Set([GitIcon, DockerIcon, FeishuIcon, PythonIcon, FallbackIcon]).size).toBe(5);

    const runningAgent = makeAgent({
      id: "agent-run-1",
      title: "运行中任务",
      status: "running",
      provider: "codex",
      activeTurn: { turnId: "t1", startedAt: new Date(NOW - 30_000) },
    });
    const model = buildTaskBoardModel({
      sessions: [
        {
          serverId: "srv-local",
          serverLabel: "Windows Host",
          agents: new Map([[runningAgent.id, runningAgent]]),
          workspaces: new Map([["ws-1", makeWorkspace()]]),
        },
      ],
      filters: DEFAULT_TASK_BOARD_FILTERS,
      nowMs: NOW,
    });
    const onToggleProviderFilter = vi.fn();

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    root.render(
      <div data-testid="tool-icons-preview">
        <GitIcon size={14} color="#a1a1aa" />
        <DockerIcon size={14} color="#a1a1aa" />
        <FeishuIcon size={14} color="#a1a1aa" />
        <PythonIcon size={14} color="#a1a1aa" />
        <TaskDetailPanel
          item={null}
          model={model}
          filters={DEFAULT_TASK_BOARD_FILTERS}
          nowMs={NOW}
          showHostInfo={false}
          isOverlay={false}
          pendingActions={new Set()}
          canStepPrev={false}
          canStepNext={false}
          onStepPrev={vi.fn()}
          onStepNext={vi.fn()}
          onClose={vi.fn()}
          onOpen={vi.fn()}
          onOpenParent={vi.fn()}
          onLocateTask={vi.fn()}
          onStop={vi.fn()}
          onMarkRead={vi.fn()}
          onArchive={vi.fn()}
          onRequestRename={vi.fn()}
          onRespondPermission={vi.fn()}
          onToggleHostFilter={vi.fn()}
          onToggleProviderFilter={onToggleProviderFilter}
          onToggleProjectFilter={vi.fn()}
        />
      </div>,
    );

    await flushRender();

    expect(host.querySelector('[data-testid="task-detail-overview"]')).not.toBeNull();
    expect(host.textContent).toContain("Codex");
    expect(host.textContent).toContain("Paseo");
  });
});
