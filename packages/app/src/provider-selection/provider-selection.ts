import type {
  AgentMode,
  AgentModelDefinition,
  AgentProvider,
  ProviderSnapshotEntry,
} from "@getpaseo/protocol/agent-types";
import type { AgentProviderDefinition } from "@getpaseo/protocol/provider-manifest";
import type { DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import { i18n } from "@/i18n/i18next";
import { compareMatchScores, scoreTextFields } from "@/utils/score-match";
import { filterSelectableModels } from "./model-catalog";

export interface ProviderSelectionModelRow {
  /** 提供方与模型组成的稳定身份，同时用于列表、收藏与排序。 */
  favoriteKey: string;
  provider: string;
  providerLabel: string;
  modelId: string;
  modelLabel: string;
  /** 多上游提供方（如 Pi、OMP、OpenCode）中该模型归属的上游供应商标识或名称。 */
  upstreamProvider?: string;
  description?: string;
  isDefault?: boolean;
}

function buildModelRowKey(provider: string, modelId: string): string {
  return `${provider}:${modelId}`;
}

export type ProviderModelSelection =
  | { kind: "models"; rows: ProviderSelectionModelRow[] }
  | { kind: "loading" }
  | { kind: "error"; message: string };

export interface ProviderSelectorProvider {
  id: string;
  label: string;
  modelSelection: ProviderModelSelection;
}

export interface ProviderSelectionState {
  provider: AgentProvider | null;
  modelId: string;
  modeId: string;
  thinkingOptionId: string;
  availableModels: AgentModelDefinition[];
  modeOptions: AgentMode[];
}

export interface ProviderSelectionReadiness {
  ok: boolean;
  reason?: string;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractModelIdPrefix(modelId: string): string | undefined {
  const slashIndex = modelId.indexOf("/");
  if (slashIndex <= 0) return undefined;
  const prefix = modelId.slice(0, slashIndex).trim();
  if (!prefix || prefix.toLowerCase() === "models") return undefined;
  return prefix;
}

/**
 * 从模型元数据（Pi/OMP 的 `metadata.provider`、OpenCode 的 `metadata.providerName`/`providerId`）
 * 提取上游供应商名称；旧服务端缺少元数据时按需回退到 `<supplier>/<model>` 前缀。
 */
export function resolveModelUpstreamProvider(
  model: AgentModelDefinition,
  allowIdPrefixFallback = false,
): string | undefined {
  const metadata = model.metadata;
  if (metadata) {
    const fromMetadata =
      readNonEmptyString(metadata.providerName) ??
      readNonEmptyString(metadata.provider) ??
      readNonEmptyString(metadata.providerId);
    if (fromMetadata) {
      return fromMetadata;
    }
  }
  return allowIdPrefixFallback ? extractModelIdPrefix(model.id) : undefined;
}

export function collectUpstreamProviders(rows: readonly ProviderSelectionModelRow[]): string[] {
  const seen = new Set<string>();
  const suppliers: string[] = [];
  for (const row of rows) {
    if (!row.upstreamProvider || seen.has(row.upstreamProvider)) continue;
    seen.add(row.upstreamProvider);
    suppliers.push(row.upstreamProvider);
  }
  return suppliers;
}

type ModelLabel = Pick<ProviderSelectionModelRow, "modelLabel" | "upstreamProvider">;

function modelLabelWords(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.+]+/gu, " ")
    .trim();
}

