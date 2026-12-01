import type { RenderComposerControls } from "./toolbar-slots";
import { DesktopModelMenuContent } from "./desktop-model-menu";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { View, Text, Keyboard, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { Brain, ListTodo, Settings2, ShieldCheck, Zap } from "lucide-react-native";
import { ModelProviderGlyph } from "@/components/model-browser";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu";
import {
  buildSelectedTriggerLabel,
  resolveSelectedModelLabel,
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { useSessionStore } from "@/stores/session-store";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { resolveProviderDefinition } from "@/utils/provider-definitions";
import { mergeProviderPreferences, useFormPreferences } from "@/hooks/use-form-preferences";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import {
  AgentModeControl,
  useLiveAgentModeControl,
  type AgentModeControlValue,
} from "@/composer/agent-controls/mode-control";
import { type SheetHeader } from "@/components/adaptive-modal-sheet";
import type {
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  AgentProvider,
} from "@getpaseo/protocol/agent-types";
import type { AgentProviderDefinition } from "@getpaseo/protocol/provider-manifest";
import type { CodexProviderInjection, OrchestrationPreset } from "@getpaseo/protocol/messages";
import { router, type Href } from "expo-router";
import {
  getFeatureHighlightColor,
  getFeatureTooltip,
  formatThinkingOptionLabel,
  resolveAgentModelSelection,
  sortThinkingOptions,
} from "@/composer/agent-controls/utils";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { toErrorMessage } from "@/utils/error-messages";
import { showProviderNoticeToast } from "@/utils/provider-notice-toast";
import { useCommandCenterActions } from "@/command-center/provider";
import { buildModelChoiceContributions } from "@/command-center/model-contributions";
import { getCommandCenterProviderIcon } from "@/command-center/provider-icon";
import { isNative } from "@/constants/platform";
import {
  resolveComposerControlDensity,
  resolveComposerControlPresentation,
  resolveComposerToolbarGlyphSize,
  type ComposerControlDensity,
} from "@/composer/agent-controls/layout";
import { ComposerControlLayoutProvider } from "@/composer/agent-controls/layout-context";
import {
  AgentControlIconGlyph,
  AgentControlTrigger,
  type AgentControlIconTone,
} from "@/composer/agent-controls/control";
import { CompactModelSheet } from "@/composer/agent-controls/model-sheet";
import { FastModeIndicator, FastModeToggle } from "./fast-mode-indicator";
import { CodexProviderInjectionControl } from "@/composer/agent-controls/codex-provider-injection-control";
import { OrchestrationPresetControl } from "@/composer/agent-controls/orchestration-preset-control";
import { useOrchestrationPresets } from "@/orchestration-presets/use-orchestration-presets";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

interface AgentControlOption {
  id: string;
  label: string;
}

type AgentControlSelector = "provider" | "mode" | "model" | "thinking" | `feature-${string}`;

interface ControlledAgentControlsProps {
  isPaneFocused?: boolean;
  renderControls?: RenderComposerControls;
  providerLocked: boolean;
  provider: string;
  providerOptions?: AgentControlOption[];
  selectedProviderId?: string;
  onSelectProvider?: (providerId: string) => void;
  modelOptions?: AgentControlOption[];
  selectedModelId?: string;
  onSelectModel?: (modelId: string) => void;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void;
  thinkingOptions?: AgentControlOption[];
  selectedThinkingOptionId?: string;
  onSelectThinkingOption?: (thinkingOptionId: string) => void;
  disabled?: boolean;
  isModelLoading?: boolean;
  modelSelectorProviders?: ProviderSelectorProvider[];
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider?: boolean;
  modeControl?: AgentModeControlValue | null;
  modelSelectorServerId?: string | null;
  isCompactLayout?: boolean;
  codexProviderInjections?: readonly CodexProviderInjection[];
  selectedCodexProviderInjectionId?: string | null;
  onSelectCodexProviderInjection?: (injectionId: string, model?: string) => void;
  orchestrationPresets?: readonly OrchestrationPreset[];
  selectedOrchestrationPresetId?: string | null;
  onSelectOrchestrationPreset?: (presetId: string | null) => void;
  onManageOrchestrationPresets?: () => void;
  isSwitchingOrchestrationPreset?: boolean;
}

export interface DraftAgentControlsProps {
  isPaneFocused?: boolean;
  renderControls?: RenderComposerControls;
  providerDefinitions: AgentProviderDefinition[];
  selectedProvider: AgentProvider | null;
  onSelectProvider: (provider: AgentProvider) => void;
  modeOptions: AgentMode[];
  selectedMode: string;
  onSelectMode: (modeId: string) => void;
  models: AgentModelDefinition[];
  selectedModel: string;
  onSelectModel: (modelId: string) => void;
  isModelLoading: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  isAllModelsLoading: boolean;
  onSelectProviderAndModel: (provider: AgentProvider, modelId: string) => void;
  thinkingOptions: NonNullable<AgentModelDefinition["thinkingOptions"]>;
  selectedThinkingOptionId: string;
  onSelectThinkingOption: (thinkingOptionId: string) => void;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider?: boolean;
  disabled?: boolean;
  modelSelectorServerId?: string | null;
  isCompactLayout?: boolean;
  codexProviderInjections?: readonly CodexProviderInjection[];
  selectedCodexProviderInjectionId?: string | null;
  onSelectCodexProviderInjection?: (injectionId: string, model?: string) => void;
  orchestrationPresets?: readonly OrchestrationPreset[];
  selectedOrchestrationPresetId?: string | null;
  onSelectOrchestrationPreset?: (presetId: string | null) => void;
  onManageOrchestrationPresets?: () => void;
}

interface AgentControlsProps {
  renderControls?: RenderComposerControls;
  agentId: string;
  serverId: string;
  isPaneFocused: boolean;
  onDropdownClose?: () => void;
  isCompactLayout?: boolean;
}

function findOptionLabel(
  options: AgentControlOption[] | undefined,
  selectedId: string | undefined,
  fallback: string,
) {
  if (!options || options.length === 0) {
    return fallback;
  }
  const selected = options.find((option) => option.id === selectedId);
  return selected?.label ?? fallback;
}

const FEATURE_ICONS: Record<string, typeof Zap> = {
  "list-todo": ListTodo,
  "shield-check": ShieldCheck,
  zap: Zap,
};

function getFeatureIcon(icon?: string) {
  return (icon && FEATURE_ICONS[icon]) || Settings2;
}

function getFeatureIconTone(featureId: string, enabled: boolean): AgentControlIconTone {
  if (!enabled) {
    return "muted";
  }

  const highlight = getFeatureHighlightColor(featureId);
  return highlight === "default" ? "muted" : highlight;
}

type ActiveSheet = "thinking" | "features" | null;

function resolveHasAnyControl({
  providerOptions,
  canSelectModel,
  thinkingOptions,
  features,
  hasMode,
}: {
  providerOptions: AgentControlOption[] | undefined;
  canSelectModel: boolean;
  thinkingOptions: AgentControlOption[] | undefined;
  features: AgentFeature[] | undefined;
  hasMode: boolean;
}) {
  return (
    Boolean(providerOptions?.length) ||
    canSelectModel ||
    Boolean(thinkingOptions?.length) ||
    Boolean(features?.length) ||
    hasMode
  );
}

function toComboboxOptions(options: AgentControlOption[] | undefined): ComboboxOption[] {
  return (options ?? []).map((o) => ({ id: o.id, label: o.label }));
}

function toThinkingControlOptions(options: AgentControlOption[] | undefined): AgentControlOption[] {
  return sortThinkingOptions(options ?? []).map((option) => ({
    id: option.id,
    label: formatThinkingOptionLabel(option),
  }));
}

function buildFallbackModelSelectorProviders(
  provider: string,
  modelOptions: AgentControlOption[] | undefined,
): ProviderSelectorProvider[] {
  if (!modelOptions || modelOptions.length === 0) {
    return [];
  }
  return [
    {
      id: provider,
      label: provider,
      modelSelection: {
        kind: "models",
        rows: modelOptions.map((option) => ({
          favoriteKey: `${provider}:${option.id}`,
          provider,
          providerLabel: provider,
          modelId: option.id,
          modelLabel: option.label,
        })),
      },
    },
  ];
}

function pickSheetModel({
  nextProviderId,
  modelId,
  currentProvider,
  onSelectProviderAndModel,
  onSelectProvider,
  onSelectModel,
}: {
  nextProviderId: string;
  modelId: string;
  currentProvider: string;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void;
  onSelectProvider?: (providerId: string) => void;
  onSelectModel?: (modelId: string) => void;
}) {
  if (onSelectProviderAndModel) {
    onSelectProviderAndModel(nextProviderId, modelId);
    return;
  }
  if (nextProviderId !== currentProvider) {
    onSelectProvider?.(nextProviderId);
  }
  onSelectModel?.(modelId);
}

function pickDesktopModel({
  nextProviderId,
  modelId,
  currentProvider,
  onSelectModel,
  onSelectProviderAndModel,
}: {
  nextProviderId: string;
  modelId: string;
  currentProvider: string;
  onSelectModel?: (modelId: string) => void;
  onSelectProviderAndModel?: (provider: string, modelId: string) => void;
}) {
  if (onSelectProviderAndModel) {
    onSelectProviderAndModel(nextProviderId, modelId);
    return;
  }
  if (nextProviderId === currentProvider) {
    onSelectModel?.(modelId);
  }
}

type AgentControlsSlice = {
  provider: string;
  cwd: string | null;
  runtimeModelId: string | null;
  model: string | null | undefined;
  features: AgentFeature[] | undefined;
  thinkingOptionId: string | null | undefined;
  orchestrationPresetId: string | null;
  parentAgentId: string | null;
  lastUsage: unknown;
} | null;

function selectAgentControlsSlice(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): AgentControlsSlice {
  const currentAgent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
  if (!currentAgent) {
    return null;
  }
  return {
    provider: currentAgent.provider,
    cwd: currentAgent.cwd,
    runtimeModelId: currentAgent.runtimeInfo?.model ?? null,
    model: currentAgent.model,
    features: currentAgent.features,
    thinkingOptionId: currentAgent.thinkingOptionId,
    orchestrationPresetId: currentAgent.orchestrationPresetId ?? null,
    parentAgentId: currentAgent.parentAgentId,
    lastUsage: currentAgent.lastUsage,
  };
}

function resolveSnapshotSelectedEntry(
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"],
  agentProvider: string | undefined,
) {
  if (!snapshotEntries || !agentProvider) {
    return null;
  }
  return snapshotEntries.find((e) => e.provider === agentProvider) ?? null;
}

function buildAgentProviderDefinitions(
  agentProvider: string | undefined,
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"],
): AgentProviderDefinition[] {
  const definition = agentProvider
    ? resolveProviderDefinition(agentProvider, snapshotEntries)
    : undefined;
  return definition ? [definition] : [];
}

function buildAgentProviderModels(
  agentProvider: string | undefined,
  models: AgentModelDefinition[] | null,
): Map<string, AgentModelDefinition[]> {
  const map = new Map<string, AgentModelDefinition[]>();
  if (agentProvider && models) {
    map.set(agentProvider, models);
  }
  return map;
}

function supportsCodexProviderInjectionControl(input: {
  provider: string;
  injections?: readonly CodexProviderInjection[];
  onSelect?: (injectionId: string, model?: string) => void;
}): boolean {
  if (input.provider !== "codex") return false;
  if (!input.injections || input.injections.length === 0) return false;
  return input.onSelect !== undefined;
}

function useAgentFeatureMutation(input: {
  agentId: string;
  agentProvider: string | undefined;
  client: ReturnType<typeof useSessionStore.getState>["sessions"][string]["client"] | null;
  toast: ReturnType<typeof useToast>;
  updatePreferences: ReturnType<typeof useFormPreferences>["updatePreferences"];
}) {
  const { agentId, agentProvider, client, toast, updatePreferences } = input;
  return useCallback(
    (featureId: string, value: unknown) => {
      if (!client || !agentProvider) {
        return;
      }
      void updatePreferences((current) =>
        mergeProviderPreferences({
          preferences: current,
          provider: agentProvider,
          updates: { featureValues: { [featureId]: value } },
        }),
      ).catch((error) => {
        console.warn("[AgentControls] persist feature preference failed", error);
      });
      void client.setAgentFeature(agentId, featureId, value).catch((error) => {
        console.warn("[AgentControls] setAgentFeature failed", error);
        toast.error(toErrorMessage(error));
      });
    },
    [agentId, agentProvider, client, toast, updatePreferences],
  );
}

function useAgentModelMutation(input: {
  agentId: string;
  agentProvider: string | undefined;
  client: ReturnType<typeof useSessionStore.getState>["sessions"][string]["client"] | null;
  toast: ReturnType<typeof useToast>;
  updatePreferences: ReturnType<typeof useFormPreferences>["updatePreferences"];
}) {
  const { agentId, agentProvider, client, toast, updatePreferences } = input;
  return useCallback(
    async (modelId: string) => {
      if (!client || !agentProvider) {
        return;
      }
      try {
        await client.setAgentModel(agentId, modelId);
        await updatePreferences((current) =>
          mergeProviderPreferences({
            preferences: current,
            provider: agentProvider,
            updates: { model: modelId },
          }),
        );
      } catch (error) {
        console.warn("[AgentControls] setAgentModel or persist preference failed", error);
        toast.error(toErrorMessage(error));
      }
    },
    [agentId, agentProvider, client, toast, updatePreferences],
  );
}

function useAgentThinkingMutation(input: {
  activeModelId: string | null;
  agentId: string;
  agentProvider: string | undefined;
  client: ReturnType<typeof useSessionStore.getState>["sessions"][string]["client"] | null;
  toast: ReturnType<typeof useToast>;
  updatePreferences: ReturnType<typeof useFormPreferences>["updatePreferences"];
}) {
  const { activeModelId, agentId, agentProvider, client, toast, updatePreferences } = input;
  return useCallback(
    (thinkingOptionId: string) => {
      if (!client || !agentProvider) {
        return;
      }
      if (activeModelId) {
        void updatePreferences((current) =>
          mergeProviderPreferences({
            preferences: current,
            provider: agentProvider,
            updates: {
              model: activeModelId,
              thinkingByModel: { [activeModelId]: thinkingOptionId },
            },
          }),
        ).catch((error) => {
          console.warn("[AgentControls] persist thinking preference failed", error);
        });
      }
      void client
        .setAgentThinkingOption(agentId, thinkingOptionId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.warn("[AgentControls] setAgentThinkingOption failed", error);
          toast.error(toErrorMessage(error));
        });
    },
    [activeModelId, agentId, agentProvider, client, toast, updatePreferences],
  );
}

function useAgentModelRefreshHandlers(input: {
  agentProvider: string | undefined;
  refreshSnapshot: (providers?: AgentProvider[]) => Promise<void>;
  snapshotSelectedEntry: ReturnType<typeof resolveSnapshotSelectedEntry>;
  toast: ReturnType<typeof useToast>;
}) {
  const { agentProvider, refreshSnapshot, snapshotSelectedEntry, toast } = input;
  const handleModelSelectorOpen = useCallback(() => {
    if (!agentProvider || (snapshotSelectedEntry && snapshotSelectedEntry.status !== "loading")) {
      return;
    }
    void refreshSnapshot([agentProvider]).catch((error) => {
      console.warn("[智能体控制栏] 刷新提供方模型失败", error);
      toast.error(toErrorMessage(error));
    });
  }, [agentProvider, refreshSnapshot, snapshotSelectedEntry, toast]);

  const handleRetryModelProvider = useCallback(
    (provider: AgentProvider) => {
      void refreshSnapshot([provider]).catch((error) => {
        console.warn("[智能体控制栏] 重试刷新提供方模型失败", error);
        toast.error(toErrorMessage(error));
      });
    },
    [refreshSnapshot, toast],
  );

  return { handleModelSelectorOpen, handleRetryModelProvider };
}

function useAgentSelectorModelData(input: {
  agent: ReturnType<typeof selectAgentControlsSlice>;
  snapshotEntries: ReturnType<typeof useProvidersSnapshot>["entries"];
  snapshotSelectedEntry: ReturnType<typeof resolveSnapshotSelectedEntry>;
}) {
  const { agent, snapshotEntries, snapshotSelectedEntry } = input;
  const models = snapshotSelectedEntry?.models ?? null;
  const agentProvider = agent?.provider;
  const agentProviderDefinitions = useMemo(
    () => buildAgentProviderDefinitions(agentProvider, snapshotEntries),
    [agentProvider, snapshotEntries],
  );
  const agentProviderModels = useMemo(
    () => buildAgentProviderModels(agentProvider, models),
    [agentProvider, models],
  );
  const agentModelSelectorProviders = useMemo(() => {
    if (snapshotSelectedEntry) {
      return buildSelectableProviderSelectorProviders([snapshotSelectedEntry]);
    }
    return buildProviderSelectorProviders({
      providerDefinitions: agentProviderDefinitions,
      modelsByProvider: agentProviderModels,
    });
  }, [agentProviderDefinitions, agentProviderModels, snapshotSelectedEntry]);
  const modelSelection = resolveAgentModelSelection({
    models,
    runtimeModelId: agent?.runtimeModelId,
    configuredModelId: agent?.model,
    explicitThinkingOptionId: agent?.thinkingOptionId,
  });
  const modelOptions = useMemo<AgentControlOption[]>(
    () => (models ?? []).map((model) => ({ id: model.id, label: model.label })),
    [models],
  );
  const thinkingOptions = useMemo<AgentControlOption[]>(
    () =>
      (modelSelection.thinkingOptions ?? []).map((option) => ({
        id: option.id,
        label: formatThinkingOptionLabel(option),
      })),
    [modelSelection.thinkingOptions],
  );
  return {
    agentModelSelectorProviders,
    modelSelection,
    modelOptions,
    thinkingOptions,
    selectedProviderIsLoading: snapshotSelectedEntry?.status === "loading",
  };
}

function buildProviderLabelMap(
  providers: readonly ProviderSelectorProvider[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of providers) {
    map.set(item.id, item.label);
  }
  return map;
}

function DesktopOrchestrationSlot({
  props,
}: {
  props: DesktopAgentControlsContentProps;
}): ReactElement | null {
  const providerLabels = useMemo(
    () => buildProviderLabelMap(props.modelSelectorProviders),
    [props.modelSelectorProviders],
  );
  if (props.orchestrationPresets === undefined || !props.onSelectOrchestrationPreset) {
    return null;
  }
  return (
    <OrchestrationPresetControl
      presets={props.orchestrationPresets}
      selectedPresetId={props.selectedOrchestrationPresetId}
      currentProvider={props.provider || null}
      providerLocked={props.providerLocked}
      providerLabels={providerLabels}
      onSelectPreset={props.onSelectOrchestrationPreset}
      onManagePresets={props.onManageOrchestrationPresets}
      disabled={props.disabled}
      isSwitching={props.isSwitchingOrchestrationPreset}
      surface="menu"
    />
  );
}

function resolveControlledControlCapabilities(input: {
  provider: string;
  providerOptions: AgentControlOption[] | undefined;
  onSelectProvider: ((providerId: string) => void) | undefined;
  onSelectModel: ((modelId: string) => void) | undefined;
  thinkingOptions: AgentControlOption[] | undefined;
  onSelectThinkingOption: ((thinkingOptionId: string) => void) | undefined;
  codexProviderInjections: readonly CodexProviderInjection[] | undefined;
  onSelectCodexProviderInjection: ((injectionId: string, model?: string) => void) | undefined;
  onSelectOrchestrationPreset: ((presetId: string | null) => void) | undefined;
  features: AgentFeature[] | undefined;
  hasMode: boolean;
}) {
  const canSelectProvider = Boolean(
    input.onSelectProvider && input.providerOptions && input.providerOptions.length > 0,
  );
  const canSelectModel = Boolean(input.onSelectModel);
  const canSelectThinking = Boolean(
    input.onSelectThinkingOption && input.thinkingOptions && input.thinkingOptions.length > 0,
  );
  const canSelectCodexProviderInjection = supportsCodexProviderInjectionControl({
    provider: input.provider,
    injections: input.codexProviderInjections,
    onSelect: input.onSelectCodexProviderInjection,
  });
  const hasAnyControl =
    Boolean(input.onSelectOrchestrationPreset) ||
    resolveHasAnyControl({
      providerOptions: input.providerOptions,
      canSelectModel,
      thinkingOptions: input.thinkingOptions,
      features: input.features,
      hasMode: input.hasMode,
    });
  return {
    canSelectProvider,
    canSelectModel,
    canSelectThinking,
    canSelectCodexProviderInjection,
    hasAnyControl,
  };
}

function ControlledAgentControls({
  isPaneFocused = true,
  renderControls,
  providerLocked,
  provider,
  providerOptions,
  selectedProviderId,
  onSelectProvider,
  modelOptions,
  selectedModelId,
  onSelectModel,
  onSelectProviderAndModel,
  thinkingOptions,
  selectedThinkingOptionId,
  onSelectThinkingOption,
  disabled = false,
  isModelLoading = false,
  modelSelectorProviders,
  features,
  onSetFeature,
  onDropdownClose,
  onModelSelectorOpen,
  onRetryModelProvider,
  isRetryingModelProvider = false,
  modeControl,
  modelSelectorServerId = null,
  isCompactLayout,
  codexProviderInjections,
  selectedCodexProviderInjectionId = null,
  onSelectCodexProviderInjection,
  orchestrationPresets,
  selectedOrchestrationPresetId = null,
  onSelectOrchestrationPreset,
  onManageOrchestrationPresets,
  isSwitchingOrchestrationPreset = false,
}: ControlledAgentControlsProps) {
  const { t } = useTranslation();
  const isCompactFormFactor = useIsCompactFormFactor();
  const isCompact = isCompactLayout ?? isCompactFormFactor;
  const { fontScale } = useWindowDimensions();
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null);
  const [openSelector, setOpenSelector] = useState<AgentControlSelector | null>(null);
  const initialDensity: ComposerControlDensity = isCompact ? "tight" : "full";
  const [density, setDensity] = useState<ComposerControlDensity>(initialDensity);
  const densityRef = useRef<ComposerControlDensity>(initialDensity);
  const availableWidthRef = useRef(0);

  const {
    canSelectProvider,
    canSelectModel,
    canSelectThinking,
    canSelectCodexProviderInjection,
    hasAnyControl,
  } = resolveControlledControlCapabilities({
    provider,
    providerOptions,
    onSelectProvider,
    onSelectModel,
    thinkingOptions,
    onSelectThinkingOption,
    codexProviderInjections,
    onSelectCodexProviderInjection,
    onSelectOrchestrationPreset,
    features,
    hasMode: modeControl !== null && modeControl !== undefined,
  });

  const displayProvider = findOptionLabel(
    providerOptions,
    selectedProviderId,
    t("agentControls.provider.fallback"),
  );
  const formattedThinkingOptions = useMemo(
    () => toThinkingControlOptions(thinkingOptions),
    [thinkingOptions],
  );
  const displayThinking = findOptionLabel(
    formattedThinkingOptions,
    selectedThinkingOptionId,
    formattedThinkingOptions[0]?.label ?? t("agentControls.thinking.unknown"),
  );

  const featureControls = useMemo(
    () =>
      (features ?? []).map((feature) => {
        if (feature.type === "toggle") return { type: "toggle" as const };
        const selectedOption = feature.options.find((option) => option.id === feature.value);
        return {
          type: "select" as const,
          label: selectedOption?.label ?? feature.label,
        };
      }),
    [features],
  );
  const controlPresence = useMemo(
    () => ({
      hasModel: canSelectModel,
      hasThinking: canSelectThinking,
      hasMode: modeControl !== null && modeControl !== undefined,
      hasInjection: canSelectCodexProviderInjection,
      features: featureControls,
      fontScale,
    }),
    [
      canSelectCodexProviderInjection,
      canSelectModel,
      canSelectThinking,
      featureControls,
      fontScale,
      modeControl,
    ],
  );
  const presentation = useMemo(() => resolveComposerControlPresentation(density), [density]);
  const layoutContextValue = useMemo(
    () => ({
      glyphSize: resolveComposerToolbarGlyphSize(isNative ? "native" : "web"),
      presentation,
    }),
    [presentation],
  );

  const updateDensityForWidth = useCallback(
    (availableWidth: number) => {
      const nextDensity = resolveComposerControlDensity({
        availableWidth,
        currentDensity: densityRef.current,
        controls: controlPresence,
      });
      if (nextDensity === densityRef.current) return;
      densityRef.current = nextDensity;
      setDensity(nextDensity);
    },
    [controlPresence],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const availableWidth = event.nativeEvent.layout.width;
      availableWidthRef.current = availableWidth;
      updateDensityForWidth(availableWidth);
    },
    [updateDensityForWidth],
  );

  useEffect(() => {
    if (availableWidthRef.current > 0) {
      updateDensityForWidth(availableWidthRef.current);
    }
  }, [updateDensityForWidth]);

  const modelDisabled = disabled;

  const fallbackModelSelectorProviders = useMemo(
    () => buildFallbackModelSelectorProviders(provider, modelOptions),
    [modelOptions, provider],
  );
  const effectiveModelSelectorProviders = modelSelectorProviders ?? fallbackModelSelectorProviders;
  const comboboxThinkingOptions = useMemo<ComboboxOption[]>(
    () => toComboboxOptions(formattedThinkingOptions),
    [formattedThinkingOptions],
  );

  const renderThinkingOption = useCallback(
    (args: { option: ComboboxOption; selected: boolean; active: boolean; onPress: () => void }) => (
      <ThinkingComboboxOption
        option={args.option}
        selected={args.selected}
        active={args.active}
        onPress={args.onPress}
      />
    ),
    [],
  );

  const handleSheetOpenChange = useCallback(
    (selector: AgentControlSelector) => (nextOpen: boolean) => {
      setOpenSelector(nextOpen ? selector : null);
    },
    [],
  );

  const handleProviderSelect = useCallback(
    (id: string) => onSelectProvider?.(id),
    [onSelectProvider],
  );
  const handleThinkingSelect = useCallback(
    (id: string) => onSelectThinkingOption?.(id),
    [onSelectThinkingOption],
  );

  const handleDesktopModelSelect = useCallback(
    (nextProviderId: string, modelId: string) => {
      pickDesktopModel({
        nextProviderId,
        modelId,
        currentProvider: provider,
        onSelectModel,
        onSelectProviderAndModel,
      });
    },
    [onSelectModel, onSelectProviderAndModel, provider],
  );

  const handleOpenSheet = useCallback((sheet: Exclude<ActiveSheet, null>) => {
    Keyboard.dismiss();
    setActiveSheet(sheet);
  }, []);

  const handleCloseSheet = useCallback(() => {
    setActiveSheet(null);
    if (!isCompact) onDropdownClose?.();
  }, [isCompact, onDropdownClose]);

  const handleSelectThinkingAndClose = useCallback(
    (thinkingOptionId: string) => {
      onSelectThinkingOption?.(thinkingOptionId);
      setActiveSheet(null);
    },
    [onSelectThinkingOption],
  );

  const handleSheetModelSelect = useCallback(
    (nextProviderId: string, modelId: string) => {
      pickSheetModel({
        nextProviderId,
        modelId,
        currentProvider: provider,
        onSelectProviderAndModel,
        onSelectProvider,
        onSelectModel,
      });
    },
    [onSelectModel, onSelectProvider, onSelectProviderAndModel, provider],
  );

  if (!hasAnyControl && !renderControls) return null;
  const sheetModeControl = renderControls ? null : modeControl;
  return (
    <ComposerControlLayoutProvider value={layoutContextValue}>
      {!isCompact ? (
        <DesktopAgentControlsContent
          isPaneFocused={isPaneFocused}
          providerLocked={providerLocked}
          provider={provider}
          providerOptions={providerOptions}
          selectedProviderId={selectedProviderId}
          selectedModelId={selectedModelId}
          thinkingOptions={formattedThinkingOptions}
          selectedThinkingOptionId={selectedThinkingOptionId}
          features={features}
          onSetFeature={onSetFeature}
          onDropdownClose={onDropdownClose}
          onModelSelectorOpen={onModelSelectorOpen}
          onRetryModelProvider={onRetryModelProvider}
          isRetryingModelProvider={isRetryingModelProvider}
          disabled={disabled}
          isModelLoading={isModelLoading}
          canSelectProvider={canSelectProvider}
          canSelectModel={canSelectModel}
          canSelectThinking={canSelectThinking}
          modelSelectorProviders={effectiveModelSelectorProviders}
          modelDisabled={modelDisabled}
          displayProvider={displayProvider}
          displayThinking={displayThinking}
          handleProviderSelect={handleProviderSelect}
          handleThinkingSelect={handleThinkingSelect}
          handleDesktopModelSelect={handleDesktopModelSelect}
          modeControl={modeControl}
          renderControls={renderControls}
          onLayout={handleLayout}
          glyphSize={layoutContextValue.glyphSize}
          modelSelectorServerId={modelSelectorServerId}
          codexProviderInjections={codexProviderInjections}
          selectedCodexProviderInjectionId={selectedCodexProviderInjectionId}
          onSelectCodexProviderInjection={onSelectCodexProviderInjection}
          canSelectCodexProviderInjection={canSelectCodexProviderInjection}
          orchestrationPresets={orchestrationPresets}
          selectedOrchestrationPresetId={selectedOrchestrationPresetId}
          onSelectOrchestrationPreset={onSelectOrchestrationPreset}
          onManageOrchestrationPresets={onManageOrchestrationPresets}
          isSwitchingOrchestrationPreset={isSwitchingOrchestrationPreset}
        />
      ) : (
        <ComposerControlLayout
          renderControls={renderControls}
          modeControl={modeControl}
          onDropdownClose={onDropdownClose}
          isCompact
        >
          <View
            style={[styles.container, renderControls && styles.slottedControls]}
            onLayout={handleLayout}
          >
            <SheetAgentControlsContent
              providerLocked={providerLocked}
              provider={provider}
              selectedModelId={selectedModelId}
              selectedThinkingOptionId={selectedThinkingOptionId}
              features={features}
              onSetFeature={onSetFeature}
              onDropdownClose={onDropdownClose}
              onModelSelectorOpen={onModelSelectorOpen}
              onRetryModelProvider={onRetryModelProvider}
              isRetryingModelProvider={isRetryingModelProvider}
              disabled={disabled}
              isModelLoading={isModelLoading}
              canSelectModel={canSelectModel}
              canSelectThinking={canSelectThinking}
              modelSelectorProviders={effectiveModelSelectorProviders}
              modelDisabled={modelDisabled}
              comboboxThinkingOptions={comboboxThinkingOptions}
              openSelector={openSelector}
              displayThinking={displayThinking}
              activeSheet={activeSheet}
              handleOpenSheet={handleOpenSheet}
              handleCloseSheet={handleCloseSheet}
              handleSheetModelSelect={handleSheetModelSelect}
              handleSelectThinkingAndClose={handleSelectThinkingAndClose}
              handleOpenChange={handleSheetOpenChange}
              renderThinkingOption={renderThinkingOption}
              modeControl={sheetModeControl}
              glyphSize={layoutContextValue.glyphSize}
              modelSelectorServerId={modelSelectorServerId}
              codexProviderInjections={codexProviderInjections}
              selectedCodexProviderInjectionId={selectedCodexProviderInjectionId}
              onSelectCodexProviderInjection={onSelectCodexProviderInjection}
              canSelectCodexProviderInjection={canSelectCodexProviderInjection}
              orchestrationPresets={orchestrationPresets}
              selectedOrchestrationPresetId={selectedOrchestrationPresetId}
              onSelectOrchestrationPreset={onSelectOrchestrationPreset}
              onManageOrchestrationPresets={onManageOrchestrationPresets}
              isSwitchingOrchestrationPreset={isSwitchingOrchestrationPreset}
            />
          </View>
        </ComposerControlLayout>
      )}
    </ComposerControlLayoutProvider>
  );
}

