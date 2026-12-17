import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { useTranslation } from "react-i18next";
import { Plus, Sparkles, Trash2 } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  getCodexProviderInjectionModels,
  type CodexProviderInjection,
  type OrchestrationPreset,
  type OrchestrationWorkspaceStrategy,
} from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { getProviderIcon } from "@/components/provider-icons";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import {
  formatAgentModeLabel,
  formatThinkingOptionLabel,
  sortThinkingOptions,
} from "@/composer/agent-controls/utils";
import {
  formatModelChoiceLabel,
  resolveModelUpstreamProvider,
} from "@/provider-selection/provider-selection";
import { useIsCompactFormFactor } from "@/constants/layout";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";
import {
  buildOrchestrationPresetFromDraft,
  buildTemplatePresetDraft,
  createEmptyWorkerDraft,
  createOrchestrationPresetFormDraft,
  slugifyOrchestrationRoleId,
  type OrchestrationPresetFormDraft,
  type OrchestrationTemplateId,
  type OrchestrationWorkerRoleDraft,
} from "./orchestration-preset-form";

const ThemedPlus = withUnistyles(Plus);
const ThemedTrash = withUnistyles(Trash2);
const ThemedSparkles = withUnistyles(Sparkles);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const accentColorMapping = (theme: Theme) => ({ color: theme.colors.accent });
const destructiveColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });

const addWorkerIcon = <ThemedPlus size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const removeWorkerIcon = <ThemedTrash size={ICON_SIZE.sm} uniProps={destructiveColorMapping} />;
const templateIcon = <ThemedSparkles size={13} uniProps={accentColorMapping} />;

const FALLBACK_PROVIDERS: readonly { id: string; label: string }[] = [
  { id: "agy", label: "Antigravity" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
  { id: "opencode", label: "OpenCode" },
  { id: "pi", label: "Pi" },
];

export type OrchestrationPresetEditTarget =
  | { mode: "create"; template?: OrchestrationTemplateId }
  | { mode: "edit"; preset: OrchestrationPreset };

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

function DynamicProviderIcon({
  provider,
  size,
  color = "",
}: {
  provider: string;
  size: number;
  color?: string;
}) {
  const Icon = getProviderIcon(provider);
  return <Icon size={size} color={color} />;
}

const ThemedDynamicProviderIcon = withUnistyles(DynamicProviderIcon);

function ProviderSmallGlyph({ provider }: { provider: string }): ReactElement {
  return (
    <ThemedDynamicProviderIcon provider={provider} size={14} uniProps={foregroundColorMapping} />
  );
}

function buildProviderOptions(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  currentValue: string,
): SelectFieldOption<string>[] {
  const seen = new Set<string>();
  const options: SelectFieldOption<string>[] = [];
  if (entries?.length) {
    for (const entry of entries) {
      seen.add(entry.provider);
      options.push({
        id: entry.provider,
        value: entry.provider,
        label: entry.label ?? entry.provider,
        description: entry.description || undefined,
      });
    }
  } else {
    for (const fallback of FALLBACK_PROVIDERS) {
      seen.add(fallback.id);
      options.push({
        id: fallback.id,
        value: fallback.id,
        label: fallback.label,
      });
    }
  }
  if (currentValue && !seen.has(currentValue)) {
    options.push({
      id: currentValue,
      value: currentValue,
      label: currentValue,
    });
  }
  return options;
}

function buildModelOptions(input: {
  entry: ProviderSnapshotEntry | undefined;
  provider: string;
  codexInjectionId: string;
  codexInjections: readonly CodexProviderInjection[];
  currentValue: string;
  defaultLabel: string;
}): SelectFieldOption<string>[] {
  const { entry, provider, codexInjectionId, codexInjections, currentValue, defaultLabel } = input;
  const options: SelectFieldOption<string>[] = [
    { id: "__default__", value: "", label: defaultLabel },
  ];
  const seen = new Set<string>([""]);

  if (provider === "codex" && codexInjectionId) {
    const injection = codexInjections.find((item) => item.id === codexInjectionId);
    if (injection) {
      for (const model of getCodexProviderInjectionModels(injection)) {
        if (seen.has(model)) continue;
        seen.add(model);
        options.push({
          id: `inj:${model}`,
          value: model,
          label: model,
          description: injection.name,
        });
      }
    }
  }

  const models = entry?.models ?? [];
  const multiSupplier =
    new Set(models.map((item) => resolveModelUpstreamProvider(item)).filter(Boolean)).size >= 2;
  for (const model of models) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    const upstreamProvider = resolveModelUpstreamProvider(model);
    const baseLabel = model.label || model.id;
    options.push({
      id: model.id,
      value: model.id,
      label: formatModelChoiceLabel({ modelLabel: baseLabel, upstreamProvider }, multiSupplier),
      description: model.label && model.label !== model.id ? model.id : undefined,
    });
  }

  if (currentValue && !seen.has(currentValue)) {
    options.push({
      id: `custom:${currentValue}`,
      value: currentValue,
      label: currentValue,
    });
  }

  return options;
}