/** 只简化显示，原始模型名和供应商仍用于搜索、筛选与选择。 */
export function getModelDisplayParts({ modelLabel, upstreamProvider }: ModelLabel) {
  const routeStart = modelLabel.search(/[›>](?=\s*\S)/u);
  const prefix = routeStart < 0 ? modelLabel : modelLabel.slice(0, routeStart).trimEnd();
  const supplier = upstreamProvider && modelLabelWords(upstreamProvider);
  // 按完整词组匹配 Remote magpie 与 remote-magpie，避免把 ai 误认为 OpenAI。
  const includesSupplier = (text: string) =>
    supplier && ` ${modelLabelWords(text)} `.includes(` ${supplier} `);
  // 有些目录只返回“模型 · 供应商 › 下游渠道”，不提供单独的供应商元数据。
  const embeddedSupplier =
    routeStart > 0 && (/\S\s*·\s*\S/u.test(prefix) || includesSupplier(prefix));
  const label = embeddedSupplier ? prefix : modelLabel;
  const supplierLabel = includesSupplier(modelLabel) ? undefined : upstreamProvider;
  return {
    label,
    supplierLabel,
    displayTitle: supplierLabel ? `${label} · ${supplierLabel}` : label,
  };
}

export function formatModelDisplayWithSupplier(row: ModelLabel): string {
  return getModelDisplayParts(row).displayTitle;
}

export function formatModelChoiceLabel(row: ModelLabel, multiSupplier: boolean): string {
  const { label, supplierLabel } = getModelDisplayParts(row);
  return multiSupplier && supplierLabel ? `${label} (${supplierLabel})` : label;
}

function buildModelRows(
  provider: string,
  providerLabel: string,
  models: AgentModelDefinition[],
): ProviderSelectionModelRow[] {
  const idPrefixes = new Set<string>();
  for (const model of models) {
    const prefix = extractModelIdPrefix(model.id);
    if (prefix) idPrefixes.add(prefix);
  }
  const allowIdPrefixFallback = idPrefixes.size >= 2;

  return models.map((model) => {
    const upstreamProvider = resolveModelUpstreamProvider(model, allowIdPrefixFallback);
    return {
      favoriteKey: buildModelRowKey(provider, model.id),
      provider,
      providerLabel,
      modelId: model.id,
      modelLabel: model.label,
      ...(upstreamProvider ? { upstreamProvider } : {}),
      description: model.description ?? model.id,
      isDefault: model.isDefault,
    };
  });
}

function buildSyntheticDefaultRow(
  provider: string,
  providerLabel: string,
): ProviderSelectionModelRow {
  return {
    favoriteKey: buildModelRowKey(provider, ""),
    provider,
    providerLabel,
    modelId: "",
    modelLabel: i18n.t("providerSelection.defaultModel"),
    description: undefined,
    isDefault: true,
  };
}

function buildModelSelection(
  provider: string,
  providerLabel: string,
  models: AgentModelDefinition[] | null,
): ProviderModelSelection {
  if (models === null) {
    return { kind: "loading" };
  }
  const selectableModels = filterSelectableModels(models) ?? [];
  if (selectableModels.length === 0) {
    return { kind: "models", rows: [buildSyntheticDefaultRow(provider, providerLabel)] };
  }
  return { kind: "models", rows: buildModelRows(provider, providerLabel, selectableModels) };
}

function buildEntryModelSelection(
  entry: ProviderSnapshotEntry,
  label: string,
): ProviderModelSelection {
  if ((entry.models?.length ?? 0) > 0) {
    return buildModelSelection(entry.provider, label, entry.models ?? null);
  }
  if (entry.status === "ready") {
    return buildModelSelection(entry.provider, label, entry.models ?? null);
  }
  if (entry.status === "loading") {
    return { kind: "loading" };
  }
  return {
    kind: "error",
    message:
      entry.error ??
      (entry.status === "unavailable"
        ? i18n.t("providerSelection.unavailable")
        : i18n.t("providerSelection.unknownError")),
  };
}

export function buildProviderSelectorProviders(input: {
  providerDefinitions: AgentProviderDefinition[];
  modelsByProvider: Map<string, AgentModelDefinition[]>;
}): ProviderSelectorProvider[] {
  return input.providerDefinitions.map((definition) => ({
    id: definition.id,
    label: definition.label,
    modelSelection: buildModelSelection(
      definition.id,
      definition.label,
      input.modelsByProvider.has(definition.id)
        ? (input.modelsByProvider.get(definition.id) ?? [])
        : null,
    ),
  }));
}