function ComposerControlLayout({
  renderControls,
  children,
  modeControl,
  onDropdownClose,
  isCompact,
}: {
  renderControls: RenderComposerControls | undefined;
  children: ReactElement;
  modeControl: AgentModeControlValue | null | undefined;
  onDropdownClose: (() => void) | undefined;
  isCompact: boolean;
}) {
  const permission = modeControl ? (
    <AgentModeControl {...modeControl} onClose={onDropdownClose} />
  ) : null;
  if (renderControls) return renderControls({ permission, models: children });
  return (
    <View style={styles.container}>
      {children}
      {!isCompact ? permission : null}
    </View>
  );
}

export interface DesktopAgentControlsContentProps {
  renderControls?: RenderComposerControls;
  onLayout?: (event: LayoutChangeEvent) => void;
  isPaneFocused: boolean;
  providerLocked: boolean;
  provider: string;
  providerOptions?: AgentControlOption[];
  selectedProviderId?: string;
  selectedModelId?: string;
  thinkingOptions?: AgentControlOption[];
  selectedThinkingOptionId?: string;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider: boolean;
  disabled: boolean;
  isModelLoading: boolean;
  canSelectProvider: boolean;
  canSelectModel: boolean;
  canSelectThinking: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  modelDisabled: boolean;
  displayProvider: string;
  displayThinking: string;
  handleProviderSelect: (id: string) => void;
  handleThinkingSelect: (id: string) => void;
  handleDesktopModelSelect: (providerId: string, modelId: string) => void;
  modeControl?: AgentModeControlValue | null;
  glyphSize: number;
  modelSelectorServerId: string | null;
  codexProviderInjections?: readonly CodexProviderInjection[];
  selectedCodexProviderInjectionId: string | null;
  onSelectCodexProviderInjection?: (injectionId: string, model?: string) => void;
  canSelectCodexProviderInjection: boolean;
  orchestrationPresets?: readonly OrchestrationPreset[];
  selectedOrchestrationPresetId: string | null;
  onSelectOrchestrationPreset?: (presetId: string | null) => void;
  onManageOrchestrationPresets?: () => void;
  isSwitchingOrchestrationPreset: boolean;
}