function buildModeOptions(input: {
  entry: ProviderSnapshotEntry | undefined;
  currentValue: string;
  defaultLabel: string;
}): SelectFieldOption<string>[] {
  const { entry, currentValue, defaultLabel } = input;
  const options: SelectFieldOption<string>[] = [
    { id: "__default__", value: "", label: defaultLabel },
  ];
  const seen = new Set<string>([""]);

  for (const mode of entry?.modes ?? []) {
    if (seen.has(mode.id)) continue;
    seen.add(mode.id);
    options.push({
      id: mode.id,
      value: mode.id,
      label: formatAgentModeLabel(mode),
      description: mode.description || undefined,
    });
  }

  if (currentValue && !seen.has(currentValue)) {
    options.push({
      id: `custom:${currentValue}`,
      value: currentValue,
      label: currentValue,
    });
  }

  return options;
}

function buildThinkingOptions(input: {
  entry: ProviderSnapshotEntry | undefined;
  selectedModel: string;
  currentValue: string;
  defaultLabel: string;
}): SelectFieldOption<string>[] {
  const { entry, selectedModel, currentValue, defaultLabel } = input;
  const options: SelectFieldOption<string>[] = [
    { id: "__default__", value: "", label: defaultLabel },
  ];
  const seen = new Set<string>([""]);
  const models = entry?.models ?? [];
  const matchedModel = selectedModel
    ? models.find((model) => model.id === selectedModel)
    : (models.find((model) => model.isDefault) ?? models[0]);

  const collected = matchedModel?.thinkingOptions?.length
    ? sortThinkingOptions(matchedModel.thinkingOptions)
    : sortThinkingOptions(
        Array.from(
          new Map(
            models.flatMap((model) => model.thinkingOptions ?? []).map((opt) => [opt.id, opt]),
          ).values(),
        ),
      );

  for (const option of collected) {
    if (seen.has(option.id)) continue;
    seen.add(option.id);
    options.push({
      id: option.id,
      value: option.id,
      label: formatThinkingOptionLabel(option),
      description: option.description || undefined,
    });
  }

  if (currentValue && !seen.has(currentValue)) {
    options.push({
      id: `custom:${currentValue}`,
      value: currentValue,
      label: formatThinkingOptionLabel({ id: currentValue }),
    });
  }

  return options;
}

function buildCodexInjectionOptions(input: {
  injections: readonly CodexProviderInjection[];
  currentValue: string;
  noneLabel: string;
}): SelectFieldOption<string>[] {
  const options: SelectFieldOption<string>[] = [
    { id: "__none__", value: "", label: input.noneLabel },
  ];
  const seen = new Set<string>([""]);
  for (const injection of input.injections) {
    seen.add(injection.id);
    options.push({
      id: injection.id,
      value: injection.id,
      label: injection.name,
      description: injection.modelProvider,
    });
  }
  if (input.currentValue && !seen.has(input.currentValue)) {
    options.push({
      id: `custom:${input.currentValue}`,
      value: input.currentValue,
      label: input.currentValue,
    });
  }
  return options;
}

function findSelectedDisplay(
  options: readonly SelectFieldOption<string>[],
  value: string,
): { label: string; description?: string } | null {
  const found = options.find((option) => option.value === value);
  return found ? { label: found.label, description: found.description } : null;
}

interface AgentConfigFieldsProps {
  provider: string;
  model: string;
  modeId: string;
  thinkingOptionId: string;
  codexProviderInjectionId: string;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  codexInjections: readonly CodexProviderInjection[];
  controlSize: FieldControlSize;
  disabled: boolean;
  onChangeProvider: (provider: string) => void;
  onChangeModel: (model: string) => void;
  onChangeModeId: (modeId: string) => void;
  onChangeThinkingOptionId: (thinkingOptionId: string) => void;
  onChangeCodexProviderInjectionId: (injectionId: string) => void;
  testIdPrefix: string;
}

