import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UserComposerAttachment } from "@/attachments/types";
import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import { useToastOptional } from "@/contexts/toast-api-context";
import type { DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import {
  useAgentFormState,
  type CreateAgentInitialValues,
  type UseAgentFormStateResult,
} from "@/hooks/use-agent-form-state";
import { useDraftAgentFeatures } from "@/hooks/use-draft-agent-features";
import {
  buildDraftAgentControls,
  hasDraftContent,
  resolveDraftKey,
  type DraftKeyInput,
} from "@/composer/draft/input-draft-core";
import {
  buildDraftCommandConfig,
  resolveEffectiveComposerModelId,
  resolveEffectiveComposerThinkingOptionId,
  type ProviderSelectionState,
} from "@/provider-selection/provider-selection";
import { useDraftStore } from "@/stores/draft-store";
import { toDraftInputIfReady } from "@/stores/draft-store/state";
import { useCodexProviderInjections } from "@/codex-provider-injections/use-codex-provider-injections";
import { resolveDraftCodexProviderInjection } from "@/codex-provider-injections/draft-selection";
import { useOrchestrationPresets } from "@/orchestration-presets/use-orchestration-presets";

type AttachmentUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

interface AgentInputDraftComposerOptions {
  initialServerId: string | null;
  initialValues?: CreateAgentInitialValues;
  initialFeatureValues?: Record<string, unknown>;
  isVisible?: boolean;
  onlineServerIds?: string[];
  lockedWorkingDir?: string;
  initialCodexProviderInjectionId?: string | null;
  initialOrchestrationPresetId?: string | null;
}

interface UseAgentInputDraftInput {
  draftKey: DraftKeyInput;
  composer?: AgentInputDraftComposerOptions;
}

type DraftComposerState = UseAgentFormStateResult & {
  workingDir: string;
  effectiveModelId: string;
  effectiveThinkingOptionId: string;
  featureValues: Record<string, unknown> | undefined;
  codexProviderInjectionId: string | null;
  orchestrationPresetId: string | null;
  agentControls: DraftAgentControlsProps;
  commandDraftConfig: DraftCommandConfig | undefined;
};

export interface AgentInputDraft {
  text: string;
  setText: (text: string) => void;
  attachments: UserComposerAttachment[];
  setAttachments: (updater: AttachmentUpdater) => void;
  clear: (lifecycle: "sent" | "abandoned") => void;
  isHydrated: boolean;
  attachmentFocusRequestId: number;
  composerState: DraftComposerState | null;
}

interface DraftCodexProviderInjectionState {
  serverId: string | null;
  injectionId: string | null;
  model: string | null;
}

function useDraftCodexProviderInjection(input: {
  composerOptions: AgentInputDraftComposerOptions | null;
  draftKey: string;
  formState: UseAgentFormStateResult;
}) {
  const { composerOptions, draftKey, formState } = input;
  const { injections, isSupported } = useCodexProviderInjections(formState.selectedServerId);
  const [selection, setSelection] = useState<DraftCodexProviderInjectionState>(() => ({
    serverId: composerOptions?.initialServerId ?? null,
    injectionId: composerOptions?.initialCodexProviderInjectionId ?? null,
    model: composerOptions?.initialValues?.model?.trim() || null,
  }));

  useEffect(() => {
    setSelection({
      serverId: formState.selectedServerId,
      injectionId: composerOptions?.initialCodexProviderInjectionId ?? null,
      model: composerOptions?.initialValues?.model?.trim() || null,
    });
  }, [
    composerOptions?.initialCodexProviderInjectionId,
    composerOptions?.initialValues?.model,
    draftKey,
    formState.selectedServerId,
  ]);

  const selectedInjectionId = useMemo(() => {
    if (!isSupported || formState.selectedProvider !== "codex") return null;
    if (selection.serverId !== formState.selectedServerId || !selection.injectionId) return null;
    if (!injections) return null;
    return injections.some((injection) => injection.id === selection.injectionId)
      ? selection.injectionId
      : null;
  }, [formState.selectedProvider, formState.selectedServerId, injections, isSupported, selection]);

  const clearSelection = useCallback(() => {
    setSelection((current) => {
      if (current.injectionId === null) return current;
      return {
        serverId: formState.selectedServerId,
        injectionId: null,
        model: null,
      };
    });
  }, [formState.selectedServerId]);

  useEffect(() => {
    if (!selectedInjectionId || !selection.model || formState.selectedModel === selection.model) {
      return;
    }
    formState.setModelLocally(selection.model);
  }, [formState, selectedInjectionId, selection.model]);

  const selectInjection = useCallback(
    (injectionId: string, model?: string) => {
      if (formState.selectedProvider !== "codex") {
        throw new Error("Codex 服务商注入只能用于 Codex 会话");
      }
      if (!isSupported || !injections) {
        throw new Error("当前守护进程不支持 Codex 服务商注入");
      }
      const resolved = resolveDraftCodexProviderInjection({
        injections,
        injectionId,
        ...(model ? { model } : {}),
      });
      setSelection({
        serverId: formState.selectedServerId,
        injectionId: resolved.injectionId,
        model: resolved.model,
      });
      if (resolved.model) formState.setModelLocally(resolved.model);
    },
    [formState, injections, isSupported],
  );

  const selectProvider = useCallback(
    (provider: Parameters<typeof formState.setProviderFromUser>[0]) => {
      clearSelection();
      formState.setProviderFromUser(provider);
    },
    [clearSelection, formState],
  );
  const selectModel = useCallback(
    (modelId: string) => {
      clearSelection();
      formState.setModelFromUser(modelId);
    },
    [clearSelection, formState],
  );
  const selectProviderAndModel = useCallback(
    (provider: Parameters<typeof formState.setProviderAndModelFromUser>[0], modelId: string) => {
      clearSelection();
      formState.setProviderAndModelFromUser(provider, modelId);
    },
    [clearSelection, formState],
  );

  const applyInjectionFromPreset = useCallback(
    (injectionId: string | null, model?: string) => {
      if (!injectionId) {
        clearSelection();
        return;
      }
      if (!isSupported || !injections) {
        clearSelection();
        return;
      }
      const matched = injections.find((item) => item.id === injectionId);
      if (!matched) {
        clearSelection();
        return;
      }
      const resolved = resolveDraftCodexProviderInjection({
        injections,
        injectionId,
        ...(model ? { model } : {}),
      });
      setSelection({
        serverId: formState.selectedServerId,
        injectionId: resolved.injectionId,
        model: resolved.model,
      });
      if (resolved.model) formState.setModelLocally(resolved.model);
    },
    [clearSelection, formState, injections, isSupported],
  );

  return useMemo(
    () => ({
      injections: isSupported && injections ? injections : undefined,
      selectedInjectionId,
      selectInjection,
      applyInjectionFromPreset,
      clearSelection,
      selectProvider,
      selectModel,
      selectProviderAndModel,
      persistFormPreferences: selectedInjectionId
        ? formState.persistFormPreferencesWithoutModel
        : formState.persistFormPreferences,
    }),
    [
      applyInjectionFromPreset,
      clearSelection,
      formState.persistFormPreferences,
      formState.persistFormPreferencesWithoutModel,
      injections,
      isSupported,
      selectInjection,
      selectModel,
      selectProvider,
      selectProviderAndModel,
      selectedInjectionId,
    ],
  );
}

interface DraftOrchestrationPresetState {
  serverId: string | null;
  presetId: string | null;
}

function useDraftOrchestrationPreset(input: {
  composerOptions: AgentInputDraftComposerOptions | null;
  draftKey: string;
  formState: UseAgentFormStateResult;
  codexProviderInjection: ReturnType<typeof useDraftCodexProviderInjection>;
  setFeatureValue: (featureId: string, value: unknown) => void;
}) {
  const { composerOptions, draftKey, formState, codexProviderInjection, setFeatureValue } = input;
  const { t } = useTranslation();
  const toast = useToastOptional();
  const { presets, isSupported } = useOrchestrationPresets(formState.selectedServerId);
  const [selection, setSelection] = useState<DraftOrchestrationPresetState>(() => ({
    serverId: composerOptions?.initialServerId ?? null,
    presetId: composerOptions?.initialOrchestrationPresetId ?? null,
  }));

  useEffect(() => {
    setSelection({
      serverId: formState.selectedServerId,
      presetId: composerOptions?.initialOrchestrationPresetId ?? null,
    });
  }, [composerOptions?.initialOrchestrationPresetId, draftKey, formState.selectedServerId]);

  const selectedPreset = useMemo(() => {
    if (!isSupported || !presets) return null;
    if (selection.serverId !== formState.selectedServerId || !selection.presetId) return null;
    return presets.find((preset) => preset.id === selection.presetId) ?? null;
  }, [formState.selectedServerId, isSupported, presets, selection]);

  const selectedPresetId = selectedPreset?.id ?? null;

  const selectPreset = useCallback(
    (presetId: string | null) => {
      if (!presetId) {
        setSelection({
          serverId: formState.selectedServerId,
          presetId: null,
        });
        return;
      }
      if (!isSupported || !presets) return;
      const preset = presets.find((item) => item.id === presetId);
      if (!preset) return;

      setSelection({
        serverId: formState.selectedServerId,
        presetId: preset.id,
      });

      const primary = preset.primary;
      if (primary.model) {
        formState.setProviderAndModelFromUser(primary.provider, primary.model);
      } else if (primary.provider !== formState.selectedProvider) {
        formState.setProviderFromUser(primary.provider);
      }
      if (primary.modeId) {
        formState.setModeFromUser(primary.modeId);
      }
      if (primary.thinkingOptionId) {
        formState.setThinkingOptionFromUser(primary.thinkingOptionId);
      }
      if (primary.provider === "codex" && primary.codexProviderInjectionId) {
        codexProviderInjection.applyInjectionFromPreset(
          primary.codexProviderInjectionId,
          primary.model,
        );
      } else {
        codexProviderInjection.clearSelection();
      }
      if (primary.featureValues) {
        for (const [featureId, value] of Object.entries(primary.featureValues)) {
          setFeatureValue(featureId, value);
        }
      }
    },
    [codexProviderInjection, formState, isSupported, presets, setFeatureValue],
  );

  const selectProvider = useCallback(
    (provider: Parameters<typeof formState.setProviderFromUser>[0]) => {
      if (selectedPreset && selectedPreset.primary.provider !== provider) {
        setSelection({
          serverId: formState.selectedServerId,
          presetId: null,
        });
        toast?.show(t("settings.orchestrationPresets.providerChangedCleared"), { variant: "info" });
      }
      codexProviderInjection.selectProvider(provider);
    },
    [codexProviderInjection, formState.selectedServerId, selectedPreset, t, toast],
  );

  const selectProviderAndModel = useCallback(
    (provider: Parameters<typeof formState.setProviderAndModelFromUser>[0], modelId: string) => {
      if (selectedPreset && selectedPreset.primary.provider !== provider) {
        setSelection({
          serverId: formState.selectedServerId,
          presetId: null,
        });
        toast?.show(t("settings.orchestrationPresets.providerChangedCleared"), { variant: "info" });
      }
      codexProviderInjection.selectProviderAndModel(provider, modelId);
    },
    [codexProviderInjection, formState.selectedServerId, selectedPreset, t, toast],
  );

  return useMemo(
    () => ({
      presets: isSupported && presets ? presets : undefined,
      selectedPresetId,
      selectPreset: isSupported && presets ? selectPreset : undefined,
      selectProvider,
      selectProviderAndModel,
    }),
    [isSupported, presets, selectPreset, selectProvider, selectProviderAndModel, selectedPresetId],
  );
}

export function useAgentInputDraft(input: UseAgentInputDraftInput): AgentInputDraft {
  const composerOptions = input.composer ?? null;
  const formState = useAgentFormState({
    initialServerId: composerOptions?.initialServerId ?? null,
    initialValues: composerOptions?.initialValues,
    isVisible: composerOptions?.isVisible ?? false,
    isCreateFlow: true,
    onlineServerIds: composerOptions?.onlineServerIds ?? [],
  });
  const draftKey = useMemo(
    () =>
      resolveDraftKey({
        draftKey: input.draftKey,
        selectedServerId: formState.selectedServerId,
      }),
    [formState.selectedServerId, input.draftKey],
  );
  const codexProviderInjection = useDraftCodexProviderInjection({
    composerOptions,
    draftKey,
    formState,
  });
  const draftRecord = useDraftStore((state) => state.drafts[draftKey]);
  const draft = useMemo(() => toDraftInputIfReady(draftRecord), [draftRecord]);
  const attachmentFocusRequestId = useDraftStore(
    (state) => state.attachmentFocusRequestByDraftKey[draftKey] ?? 0,
  );
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null);
  const text = draft?.text ?? "";
  const attachments = draft?.attachments ?? [];
  const isHydrated = hydratedDraftKey === draftKey;

  const saveDraft = useCallback(
    (
      update: (draft: { text: string; attachments: UserComposerAttachment[] }) => {
        text: string;
        attachments: UserComposerAttachment[];
      },
    ) => {
      const store = useDraftStore.getState();
      const current = store.getDraftInput(draftKey) ?? {
        text: "",
        attachments: [],
      };
      const next = update(current);
      if (!hasDraftContent(next)) {
        store.clearDraftInput({ draftKey, lifecycle: "abandoned" });
        return;
      }
      store.saveDraftInput({ draftKey, draft: next });
    },
    [draftKey],
  );

  const setText = useCallback(
    (nextText: string) => {
      saveDraft((current) => ({ ...current, text: nextText }));
    },
    [saveDraft],
  );

  const setAttachments = useCallback(
    (updater: AttachmentUpdater) => {
      saveDraft((current) => ({
        ...current,
        attachments: typeof updater === "function" ? updater(current.attachments) : updater,
      }));
    },
    [saveDraft],
  );

  const clear = useCallback(
    (lifecycle: "sent" | "abandoned") => {
      useDraftStore.getState().clearDraftInput({ draftKey, lifecycle });
    },
    [draftKey],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await useDraftStore.getState().hydrateDraftInput({ draftKey });
      if (!cancelled) {
        setHydratedDraftKey(draftKey);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [draftKey]);

  const lockedWorkingDir = composerOptions?.lockedWorkingDir?.trim() ?? "";
  useEffect(() => {
    if (!composerOptions || !lockedWorkingDir) {
      return;
    }
    if (formState.workingDir.trim() === lockedWorkingDir) {
      return;
    }
    formState.setWorkingDir(lockedWorkingDir);
  }, [composerOptions, formState, lockedWorkingDir]);

  const providerSelection = useMemo<ProviderSelectionState>(
    () => ({
      provider: formState.selectedProvider,
      modelId: formState.selectedModel,
      modeId: formState.selectedMode,
      thinkingOptionId: formState.selectedThinkingOptionId,
      availableModels: formState.availableModels,
      modeOptions: formState.modeOptions,
    }),
    [
      formState.availableModels,
      formState.modeOptions,
      formState.selectedMode,
      formState.selectedModel,
      formState.selectedProvider,
      formState.selectedThinkingOptionId,
    ],
  );

  const effectiveModelId = useMemo(
    () => resolveEffectiveComposerModelId(providerSelection),
    [providerSelection],
  );

  const effectiveThinkingOptionId = useMemo(
    () => resolveEffectiveComposerThinkingOptionId(providerSelection, effectiveModelId),
    [effectiveModelId, providerSelection],
  );

  const workingDir = lockedWorkingDir || formState.workingDir;
  const {
    features: draftFeatures,
    featureValues: draftFeatureValues,
    setFeatureValue: setDraftFeatureValue,
  } = useDraftAgentFeatures({
    serverId: formState.selectedServerId,
    provider: formState.selectedProvider,
    cwd: workingDir,
    modeId: formState.selectedMode,
    modelId: effectiveModelId,
    thinkingOptionId: effectiveThinkingOptionId,
    initialFeatureValues: composerOptions?.initialFeatureValues,
  });

  const orchestrationPreset = useDraftOrchestrationPreset({
    composerOptions,
    draftKey,
    formState,
    codexProviderInjection,
    setFeatureValue: setDraftFeatureValue,
  });

  const commandDraftConfig = useMemo(
    () =>
      composerOptions
        ? buildDraftCommandConfig({
            selection: providerSelection,
            cwd: workingDir,
            effectiveModelId,
            effectiveThinkingOptionId,
            featureValues: draftFeatureValues,
          })
        : undefined,
    [
      composerOptions,
      effectiveModelId,
      effectiveThinkingOptionId,
      draftFeatureValues,
      providerSelection,
      workingDir,
    ],
  );

  const agentControls = useMemo(
    () => ({
      ...buildDraftAgentControls({
        formState,
        features: draftFeatures,
        onSetFeature: setDraftFeatureValue,
      }),
      onSelectProvider: orchestrationPreset.selectProvider,
      onSelectModel: codexProviderInjection.selectModel,
      onSelectProviderAndModel: orchestrationPreset.selectProviderAndModel,
      codexProviderInjections: codexProviderInjection.injections,
      selectedCodexProviderInjectionId: codexProviderInjection.selectedInjectionId,
      onSelectCodexProviderInjection: codexProviderInjection.selectInjection,
      orchestrationPresets: orchestrationPreset.presets,
      selectedOrchestrationPresetId: orchestrationPreset.selectedPresetId,
      onSelectOrchestrationPreset: orchestrationPreset.selectPreset,
    }),
    [codexProviderInjection, draftFeatures, formState, orchestrationPreset, setDraftFeatureValue],
  );

  const composerState = useMemo<DraftComposerState | null>(() => {
    if (!composerOptions) {
      return null;
    }

    return {
      ...formState,
      persistFormPreferences: codexProviderInjection.persistFormPreferences,
      workingDir,
      effectiveModelId,
      effectiveThinkingOptionId,
      featureValues: draftFeatureValues,
      codexProviderInjectionId: codexProviderInjection.selectedInjectionId,
      orchestrationPresetId: orchestrationPreset.selectedPresetId,
      agentControls,
      commandDraftConfig,
    };
  }, [
    commandDraftConfig,
    composerOptions,
    effectiveModelId,
    effectiveThinkingOptionId,
    agentControls,
    codexProviderInjection.persistFormPreferences,
    codexProviderInjection.selectedInjectionId,
    draftFeatureValues,
    formState,
    orchestrationPreset.selectedPresetId,
    workingDir,
  ]);

  return {
    text,
    setText,
    attachments,
    setAttachments,
    clear,
    isHydrated,
    attachmentFocusRequestId,
    composerState,
  };
}

export const __private__ = {
  resolveDraftKey,
  resolveEffectiveComposerModelId,
  resolveEffectiveComposerThinkingOptionId,
  buildDraftCommandConfig,
  buildDraftComposerCommandConfig: buildDraftCommandConfig,
  buildDraftAgentControls,
};
