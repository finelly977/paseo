import { Plus } from "lucide-react-native";
import type { PropsWithChildren } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { SidebarHeaderRow } from "./sidebar-header-row";
import type { ShortcutKey } from "@/utils/format-shortcut";

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: PropsWithChildren) => children,
  TooltipTrigger: ({ children }: PropsWithChildren) => children,
  TooltipContent: () => null,
}));

const keys: ShortcutKey[][] = [["mod", "N"]];
const label = "新建工作区";

test("窄栏只让快捷键让位，主操作名称与按钮保持可用", async () => {
  const host = document.createElement("div");
  host.style.width = "320px";
  document.body.append(host);
  const root = createRoot(host);
  const onPress = vi.fn();

  try {
    root.render(
      <SidebarHeaderRow
        icon={Plus}
        label={label}
        onPress={onPress}
        variant="primary"
        testID="primary-sidebar-action"
        shortcutKeys={keys}
      />,
    );
    const findButton = () => host.querySelector<HTMLButtonElement>("button");
    await expect.poll(() => findButton()?.textContent).toMatch(/N$/);
    const button = findButton();
    if (!button) throw new Error("侧栏主操作没有渲染为按钮");
    expect(button.getAttribute("aria-label")).toBe(label);
    host.style.width = "200px";
    await expect.poll(() => button.textContent).toBe(label);
    expect(findButton()).toBe(button);
    button.click();
    expect(onPress).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
    host.remove();
  }
});