// 浮层状态保留在输入框外层，不能随输入框内部更新重挂。
function DesktopAgentControlsContent(props: DesktopAgentControlsContentProps) {
  const { t } = useTranslation();
  const { onDropdownClose, onModelSelectorOpen } = props;
  const { width } = useWindowDimensions();
  const [openMenu, setOpenMenu] = useState<"model" | null>(null);
  const modelAccessibilityState = useMemo(() => ({ expanded: openMenu === "model" }), [openMenu]);
  useEffect(() => {
    if (!props.isPaneFocused) setOpenMenu(null);
  }, [props.isPaneFocused]);
  const modelLabel = resolveSelectedModelLabel({
    providers: props.modelSelectorProviders,
    selectedProvider: props.provider,
    selectedModel: props.selectedModelId ?? "",
    isLoading: props.isModelLoading,
  });
  const label = buildSelectedTriggerLabel(modelLabel);
  const triggerLabel = props.canSelectThinking ? `${label} · ${props.displayThinking}` : label;
  const handleMenuOpenChange = useCallback(
    (open: boolean) => {
      setOpenMenu(open ? "model" : null);
      if (open) onModelSelectorOpen?.();
      else onDropdownClose?.();
    },
    [onDropdownClose, onModelSelectorOpen],
  );
  const chipStyle = useMemo(
    () => [styles.roleChip, props.disabled && styles.disabledBadge],
    [props.disabled],
  );
  const hasInjection =
    props.canSelectCodexProviderInjection &&
    props.codexProviderInjections &&
    props.onSelectCodexProviderInjection;
  const otherFeatures =
    props.features?.filter((feature) => feature.id !== "fast_mode" || !props.canSelectThinking) ??
    [];
  const advanced =
    hasInjection || otherFeatures.length > 0 ? (
      <>
        {hasInjection && props.codexProviderInjections && props.onSelectCodexProviderInjection ? (
          <CodexProviderInjectionControl
            injections={props.codexProviderInjections}
            selectedInjectionId={props.selectedCodexProviderInjectionId}
            selectedModelId={props.selectedModelId ?? ""}
            onSelect={props.onSelectCodexProviderInjection}
            disabled={props.disabled}
            surface="sheet"
          />
        ) : null}
        {otherFeatures.map((feature) => (
          <RoleMenuFeature
            key={feature.id}
            feature={feature}
            disabled={props.disabled}
            onSetFeature={props.onSetFeature}
          />
        ))}
      </>
    ) : null;
  const orchestration = useMemo(
    () =>
      props.orchestrationPresets !== undefined && props.onSelectOrchestrationPreset ? (
        <DesktopOrchestrationSlot props={props} />
      ) : null,
    [props],
  );
  return (
    <ComposerControlLayout
      renderControls={props.renderControls}
      modeControl={props.modeControl}
      onDropdownClose={props.onDropdownClose}
      isCompact={false}
    >
      <View
        style={[styles.container, props.renderControls && styles.slottedControls]}
        onLayout={props.onLayout}
      >
        <DropdownMenu
          compact
          open={props.isPaneFocused && openMenu === "model"}
          onOpenChange={handleMenuOpenChange}
          selectionCloseScope="current"
        >
          <DropdownMenuTrigger
            disabled={props.disabled}
            accessibilityRole="button"
            accessibilityLabel={`${t("agentControls.model.title")}：${triggerLabel}`}
            accessibilityState={modelAccessibilityState}
            testID="agent-role-selector"
            style={chipStyle}
            hitSlop={4}
          >
            <ModelProviderGlyph provider={props.provider} size={props.glyphSize} />
            <FastModeIndicator features={props.features} />
            <Text numberOfLines={1} style={styles.roleChipText}>
              {label}
            </Text>
            {props.canSelectThinking ? (
              <Text style={styles.roleChipEffort}>· {props.displayThinking}</Text>
            ) : null}
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            offset={8}
            modal={false}
            width={Math.min(props.providerLocked ? 300 : 360, width - 32)}
            style={styles.promptMenu}
            testID="agent-role-menu"
          >
            <DesktopModelMenuContent
              controls={props}
              orchestration={orchestration}
              advanced={advanced}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
    </ComposerControlLayout>
  );
}

