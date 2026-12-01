import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { StyleSheet as NativeStyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import { darkTheme, type Theme } from "@/styles/theme";
import { OrchestrationPresetControl } from "./orchestration-preset-control";

const state = vi.hoisted(() => ({
  theme: null as Theme | null,
  pressed: false,
  hovered: false,
  open: false,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (build: (theme: Theme) => Record<string, ViewStyle>) =>
      new Proxy(
        {},
        {
          get: (_target, name: string) => {
            if (!state.theme) throw new Error("测试主题未设置");
            return build(state.theme)[name];
          },
        },
      ),
  },
  withUnistyles: (Component: unknown) => Component,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === "settings.orchestrationPresets.primaryMismatchHint") {
        return `需新建 ${params?.provider} 会话`;
      }
      return key;
    },
  }),
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: () => () => null,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => null,
}));
vi.mock("./control", () => ({ AgentControlIconGlyph: () => null }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuTrigger: ({
    children,
    style,
    disabled,
    testID,
  }: {
    children: ReactNode;
    style: (value: typeof state) => StyleProp<ViewStyle>;
    disabled?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        disabled,
        "data-testid": testID,
        style: NativeStyleSheet.flatten(style(state)),
      },
      children,
    ),
  DropdownMenuContent: ({ children, testID }: { children: ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
}));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Pressable: ({
      children,
      onPress,
      disabled,
      testID,
      accessibilityState,
    }: {
      children: ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      testID?: string;
      accessibilityState?: { selected?: boolean; disabled?: boolean };
    }) =>
      React.createElement(
        "button",
        {
          type: "button",
          disabled,
          "data-testid": testID,
          "data-selected": accessibilityState?.selected ? "true" : "false",
          onClick: disabled ? undefined : onPress,
        },
        children,
      ),
  };
});

const PRESETS: OrchestrationPreset[] = [
  {
    id: "agy-codex",
    name: "Agy + Codex",
    primary: { provider: "agy", rolePrompt: "Lead" },
    workers: [
      {
        id: "codex-impl",
        name: "Codex",
        provider: "codex",
        workspaceStrategy: "shared",
        rolePrompt: "Impl",
      },
    ],
  },
  {
    id: "claude-codex",
    name: "Claude + Codex",
    primary: { provider: "claude", rolePrompt: "Architect" },
    workers: [
      {
        id: "codex-wt",
        name: "Codex WT",
        provider: "codex",
        workspaceStrategy: "worktree",
        rolePrompt: "Worktree",
      },
    ],
  },
];

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots) act(() => root.unmount());
  roots.length = 0;
  vi.unstubAllGlobals();
});

function mountControl(element: ReactNode) {
  state.theme = darkTheme;
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("navigator", dom.window.navigator);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

describe("OrchestrationPresetControl", () => {
  it("disables mismatched presets on a live session with a clear hint and allows matching selection", () => {
    const onSelectPreset = vi.fn();
    const onManagePresets = vi.fn();

    const container = mountControl(
      <OrchestrationPresetControl
        presets={PRESETS}
        selectedPresetId="agy-codex"
        currentProvider="agy"
        providerLocked
        providerLabels={
          new Map([
            ["agy", "Antigravity"],
            ["claude", "Claude"],
            ["codex", "Codex"],
          ])
        }
        onSelectPreset={onSelectPreset}
        onManagePresets={onManagePresets}
        surface="menu"
      />,
    );

    const trigger = container.querySelector('[data-testid="agent-orchestration-preset-selector"]');
    expect(trigger?.textContent).toContain("Agy + Codex");

    const noneItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="orchestration-preset-option-none"]',
    );
    const agyItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="orchestration-preset-option-agy-codex"]',
    );
    const claudeItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="orchestration-preset-option-claude-codex"]',
    );
    const manageItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="orchestration-preset-manage"]',
    );

    expect(agyItem?.disabled).toBe(false);
    expect(agyItem?.dataset.selected).toBe("true");
    expect(agyItem?.textContent).toContain("Antigravity → Codex");
    expect(claudeItem?.disabled).toBe(true);
    expect(claudeItem?.textContent).toContain("需新建 Claude 会话");

    act(() => {
      claudeItem?.click();
      agyItem?.click();
      noneItem?.click();
      manageItem?.click();
    });

    expect(onSelectPreset).toHaveBeenCalledTimes(2);
    expect(onSelectPreset).toHaveBeenNthCalledWith(1, "agy-codex");
    expect(onSelectPreset).toHaveBeenNthCalledWith(2, null);
    expect(onManagePresets).toHaveBeenCalledTimes(1);
  });

  it("enables all presets in draft mode regardless of current provider", () => {
    const onSelectPreset = vi.fn();

    const container = mountControl(
      <OrchestrationPresetControl
        presets={PRESETS}
        selectedPresetId={null}
        currentProvider="agy"
        providerLocked={false}
        providerLabels={
          new Map([
            ["agy", "Antigravity"],
            ["claude", "Claude"],
            ["codex", "Codex"],
          ])
        }
        onSelectPreset={onSelectPreset}
        surface="sheet"
      />,
    );

    const claudeItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="orchestration-preset-option-claude-codex"]',
    );
    expect(claudeItem?.disabled).toBe(false);
    act(() => {
      claudeItem?.click();
    });
    expect(onSelectPreset).toHaveBeenCalledWith("claude-codex");
  });
});
