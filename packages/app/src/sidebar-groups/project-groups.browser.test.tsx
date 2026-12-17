import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text, View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyRootUiFont } from "@/appearance/apply-root-font.web";
import { SIDEBAR_TYPOGRAPHY_DATASET } from "@/styles/sidebar-typography";
import type { SidebarProjectEntry } from "@/hooks/use-sidebar-workspaces-list";
import { getGroupOrder, EMPTY_SIDEBAR_GROUPS } from "./model";
import { GroupedProjectList } from "./project-groups";
import { SIDEBAR_GROUPS_STORAGE_KEY, useSidebarGroupsStore } from "./store";

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  }),
}));

const projectRowStyle = {
  height: 32,
  justifyContent: "center" as const,
  paddingHorizontal: 8,
};
const projectTitleStyle = { fontSize: 15 };
const noopReorder = () => {};
function renderMockProject({ item }: { item: SidebarProjectEntry }) {
  return (
    <View style={projectRowStyle} testID={`mock-project-${item.projectKey}`}>
      <Text style={projectTitleStyle}>{item.projectName}</Text>
    </View>
  );
}

function makeProject(projectKey: string, projectName: string): SidebarProjectEntry {
  return {
    projectKey,
    projectName,
    projectKind: "git",
    iconWorkingDir: `/repo/${projectName}`,
    hosts: [
      {
        serverId: "srv",
        projectId: projectKey,
        iconWorkingDir: `/repo/${projectName}`,
        canCreateWorktree: true,
      },
    ],
    workspaces: [],
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  window.localStorage.removeItem(SIDEBAR_GROUPS_STORAGE_KEY);
  useSidebarGroupsStore.setState({
    dialog: null,
    data: {
      groups: [
        { id: "archive", name: "archive", collapsed: false },
        { id: "servers", name: "服务器", collapsed: false },
      ],
      membership: {
        "srv:cliproxy": "servers",
        "srv:magpie": "servers",
      },
      ungroupedCollapsed: false,
      ungroupedIndex: 0,
    },
    loadState: { status: "ready" },
    pending: 0,
  });
});

afterEach(() => {
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
  window.localStorage.removeItem(SIDEBAR_GROUPS_STORAGE_KEY);
  useSidebarGroupsStore.setState({
    dialog: null,
    data: EMPTY_SIDEBAR_GROUPS,
    loadState: { status: "ready" },
    pending: 0,
  });
  document.getElementById("paseo-ui-font")?.remove();
  document.documentElement.style.removeProperty("--paseo-ui-font");
  document.documentElement.style.removeProperty("--paseo-ui-font-size");
  document.documentElement.style.removeProperty("--paseo-sidebar-font-size");
});

function mountGroups() {
  host = document.createElement("div");
  host.id = "root";
  host.style.width = "260px";
  document.body.appendChild(host);
  root = createRoot(host);

  const projects = [
    makeProject("srv:root", "paseo"),
    makeProject("srv:cliproxy", "CLIProxyAPI"),
    makeProject("srv:magpie", "magpie"),
  ];

  root.render(
    <View dataSet={SIDEBAR_TYPOGRAPHY_DATASET}>
      <GroupedProjectList
        projects={projects}
        reorderEnabled={false}
        onReorder={noopReorder}
        extraData=""
        nestable={false}
        renderItem={renderMockProject}
      />
    </View>,
  );
}

function queryRequired(selector: string): HTMLElement {
  const element = host?.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`未找到节点：${selector}`);
  return element;
}