export function buildSelectableProviderSelectorProviders(
  entries: ProviderSnapshotEntry[] | undefined,
): ProviderSelectorProvider[] {
  return (entries ?? [])
    .filter((entry) => entry.enabled)
    .map((entry) => {
      const label = entry.label ?? entry.provider;
      return {
        id: entry.provider,
        label,
        modelSelection: buildEntryModelSelection(entry, label),
      };
    });
}

export function getProviderModelRows(
  provider: ProviderSelectorProvider,
): ProviderSelectionModelRow[] {
  return provider.modelSelection.kind === "models" ? provider.modelSelection.rows : [];
}

export function getAllProviderModelRows(
  providers: ProviderSelectorProvider[],
): ProviderSelectionModelRow[] {
  return providers.flatMap(getProviderModelRows);
}

export function resolveSelectedModelLabel(input: {
  providers: ProviderSelectorProvider[];
  selectedProvider: string;
  selectedModel: string;
  isLoading: boolean;
}): string {
  const selectedProvider = input.selectedProvider.trim();
  if (!selectedProvider) {
    return input.isLoading
      ? i18n.t("providerSelection.loading")
      : i18n.t("providerSelection.selectModel");
  }

  const provider = input.providers.find((entry) => entry.id === selectedProvider);
  if (!provider) {
    return input.isLoading
      ? i18n.t("providerSelection.loading")
      : i18n.t("providerSelection.selectModel");
  }
  if (provider.modelSelection.kind === "loading") {
    return i18n.t("providerSelection.loading");
  }
  if (provider.modelSelection.kind === "error") {
    return i18n.t("providerSelection.error");
  }
  if (provider.modelSelection.kind !== "models") {
    return i18n.t("providerSelection.selectModel");
  }

  const model = provider.modelSelection.rows.find((entry) => entry.modelId === input.selectedModel);
  const selectedModel = input.selectedModel.trim();
  if (!model && selectedModel) {
    return selectedModel;
  }
  const defaultModel = provider.modelSelection.rows.find((row) => row.isDefault);
  const resolvedRow = model ?? defaultModel ?? provider.modelSelection.rows[0];
  if (!resolvedRow) {
    return i18n.t("providerSelection.selectModel");
  }
  return formatModelChoiceLabel(
    resolvedRow,
    Boolean(resolvedRow.upstreamProvider) &&
      collectUpstreamProviders(provider.modelSelection.rows).length >= 2,
  );
}

export function buildSelectedTriggerLabel(modelLabel: string): string {
  return modelLabel;
}

/**
 * Cross-provider result rows need the provider named up front: the same model
 * label ships on several providers at once.
 */
export function buildProviderQualifiedDescription(row: ProviderSelectionModelRow): string {
  return row.description ? `${row.providerLabel} · ${row.description}` : row.providerLabel;
}

export function matchesModelSearch(
  row: ProviderSelectionModelRow,
  normalizedQuery: string,
): boolean {
  return scoreModelRow(row, normalizedQuery) !== null;
}

function getModelRowSearchFields(row: ProviderSelectionModelRow): string[] {
  return [
    row.modelLabel,
    row.upstreamProvider ?? "",
    row.modelId,
    row.providerLabel,
    row.description ?? "",
  ];
}

export function scoreModelRow(row: ProviderSelectionModelRow, normalizedQuery: string) {
  return scoreTextFields(normalizedQuery, getModelRowSearchFields(row));
}

