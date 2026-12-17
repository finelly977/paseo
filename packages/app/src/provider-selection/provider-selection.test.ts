import { describe, expect, it } from "vitest";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { AgentProviderDefinition } from "@getpaseo/protocol/provider-manifest";
import { i18n } from "@/i18n/i18next";
import {
  buildProviderQualifiedDescription,
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  buildSelectedTriggerLabel,
  collectUpstreamProviders,
  filterAndRankModelRows,
  formatModelDisplayWithSupplier,
  matchesModelSearch,
  resolveSelectedModelLabel,
  resolveSubmissionReadiness,
} from "./provider-selection";

describe("combined model selector data", () => {
  const codexModel: AgentModelDefinition = {
    provider: "codex",
    id: "gpt-5.4",
    label: "GPT-5.4",
  };

  function snapshotEntry(
    overrides: Partial<ProviderSnapshotEntry> & Pick<ProviderSnapshotEntry, "provider">,
  ): ProviderSnapshotEntry {
    return {
      ...overrides,
      provider: overrides.provider,
      status: overrides.status ?? "ready",
      enabled: overrides.enabled ?? true,
      label: overrides.label ?? overrides.provider,
      description: overrides.description ?? `${overrides.provider} provider`,
      defaultModeId: overrides.defaultModeId ?? "default",
      modes: overrides.modes ?? [],
      models: overrides.models ?? [codexModel],
    };
  }

  it("builds selector providers from ready enabled snapshot entries", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codex",
          label: "Codex",
          models: [codexModel],
        }),
      ]),
    ).toEqual([
      {
        id: "codex",
        label: "Codex",
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codex:gpt-5.4",
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
              description: "gpt-5.4",
              isDefault: undefined,
            },
          ],
        },
      },
    ]);
  });

  it("hides non-selectable models from selector data", () => {
    const nonSelectableModel: AgentModelDefinition = {
      ...codexModel,
      id: "e2e-fast-stream",
      label: "E2E fast stream",
      isSelectable: false,
    };

    const [provider] = buildSelectableProviderSelectorProviders([
      snapshotEntry({ provider: "codex", models: [codexModel, nonSelectableModel] }),
    ]);

    expect(provider?.modelSelection).toMatchObject({
      kind: "models",
      rows: [{ modelId: "gpt-5.4" }],
    });
  });

  it("synthesizes a default model row for ready enabled providers without explicit models", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codewhale",
          label: "CodeWhale",
          models: [],
        }),
      ]),
    ).toEqual([
      {
        id: "codewhale",
        label: "CodeWhale",
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codewhale:",
              provider: "codewhale",
              providerLabel: "CodeWhale",
              modelId: "",
              modelLabel: "Default",
              description: undefined,
              isDefault: true,
            },
          ],
        },
      },
    ]);
  });

  it("excludes disabled providers from selector data", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codewhale",
          label: "CodeWhale",
          enabled: false,
          models: [],
        }),
      ]),
    ).toEqual([]);
  });

  it("surfaces non-ready providers with their state-specific selection", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({ provider: "loading-provider", status: "loading", models: [] }),
        snapshotEntry({
          provider: "error-provider",
          status: "error",
          error: "boom",
          models: [],
        }),
        snapshotEntry({
          provider: "unavailable-provider",
          status: "unavailable",
          models: [],
        }),
      ]),
    ).toEqual([
      {
        id: "loading-provider",
        label: "loading-provider",
        modelSelection: { kind: "loading" },
      },
      {
        id: "error-provider",
        label: "error-provider",
        modelSelection: { kind: "error", message: "boom" },
      },
      {
        id: "unavailable-provider",
        label: "unavailable-provider",
        modelSelection: { kind: "error", message: "Unavailable" },
      },
    ]);
  });

  it("builds selector providers from an already-curated provider list", () => {
    const providerDefinitions: AgentProviderDefinition[] = [
      {
        id: "codex",
        label: "Codex",
        description: "Codex provider",
        defaultModeId: "auto",
        modes: [],
      },
    ];

    expect(
      buildProviderSelectorProviders({
        providerDefinitions,
        modelsByProvider: new Map([["codex", [codexModel]]]),
      }),
    ).toEqual([
      {
        id: "codex",
        label: "Codex",
        modelSelection: {
          kind: "models",
          rows: [
            expect.objectContaining({
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
            }),
          ],
        },
      },
    ]);
  });

  it("matches across label, provider, and description with multi-token fuzzy search", () => {
    const row = {
      favoriteKey: "opencode:opencode-zen/kimi-k2.5",
      provider: "opencode",
      providerLabel: "OpenCode",
      modelId: "opencode-zen/kimi-k2.5",
      modelLabel: "Kimi K2.5",
      description: "OpenCode Zen - kimi",
    };

    expect(matchesModelSearch(row, "kimi zen")).toBe(true);
    expect(matchesModelSearch(row, "zen kimi")).toBe(true);
    expect(matchesModelSearch(row, "k2.5 zen")).toBe(true);
    expect(matchesModelSearch(row, "kimi gemini")).toBe(false);
  });

  it("ranks model search results by fuzzy match quality", () => {
    const rows = [
      {
        favoriteKey: "openai:gpt-4.1",
        provider: "openai",
        providerLabel: "OpenAI",
        modelId: "gpt-4.1",
        modelLabel: "GPT-4.1",
      },
      {
        favoriteKey: "openai:gpt-5.4",
        provider: "openai",
        providerLabel: "OpenAI",
        modelId: "gpt-5.4",
        modelLabel: "GPT-5.4",
      },
      {
        favoriteKey: "google:gemini",
        provider: "google",
        providerLabel: "Google",
        modelId: "gemini",
        modelLabel: "Gemini",
      },
    ];

    expect(filterAndRankModelRows(rows, "gpt54").map((row) => row.modelId)).toEqual(["gpt-5.4"]);
  });

  it("keeps the selected trigger label model-only", () => {
    expect(buildSelectedTriggerLabel("GPT-5.4")).toBe("GPT-5.4");
  });

  it("names the provider first when a model row is shown outside its provider", () => {
    const row = {
      favoriteKey: "copilot:claude-opus-5",
      provider: "copilot",
      providerLabel: "Copilot",
      modelId: "claude-opus-5",
      modelLabel: "Opus 5",
      description: "claude-opus-5",
    };

    expect(buildProviderQualifiedDescription(row)).toBe("Copilot · claude-opus-5");
    expect(buildProviderQualifiedDescription({ ...row, description: undefined })).toBe("Copilot");
  });

  it("resolves selected labels from explicit provider model-selection state", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        label: "Codex",
        models: [codexModel],
      }),
      snapshotEntry({
        provider: "codewhale",
        label: "CodeWhale",
        models: [],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "gpt-5.4",
        isLoading: false,
      }),
    ).toBe("GPT-5.4");
    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codewhale",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Default");
  });

  it("distinguishes a loading selection from a resolved empty selection", () => {
    expect(
      resolveSelectedModelLabel({
        providers: [],
        selectedProvider: "",
        selectedModel: "",
        isLoading: true,
      }),
    ).toBe("Loading...");
    expect(
      resolveSelectedModelLabel({
        providers: [],
        selectedProvider: "",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Select model");
  });

  it("keeps a stored selected model visible when current snapshot rows no longer offer it", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        label: "Codex",
        models: [{ provider: "codex", id: "gpt-5.4", label: "GPT-5.4", isDefault: true }],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "gpt-5.3",
        isLoading: false,
      }),
    ).toBe("gpt-5.3");
  });

  it("keeps provider snapshot errors visible in the selected trigger label", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "opencode",
        label: "OpenCode",
        status: "error",
        error: "OpenCode app.agents timed out after 10s",
        models: [],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "opencode",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Error");
  });

  it("returns observable submission readiness reasons", () => {
    expect(
      resolveSubmissionReadiness({
        text: "hello",
        allowsEmptyAutoSubmit: false,
        providerCount: 1,
        selection: {
          provider: "codex",
          modelId: "",
          availableModels: [codexModel],
          isModelLoading: false,
        },
        autoSubmitConfig: null,
        workspaceDirectory: "/repo",
        hasClient: true,
      }),
    ).toEqual({
      ok: false,
      reason: "No model is available for the selected provider",
    });

    expect(
      resolveSubmissionReadiness({
        text: "hello",
        allowsEmptyAutoSubmit: false,
        providerCount: 1,
        selection: {
          provider: "codewhale",
          modelId: "",
          availableModels: [],
          isModelLoading: false,
        },
        autoSubmitConfig: null,
        workspaceDirectory: "/repo",
        hasClient: true,
      }),
    ).toEqual({ ok: true });
  });

  it("提取 Pi/OMP/OpenCode 多上游供应商并在同名模型、搜索与已选标签中明确区分", () => {
    const [piProvider, opencodeProvider, fallbackProvider] =
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "pi",
          label: "Pi",
          models: [
            {
              provider: "pi",
              id: "anthropic/claude-opus-4-6",
              label: "Claude Opus 4.6",
              description: "anthropic/claude-opus-4-6",
              metadata: { provider: "anthropic", modelId: "claude-opus-4-6" },
            },
            {
              provider: "pi",
              id: "cliproxy/claude-opus-4-6",
              label: "Claude Opus 4.6",
              description: "cliproxy/claude-opus-4-6",
              metadata: { provider: "cliproxy", modelId: "claude-opus-4-6" },
            },
            {
              provider: "pi",
              id: "openrouter/openai/gpt-5.4",
              label: "GPT-5.4",
              description: "openrouter/openai/gpt-5.4",
              metadata: { provider: "openrouter", modelId: "openai/gpt-5.4" },
            },
          ],
        }),
        snapshotEntry({
          provider: "opencode",
          label: "OpenCode",
          models: [
            {
              provider: "opencode",
              id: "opencode-zen/kimi-k2.5",
              label: "Kimi K2.5",
              metadata: { providerId: "opencode-zen", providerName: "OpenCode Zen" },
            },
          ],
        }),
        snapshotEntry({
          provider: "custom-multi",
          label: "Custom",
          models: [
            { provider: "custom-multi", id: "vendor-a/model-1", label: "Model 1" },
            { provider: "custom-multi", id: "vendor-b/model-1", label: "Model 1" },
          ],
        }),
      ]);

    const piRows =
      piProvider?.modelSelection.kind === "models" ? piProvider.modelSelection.rows : [];
    expect(collectUpstreamProviders(piRows)).toEqual(["anthropic", "cliproxy", "openrouter"]);
    expect(piRows.map((row) => formatModelDisplayWithSupplier(row))).toEqual([
      "Claude Opus 4.6 · anthropic",
      "Claude Opus 4.6 · cliproxy",
      "GPT-5.4 · openrouter",
    ]);
    expect(filterAndRankModelRows(piRows, "cliproxy opus").map((row) => row.modelId)).toEqual([
      "cliproxy/claude-opus-4-6",
    ]);
    expect(
      resolveSelectedModelLabel({
        providers: [piProvider!],
        selectedProvider: "pi",
        selectedModel: "cliproxy/claude-opus-4-6",
        isLoading: false,
      }),
    ).toBe("Claude Opus 4.6 (cliproxy)");

    // 单供应商 OpenCode 保留简洁的已选标签，同时行数据仍携带 providerName 供展示
    const opencodeRows =
      opencodeProvider?.modelSelection.kind === "models"
        ? opencodeProvider.modelSelection.rows
        : [];
    expect(opencodeRows[0]?.upstreamProvider).toBe("OpenCode Zen");
    expect(
      resolveSelectedModelLabel({
        providers: [opencodeProvider!],
        selectedProvider: "opencode",
        selectedModel: "opencode-zen/kimi-k2.5",
        isLoading: false,
      }),
    ).toBe("Kimi K2.5");

    // 缺少 metadata 时按多前缀回退提取上游供应商
    const fallbackRows =
      fallbackProvider?.modelSelection.kind === "models"
        ? fallbackProvider.modelSelection.rows
        : [];
    expect(collectUpstreamProviders(fallbackRows)).toEqual(["vendor-a", "vendor-b"]);
  });

  it("模型名已包含服务商时不重复追加，仍可按原始服务商筛选和搜索", () => {
    const label = "GPT-6.3 Astra · Remote magpie › ChatGPT";
    const modelId = "remote-magpie/codex/gpt-6.3-astra";
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        models: [
          { provider: "codex", id: modelId, label, isDefault: true },
          { provider: "codex", id: "other/gpt-6.3-astra", label: "GPT-6.3 Astra" },
        ],
      }),
    ]);
    const selection = providers[0].modelSelection;
    if (selection.kind !== "models") throw new Error("缺少模型列表");
    const { rows } = selection;
    const selectedLabel = (selectedModel: string) =>
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel,
        isLoading: false,
      });
    expect(selectedLabel(modelId)).toBe("GPT-6.3 Astra · Remote magpie");
    expect(selectedLabel("")).toBe("GPT-6.3 Astra · Remote magpie");
    expect(selectedLabel("other/gpt-6.3-astra")).toBe("GPT-6.3 Astra (other)");
    expect(formatModelDisplayWithSupplier(rows[0])).toBe("GPT-6.3 Astra · Remote magpie");
    expect(rows[0]).toMatchObject({
      modelLabel: label,
      modelId,
      upstreamProvider: "remote-magpie",
    });
    expect(collectUpstreamProviders(rows)).toEqual(["remote-magpie", "other"]);
    expect(filterAndRankModelRows(rows, "remote-magpie")).toEqual([rows[0]]);
    expect(filterAndRankModelRows(rows, "chatgpt")).toEqual([rows[0]]);
  });

  it.each(["›", ">"])("单供应商和无元数据的目录也省略 %s 后的渠道名称", (separator) => {
    const label = `GPT-6.3 Astra · Remote magpie ${separator} ChatGPT`;
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        models: [{ provider: "codex", id: "astra", label }],
      }),
    ]);
    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "astra",
        isLoading: false,
      }),
    ).toBe("GPT-6.3 Astra · Remote magpie");
    expect(
      formatModelDisplayWithSupplier({ modelLabel: label, upstreamProvider: "remote_magpie" }),
    ).toBe("GPT-6.3 Astra · Remote magpie");
    expect(
      formatModelDisplayWithSupplier({
        modelLabel: `Remote Magpie/GPT-6.3 Astra ${separator} ChatGPT`,
        upstreamProvider: "remote-magpie",
      }),
    ).toBe("Remote Magpie/GPT-6.3 Astra");
  });

  it.each([
    ["anthropic/Claude Opus 4.6", "Anthropic"],
    ["Kimi K2.5 (OpenCode Zen)", "opencode-zen"],
    ["GPT-6.3 · REMOTE_MAGPIE", "Remote Magpie"],
    ["模型（供应商甲）", "供应商甲"],
  ])("保留原始名称 %s，不追加其中已有的 %s", (modelLabel, upstreamProvider) => {
    expect(formatModelDisplayWithSupplier({ modelLabel, upstreamProvider })).toBe(modelLabel);
  });

  it.each([
    ["OpenAI GPT-5.4", "ai"],
    ["GPT-6.3 > 128k", "openai"],
    ["模型（供应商甲）", "供应商乙"],
    ["GPT-6.3 · Remote magpie", "remote-magpie-pro"],
  ])("服务商仅部分匹配时仍显示完整标识：%s / %s", (modelLabel, upstreamProvider) => {
    expect(formatModelDisplayWithSupplier({ modelLabel, upstreamProvider })).toBe(
      `${modelLabel} · ${upstreamProvider}`,
    );
  });

  it("uses the active app language for utility labels", async () => {
    await i18n.changeLanguage("zh-CN");
    try {
      const providers = buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "deepseek-tui",
          label: "DeepSeek TUI",
          models: [],
        }),
        snapshotEntry({
          provider: "unavailable-provider",
          status: "unavailable",
          models: [],
        }),
      ]);

      expect(getAllModelLabels(providers)).toContain("默认");
      expect(providers[1]?.modelSelection).toEqual({
        kind: "error",
        message: "不可用",
      });
      expect(
        resolveSubmissionReadiness({
          text: "",
          allowsEmptyAutoSubmit: false,
          providerCount: 1,
          selection: {
            provider: "codex",
            modelId: "gpt-5.4",
            availableModels: [codexModel],
            isModelLoading: false,
          },
          autoSubmitConfig: null,
          workspaceDirectory: "/repo",
          hasClient: true,
        }),
      ).toEqual({ ok: false, reason: "初始 prompt 必填" });
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});

function getAllModelLabels(providers: ReturnType<typeof buildSelectableProviderSelectorProviders>) {
  return providers.flatMap((provider) =>
    provider.modelSelection.kind === "models"
      ? provider.modelSelection.rows.map((row) => row.modelLabel)
      : [],
  );
}