interface SheetAgentControlsContentProps {
  providerLocked: boolean;
  provider: string;
  selectedModelId?: string;
  selectedThinkingOptionId?: string;
  features?: AgentFeature[];
  onSetFeature?: (featureId: string, value: unknown) => void;
  onDropdownClose?: () => void;
  onModelSelectorOpen?: () => void;
  onRetryModelProvider?: (provider: AgentProvider) => void;
  isRetryingModelProvider: boolean;
  disabled: boolean;
  isModelLoading: boolean;
  canSelectModel: boolean;
  canSelectThinking: boolean;
  modelSelectorProviders: ProviderSelectorProvider[];
  modelDisabled: boolean;
  comboboxThinkingOptions: ComboboxOption[];
  openSelector: AgentControlSelector | null;
  displayThinking: string;
  activeSheet: ActiveSheet;
  handleOpenSheet: (sheet: Exclude<ActiveSheet, null>) => void;
  handleCloseSheet: () => void;
  handleSheetModelSelect: (providerId: string, modelId: string) => void;
  handleSelectThinkingAndClose: (thinkingOptionId: string) => void;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  renderThinkingOption: (args: {
    option: ComboboxOption;
    selected: boolean;
    active: boolean;
    onPress: () => void;
  }) => ReactElement;
  modeControl?: AgentModeControlValue | null;
  glyphSize: number;
  modelSelectorServerId: string | null;
  codexProviderInjections?: readonly CodexProviderInjection[];
  selectedCodexProviderInjectionId: string | null;
  onSelectCodexProviderInjection?: (injectionId: string, model?: string) => void;
  canSelectCodexProviderInjection: boolean;
  orchestrationPresets?: readonly OrchestrationPreset[];
  selectedOrchestrationPresetId: string | null;
  onSelectOrchestrationPreset?: (presetId: string | null) => void;
  onManageOrchestrationPresets?: () => void;
  isSwitchingOrchestrationPreset: boolean;
}

