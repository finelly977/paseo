import React, { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import {
  useSidebarWorkspacesList,
  type SidebarProjectEntry,
  type SidebarWorkspaceEntry,
  type SidebarWorkspacesListResult,
} from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarWorkspaceEntries } from "@/hooks/use-sidebar-workspace-entries";
import type { StatusGroup } from "@/hooks/sidebar-status-view-model";
import {
  usePinnedSidebarKeys,
  useProjectPinnedSidebarKeys,
  type PinnedSidebarGroups,
} from "@/hooks/use-sidebar-pins";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarViewStore, type SidebarGroupMode } from "@/stores/sidebar-view-store";
import type { SidebarShortcutModel } from "@/utils/sidebar-shortcuts";
import { buildSidebarProjection } from "./sidebar-projection";
import { filterItemsByProjects, resolveActiveProjectFilters } from "./sidebar-project-filter";
import {
  areSidebarWorkspaceEntryListsEqual,
  selectRunningSidebarWorkspaces,
} from "./sidebar-running-filter";

interface SidebarModel extends SidebarWorkspacesListResult {
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  allProjects: SidebarProjectEntry[];
  resolvedProjectFilters: readonly string[];
  groupMode: SidebarGroupMode;
  runningOnly: boolean;
  runningWorkspaces: readonly SidebarWorkspaceEntry[];
  statusGroups: StatusGroup[];
  pinnedGroups: PinnedSidebarGroups;
  collapsedProjectKeys: ReadonlySet<string>;
  toggleProjectCollapsed: (projectKey: string) => void;
  shortcutModel: SidebarShortcutModel;
}

const SidebarModelContext = createContext<SidebarModel | null>(null);
const EMPTY_WORKSPACE_ENTRIES = new Map<string, SidebarWorkspaceEntry>();
const EMPTY_RUNNING_WORKSPACES: SidebarWorkspaceEntry[] = [];

export function SidebarModelProvider({
  active,
  children,
}: {
  active?: boolean;
  children: ReactNode;
}) {
  const list = useSidebarWorkspacesList();
  const groupMode = useSidebarViewStore((state) => state.groupMode);
  const projectFilters = useSidebarViewStore((state) => state.projectFilters);
  const runningOnly = useSidebarViewStore((state) => state.runningOnly);
  const collapsedProjectKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedProjectKeys,
  );
  const collapsedStatusGroupKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedStatusGroupKeys,
  );
  const pinnedCollapsed = useSidebarCollapsedSectionsStore((state) => state.collapsedPinned);
  const toggleProjectCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.toggleProjectCollapsed,
  );
  const resolvedProjectFilters = useMemo(
    () =>
      resolveActiveProjectFilters(
        projectFilters,
        new Set(list.projects.map((project) => project.projectKey)),
      ),
    [list.projects, projectFilters],
  );
  const filteredProjects = useMemo(
    () =>
      filterItemsByProjects({
        items: list.projects,
        projectFilters: resolvedProjectFilters,
      }),
    [list.projects, resolvedProjectFilters],
  );
  const filteredWorkspacePlacements = useMemo(
    () =>
      filterItemsByProjects({
        items: list.workspacePlacements,
        projectFilters: resolvedProjectFilters,
      }),
    [list.workspacePlacements, resolvedProjectFilters],
  );
  const isStatusMode = groupMode === "status";
  const workspaceEntriesByKey = useSidebarWorkspaceEntries(
    filteredWorkspacePlacements,
    active !== false || isStatusMode || runningOnly,
  );
  const previousRunningWorkspacesRef = useRef<SidebarWorkspaceEntry[]>(EMPTY_RUNNING_WORKSPACES);
  const runningWorkspaces = useMemo(() => {
    const next = selectRunningSidebarWorkspaces(workspaceEntriesByKey, list.projectNamesByKey);
    if (next.length === 0) {
      previousRunningWorkspacesRef.current = EMPTY_RUNNING_WORKSPACES;
      return EMPTY_RUNNING_WORKSPACES;
    }
    if (areSidebarWorkspaceEntryListsEqual(previousRunningWorkspacesRef.current, next)) {
      return previousRunningWorkspacesRef.current;
    }
    previousRunningWorkspacesRef.current = next;
    return next;
  }, [list.projectNamesByKey, workspaceEntriesByKey]);
  const projectionWorkspaceEntriesByKey = isStatusMode
    ? workspaceEntriesByKey
    : EMPTY_WORKSPACE_ENTRIES;
  const projectionRunningWorkspaces = runningOnly ? runningWorkspaces : EMPTY_RUNNING_WORKSPACES;
  const pinnedKeys = usePinnedSidebarKeys(filteredProjects);
  const projectPinnedKeys = useProjectPinnedSidebarKeys(filteredProjects);
  const projection = useMemo(
    () =>
      buildSidebarProjection({
        projects: filteredProjects,
        pinnedKeys,
        projectPinnedKeys,
        workspaceEntriesByKey: projectionWorkspaceEntriesByKey,
        projectNamesByKey: list.projectNamesByKey,
        groupMode,
        pinnedCollapsed,
        collapsedProjectKeys,
        collapsedStatusGroupKeys,
        runningOnly,
        runningWorkspaces: projectionRunningWorkspaces,
      }),
    [
      collapsedProjectKeys,
      collapsedStatusGroupKeys,
      groupMode,
      list.projectNamesByKey,
      filteredProjects,
      pinnedKeys,
      projectPinnedKeys,
      pinnedCollapsed,
      projectionRunningWorkspaces,
      projectionWorkspaceEntriesByKey,
      runningOnly,
    ],
  );
  const value = useMemo(
    () => ({
      ...list,
      projects: projection.projects,
      workspacePlacements: filteredWorkspacePlacements,
      allProjects: list.projects,
      resolvedProjectFilters,
      workspaceEntriesByKey,
      groupMode,
      runningOnly,
      runningWorkspaces,
      statusGroups: projection.statusGroups,
      pinnedGroups: projection.pinnedGroups,
      collapsedProjectKeys,
      toggleProjectCollapsed,
      shortcutModel: projection.shortcutModel,
    }),
    [
      collapsedProjectKeys,
      filteredWorkspacePlacements,
      groupMode,
      list,
      projection,
      resolvedProjectFilters,
      runningOnly,
      runningWorkspaces,
      toggleProjectCollapsed,
      workspaceEntriesByKey,
    ],
  );

  return <SidebarModelContext.Provider value={value}>{children}</SidebarModelContext.Provider>;
}

export function useSidebarModel(): SidebarModel {
  const model = useContext(SidebarModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}