it("分组标题保持紧凑无数量样式、与项目左缘平齐无缩进，且折叠时才常显内联箭头", async () => {
  mountGroups();
  await expect
    .poll(() => host?.querySelector('[data-testid="sidebar-group-toggle-servers"]'))
    .not.toBeNull();

  applyRootUiFont("Arial", 16);

  const ungroupedToggle = queryRequired('[data-testid="sidebar-group-toggle-ungrouped"]');
  const archiveToggle = queryRequired('[data-testid="sidebar-group-toggle-archive"]');
  const serversToggle = queryRequired('[data-testid="sidebar-group-toggle-servers"]');
  const firstProject = queryRequired('[data-testid="mock-project-srv:cliproxy"]');

  // 未分组、自定义分组和成员项目左缘完全平齐，不再额外缩进
  expect(ungroupedToggle.getBoundingClientRect().left).toBeCloseTo(
    archiveToggle.getBoundingClientRect().left,
    0,
  );
  expect(archiveToggle.getBoundingClientRect().left).toBeCloseTo(
    serversToggle.getBoundingClientRect().left,
    0,
  );
  expect(firstProject.getBoundingClientRect().left).toBeCloseTo(
    serversToggle.getBoundingClientRect().left,
    0,
  );

  // 不再显示数量数字，展开态默认不显示箭头
  expect(serversToggle.textContent?.trim()).toBe("服务器");
  expect(host?.querySelector('[data-testid="sidebar-group-chevron-servers"]')).toBeNull();

  // 分组名称与空状态不受全局 15px 侧栏字号覆盖，与 15px 项目标题形成清晰层级
  const serverTitle = Array.from(serversToggle.querySelectorAll<HTMLElement>("div,span")).find(
    (el) => el.textContent === "服务器" && el.children.length === 0,
  );
  const projectTitle = Array.from(firstProject.querySelectorAll<HTMLElement>("div,span")).find(
    (el) => el.textContent === "CLIProxyAPI" && el.children.length === 0,
  );
  const emptyHint = Array.from(
    queryRequired('[data-testid="sidebar-group-content-archive"]').querySelectorAll<HTMLElement>(
      "div,span",
    ),
  ).find((el) => el.textContent === "暂无工作区" && el.children.length === 0);

  expect(serverTitle).toBeDefined();
  expect(projectTitle).toBeDefined();
  expect(emptyHint).toBeDefined();
  expect(parseFloat(getComputedStyle(serverTitle!).fontSize)).toBeLessThan(
    parseFloat(getComputedStyle(projectTitle!).fontSize),
  );
  expect(parseFloat(getComputedStyle(emptyHint!).fontSize)).toBeLessThan(
    parseFloat(getComputedStyle(projectTitle!).fontSize),
  );

  // 收起分组后紧跟名称右侧常显折叠箭头
  serversToggle.click();
  await expect
    .poll(() => host?.querySelector('[data-testid="sidebar-group-chevron-servers"]'))
    .not.toBeNull();
});

async function dragGroupHeader(source: HTMLElement, target: HTMLElement): Promise<void> {
  const startRect = source.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const startX = startRect.left + 40;
  const startY = startRect.top + startRect.height / 2;
  const targetY = targetRect.top + targetRect.height / 2;
  const initialStepY = targetY < startY ? startY - 12 : startY + 12;

  source.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: startX,
      clientY: startY,
    }),
  );
  document.dispatchEvent(
    new MouseEvent("mousemove", {
      bubbles: true,
      cancelable: true,
      buttons: 1,
      clientX: startX,
      clientY: initialStepY,
    }),
  );
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  expect(getComputedStyle(source).cursor).toBe("grabbing");
  document.dispatchEvent(
    new MouseEvent("mousemove", {
      bubbles: true,
      cancelable: true,
      buttons: 1,
      clientX: startX,
      clientY: targetY,
    }),
  );
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  document.dispatchEvent(
    new MouseEvent("mouseup", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: startX,
      clientY: targetY,
    }),
  );
  // 模拟浏览器在 mouseup 后派发的尾随 click，确认不会误折叠刚拖动的分组
  source.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: startX,
      clientY: targetY,
    }),
  );
}

it("桌面端鼠标按下后直接拖动分组即可上下调整顺序（含未分组），且松手不会误触发折叠", async () => {
  mountGroups();
  await expect
    .poll(() => host?.querySelector('[data-testid="sidebar-group-toggle-servers"]'))
    .not.toBeNull();

  // 短按点击仍然正常折叠与展开
  const archiveToggle = queryRequired('[data-testid="sidebar-group-toggle-archive"]');
  archiveToggle.click();
  await expect.poll(() => archiveToggle.getAttribute("aria-expanded")).toBe("false");
  archiveToggle.click();
  await expect.poll(() => archiveToggle.getAttribute("aria-expanded")).toBe("true");
  await expect.poll(() => useSidebarGroupsStore.getState().pending).toBe(0);

  // 1) 向上拖动展开的自定义分组（服务器 → archive 上方），无需等待长按
  await dragGroupHeader(
    queryRequired('[data-testid="sidebar-group-toggle-servers"]'),
    queryRequired('[data-testid="sidebar-group-toggle-archive"]'),
  );
  await expect
    .poll(() => getGroupOrder(useSidebarGroupsStore.getState().data))
    .toEqual([null, "servers", "archive"]);
  await expect.poll(() => useSidebarGroupsStore.getState().pending).toBe(0);
  expect(
    queryRequired('[data-testid="sidebar-group-toggle-servers"]').getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    queryRequired('[data-testid="sidebar-custom-group-servers"]').getBoundingClientRect().top,
  ).toBeLessThan(
    queryRequired('[data-testid="sidebar-custom-group-archive"]').getBoundingClientRect().top,
  );

  // 2) 向下拖动“未分组”越过展开的“服务器”分组
  await dragGroupHeader(
    queryRequired('[data-testid="sidebar-group-toggle-ungrouped"]'),
    queryRequired('[data-testid="sidebar-group-toggle-servers"]'),
  );
  await expect
    .poll(() => getGroupOrder(useSidebarGroupsStore.getState().data))
    .toEqual(["servers", null, "archive"]);
  expect(
    queryRequired('[data-testid="sidebar-group-toggle-ungrouped"]').getAttribute("aria-expanded"),
  ).toBe("true");
});
