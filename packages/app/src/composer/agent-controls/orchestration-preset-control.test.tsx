import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { StyleSheet as NativeStyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import { darkTheme, type Theme } from "@/styles/theme";
import { OrchestrationPresetControl } from "./orchestration-preset-control";

interface CapturedMenuItem {
  testID?: string;
  label: ReactNode;
  description?: string;
  disabled?: boolean;
  muted?: boolean;
  selected?: boolean;
  onSelect?: () => void;
}

const state = vi.hoisted(() => ({
  theme: null as Theme | null,
  pressed: false,
  hovered: false,
  open: false,
  items: [] as CapturedMenuItem[],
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
      if (key === "settings.orchestrationPresets.summaryPrimary") {
        return `主：${params?.provider}`;
      }
      if (key === "settings.orchestrationPresets.summaryWorkers") {
        return `辅：${params?.workers}`;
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
vi.mock("./glyph", () => ({ ComposerToolbarGlyph: () => null }));
vi.mock("./layout-context", () => ({ useComposerControlLayout: () => ({ glyphSize: 16 }) }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuTrigger: ({
    children,
    style,
    disabled,
  }: {
    children: ReactNode;
    style: (value: typeof state) => StyleProp<ViewStyle>;
    disabled?: boolean;
  }) =>
    React.createElement(
      "button",
      { type: "button", disabled, style: NativeStyleSheet.flatten(style(state)) },
      children,
    ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) =>
    React.createElement("div", { "data-menu": "true" }, children),
  DropdownMenuSeparator: () => null,
  DropdownMenuItem: ({
    children,
    description,
    disabled,
    muted,
    selected,
    onSelect,
    testID,
  }: {
    children: ReactNode;
    description?: string;
    disabled?: boolean;
    muted?: boolean;
    selected?: boolean;
    onSelect?: () => void;
    testID?: string;
  }) => {
    state.items.push({ testID, label: children, description, disabled, muted, selected, onSelect });
    return null;
  },
}));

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

afterEach(() => {
  state.items = [];
  vi.unstubAllGlobals();
});

describe("OrchestrationPresetControl", () => {
  it("disables mismatched presets on a live session with a clear hint and allows matching selection", () => {
    state.theme = darkTheme;
    const onSelectPreset = vi.fn();
    const onManagePresets = vi.fn();
    vi.stubGlobal("React", React);

    const html = renderToStaticMarkup(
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
        surface="toolbar"
      />,
    );

    const button = new JSDOM(html).window.document.querySelector("button");
    expect(button?.textContent).toContain("Agy + Codex");

    const noneItem = state.items.find((item) => item.testID === "orchestration-preset-option-none");
    const agyItem = state.items.find(
      (item) => item.testID === "orchestration-preset-option-agy-codex",
    );
    const claudeItem = state.items.find(
      (item) => item.testID === "orchestration-preset-option-claude-codex",
    );
    const manageItem = state.items.find((item) => item.testID === "orchestration-preset-manage");

    expect(agyItem?.disabled).toBe(false);
    expect(agyItem?.selected).toBe(true);
    expect(claudeItem?.disabled).toBe(true);
    expect(claudeItem?.muted).toBe(true);
    expect(claudeItem?.description).toBe("需新建 Claude 会话");

    claudeItem?.onSelect?.();
    expect(onSelectPreset).not.toHaveBeenCalled();

    agyItem?.onSelect?.();
    expect(onSelectPreset).toHaveBeenCalledWith("agy-codex");

    noneItem?.onSelect?.();
    expect(onSelectPreset).toHaveBeenCalledWith(null);

    manageItem?.onSelect?.();
    expect(onManagePresets).toHaveBeenCalledTimes(1);
  });

  it("enables all presets in draft mode regardless of current provider", () => {
    state.theme = darkTheme;
    const onSelectPreset = vi.fn();
    vi.stubGlobal("React", React);

    renderToStaticMarkup(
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

    const claudeItem = state.items.find(
      (item) => item.testID === "orchestration-preset-option-claude-codex",
    );
    expect(claudeItem?.disabled).toBe(false);
    expect(claudeItem?.muted).toBe(false);
    claudeItem?.onSelect?.();
    expect(onSelectPreset).toHaveBeenCalledWith("claude-codex");
  });
});