function SheetAgentControlsContent(props: SheetAgentControlsContentProps) {
  const { t } = useTranslation();
  const {
    providerLocked,
    provider,
    selectedModelId,
    selectedThinkingOptionId,
    features,
    onSetFeature,
    onDropdownClose,
    onModelSelectorOpen,
    onRetryModelProvider,
    isRetryingModelProvider,
    disabled,
    isModelLoading,
    canSelectModel,
    canSelectThinking,
    modelSelectorProviders,
    modelDisabled,
    comboboxThinkingOptions,
    openSelector,
    displayThinking,
    activeSheet,
    handleOpenSheet,
    handleCloseSheet,
    handleSheetModelSelect,
    handleSelectThinkingAndClose,
    handleOpenChange,
    renderThinkingOption,
    modeControl,
    glyphSize,
    modelSelectorServerId,
    codexProviderInjections,
    selectedCodexProviderInjectionId,
    onSelectCodexProviderInjection,
    canSelectCodexProviderInjection,
    orchestrationPresets,
    selectedOrchestrationPresetId,
    onSelectOrchestrationPreset,
    onManageOrchestrationPresets,
    isSwitchingOrchestrationPreset,
  } = props;

  const providerLabels = useMemo(
    () => buildProviderLabelMap(modelSelectorProviders),
    [modelSelectorProviders],
  );

  const thinkingAnchorRef = useRef<View | null>(null);

  const hasThinking = comboboxThinkingOptions.length > 0;

  const handleOpenThinking = useCallback(() => handleOpenSheet("thinking"), [handleOpenSheet]);
  const handleThinkingSheetOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        handleOpenSheet("thinking");
      } else {
        handleCloseSheet();
      }
    },
    [handleCloseSheet, handleOpenSheet],
  );

  const sheetControls = (
    <View style={styles.combinedSheetControls} testID="agent-controls-combined-sheet-controls">
      {hasThinking ? (
        <>
          <AgentControlTrigger
            ref={thinkingAnchorRef}
            icon={Brain}
            surface="sheet"
            label={t("agentControls.thinking.title")}
            value={displayThinking}
            open={activeSheet === "thinking"}
            onPress={handleOpenThinking}
            disabled={disabled || !canSelectThinking}
            accessibilityLabel={t("agentControls.thinking.selectWithValue", {
              value: displayThinking,
            })}
            testID="agent-controls-thinking"
          />
          <Combobox
            options={comboboxThinkingOptions}
            value={selectedThinkingOptionId ?? ""}
            onSelect={handleSelectThinkingAndClose}
            searchable={false}
            title={t("agentControls.thinking.title")}
            open={activeSheet === "thinking"}
            onOpenChange={handleThinkingSheetOpenChange}
            anchorRef={thinkingAnchorRef}
            renderOption={renderThinkingOption}
            presentation="push"
          />
        </>
      ) : null}

      {modeControl ? <AgentModeControl {...modeControl} surface="sheet" /> : null}

      {orchestrationPresets !== undefined && onSelectOrchestrationPreset ? (
        <OrchestrationPresetControl
          presets={orchestrationPresets}
          selectedPresetId={selectedOrchestrationPresetId}
          currentProvider={provider || null}
          providerLocked={providerLocked}
          providerLabels={providerLabels}
          onSelectPreset={onSelectOrchestrationPreset}
          onManagePresets={onManageOrchestrationPresets}
          onClose={onDropdownClose}
          disabled={disabled}
          isSwitching={isSwitchingOrchestrationPreset}
          surface="sheet"
        />
      ) : null}

      {canSelectCodexProviderInjection &&
      codexProviderInjections &&
      onSelectCodexProviderInjection ? (
        <CodexProviderInjectionControl
          injections={codexProviderInjections}
          selectedInjectionId={selectedCodexProviderInjectionId}
          selectedModelId={selectedModelId ?? ""}
          onSelect={onSelectCodexProviderInjection}
          onClose={onDropdownClose}
          disabled={disabled}
          surface="sheet"
        />
      ) : null}

      {(features ?? []).map((feature) =>
        feature.id === "fast_mode" && feature.type === "toggle" ? (
          <FastModeToggle
            key={feature.id}
            features={features}
            disabled={disabled}
            onSetFeature={onSetFeature}
          />
        ) : (
          <SheetFeatureItem
            key={`feature-${feature.id}`}
            feature={feature}
            disabled={disabled}
            openSelector={openSelector}
            handleOpenChange={handleOpenChange}
            onSetFeature={onSetFeature}
          />
        ),
      )}
    </View>
  );

  return canSelectModel ? (
    <CompactModelSheet
      features={features}
      thinkingLabel={canSelectThinking ? displayThinking : undefined}
      providerLocked={providerLocked}
      providers={modelSelectorProviders}
      selectedProvider={provider}
      selectedModel={selectedModelId ?? ""}
      onSelect={handleSheetModelSelect}
      isLoading={isModelLoading}
      disabled={modelDisabled}
      onOpen={onModelSelectorOpen}
      onClose={onDropdownClose}
      onRetryProvider={onRetryModelProvider}
      isRetryingProvider={isRetryingModelProvider}
      serverId={modelSelectorServerId}
      glyphSize={glyphSize}
    >
      {sheetControls}
    </CompactModelSheet>
  ) : null;
}

