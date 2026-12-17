import React, { useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { applyRootUiFont } from "@/appearance/apply-root-font.web";
import {
  collectUpstreamProviders,
  resolveSelectedModelLabel,
  type ProviderSelectionModelRow,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { EMPTY_MODEL_LIBRARY } from "./preferences";
import type { ModelLibrary } from "./use-model-library";
import { ModelLibraryList } from "./model-list";
import { ModelSupplierFilter } from "./supplier-filter";

const PI_ROWS: ProviderSelectionModelRow[] = [
  {
    favoriteKey: "pi:anthropic/claude-opus-4-6",
    provider: "pi",
    providerLabel: "Pi",
    modelId: "anthropic/claude-opus-4-6",
    modelLabel: "Claude Opus 4.6",
    upstreamProvider: "anthropic",
  },
  {
    favoriteKey: "pi:cliproxy/claude-opus-4-6",
    provider: "pi",
    providerLabel: "Pi",
    modelId: "cliproxy/claude-opus-4-6",
    modelLabel: "Claude Opus 4.6",
    upstreamProvider: "cliproxy",
  },
  {
    favoriteKey: "pi:openrouter/openai/gpt-5.4",
    provider: "pi",
    providerLabel: "Pi",
    modelId: "openrouter/openai/gpt-5.4",
    modelLabel: "GPT-5.4",
    upstreamProvider: "openrouter",
  },
];

const CODEX_ROWS: ProviderSelectionModelRow[] = [
  {
    favoriteKey: "codex:gpt-5.4",
    provider: "codex",
    providerLabel: "Codex",
    modelId: "gpt-5.4",
    modelLabel: "GPT-5.4",
  },
];

const MOCK_LIBRARY: ModelLibrary = {
  preferences: EMPTY_MODEL_LIBRARY,
  ready: true,
  busy: false,
  error: null,
  save: vi.fn(),
  retry: vi.fn() as ModelLibrary["retry"],
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
  document.getElementById("paseo-ui-font")?.remove();
  document.documentElement.style.removeProperty("--paseo-ui-font");
  document.documentElement.style.removeProperty("--paseo-ui-font-size");
  document.documentElement.style.removeProperty("--paseo-sidebar-font-size");
});

function MultiSupplierFixture({
  rows,
  selectedProvider,
  selectedModel,
  onSelect,
}: {
  rows: ProviderSelectionModelRow[];
  selectedProvider: string;
  selectedModel: string;
  onSelect: (provider: string, model: string) => void;
}) {
  const [selectedSupplier, setSelectedSupplier] = useState<string | null>(null);
  const suppliers = useMemo(() => collectUpstreamProviders(rows), [rows]);
  const visibleRows = useMemo(
    () =>
      selectedSupplier ? rows.filter((row) => row.upstreamProvider === selectedSupplier) : rows,
    [rows, selectedSupplier],
  );
  return (
    <div>
      <ModelSupplierFilter
        suppliers={suppliers}
        selectedSupplier={selectedSupplier}
        onSelectSupplier={setSelectedSupplier}
      />
      <ModelLibraryList
        rows={visibleRows}
        catalogRows={rows}
        library={MOCK_LIBRARY}
        selectedProvider={selectedProvider}
        selectedModel={selectedModel}
        hideUpstreamSupplier={Boolean(selectedSupplier)}
        onSelect={onSelect}
      />
    </div>
  );
}

it("Pi 多供应商列表以无边框辅助文字展示供应商并通过下拉筛选，筛选后隐藏重复标签", async () => {
  host = document.createElement("div");
  host.id = "root";
  host.style.width = "300px";
  document.body.appendChild(host);
  root = createRoot(host);
  const onSelect = vi.fn();

  root.render(
    <MultiSupplierFixture
      rows={PI_ROWS}
      selectedProvider="pi"
      selectedModel="cliproxy/claude-opus-4-6"
      onSelect={onSelect}
    />,
  );

  await expect
    .poll(() => host?.querySelector('[data-testid="model-supplier-filter-trigger"]'))
    .not.toBeNull();
  applyRootUiFont("Arial", 16);

  // 同名模型右侧以无边框、较小字号的辅助文字标出上游供应商
  const anthropicLabel = host.querySelector<HTMLElement>(
    '[data-testid="model-supplier-label-pi:anthropic/claude-opus-4-6"]',
  );
  const cliproxyLabel = host.querySelector<HTMLElement>(
    '[data-testid="model-supplier-label-pi:cliproxy/claude-opus-4-6"]',
  );
  expect(anthropicLabel?.textContent).toBe("anthropic");
  expect(cliproxyLabel?.textContent).toBe("cliproxy");
  expect(parseFloat(getComputedStyle(anthropicLabel!).fontSize)).toBeLessThan(16);
  expect(getComputedStyle(anthropicLabel!).borderTopWidth).toBe("0px");

  // 打开供应商下拉筛选并选择 cliproxy
  const trigger = host.querySelector<HTMLElement>('[data-testid="model-supplier-filter-trigger"]');
  trigger!.click();
  await expect
    .poll(() => document.querySelector('[data-testid="model-supplier-filter-cliproxy"]'))
    .not.toBeNull();
  document.querySelector<HTMLElement>('[data-testid="model-supplier-filter-cliproxy"]')!.click();

  await expect
    .poll(() =>
      host?.querySelector('[data-testid="model-library-row-pi:anthropic/claude-opus-4-6"]'),
    )
    .toBeNull();
  expect(
    host.querySelector('[data-testid="model-library-row-pi:cliproxy/claude-opus-4-6"]'),
  ).not.toBeNull();
  // 已筛选单个供应商时自动隐藏行内重复的供应商文字
  expect(
    host.querySelector('[data-testid="model-supplier-label-pi:cliproxy/claude-opus-4-6"]'),
  ).toBeNull();
  expect(trigger?.textContent).toContain("cliproxy");

  // 切回“全部供应商”后恢复完整列表与行内供应商文字
  trigger!.click();
  await expect
    .poll(() => document.querySelector('[data-testid="model-supplier-filter-all"]'))
    .not.toBeNull();
  document.querySelector<HTMLElement>('[data-testid="model-supplier-filter-all"]')!.click();
  await expect
    .poll(() =>
      host?.querySelector('[data-testid="model-library-row-pi:openrouter/openai/gpt-5.4"]'),
    )
    .not.toBeNull();
  expect(
    host.querySelector('[data-testid="model-supplier-label-pi:cliproxy/claude-opus-4-6"]')
      ?.textContent,
  ).toBe("cliproxy");

  // 已选模型标签带供应商标识，便于在底部输入栏区分同名模型
  const providers: ProviderSelectorProvider[] = [
    { id: "pi", label: "Pi", modelSelection: { kind: "models", rows: PI_ROWS } },
  ];
  expect(
    resolveSelectedModelLabel({
      providers,
      selectedProvider: "pi",
      selectedModel: "cliproxy/claude-opus-4-6",
      isLoading: false,
    }),
  ).toBe("Claude Opus 4.6 (cliproxy)");
});

it("单供应商模型列表不显示多余的供应商筛选下拉和文字", async () => {
  host = document.createElement("div");
  host.id = "root";
  host.style.width = "300px";
  document.body.appendChild(host);
  root = createRoot(host);

  root.render(
    <MultiSupplierFixture
      rows={CODEX_ROWS}
      selectedProvider="codex"
      selectedModel="gpt-5.4"
      onSelect={vi.fn()}
    />,
  );

  await expect
    .poll(() => host?.querySelector('[data-testid="model-library-row-codex:gpt-5.4"]'))
    .not.toBeNull();
  expect(host.querySelector('[data-testid="model-supplier-filter-trigger"]')).toBeNull();
  expect(host.querySelector('[data-testid^="model-supplier-label-"]')).toBeNull();
});
