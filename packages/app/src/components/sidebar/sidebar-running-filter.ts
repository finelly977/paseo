import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";

export function isRunningSidebarWorkspace(workspace: SidebarWorkspaceEntry): boolean {
  return workspace.statusBucket === "running" && workspace.archivingAt === null;
}

export function selectRunningSidebarWorkspaces(
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>,
  projectNamesByKey: ReadonlyMap<string, string>,
): SidebarWorkspaceEntry[] {
  const running: SidebarWorkspaceEntry[] = [];
  for (const entry of workspaceEntriesByKey.values()) {
    if (isRunningSidebarWorkspace(entry)) {
      running.push(entry);
    }
  }
  running.sort((left, right) => compareRunningWorkspaces(left, right, projectNamesByKey));
  return running;
}

export function areSidebarWorkspaceEntryListsEqual(
  left: readonly SidebarWorkspaceEntry[],
  right: readonly SidebarWorkspaceEntry[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function compareRunningWorkspaces(
  left: SidebarWorkspaceEntry,
  right: SidebarWorkspaceEntry,
  projectNamesByKey: ReadonlyMap<string, string>,
): number {
  const leftTime = left.statusEnteredAt?.getTime() ?? null;
  const rightTime = right.statusEnteredAt?.getTime() ?? null;
  if (leftTime !== null && rightTime !== null) {
    if (leftTime !== rightTime) {
      return rightTime - leftTime;
    }
  } else if (leftTime !== null) {
    return -1;
  } else if (rightTime !== null) {
    return 1;
  }

  const leftProject = projectNamesByKey.get(left.projectKey) ?? left.projectName;
  const rightProject = projectNamesByKey.get(right.projectKey) ?? right.projectName;
  const projectCmp = leftProject.localeCompare(rightProject);
  if (projectCmp !== 0) {
    return projectCmp;
  }

  const nameCmp = left.name.localeCompare(right.name);
  if (nameCmp !== 0) {
    return nameCmp;
  }

  return left.workspaceKey.localeCompare(right.workspaceKey);
}