export function filterAndRankModelRows(
  rows: ProviderSelectionModelRow[],
  normalizedQuery: string,
): ProviderSelectionModelRow[] {
  if (!normalizedQuery) return rows;
  const scored = rows
    .map((row) => ({ row, score: scoreModelRow(row, normalizedQuery) }))
    .filter(
      (
        entry,
      ): entry is { row: ProviderSelectionModelRow; score: NonNullable<typeof entry.score> } =>
        Boolean(entry.score),
    );

  scored.sort((a, b) => {
    const cmp = compareMatchScores(a.score, b.score);
    if (cmp !== 0) return cmp;
    return a.row.modelLabel.localeCompare(b.row.modelLabel);
  });

  return scored.map((entry) => entry.row);
}

export function resolveEffectiveComposerModelId(selection: ProviderSelectionState): string {
  const selectedModelId = selection.modelId.trim();
  if (selectedModelId) {
    return selectedModelId;
  }
  return (
    selection.availableModels.find((model) => model.isDefault)?.id ??
    selection.availableModels[0]?.id ??
    ""
  );
}

export function resolveEffectiveComposerThinkingOptionId(
  selection: ProviderSelectionState,
  effectiveModelId: string,
): string {
  const selectedThinkingOptionId = selection.thinkingOptionId.trim();
  if (selectedThinkingOptionId) {
    return selectedThinkingOptionId;
  }

  const selectedModelDefinition =
    selection.availableModels.find((model) => model.id === effectiveModelId) ?? null;
  return selectedModelDefinition?.defaultThinkingOptionId ?? "";
}

export function buildDraftCommandConfig(input: {
  selection: ProviderSelectionState;
  cwd: string;
  effectiveModelId: string;
  effectiveThinkingOptionId: string;
  featureValues?: Record<string, unknown>;
}): DraftCommandConfig | undefined {
  const cwd = input.cwd.trim();
  if (!input.selection.provider || !cwd) {
    return undefined;
  }

  return {
    provider: input.selection.provider,
    cwd,
    ...(input.selection.modeOptions.length > 0 && input.selection.modeId !== ""
      ? { modeId: input.selection.modeId }
      : {}),
    ...(input.effectiveModelId ? { model: input.effectiveModelId } : {}),
    ...(input.effectiveThinkingOptionId
      ? { thinkingOptionId: input.effectiveThinkingOptionId }
      : {}),
    ...(input.featureValues ? { featureValues: input.featureValues } : {}),
  };
}

export function resolveSubmissionReadiness(input: {
  text: string;
  allowsEmptyAutoSubmit: boolean;
  providerCount: number;
  selection: {
    provider: AgentProvider | string | null;
    modelId: string;
    availableModels: readonly unknown[];
    isModelLoading: boolean;
  };
  autoSubmitConfig: { provider: string; model: string | null } | null;
  workspaceDirectory: string | null;
  hasClient: boolean;
}): ProviderSelectionReadiness {
  if (!input.allowsEmptyAutoSubmit && !input.text.trim()) {
    return { ok: false, reason: i18n.t("providerSelection.readiness.initialPromptRequired") };
  }
  if (input.providerCount === 0) {
    return { ok: false, reason: i18n.t("providerSelection.readiness.noProviders") };
  }
  if (!(input.autoSubmitConfig?.provider ?? input.selection.provider)) {
    return { ok: false, reason: i18n.t("providerSelection.selectModel") };
  }
  if (input.selection.isModelLoading) {
    return { ok: false, reason: i18n.t("providerSelection.readiness.modelDefaultsLoading") };
  }
  const hasSelectedModel = Boolean(input.autoSubmitConfig?.model ?? input.selection.modelId);
  if (!hasSelectedModel && input.selection.availableModels.length > 0) {
    return { ok: false, reason: i18n.t("providerSelection.readiness.noModelAvailable") };
  }
  if (!input.workspaceDirectory) {
    return { ok: false, reason: i18n.t("providerSelection.readiness.workspaceDirectoryNotFound") };
  }
  if (!input.hasClient) {
    return { ok: false, reason: i18n.t("providerSelection.readiness.hostDisconnected") };
  }
  return { ok: true };
}
