/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftAgentControls, type DraftAgentControlsProps } from "./index";
import type { Theme } from "@/styles/theme";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("react-native-unistyles", async () => {
  const { darkTheme } = await import("@/styles/theme");
  return {
    StyleSheet: {
      create: (build: ((theme: Theme) => unknown) | Record<string, unknown>) =>
        typeof build === "function" ? build(darkTheme) : build,
    },
    withUnistyles: (component: unknown) => component,
  };
});
vi.mock("@/components/model-browser", () => ({ ModelProviderGlyph: () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuTrigger: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <button type="button" data-testid={testID}>
      {children}
    </button>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => null,
  DropdownMenuItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSub: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/combobox", () => ({ Combobox: () => null, ComboboxItem: () => null }));
vi.mock("@/components/ui/combobox-trigger", () => ({
  ComboboxTrigger: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <button type="button" data-testid={testID}>
      {children}
    </button>
  ),
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({ useKeyboardActionHandler: () => {} }));
vi.mock("@/composer/keyboard-scope", () => ({
  useComposerKeyboardScope: () => ({ isActiveComposer: false }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({ useProvidersSnapshot: vi.fn() }));
vi.mock("@/hooks/use-form-preferences", () => ({
  mergeProviderPreferences: vi.fn(),
  useFormPreferences: () => ({ updatePreferences: vi.fn() }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/command-center/provider", () => ({ useCommandCenterActions: vi.fn() }));
vi.mock("@/command-center/model-contributions", () => ({ buildModelChoiceContributions: vi.fn() }));
vi.mock("@/command-center/provider-icon", () => ({ getCommandCenterProviderIcon: vi.fn() }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(vi.fn(), { getState: () => ({ sessions: {} }) }),
}));
vi.mock("./model-sheet", () => ({ CompactModelSheet: () => null }));

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  for (const root of roots) act(() => root.unmount());
  roots.length = 0;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function mountDom() {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);
  return { container, root };
}

describe("desktop composer controls & model menu", () => {
  it("输入栏和菜单只保留一份供应商名称，权限与 Fast 开关仍独立显示", () => {
    const { container, root } = mountDom();
    const modelId = "remote-magpie/codex/gpt-6.3-astra";
    const modelLabel = "GPT-6.3 Astra · Remote magpie › ChatGPT";
    const props: DraftAgentControlsProps = {
      providerDefinitions: [],
      selectedProvider: "codex",
      onSelectProvider: vi.fn(),
      modeOptions: [
        { id: "auto", label: "Default" },
        { id: "full-access", label: "Full access" },
      ],
      selectedMode: "full-access",
      onSelectMode: vi.fn(),
      models: [{ provider: "codex", id: modelId, label: modelLabel }],
      selectedModel: modelId,
      onSelectModel: vi.fn(),
      isModelLoading: false,
      modelSelectorProviders: [
        {
          id: "codex",
          label: "Codex",
          modelSelection: {
            kind: "models",
            rows: [
              {
                favoriteKey: "codex:" + modelId,
                provider: "codex",
                providerLabel: "Codex",
                modelId,
                modelLabel,
                upstreamProvider: "remote-magpie",
              },
              {
                favoriteKey: "codex:other/gpt-5.4",
                provider: "codex",
                providerLabel: "Codex",
                modelId: "other/gpt-5.4",
                modelLabel: "GPT-5.4",
                upstreamProvider: "other",
              },
            ],
          },
        },
      ],
      isAllModelsLoading: false,
      onSelectProviderAndModel: vi.fn(),
      thinkingOptions: [{ id: "high", label: "High" }],
      selectedThinkingOptionId: "high",
      onSelectThinkingOption: vi.fn(),
      features: [{ type: "toggle", id: "fast_mode", label: "Fast", value: false }],
      onSetFeature: vi.fn(),
    };

    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <DraftAgentControls {...props} />
        </QueryClientProvider>,
      ),
    );

    const trigger = container.querySelector('[data-testid="agent-role-selector"]');
    expect(trigger?.textContent).toMatch(/^GPT-6\.3 Astra · Remote magpie\s*· High$/);
    const model = container.querySelector(`[data-testid="model-row-codex-${modelId}"]`);
    expect(model?.textContent).toBe("GPT-6.3 Astra · Remote magpie");
    expect(model?.getAttribute("aria-label")).toBe("GPT-6.3 Astra · Remote magpie");
    expect(
      container.querySelector('[data-testid="model-supplier-label-codex:other/gpt-5.4"]')
        ?.textContent,
    ).toBe("other");
    const modeButtons = container.querySelectorAll('[data-testid="mode-control"]');
    // One on toolbar only, none duplicated inside the model menu footer.
    expect(modeButtons.length).toBe(1);
    expect(modeButtons[0]?.textContent).toContain("Full access");
    const fastToggle = container.querySelector<HTMLElement>('[data-testid="thinking-fast-toggle"]');
    expect(fastToggle?.getAttribute("aria-checked")).toBe("false");
    act(() => fastToggle?.click());
    expect(props.onSetFeature).toHaveBeenCalledWith("fast_mode", true);
  });
});
