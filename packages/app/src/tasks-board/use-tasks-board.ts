import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { useSessionStore } from "@/stores/session-store";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { useArchiveAgent } from "@/hooks/use-archive-agent";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  buildTaskBoardModel,
  DEFAULT_TASK_BOARD_FILTERS,
  type TaskBoardFilters,
  type TaskBoardItem,
  type TaskBoardModel,
  type TaskBoardSessionInput,
} from "./model";

export interface TaskTimelinePreview {
  firstPrompt: string | null;
  latestReply: string | null;
  loading: boolean;
  error: string | null;
}

interface CachedPreview {
  firstPrompt: string | null;
  latestReply: string | null;
}

const PREVIEW_CACHE_LIMIT = 120;
const previewCache = new Map<string, CachedPreview>();

function writePreviewCache(cacheKey: string, value: CachedPreview): void {
  if (previewCache.has(cacheKey)) {
    previewCache.delete(cacheKey);
  }
  previewCache.set(cacheKey, value);
  if (previewCache.size > PREVIEW_CACHE_LIMIT) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey) {
      previewCache.delete(oldestKey);
    }
  }
}

function findFirstPromptInTail(
  tail: readonly { kind: string; text?: string }[] | undefined,
): string | null {
  if (!tail) return null;
  for (const entry of tail) {
    if (entry.kind === "user_message" && entry.text?.trim()) {
      return entry.text.trim();
    }
  }
  return null;
}

function findLatestReplyInTail(
  tail: readonly { kind: string; text?: string }[] | undefined,
): string | null {
  if (!tail) return null;
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const entry = tail[i];
    if (entry?.kind === "assistant_message" && entry.text?.trim()) {
      return entry.text.trim();
    }
  }
  return null;
}

function readLocalPreviewFromStore(serverId: string, agentId: string): CachedPreview | null {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return null;

  const index = session.agentConversationIndex.get(agentId);
  const tail = session.agentStreamTail.get(agentId);
  const lastIndexEntry = index && index.length > 0 ? index[index.length - 1] : undefined;

  const firstPrompt = index?.[0]?.text?.trim() || findFirstPromptInTail(tail);
  const latestReply =
    findLatestReplyInTail(tail) || lastIndexEntry?.assistantPreview?.trim() || null;

  return firstPrompt || latestReply ? { firstPrompt, latestReply } : null;
}

function scanEntriesForPreview(
  entries: readonly { item: { type: string; text?: string } }[],
  initialPrompt: string | null,
): { firstPrompt: string | null; latestReply: string | null } {
  let firstPrompt = initialPrompt;
  let latestReply: string | null = null;

  for (const entry of entries) {
    const text = entry.item.text?.trim();
    if (!text) continue;
    if (!firstPrompt && entry.item.type === "user_message") {
      firstPrompt = text;
    }
    if (entry.item.type === "assistant_message") {
      latestReply = text;
    }
  }
  return { firstPrompt, latestReply };
}

function extractPreviewFromPayload(
  payload: {
    entries: readonly { item: { type: string; text?: string } }[];
    conversationIndex?: readonly { text: string; assistantPreview: string }[];
  },
  local: CachedPreview | null,
): CachedPreview {
  const index = payload.conversationIndex ?? [];
  const seedPrompt = index[0]?.text?.trim() || local?.firstPrompt || null;
  const scanned = scanEntriesForPreview(payload.entries, seedPrompt);
  const lastIndexPreview = index[index.length - 1]?.assistantPreview?.trim() || null;

  return {
    firstPrompt: scanned.firstPrompt,
    latestReply: scanned.latestReply || lastIndexPreview || local?.latestReply || null,
  };
}