function AgentConfigFields({
  provider,
  model,
  modeId,
  thinkingOptionId,
  codexProviderInjectionId,
  entries,
  codexInjections,
  controlSize,
  disabled,
  onChangeProvider,
  onChangeModel,
  onChangeModeId,
  onChangeThinkingOptionId,
  onChangeCodexProviderInjectionId,
  testIdPrefix,
}: AgentConfigFieldsProps): ReactElement {
  const { t } = useTranslation();
  const providerEntry = useMemo(
    () => entries?.find((entry) => entry.provider === provider),
    [entries, provider],
  );
  const providerOptions = useMemo(
    () => buildProviderOptions(entries, provider),
    [entries, provider],
  );
  const modelOptions = useMemo(
    () =>
      buildModelOptions({
        entry: providerEntry,
        provider,
        codexInjectionId: codexProviderInjectionId,
        codexInjections,
        currentValue: model,
        defaultLabel: t("settings.orchestrationPresets.modelPlaceholder"),
      }),
    [codexInjections, codexProviderInjectionId, model, provider, providerEntry, t],
  );
  const modeOptions = useMemo(
    () =>
      buildModeOptions({
        entry: providerEntry,
        currentValue: modeId,
        defaultLabel: t("settings.orchestrationPresets.modeDefault"),
      }),
    [modeId, providerEntry, t],
  );
  const thinkingOptions = useMemo(
    () =>
      buildThinkingOptions({
        entry: providerEntry,
        selectedModel: model,
        currentValue: thinkingOptionId,
        defaultLabel: t("settings.orchestrationPresets.thinkingDefault"),
      }),
    [model, providerEntry, t, thinkingOptionId],
  );
  const codexInjectionOptions = useMemo(
    () =>
      buildCodexInjectionOptions({
        injections: codexInjections,
        currentValue: codexProviderInjectionId,
        noneLabel: t("settings.orchestrationPresets.codexInjectionNone"),
      }),
    [codexInjections, codexProviderInjectionId, t],
  );

  const showCodexInjection =
    provider === "codex" && (codexInjections.length > 0 || Boolean(codexProviderInjectionId));

  const providerLeading = useMemo(
    () => (provider ? <ProviderSmallGlyph provider={provider} /> : null),
    [provider],
  );

  return (
    <View style={styles.configGrid}>
      <View style={styles.fieldRow}>
        <View style={styles.flexField}>
          <SelectField
            label={t("settings.orchestrationPresets.providerLabel")}
            value={provider}
            selectedDisplay={findSelectedDisplay(providerOptions, provider)}
            options={providerOptions}
            onChange={onChangeProvider}
            placeholder={t("agentControls.provider.select")}
            emptyText={t("common.empty.noResults")}
            disabled={disabled}
            size={controlSize}
            triggerLeading={providerLeading}
            testID={`${testIdPrefix}-provider`}
          />
        </View>
        <View style={styles.flexField}>
          <SelectField
            label={t("settings.orchestrationPresets.modelLabel")}
            value={model}
            selectedDisplay={findSelectedDisplay(modelOptions, model)}
            options={modelOptions}
            onChange={onChangeModel}
            placeholder={t("settings.orchestrationPresets.modelPlaceholder")}
            emptyText={t("common.empty.noResults")}
            disabled={disabled}
            searchable={modelOptions.length > 8}
            searchPlaceholder={t("common.placeholders.search")}
            size={controlSize}
            testID={`${testIdPrefix}-model`}
          />
        </View>
      </View>

      <View style={styles.fieldRow}>
        <View style={styles.flexField}>
          <SelectField
            label={t("settings.orchestrationPresets.modeLabel")}
            value={modeId}
            selectedDisplay={findSelectedDisplay(modeOptions, modeId)}
            options={modeOptions}
            onChange={onChangeModeId}
            placeholder={t("settings.orchestrationPresets.modeDefault")}
            emptyText={t("common.empty.noResults")}
            disabled={disabled}
            size={controlSize}
            testID={`${testIdPrefix}-mode`}
          />
        </View>
        <View style={styles.flexField}>
          <SelectField
            label={t("settings.orchestrationPresets.thinkingLabel")}
            value={thinkingOptionId}
            selectedDisplay={findSelectedDisplay(thinkingOptions, thinkingOptionId)}
            options={thinkingOptions}
            onChange={onChangeThinkingOptionId}
            placeholder={t("settings.orchestrationPresets.thinkingDefault")}
            emptyText={t("common.empty.noResults")}
            disabled={disabled}
            size={controlSize}
            testID={`${testIdPrefix}-thinking`}
          />
        </View>
      </View>

      {showCodexInjection ? (
        <SelectField
          label={t("settings.orchestrationPresets.codexInjectionLabel")}
          value={codexProviderInjectionId}
          selectedDisplay={findSelectedDisplay(codexInjectionOptions, codexProviderInjectionId)}
          options={codexInjectionOptions}
          onChange={onChangeCodexProviderInjectionId}
          placeholder={t("settings.orchestrationPresets.codexInjectionNone")}
          emptyText={t("common.empty.noResults")}
          disabled={disabled}
          size={controlSize}
          testID={`${testIdPrefix}-codex-injection`}
        />
      ) : null}
    </View>
  );
}

