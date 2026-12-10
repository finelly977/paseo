import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist, type StateStorage } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

export type SidebarGroupMode = "project" | "status";
export type SidebarProjectSortMode = "added" | "name" | "custom";

const SIDEBAR_VIEW_STORAGE_KEY = "sidebar-view";
const LEGACY_SIDEBAR_GROUP_MODE_STORAGE_KEY = "sidebar-group-mode";
const SIDEBAR_VIEW_STORE_VERSION = 4;

interface SidebarViewStoreState {
  groupMode: SidebarGroupMode;
  projectSortMode: SidebarProjectSortMode;
  // Empty means "all hosts". A non-empty list pins the sidebar to those hosts.
  hostFilters: string[];
  // 空数组表示显示全部项目；非空数组是项目视图键的允许列表。
  projectFilters: string[];
  // 仅保留在当前会话内存中，避免重启应用时落入空的运行中筛选列表。
  runningOnly: boolean;
  setGroupMode: (mode: SidebarGroupMode) => void;
  setProjectSortMode: (mode: SidebarProjectSortMode) => void;
  toggleHostFilter: (serverId: string) => void;
  clearHostFilters: () => void;
  toggleProjectFilter: (projectKey: string) => void;
  clearProjectFilters: () => void;
  setRunningOnly: (runningOnly: boolean) => void;
  toggleRunningOnly: () => void;
  reconcileHostFilters: (serverIds: readonly string[]) => void;
}

interface SidebarViewPersistedState {
  groupMode: SidebarGroupMode;
  projectSortMode: SidebarProjectSortMode;
  hostFilters: string[];
  projectFilters: string[];
}

const SidebarGroupModeSchema = z.enum(["project", "status"]);
const SidebarViewPersistedStateSchema = z.strictObject({
  groupMode: SidebarGroupModeSchema.optional(),
  projectSortMode: z.enum(["added", "name", "custom"]).optional(),
  hostFilters: z.array(z.string()).optional(),
  projectFilters: z.array(z.string()).optional(),
  hostFilter: z.string().nullable().optional(),
  groupModeByServerId: z.record(z.string(), SidebarGroupModeSchema).optional(),
});

type SidebarViewStorageState = z.infer<typeof SidebarViewPersistedStateSchema>;

function readLegacyGroupMode(persistedState: SidebarViewStorageState): SidebarGroupMode | null {
  const groupModeByServerId = persistedState.groupModeByServerId;
  if (!groupModeByServerId) {
    return null;
  }

  const modes = Object.values(groupModeByServerId);
  if (modes.length === 0) return null;
  return modes.includes("status") ? "status" : "project";
}

// Reads the host filter from any persisted shape: the current `hostFilters` array, or the
// pre-v2 single `hostFilter` string (null/absent meant "all hosts").
function readHostFilters(persistedState: SidebarViewStorageState): string[] {
  const hostFilters = persistedState.hostFilters;
  if (hostFilters) {
    return hostFilters;
  }
  // COMPAT(sidebarHostFilters): added in v0.1.102, remove after 2026-12-30 once pre-v2 persisted
  // sidebar state (a single `hostFilter` string) has aged out.
  const legacyHostFilter = persistedState.hostFilter;
  return legacyHostFilter ? [legacyHostFilter] : [];
}

export function migrateSidebarViewState(persistedState: unknown): SidebarViewPersistedState {
  const result = SidebarViewPersistedStateSchema.safeParse(persistedState);
  if (!result.success) {
    return {
      groupMode: "project",
      projectSortMode: "added",
      hostFilters: [],
      projectFilters: [],
    };
  }
  const state = result.data;

  const legacyGroupMode = readLegacyGroupMode(state);
  if (legacyGroupMode) {
    return {
      groupMode: legacyGroupMode,
      projectSortMode: "added",
      hostFilters: [],
      projectFilters: [],
    };
  }

  return {
    groupMode: state.groupMode ?? "project",
    projectSortMode: state.projectSortMode ?? "added",
    hostFilters: readHostFilters(state),
    projectFilters: state.projectFilters ?? [],
  };
}

export function createSidebarViewStorage(
  backingStorage: StateStorage = AsyncStorage,
): StateStorage {
  return {
    getItem: async (name) => {
      const value = await backingStorage.getItem(name);
      if (value !== null || name !== SIDEBAR_VIEW_STORAGE_KEY) {
        return value;
      }
      return backingStorage.getItem(LEGACY_SIDEBAR_GROUP_MODE_STORAGE_KEY);
    },
    setItem: (name, value) => backingStorage.setItem(name, value),
    removeItem: (name) => backingStorage.removeItem(name),
  };
}

export const useSidebarViewStore = create<SidebarViewStoreState>()(
  persist(
    (set) => ({
      groupMode: "project",
      projectSortMode: "added",
      hostFilters: [],
      projectFilters: [],
      runningOnly: false,
      setGroupMode: (mode) => set({ groupMode: mode }),
      setProjectSortMode: (mode) => set({ projectSortMode: mode }),
      toggleHostFilter: (serverId) =>
        set((state) => ({
          hostFilters: state.hostFilters.includes(serverId)
            ? state.hostFilters.filter((id) => id !== serverId)
            : [...state.hostFilters, serverId],
        })),
      clearHostFilters: () => set({ hostFilters: [] }),
      toggleProjectFilter: (projectKey) =>
        set((state) => ({
          projectFilters: state.projectFilters.includes(projectKey)
            ? state.projectFilters.filter((key) => key !== projectKey)
            : [...state.projectFilters, projectKey],
        })),
      clearProjectFilters: () => set({ projectFilters: [] }),
      setRunningOnly: (runningOnly) => set({ runningOnly }),
      toggleRunningOnly: () => set((state) => ({ runningOnly: !state.runningOnly })),
      reconcileHostFilters: (serverIds) =>
        set((state) => {
          if (state.hostFilters.length === 0) {
            return state;
          }
          const allowed = new Set(serverIds);
          const next = state.hostFilters.filter((id) => allowed.has(id));
          if (next.length === state.hostFilters.length) {
            return state;
          }
          return { hostFilters: next };
        }),
    }),
    {
      name: SIDEBAR_VIEW_STORAGE_KEY,
      version: SIDEBAR_VIEW_STORE_VERSION,
      storage: createValidatedPersistStorage(
        createSidebarViewStorage(),
        SidebarViewPersistedStateSchema,
      ),
      partialize: (state) => ({
        groupMode: state.groupMode,
        projectSortMode: state.projectSortMode,
        hostFilters: state.hostFilters,
        projectFilters: state.projectFilters,
      }),
      migrate: migrateSidebarViewState,
    },
  ),
);