export function useTaskTimelinePreview(item: TaskBoardItem | null): TaskTimelinePreview {
  const cacheKey = item ? `${item.serverId}:${item.agentId}:${item.updatedAtMs}` : null;
  const [state, setState] = useState<TaskTimelinePreview>({
    firstPrompt: null,
    latestReply: null,
    loading: false,
    error: null,
  });

  useEffect(() => {
    if (!item || !cacheKey) {
      setState({ firstPrompt: null, latestReply: null, loading: false, error: null });
      return;
    }

    const cached = previewCache.get(cacheKey);
    if (cached) {
      setState({ ...cached, loading: false, error: null });
      return;
    }

    const local = readLocalPreviewFromStore(item.serverId, item.agentId);
    if (local && local.firstPrompt && local.latestReply) {
      writePreviewCache(cacheKey, local);
      setState({ ...local, loading: false, error: null });
      return;
    }

    let cancelled = false;
    setState({
      firstPrompt: local?.firstPrompt ?? null,
      latestReply: local?.latestReply ?? null,
      loading: true,
      error: null,
    });

    const runtime = getHostRuntimeStore();
    const client = runtime.getClient(item.serverId);
    if (!client) {
      setState({
        firstPrompt: local?.firstPrompt ?? null,
        latestReply: local?.latestReply ?? null,
        loading: false,
        error: null,
      });
      return;
    }

    void client
      .fetchAgentTimeline(item.agentId, {
        direction: "tail",
        conversationLimit: 2,
        projection: "projected",
      })
      .then((payload) => {
        if (cancelled) return undefined;
        const resolved = extractPreviewFromPayload(payload, local);
        writePreviewCache(cacheKey, resolved);
        setState({ ...resolved, loading: false, error: null });
        return undefined;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setState({
          firstPrompt: local?.firstPrompt ?? null,
          latestReply: local?.latestReply ?? null,
          loading: false,
          error: message,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [cacheKey, item]);

  return state;
}

export interface TasksBoardController {
  model: TaskBoardModel;
  filters: TaskBoardFilters;
  hosts: ReturnType<typeof useHosts>;
  nowMs: number;
  isRefreshing: boolean;
  pendingActions: ReadonlySet<string>;
  setFilter: <K extends keyof TaskBoardFilters>(key: K, value: TaskBoardFilters[K]) => void;
  resetFilters: () => void;
  refreshAll: () => Promise<void>;
  openTask: (item: TaskBoardItem) => void;
  openParentTask: (item: TaskBoardItem) => void;
  stopTask: (item: TaskBoardItem, includeSubtasks?: boolean) => Promise<void>;
  markTaskRead: (item: TaskBoardItem) => Promise<void>;
  archiveTask: (item: TaskBoardItem) => Promise<void>;
  renameTask: (item: TaskBoardItem, nextTitle: string) => Promise<void>;
  respondPermission: (
    item: TaskBoardItem,
    requestId: string,
    response: AgentPermissionResponse,
  ) => Promise<void>;
}

export function useTasksBoard(): TasksBoardController {
  const { t } = useTranslation();
  const hosts = useHosts();
  const sessions = useSessionStore((state) => state.sessions);
  const { archiveAgent } = useArchiveAgent();
  const [filters, setFilters] = useState<TaskBoardFilters>(DEFAULT_TASK_BOARD_FILTERS);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pendingActions, setPendingActions] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (filters.hostId !== "__all__" && !hosts.some((host) => host.serverId === filters.hostId)) {
      setFilters((current) => ({ ...current, hostId: "__all__" }));
    }
  }, [filters.hostId, hosts]);

  const sessionInputs = useMemo<TaskBoardSessionInput[]>(() => {
    const hostLabelById = new Map(hosts.map((host) => [host.serverId, host.label]));
    const inputs: TaskBoardSessionInput[] = [];
    for (const [serverId, session] of Object.entries(sessions)) {
      if (!session) continue;
      inputs.push({
        serverId,
        serverLabel: hostLabelById.get(serverId) ?? serverId,
        agents: session.agents,
        workspaces: session.workspaces,
      });
    }
    return inputs;
  }, [hosts, sessions]);

  const model = useMemo(
    () =>
      buildTaskBoardModel({
        sessions: sessionInputs,
        filters,
        nowMs,
      }),
    [sessionInputs, filters, nowMs],
  );

  const hasLiveClockItems = model.summary.running > 0 || model.summary.waiting > 0;
  useEffect(() => {
    if (!hasLiveClockItems) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [hasLiveClockItems]);

  const setFilter = useCallback(
    <K extends keyof TaskBoardFilters>(key: K, value: TaskBoardFilters[K]) => {
      setFilters((current) => (current[key] === value ? current : { ...current, [key]: value }));
    },
    [],
  );

  const resetFilters = useCallback(() => {
    setFilters((current) => ({
      ...DEFAULT_TASK_BOARD_FILTERS,
      showSubtasks: current.showSubtasks,
      showArchived: current.showArchived,
      hideEmptyLanes: current.hideEmptyLanes,
      sortBy: current.sortBy,
    }));
  }, []);

  const withPending = useCallback(async (actionKey: string, run: () => Promise<void>) => {
    setPendingActions((prev) => {
      const next = new Set(prev);
      next.add(actionKey);
      return next;
    });
    try {
      await run();
    } finally {
      setPendingActions((prev) => {
        if (!prev.has(actionKey)) return prev;
        const next = new Set(prev);
        next.delete(actionKey);
        return next;
      });
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setIsRefreshing(true);
    const runtime = getHostRuntimeStore();
    try {
      await Promise.allSettled(hosts.map((host) => runtime.refreshDirectories(host.serverId)));
      setNowMs(Date.now());
    } finally {
      setIsRefreshing(false);
    }
  }, [hosts]);

  const openTask = useCallback((item: TaskBoardItem) => {
    navigateToAgent({
      serverId: item.serverId,
      agentId: item.agentId,
      workspaceId: item.workspaceId,
    });
  }, []);

  const openParentTask = useCallback(
    (item: TaskBoardItem) => {
      if (!item.parentKey) return;
      const parent = model.allItemsByKey.get(item.parentKey);
      if (parent) {
        navigateToAgent({
          serverId: parent.serverId,
          agentId: parent.agentId,
          workspaceId: parent.workspaceId,
        });
      } else if (item.parentAgentId) {
        navigateToAgent({
          serverId: item.serverId,
          agentId: item.parentAgentId,
          workspaceId: item.workspaceId,
        });
      }
    },
    [model.allItemsByKey],
  );

  const stopTask = useCallback(
    async (item: TaskBoardItem, includeSubtasks = false) => {
      const client = getHostRuntimeStore().getClient(item.serverId);
      if (!client) return;
      await withPending(`stop:${item.key}`, async () => {
        const targets = [item.agentId];
        if (includeSubtasks) {
          for (const sub of item.subtasks) {
            if (sub.lane === "running" || sub.lane === "waiting") {
              targets.push(sub.agentId);
            }
          }
        }
        await Promise.allSettled(targets.map((id) => client.cancelAgent(id)));
      });
    },
    [withPending],
  );

  const markTaskRead = useCallback(
    async (item: TaskBoardItem) => {
      const client = getHostRuntimeStore().getClient(item.serverId);
      if (!client) return;
      await withPending(`read:${item.key}`, async () => {
        await client.clearAgentAttention(item.agentId);
      });
    },
    [withPending],
  );

  const archiveTask = useCallback(
    async (item: TaskBoardItem) => {
      const confirmed = await confirmDialog({
        title: t("tasksBoard.confirmArchive.title"),
        message: t("tasksBoard.confirmArchive.message", { title: item.title }),
        confirmLabel: t("tasksBoard.actions.archive"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      await withPending(`archive:${item.key}`, async () => {
        await archiveAgent({ serverId: item.serverId, agentId: item.agentId });
      });
    },
    [archiveAgent, t, withPending],
  );

  const renameTask = useCallback(
    async (item: TaskBoardItem, nextTitle: string) => {
      const trimmed = nextTitle.trim();
      if (!trimmed) return;
      const client = getHostRuntimeStore().getClient(item.serverId);
      if (!client) return;
      await withPending(`rename:${item.key}`, async () => {
        await client.updateAgent(item.agentId, { name: trimmed });
      });
    },
    [withPending],
  );

  const respondPermission = useCallback(
    async (item: TaskBoardItem, requestId: string, response: AgentPermissionResponse) => {
      const client = getHostRuntimeStore().getClient(item.serverId);
      if (!client) return;
      await withPending(`perm:${item.key}:${requestId}`, async () => {
        await client.respondToPermissionAndWait(item.agentId, requestId, response, 15000);
      });
    },
    [withPending],
  );

  return {
    model,
    filters,
    hosts,
    nowMs,
    isRefreshing,
    pendingActions,
    setFilter,
    resetFilters,
    refreshAll,
    openTask,
    openParentTask,
    stopTask,
    markTaskRead,
    archiveTask,
    renameTask,
    respondPermission,
  };
}