interface WorkerRoleCardProps {
  worker: OrchestrationWorkerRoleDraft;
  index: number;
  canRemove: boolean;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  codexInjections: readonly CodexProviderInjection[];
  controlSize: FieldControlSize;
  segmentedSize: "xs" | "sm";
  formResetKey: number;
  disabled: boolean;
  onUpdate: (
    localKey: number,
    updater: (current: OrchestrationWorkerRoleDraft) => OrchestrationWorkerRoleDraft,
  ) => void;
  onRemove: (localKey: number) => void;
}

function WorkerRoleCard({
  worker,
  index,
  canRemove,
  entries,
  codexInjections,
  controlSize,
  segmentedSize,
  formResetKey,
  disabled,
  onUpdate,
  onRemove,
}: WorkerRoleCardProps): ReactElement {
  const { t } = useTranslation();

  const workspaceStrategyOptions = useMemo(
    () => [
      {
        value: "shared" as const,
        label: t("settings.orchestrationPresets.workspaceStrategyShared"),
        disabled,
      },
      {
        value: "worktree" as const,
        label: t("settings.orchestrationPresets.workspaceStrategyWorktree"),
        disabled,
      },
    ],
    [disabled, t],
  );

  const handleNameChange = useCallback(
    (name: string) => {
      onUpdate(worker.localKey, (current) => {
        if (current.idManuallyEdited) {
          return { ...current, name };
        }
        return {
          ...current,
          name,
          id: slugifyOrchestrationRoleId(name, index + 1),
          idAutoResetKey: current.idAutoResetKey + 1,
        };
      });
    },
    [index, onUpdate, worker.localKey],
  );

  const handleIdChange = useCallback(
    (id: string) => {
      onUpdate(worker.localKey, (current) => ({
        ...current,
        id,
        idManuallyEdited: true,
      }));
    },
    [onUpdate, worker.localKey],
  );

  const handleProviderChange = useCallback(
    (provider: string) => {
      onUpdate(worker.localKey, (current) => ({
        ...current,
        provider,
        model: current.provider === provider ? current.model : "",
        modeId: current.provider === provider ? current.modeId : "",
        thinkingOptionId: current.provider === provider ? current.thinkingOptionId : "",
        codexProviderInjectionId: provider === "codex" ? current.codexProviderInjectionId : "",
      }));
    },
    [onUpdate, worker.localKey],
  );

  const handleModelChange = useCallback(
    (model: string) => {
      onUpdate(worker.localKey, (current) => ({ ...current, model }));
    },
    [onUpdate, worker.localKey],
  );

  const handleModeChange = useCallback(
    (modeId: string) => {
      onUpdate(worker.localKey, (current) => ({ ...current, modeId }));
    },
    [onUpdate, worker.localKey],
  );

  const handleThinkingChange = useCallback(
    (thinkingOptionId: string) => {
      onUpdate(worker.localKey, (current) => ({ ...current, thinkingOptionId }));
    },
    [onUpdate, worker.localKey],
  );

  const handleCodexInjectionChange = useCallback(
    (codexProviderInjectionId: string) => {
      onUpdate(worker.localKey, (current) => {
        const injection = codexInjections.find((item) => item.id === codexProviderInjectionId);
        const firstModel = injection ? getCodexProviderInjectionModels(injection)[0] : undefined;
        return {
          ...current,
          codexProviderInjectionId,
          ...(firstModel && !current.model ? { model: firstModel } : {}),
        };
      });
    },
    [codexInjections, onUpdate, worker.localKey],
  );

  const handleStrategyChange = useCallback(
    (workspaceStrategy: OrchestrationWorkspaceStrategy) => {
      onUpdate(worker.localKey, (current) => ({ ...current, workspaceStrategy }));
    },
    [onUpdate, worker.localKey],
  );

  const handlePromptChange = useCallback(
    (rolePrompt: string) => {
      onUpdate(worker.localKey, (current) => ({ ...current, rolePrompt }));
    },
    [onUpdate, worker.localKey],
  );

  const handleRemove = useCallback(() => {
    onRemove(worker.localKey);
  }, [onRemove, worker.localKey]);

  return (
    <View style={styles.roleCard} testID={`orchestration-worker-card-${index}`}>
      <View style={styles.roleCardHeader}>
        <View style={styles.roleBadge}>
          <ProviderSmallGlyph provider={worker.provider || "codex"} />
          <Text style={styles.roleBadgeText}>
            {t("settings.orchestrationPresets.workerIndexLabel", { index: index + 1 })}
          </Text>
        </View>
        {canRemove ? (
          <Button
            variant="ghost"
            size="sm"
            leftIcon={removeWorkerIcon}
            onPress={handleRemove}
            disabled={disabled}
            accessibilityLabel={t("settings.orchestrationPresets.removeWorker")}
          >
            {t("settings.orchestrationPresets.removeWorker")}
          </Button>
        ) : null}
      </View>

      <View style={styles.fieldRow}>
        <View style={styles.flexField}>
          <Field label={t("settings.orchestrationPresets.roleNameLabel")}>
            <FormTextInput
              initialValue={worker.name}
              resetKey={formResetKey}
              onChangeText={handleNameChange}
              placeholder={t("settings.orchestrationPresets.roleNamePlaceholder")}
              editable={!disabled}
              size={controlSize}
              testID={`orchestration-worker-${index}-name`}
            />
          </Field>
        </View>
        <View style={styles.flexField}>
          <Field
            label={t("settings.orchestrationPresets.roleIdLabel")}
            hint={t("settings.orchestrationPresets.roleIdHint")}
          >
            <FormTextInput
              initialValue={worker.id}
              resetKey={`${formResetKey}:${worker.idAutoResetKey}`}
              onChangeText={handleIdChange}
              placeholder={t("settings.orchestrationPresets.roleIdPlaceholder")}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!disabled}
              size={controlSize}
              testID={`orchestration-worker-${index}-id`}
            />
          </Field>
        </View>
      </View>

      <AgentConfigFields
        provider={worker.provider}
        model={worker.model}
        modeId={worker.modeId}
        thinkingOptionId={worker.thinkingOptionId}
        codexProviderInjectionId={worker.codexProviderInjectionId}
        entries={entries}
        codexInjections={codexInjections}
        controlSize={controlSize}
        disabled={disabled}
        onChangeProvider={handleProviderChange}
        onChangeModel={handleModelChange}
        onChangeModeId={handleModeChange}
        onChangeThinkingOptionId={handleThinkingChange}
        onChangeCodexProviderInjectionId={handleCodexInjectionChange}
        testIdPrefix={`orchestration-worker-${index}`}
      />

      <View style={styles.strategyRow}>
        <Text style={styles.strategyLabel}>
          {t("settings.orchestrationPresets.workspaceStrategyLabel")}
        </Text>
        <SegmentedControl
          value={worker.workspaceStrategy}
          options={workspaceStrategyOptions}
          onValueChange={handleStrategyChange}
          size={segmentedSize}
          testID={`orchestration-worker-${index}-strategy`}
        />
      </View>

      <Field label={t("settings.orchestrationPresets.workerPromptLabel")}>
        <FormTextInput
          initialValue={worker.rolePrompt}
          resetKey={formResetKey}
          onChangeText={handlePromptChange}
          placeholder={t("settings.orchestrationPresets.workerPromptPlaceholder")}
          multiline
          editable={!disabled}
          style={styles.promptInput}
          testID={`orchestration-worker-${index}-prompt`}
        />
      </Field>
    </View>
  );
}