function RoleMenuOption({
  option,
  selected,
  onSelect,
}: {
  option: AgentControlOption;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const handleSelect = useCallback(() => onSelect(option.id), [onSelect, option.id]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {option.label}
    </DropdownMenuItem>
  );
}

function RoleMenuFeature({
  feature,
  disabled,
  onSetFeature,
}: {
  feature: AgentFeature;
  disabled: boolean;
  onSetFeature?: (featureId: string, value: unknown) => void;
}) {
  const handleToggle = useCallback(() => {
    if (feature.type === "toggle") onSetFeature?.(feature.id, !feature.value);
  }, [feature, onSetFeature]);
  const handleSelect = useCallback(
    (id: string) => onSetFeature?.(feature.id, id),
    [feature.id, onSetFeature],
  );
  const leading = useMemo(
    () => <AgentControlIconGlyph icon={getFeatureIcon(feature.icon)} size={16} />,
    [feature.icon],
  );
  const trailing = useMemo(
    () => (
      <View
        pointerEvents="none"
        aria-hidden
        style={[styles.roleSwitch, Boolean(feature.value) && styles.roleSwitchOn]}
      >
        <View
          style={[styles.roleSwitchThumb, Boolean(feature.value) && styles.roleSwitchThumbOn]}
        />
      </View>
    ),
    [feature.value],
  );
  if (feature.id === "fast_mode" && feature.type === "toggle")
    return <FastModeToggle features={[feature]} disabled={disabled} onSetFeature={onSetFeature} />;
  if (feature.type === "toggle")
    return (
      <DropdownMenuItem
        disabled={disabled || !onSetFeature}
        closeOnSelect={false}
        leading={leading}
        trailing={trailing}
        onSelect={handleToggle}
        tooltip={getFeatureTooltip(feature)}
        testID={`agent-feature-${feature.id}`}
      >
        {feature.label}
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuSub openOnHover={!disabled}>
      <DropdownMenuSubTrigger
        disabled={disabled || !onSetFeature}
        testID={`agent-feature-${feature.id}`}
      >
        {feature.label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {feature.options.map((option) => (
          <RoleMenuOption
            key={option.id}
            option={option}
            selected={option.id === feature.value}
            onSelect={handleSelect}
          />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function SheetFeatureItem({
  feature,
  disabled,
  openSelector,
  handleOpenChange,
  onSetFeature,
}: {
  feature: AgentFeature;
  disabled: boolean;
  openSelector: AgentControlSelector | null;
  handleOpenChange: (selector: AgentControlSelector) => (nextOpen: boolean) => void;
  onSetFeature?: (featureId: string, value: unknown) => void;
}) {
  const { t } = useTranslation();
  const featureSelector: AgentControlSelector = `feature-${feature.id}`;
  const featureAnchorRef = useRef<View>(null);

  const handleFeatureOpenChange = useMemo(
    () => handleOpenChange(featureSelector),
    [handleOpenChange, featureSelector],
  );
  const handleSelectPress = useCallback(
    () => handleFeatureOpenChange(openSelector !== featureSelector),
    [featureSelector, handleFeatureOpenChange, openSelector],
  );
  const sheetHeader = useMemo<SheetHeader>(() => ({ title: feature.label }), [feature.label]);

  const handleTogglePress = useCallback(() => {
    if (feature.type === "toggle") {
      onSetFeature?.(feature.id, !feature.value);
    }
  }, [feature, onSetFeature]);

  const handleSelectOption = useCallback(
    (optionId: string) => {
      onSetFeature?.(feature.id, optionId);
    },
    [feature.id, onSetFeature],
  );
  const comboboxOptions = useMemo<ComboboxOption[]>(
    () =>
      feature.type === "select"
        ? feature.options.map((option) => ({
            id: option.id,
            label: option.label,
          }))
        : [],
    [feature],
  );

  if (feature.type === "toggle") {
    const FeatureIcon = getFeatureIcon(feature.icon);
    return (
      <AgentControlTrigger
        icon={FeatureIcon}
        iconTone={getFeatureIconTone(feature.id, feature.value)}
        surface="sheet"
        label={feature.label}
        value={feature.value ? t("agentControls.features.on") : t("agentControls.features.off")}
        disabled={disabled}
        onPress={handleTogglePress}
        accessibilityLabel={getFeatureTooltip(feature)}
        testID={`agent-feature-${feature.id}`}
      />
    );
  }

  if (feature.type === "select") {
    const FeatureIcon = getFeatureIcon(feature.icon);
    const selectedOption = feature.options.find((o) => o.id === feature.value);
    return (
      <>
        <AgentControlTrigger
          ref={featureAnchorRef}
          icon={FeatureIcon}
          surface="sheet"
          label={feature.label}
          value={selectedOption?.label ?? feature.label}
          open={openSelector === featureSelector}
          disabled={disabled}
          onPress={handleSelectPress}
          accessibilityLabel={getFeatureTooltip(feature)}
          testID={`agent-feature-${feature.id}`}
        />
        <Combobox
          options={comboboxOptions}
          value={String(feature.value)}
          onSelect={handleSelectOption}
          open={openSelector === featureSelector}
          onOpenChange={handleFeatureOpenChange}
          anchorRef={featureAnchorRef}
          presentation="push"
          header={sheetHeader}
        />
      </>
    );
  }

  return null;
}

function ThinkingComboboxOption({
  option,
  selected,
  active,
  onPress,
}: {
  option: ComboboxOption;
  selected: boolean;
  active: boolean;
  onPress: () => void;
}) {
  const leadingSlot = useMemo(
    () => <AgentControlIconGlyph icon={Brain} size={16} tone="foreground" />,
    [],
  );
  return (
    <ComboboxItem
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function useLiveOrchestrationPresetHandler(input: {
  serverId: string;
  agentId: string;
  client: ReturnType<typeof useSessionStore.getState>["sessions"][string]["client"] | null;
  presets: readonly OrchestrationPreset[] | null;
  toast: ReturnType<typeof useToast>;
}) {
  const { serverId, agentId, client, presets, toast } = input;
  const { t } = useTranslation();
  const [isSwitching, setIsSwitching] = useState(false);

  const applyPreset = useCallback(
    async (presetId: string | null) => {
      if (!client) return;
      setIsSwitching(true);
      try {
        await client.applyAgentOrchestrationPreset(agentId, presetId);
        if (presetId) {
          const matched = presets?.find((item) => item.id === presetId);
          toast.show(
            t("settings.orchestrationPresets.switchSuccess", {
              name: matched?.name ?? presetId,
            }),
            { variant: "success" },
          );
        } else {
          toast.show(t("settings.orchestrationPresets.clearSuccess"), { variant: "info" });
        }
      } catch (error) {
        toast.error(toErrorMessage(error));
      } finally {
        setIsSwitching(false);
      }
    },
    [agentId, client, presets, t, toast],
  );

  const handleSelect = useCallback(
    (presetId: string | null) => {
      void applyPreset(presetId);
    },
    [applyPreset],
  );

  const handleManage = useCallback(() => {
    router.push(buildSettingsHostSectionRoute(serverId, "orchestration") as Href);
  }, [serverId]);

  return {
    isSwitching,
    handleSelect,
    handleManage,
  };
}

export const AgentControls = memo(function AgentControls({
  renderControls,
  agentId,
  serverId,
  isPaneFocused,
  onDropdownClose,
  isCompactLayout,
}: AgentControlsProps) {
  const { t } = useTranslation();
  const { updatePreferences } = useFormPreferences();
  const agent = useSessionStore(
    useShallow((state) => selectAgentControlsSlice(state, serverId, agentId)),
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const toast = useToast();

  const {
    entries: snapshotEntries,
    isRefreshing: snapshotIsRefreshing,
    refresh: refreshSnapshot,
  } = useProvidersSnapshot(serverId, {
    cwd: agent?.cwd,
    enabled: isPaneFocused && Boolean(agent),
  });

  const snapshotSelectedEntry = useMemo(
    () => resolveSnapshotSelectedEntry(snapshotEntries, agent?.provider),
    [snapshotEntries, agent?.provider],
  );
  const modeControl = useLiveAgentModeControl(serverId, agentId, snapshotSelectedEntry);
  const {
    agentModelSelectorProviders,
    modelSelection,
    modelOptions,
    thinkingOptions,
    selectedProviderIsLoading,
  } = useAgentSelectorModelData({
    agent,
    snapshotEntries,
    snapshotSelectedEntry,
  });

  const agentProvider = agent?.provider;
  const activeModelId = modelSelection.activeModelId;

  const handleSelectModel = useAgentModelMutation({
    agentId,
    agentProvider,
    client,
    toast,
    updatePreferences,
  });

  const commandCenterModelActions = useMemo(
    () =>
      buildModelChoiceContributions({
        serverId,
        providers: agentModelSelectorProviders,
        selectedProvider: agentProvider ?? null,
        selectedModelId: activeModelId,
        groupLabel: t("shell.commandCenter.modelGroupLabel"),
        searchKeywords: t("shell.commandCenter.modelSearchKeywords"),
        getIcon: getCommandCenterProviderIcon,
        select: (_provider, modelId) => handleSelectModel(modelId),
      }),
    [activeModelId, agentModelSelectorProviders, agentProvider, handleSelectModel, serverId, t],
  );
  useCommandCenterActions({
    sourceId: `agent:${serverId}:${agentId}`,
    enabled: isPaneFocused && Boolean(client),
    actions: commandCenterModelActions,
  });

  const handleSelectThinkingOption = useAgentThinkingMutation({
    activeModelId,
    agentId,
    agentProvider,
    client,
    toast,
    updatePreferences,
  });
  const handleSetFeature = useAgentFeatureMutation({
    agentId,
    agentProvider,
    client,
    toast,
    updatePreferences,
  });
  const { handleModelSelectorOpen, handleRetryModelProvider } = useAgentModelRefreshHandlers({
    agentProvider,
    refreshSnapshot,
    snapshotSelectedEntry,
    toast,
  });
  const { presets: orchestrationPresets, isSupported: orchestrationSupported } =
    useOrchestrationPresets(serverId);
  const {
    isSwitching: isSwitchingOrchestrationPreset,
    handleSelect: handleSelectOrchestrationPreset,
    handleManage: handleManageOrchestrationPresets,
  } = useLiveOrchestrationPresetHandler({
    serverId,
    agentId,
    client,
    presets: orchestrationPresets,
    toast,
  });

  if (!agent) {
    return null;
  }

  const showLiveOrchestration =
    orchestrationSupported && !agent.parentAgentId && orchestrationPresets !== null;

  return (
    <ControlledAgentControls
      key={`${serverId}:${agentId}`}
      isPaneFocused={isPaneFocused}
      renderControls={renderControls}
      providerLocked
      provider={agent.provider}
      modelSelectorProviders={agentModelSelectorProviders}
      modelOptions={modelOptions}
      selectedModelId={modelSelection.activeModelId ?? undefined}
      onSelectModel={handleSelectModel}
      thinkingOptions={thinkingOptions.length > 1 ? thinkingOptions : undefined}
      selectedThinkingOptionId={modelSelection.selectedThinkingId ?? undefined}
      onSelectThinkingOption={handleSelectThinkingOption}
      features={agent.features}
      onSetFeature={handleSetFeature}
      isModelLoading={snapshotIsRefreshing || selectedProviderIsLoading}
      onModelSelectorOpen={handleModelSelectorOpen}
      onRetryModelProvider={handleRetryModelProvider}
      isRetryingModelProvider={snapshotIsRefreshing}
      onDropdownClose={onDropdownClose}
      disabled={!client}
      modeControl={modeControl}
      modelSelectorServerId={serverId}
      isCompactLayout={isCompactLayout}
      orchestrationPresets={showLiveOrchestration ? orchestrationPresets : undefined}
      selectedOrchestrationPresetId={agent.orchestrationPresetId}
      onSelectOrchestrationPreset={
        showLiveOrchestration ? handleSelectOrchestrationPreset : undefined
      }
      onManageOrchestrationPresets={
        showLiveOrchestration ? handleManageOrchestrationPresets : undefined
      }
      isSwitchingOrchestrationPreset={isSwitchingOrchestrationPreset}
    />
  );
});

export function DraftAgentControls({
  isPaneFocused = true,
  renderControls,
  providerDefinitions,
  selectedProvider,
  onSelectProvider,
  modeOptions,
  selectedMode,
  onSelectMode,
  models,
  selectedModel,
  onSelectModel,
  isModelLoading: _isModelLoading,
  modelSelectorProviders,
  isAllModelsLoading,
  onSelectProviderAndModel,
  thinkingOptions,
  selectedThinkingOptionId,
  onSelectThinkingOption,
  features,
  onSetFeature,
  onDropdownClose,
  onModelSelectorOpen,
  onRetryModelProvider,
  isRetryingModelProvider = false,
  disabled = false,
  modelSelectorServerId = null,
  isCompactLayout,
  codexProviderInjections,
  selectedCodexProviderInjectionId = null,
  onSelectCodexProviderInjection,
  orchestrationPresets,
  selectedOrchestrationPresetId = null,
  onSelectOrchestrationPreset,
  onManageOrchestrationPresets,
}: DraftAgentControlsProps) {
  const providerOptions = useMemo<AgentControlOption[]>(
    () => modelSelectorProviders.map(({ id, label }) => ({ id, label })),
    [modelSelectorProviders],
  );
  const mappedThinkingOptions = useMemo<AgentControlOption[]>(() => {
    return toThinkingControlOptions(thinkingOptions);
  }, [thinkingOptions]);

  const effectiveSelectedThinkingOption =
    selectedThinkingOptionId || mappedThinkingOptions[0]?.id || undefined;

  const modelOptions = useMemo<AgentControlOption[]>(
    () =>
      models.map((model) => ({
        id: model.id,
        label: model.label,
      })),
    [models],
  );

  const modeControl = useMemo<AgentModeControlValue | null>(
    () =>
      selectedProvider && modeOptions.length > 0
        ? {
            provider: selectedProvider,
            providerDefinitions,
            modeOptions,
            selectedModeId: selectedMode,
            onSelectMode,
            disabled,
          }
        : null,
    [selectedProvider, providerDefinitions, modeOptions, selectedMode, onSelectMode, disabled],
  );

  const defaultManageOrchestrationPresets = useCallback(() => {
    if (!modelSelectorServerId) return;
    router.push(buildSettingsHostSectionRoute(modelSelectorServerId, "orchestration") as Href);
  }, [modelSelectorServerId]);

  const resolvedManageOrchestrationPresets =
    onManageOrchestrationPresets ??
    (modelSelectorServerId && onSelectOrchestrationPreset
      ? defaultManageOrchestrationPresets
      : undefined);

  return (
    <ControlledAgentControls
      isPaneFocused={isPaneFocused}
      renderControls={renderControls}
      providerLocked={false}
      provider={selectedProvider ?? ""}
      providerOptions={providerOptions}
      selectedProviderId={selectedProvider ?? undefined}
      onSelectProvider={onSelectProvider}
      modelSelectorProviders={modelSelectorProviders}
      modelOptions={modelOptions}
      selectedModelId={selectedModel}
      onSelectModel={onSelectModel}
      onSelectProviderAndModel={onSelectProviderAndModel}
      isModelLoading={isAllModelsLoading}
      thinkingOptions={mappedThinkingOptions.length > 0 ? mappedThinkingOptions : undefined}
      selectedThinkingOptionId={effectiveSelectedThinkingOption}
      onSelectThinkingOption={onSelectThinkingOption}
      features={features}
      onSetFeature={onSetFeature}
      onDropdownClose={onDropdownClose}
      onModelSelectorOpen={onModelSelectorOpen}
      onRetryModelProvider={onRetryModelProvider}
      isRetryingModelProvider={isRetryingModelProvider}
      disabled={disabled}
      modeControl={modeControl}
      modelSelectorServerId={modelSelectorServerId}
      isCompactLayout={isCompactLayout}
      codexProviderInjections={codexProviderInjections}
      selectedCodexProviderInjectionId={selectedCodexProviderInjectionId}
      onSelectCodexProviderInjection={onSelectCodexProviderInjection}
      orchestrationPresets={orchestrationPresets}
      selectedOrchestrationPresetId={selectedOrchestrationPresetId}
      onSelectOrchestrationPreset={onSelectOrchestrationPreset}
      onManageOrchestrationPresets={resolvedManageOrchestrationPresets}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  roleSwitch: {
    width: 30,
    height: 18,
    padding: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface0,
  },
  roleSwitchOn: { backgroundColor: theme.colors.accent },
  roleSwitchThumb: {
    width: 14,
    height: 14,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
  },
  roleSwitchThumbOn: { alignSelf: "flex-end", backgroundColor: theme.colors.accentForeground },
  roleChip: {
    minWidth: 0,
    flexShrink: 1,
    minHeight: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: 0,
    borderRadius: theme.borderRadius.sm,
  },
  roleChipText: {
    minWidth: 0,
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.ceil(theme.fontSize.sm * 1.45),
    includeFontPadding: false,
    color: theme.colors.foreground,
  },
  roleChipEffort: {
    flexShrink: 0,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.ceil(theme.fontSize.sm * 1.45),
    includeFontPadding: false,
    color: theme.colors.foregroundMuted,
  },
  promptMenu: {
    backgroundColor: theme.colors.surface2,
    paddingVertical: 0,
    borderWidth: 0,
    borderRadius: theme.borderRadius.lg,
  },
  roleMenuRow: {
    marginHorizontal: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  roleMenuRowActive: { backgroundColor: theme.colors.surface3 },
  roleMenuLabel: { flexShrink: 0, fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  roleMenuValue: {
    minWidth: 0,
    flex: 1,
    flexShrink: 1,
    textAlign: "right",
    marginLeft: "auto",
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  slottedControls: { flexGrow: 0 },
  container: {
    minWidth: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    overflow: "hidden",
  },
  disabledBadge: {
    opacity: 0.5,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
  combinedSheetControls: {
    gap: theme.spacing[1],
  },
}));