export function OrchestrationPresetEditModal({
  target,
  entries,
  codexInjections,
  onClose,
  onSave,
}: {
  target: OrchestrationPresetEditTarget;
  entries: readonly ProviderSnapshotEntry[] | undefined;
  codexInjections: readonly CodexProviderInjection[];
  onClose: () => void;
  onSave: (preset: OrchestrationPreset) => Promise<void>;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const editingPreset = target.mode === "edit" ? target.preset : undefined;

  const [draft, setDraft] = useState<OrchestrationPresetFormDraft>(() => {
    if (target.mode === "edit") {
      return createOrchestrationPresetFormDraft(target.preset);
    }
    if (target.template) {
      return buildTemplatePresetDraft(target.template, i18n.language);
    }
    const defaultPrimary =
      entries?.find((entry) => entry.provider === "agy")?.provider ??
      entries?.[0]?.provider ??
      "agy";
    const defaultWorker =
      entries?.find((entry) => entry.provider === "codex")?.provider ??
      entries?.find((entry) => entry.provider !== defaultPrimary)?.provider ??
      "codex";
    return createOrchestrationPresetFormDraft(undefined, defaultPrimary, defaultWorker);
  });
  const [formResetKey, setFormResetKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const applyTemplate = useCallback(
    (templateId: OrchestrationTemplateId) => {
      setDraft(buildTemplatePresetDraft(templateId, i18n.language));
      setFormResetKey((current) => current + 1);
      setError(null);
    },
    [i18n.language],
  );

  const handleApplyAgyCodex = useCallback(() => applyTemplate("agy-codex"), [applyTemplate]);
  const handleApplyClaudeCodex = useCallback(() => applyTemplate("claude-codex"), [applyTemplate]);

  const handlePrimaryProviderChange = useCallback((provider: string) => {
    setDraft((current) => ({
      ...current,
      primaryProvider: provider,
      primaryModel: current.primaryProvider === provider ? current.primaryModel : "",
      primaryModeId: current.primaryProvider === provider ? current.primaryModeId : "",
      primaryThinkingOptionId:
        current.primaryProvider === provider ? current.primaryThinkingOptionId : "",
      primaryCodexProviderInjectionId:
        provider === "codex" ? current.primaryCodexProviderInjectionId : "",
    }));
  }, []);

  const handlePrimaryModelChange = useCallback((primaryModel: string) => {
    setDraft((current) => ({ ...current, primaryModel }));
  }, []);

  const handlePrimaryModeChange = useCallback((primaryModeId: string) => {
    setDraft((current) => ({ ...current, primaryModeId }));
  }, []);

  const handlePrimaryThinkingChange = useCallback((primaryThinkingOptionId: string) => {
    setDraft((current) => ({ ...current, primaryThinkingOptionId }));
  }, []);

  const handlePrimaryCodexInjectionChange = useCallback(
    (primaryCodexProviderInjectionId: string) => {
      setDraft((current) => {
        const injection = codexInjections.find(
          (item) => item.id === primaryCodexProviderInjectionId,
        );
        const firstModel = injection ? getCodexProviderInjectionModels(injection)[0] : undefined;
        return {
          ...current,
          primaryCodexProviderInjectionId,
          ...(firstModel && !current.primaryModel ? { primaryModel: firstModel } : {}),
        };
      });
    },
    [codexInjections],
  );

  const handleUpdateWorker = useCallback(
    (
      localKey: number,
      updater: (current: OrchestrationWorkerRoleDraft) => OrchestrationWorkerRoleDraft,
    ) => {
      setDraft((current) => ({
        ...current,
        workers: current.workers.map((worker) =>
          worker.localKey === localKey ? updater(worker) : worker,
        ),
      }));
    },
    [],
  );

  const handleAddWorker = useCallback(() => {
    setDraft((current) => {
      const nextIndex = current.workers.length + 1;
      const defaultProvider =
        entries?.find((entry) => entry.provider !== current.primaryProvider)?.provider ?? "codex";
      return {
        ...current,
        workers: [...current.workers, createEmptyWorkerDraft(nextIndex, defaultProvider)],
      };
    });
  }, [entries]);

  const handleRemoveWorker = useCallback((localKey: number) => {
    setDraft((current) => {
      if (current.workers.length <= 1) return current;
      return {
        ...current,
        workers: current.workers.filter((worker) => worker.localKey !== localKey),
      };
    });
  }, []);

  const handleSubmit = useCallback(async () => {
    const built = buildOrchestrationPresetFromDraft(draft, editingPreset?.id);
    if (!built.ok) {
      setError(t(built.error.key, "params" in built.error ? built.error.params : undefined));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(built.preset);
      onClose();
    } catch (saveError) {
      setError(toErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }, [draft, editingPreset?.id, onClose, onSave, t]);

  const handleClose = useCallback(() => {
    if (!saving) onClose();
  }, [onClose, saving]);

  const handleSubmitPress = useCallback(() => {
    void handleSubmit();
  }, [handleSubmit]);

  const handleNameChange = useCallback((name: string) => {
    setDraft((current) => ({ ...current, name }));
  }, []);

  const handleDescriptionChange = useCallback((description: string) => {
    setDraft((current) => ({ ...current, description }));
  }, []);

  const handleWorkflowPromptChange = useCallback((workflowPrompt: string) => {
    setDraft((current) => ({ ...current, workflowPrompt }));
  }, []);

  const handlePrimaryRolePromptChange = useCallback((primaryRolePrompt: string) => {
    setDraft((current) => ({ ...current, primaryRolePrompt }));
  }, []);

  const header = useMemo(
    () => ({
      title: t(
        target.mode === "edit"
          ? "settings.orchestrationPresets.editTitle"
          : "settings.orchestrationPresets.addTitle",
      ),
    }),
    [t, target.mode],
  );

  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          variant="secondary"
          onPress={handleClose}
          disabled={saving}
          style={styles.footerButton}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          onPress={handleSubmitPress}
          disabled={saving}
          style={styles.footerButton}
          testID="orchestration-preset-save-button"
        >
          {saving ? t("settings.orchestrationPresets.saving") : t("common.actions.save")}
        </Button>
      </View>
    ),
    [handleClose, handleSubmitPress, saving, t],
  );

  const controlSize: FieldControlSize = isCompact ? "md" : "sm";
  const segmentedSize = isCompact ? "sm" : "xs";

  const templatePillStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.templatePill,
      (hovered || pressed) && styles.templatePillActive,
    ],
    [],
  );

  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={handleClose}
      desktopMaxWidth={720}
      footer={footer}
      testID="orchestration-preset-editor"
    >
      <View style={styles.form}>
        {target.mode === "create" ? (
          <View style={styles.templatesBar}>
            <Text style={styles.templatesLabel}>
              {t("settings.orchestrationPresets.templatesLabel")}
            </Text>
            <View style={styles.templatesRow}>
              <Pressable
                accessibilityRole="button"
                onPress={handleApplyAgyCodex}
                disabled={saving}
                style={templatePillStyle}
                testID="orchestration-template-agy-codex"
              >
                {templateIcon}
                <Text style={styles.templatePillText}>
                  {t("settings.orchestrationPresets.templateAgyCodex")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={handleApplyClaudeCodex}
                disabled={saving}
                style={templatePillStyle}
                testID="orchestration-template-claude-codex"
              >
                {templateIcon}
                <Text style={styles.templatePillText}>
                  {t("settings.orchestrationPresets.templateClaudeCodex")}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <View style={styles.formSection}>
          <View style={styles.fieldRow}>
            <View style={styles.flexField}>
              <Field label={t("settings.orchestrationPresets.nameLabel")}>
                <FormTextInput
                  initialValue={draft.name}
                  resetKey={formResetKey}
                  onChangeText={handleNameChange}
                  placeholder={t("settings.orchestrationPresets.namePlaceholder")}
                  editable={!saving}
                  size={controlSize}
                  testID="orchestration-preset-name"
                />
              </Field>
            </View>
            <View style={styles.flexField}>
              <Field label={t("settings.orchestrationPresets.descriptionLabel")}>
                <FormTextInput
                  initialValue={draft.description}
                  resetKey={formResetKey}
                  onChangeText={handleDescriptionChange}
                  placeholder={t("settings.orchestrationPresets.descriptionPlaceholder")}
                  editable={!saving}
                  size={controlSize}
                  testID="orchestration-preset-description"
                />
              </Field>
            </View>
          </View>

          <Field label={t("settings.orchestrationPresets.workflowPromptLabel")}>
            <FormTextInput
              initialValue={draft.workflowPrompt}
              resetKey={formResetKey}
              onChangeText={handleWorkflowPromptChange}
              placeholder={t("settings.orchestrationPresets.workflowPromptPlaceholder")}
              multiline
              editable={!saving}
              style={styles.promptInput}
              testID="orchestration-preset-workflow-prompt"
            />
          </Field>
        </View>

        <View style={styles.formSection}>
          <View style={styles.sectionHeading}>
            <Text style={styles.sectionTitle}>
              {t("settings.orchestrationPresets.primarySectionTitle")}
            </Text>
            <Text style={styles.sectionHint}>
              {t("settings.orchestrationPresets.primarySectionHint")}
            </Text>
          </View>

          <View style={[styles.roleCard, styles.primaryRoleCard]}>
            <AgentConfigFields
              provider={draft.primaryProvider}
              model={draft.primaryModel}
              modeId={draft.primaryModeId}
              thinkingOptionId={draft.primaryThinkingOptionId}
              codexProviderInjectionId={draft.primaryCodexProviderInjectionId}
              entries={entries}
              codexInjections={codexInjections}
              controlSize={controlSize}
              disabled={saving}
              onChangeProvider={handlePrimaryProviderChange}
              onChangeModel={handlePrimaryModelChange}
              onChangeModeId={handlePrimaryModeChange}
              onChangeThinkingOptionId={handlePrimaryThinkingChange}
              onChangeCodexProviderInjectionId={handlePrimaryCodexInjectionChange}
              testIdPrefix="orchestration-primary"
            />

            <Field label={t("settings.orchestrationPresets.primaryPromptLabel")}>
              <FormTextInput
                initialValue={draft.primaryRolePrompt}
                resetKey={formResetKey}
                onChangeText={handlePrimaryRolePromptChange}
                placeholder={t("settings.orchestrationPresets.primaryPromptPlaceholder")}
                multiline
                editable={!saving}
                style={styles.promptInput}
                testID="orchestration-primary-prompt"
              />
            </Field>
          </View>
        </View>

        <View style={styles.formSection}>
          <View style={styles.sectionHeadingRow}>
            <View style={styles.sectionHeading}>
              <Text style={styles.sectionTitle}>
                {t("settings.orchestrationPresets.workersSectionTitle")}
              </Text>
              <Text style={styles.sectionHint}>
                {t("settings.orchestrationPresets.workersSectionHint")}
              </Text>
            </View>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={addWorkerIcon}
              onPress={handleAddWorker}
              disabled={saving}
              testID="orchestration-add-worker-button"
            >
              {t("settings.orchestrationPresets.addWorker")}
            </Button>
          </View>

          <View style={styles.workerList}>
            {draft.workers.map((worker, index) => (
              <WorkerRoleCard
                key={worker.localKey}
                worker={worker}
                index={index}
                canRemove={draft.workers.length > 1}
                entries={entries}
                codexInjections={codexInjections}
                controlSize={controlSize}
                segmentedSize={segmentedSize}
                formResetKey={formResetKey}
                disabled={saving}
                onUpdate={handleUpdateWorker}
                onRemove={handleRemoveWorker}
              />
            ))}
          </View>
        </View>

        {error ? <InlineAlert variant="error" description={error} /> : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: {
    gap: theme.spacing[6],
  },
  templatesBar: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  templatesLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
  },
  templatesRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  templatePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  templatePillActive: {
    backgroundColor: theme.colors.surface3,
    borderColor: theme.colors.accent,
  },
  templatePillText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
  },
  formSection: {
    gap: theme.spacing[3],
  },
  sectionHeadingRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    flexWrap: "wrap",
  },
  sectionHeading: {
    flex: 1,
    minWidth: 200,
    gap: theme.spacing[1],
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  sectionHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    lineHeight: Math.round(theme.fontSize.xs * 1.45),
  },
  roleCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  primaryRoleCard: {
    backgroundColor: theme.colors.surface2,
  },
  roleCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  roleBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  roleBadgeText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
  },
  configGrid: {
    gap: theme.spacing[3],
  },
  fieldRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  flexField: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 196,
  },
  strategyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
  strategyLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
  },
  workerList: {
    gap: theme.spacing[3],
  },
  promptInput: {
    minHeight: 84,
    textAlignVertical: "top",
  },
  footer: {
    width: "100%",
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  footerButton: {
    minWidth: 104,
  },
}));
