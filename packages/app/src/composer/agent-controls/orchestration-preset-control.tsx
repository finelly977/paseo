import { useCallback, useMemo } from "react";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SlidersHorizontal, Workflow } from "lucide-react-native";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import { getProviderIcon } from "@/components/provider-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { AgentControlIconGlyph } from "@/composer/agent-controls/control";
import { ComposerToolbarGlyph } from "@/composer/agent-controls/glyph";
import { useComposerControlLayout } from "@/composer/agent-controls/layout-context";
import {
  formatOrchestrationWorkersSummary,
  resolveOrchestrationPresetMatches,
} from "@/orchestration-presets/orchestration-preset-form";
import type { Theme } from "@/styles/theme";

const ThemedSlidersHorizontal = withUnistyles(SlidersHorizontal);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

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

function PresetProviderGlyph({ provider, dimmed }: { provider: string; dimmed?: boolean }) {
  return (
    <View style={[styles.providerGlyphWrap, dimmed && styles.providerGlyphDimmed]}>
      <ThemedDynamicProviderIcon
        provider={provider}
        size={14}
        uniProps={dimmed ? mutedColorMapping : foregroundColorMapping}
      />
    </View>
  );
}

export interface OrchestrationPresetControlProps {
  presets: readonly OrchestrationPreset[];
  selectedPresetId: string | null;
  currentProvider: string | null;
  providerLocked: boolean;
  providerLabels?: ReadonlyMap<string, string>;
  onSelectPreset: (presetId: string | null) => void;
  onManagePresets?: () => void;
  onClose?: () => void;
  disabled?: boolean;
  isSwitching?: boolean;
  surface: "toolbar" | "sheet";
  showToolbarLabel?: boolean;
}

function resolveInteractiveStyle(input: {
  interactive: boolean;
  isSheet: boolean;
  isActivePreset: boolean;
}) {
  if (!input.interactive) return null;
  if (input.isSheet) return styles.sheetRowInteractive;
  return input.isActivePreset ? styles.toolbarActiveInteractive : styles.toolbarInteractive;
}

function resolveControlDisplayValue(input: {
  isSwitching: boolean;
  selectedPreset: OrchestrationPreset | null;
  isSheet: boolean;
  switchingLabel: string;
  noneLabel: string;
  toolbarLabel: string;
}): string {
  if (input.isSwitching) return input.switchingLabel;
  if (input.selectedPreset) return input.selectedPreset.name;
  return input.isSheet ? input.noneLabel : input.toolbarLabel;
}

function resolvePresetItemDescription(input: {
  preset: OrchestrationPreset;
  compatible: boolean;
  primaryLabel: string;
  topologyLine: string;
  mismatchHint: string;
}): string {
  if (!input.compatible) return input.mismatchHint;
  if (input.preset.description) {
    return `${input.preset.description} · ${input.topologyLine}`;
  }
  return input.topologyLine;
}

function OrchestrationControlIcon({
  isSheet,
  isSwitching,
  isActivePreset,
  size,
}: {
  isSheet: boolean;
  isSwitching: boolean;
  isActivePreset: boolean;
  size: number;
}) {
  const glyph = isSwitching ? (
    <ThemedLoadingSpinner size="small" uniProps={mutedColorMapping} />
  ) : (
    <AgentControlIconGlyph icon={Workflow} size={size} tone={isActivePreset ? "green" : "muted"} />
  );
  if (isSheet) {
    return <View style={styles.sheetGlyph}>{glyph}</View>;
  }
  return <ComposerToolbarGlyph size={size}>{glyph}</ComposerToolbarGlyph>;
}

export function OrchestrationPresetControl({
  presets,
  selectedPresetId,
  currentProvider,
  providerLocked,
  providerLabels,
  onSelectPreset,
  onManagePresets,
  onClose,
  disabled = false,
  isSwitching = false,
  surface,
  showToolbarLabel = true,
}: OrchestrationPresetControlProps) {
  const { t } = useTranslation();
  const { glyphSize } = useComposerControlLayout();

  const selectedPreset = useMemo(
    () => presets.find((preset) => preset.id === selectedPresetId) ?? null,
    [presets, selectedPresetId],
  );
  const matches = useMemo(
    () =>
      resolveOrchestrationPresetMatches({
        presets,
        currentProvider,
        providerLocked,
      }),
    [currentProvider, presets, providerLocked],
  );

  const isSheet = surface === "sheet";
  const resolvedGlyphSize = isSheet ? 16 : glyphSize;
  const toolbarLabel = t("settings.orchestrationPresets.toolbarLabel");
  const displayValue = resolveControlDisplayValue({
    isSwitching,
    selectedPreset,
    isSheet,
    switchingLabel: t("settings.orchestrationPresets.switching"),
    noneLabel: t("settings.orchestrationPresets.noneOption"),
    toolbarLabel,
  });
  const isActivePreset = Boolean(selectedPreset);
  const effectiveDisabled = disabled || isSwitching;

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) onClose?.();
    },
    [onClose],
  );
  const handleSelectNone = useCallback(() => {
    onSelectPreset(null);
  }, [onSelectPreset]);

  const triggerStyle = useCallback(
    ({ pressed, hovered = false, open }: PressableStateCallbackType & { open: boolean }) => [
      isSheet ? styles.sheetRow : styles.toolbarControl,
      !isSheet && isActivePreset ? styles.toolbarActive : null,
      !isSheet && !showToolbarLabel && !isActivePreset ? styles.toolbarIconOnly : null,
      resolveInteractiveStyle({
        interactive: hovered || pressed || open,
        isSheet,
        isActivePreset,
      }),
      effectiveDisabled ? styles.disabled : null,
    ],
    [effectiveDisabled, isActivePreset, isSheet, showToolbarLabel],
  );

  const manageIcon = useMemo(
    () => <ThemedSlidersHorizontal size={14} uniProps={mutedColorMapping} />,
    [],
  );

  const showValueText = isSheet || showToolbarLabel || isActivePreset;
  const valueTextStyle = useMemo(
    () => [
      isSheet ? styles.sheetValue : styles.toolbarValue,
      !isSheet && isActivePreset ? styles.toolbarValueActive : null,
    ],
    [isActivePreset, isSheet],
  );

  return (
    <DropdownMenu onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger
        disabled={effectiveDisabled}
        style={triggerStyle}
        accessibilityLabel={`${toolbarLabel}: ${displayValue}`}
        testID="agent-orchestration-preset-selector"
      >
        <OrchestrationControlIcon
          isSheet={isSheet}
          isSwitching={isSwitching}
          isActivePreset={isActivePreset}
          size={resolvedGlyphSize}
        />
        {isSheet ? (
          <Text style={styles.sheetLabel} numberOfLines={1}>
            {toolbarLabel}
          </Text>
        ) : null}
        {showValueText ? (
          <Text style={valueTextStyle} numberOfLines={1}>
            {displayValue}
          </Text>
        ) : null}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        side="top"
        align="start"
        width={304}
        maxHeight={380}
        scrollable
        testID="agent-orchestration-preset-menu"
      >
        <DropdownMenuItem
          selected={selectedPresetId === null}
          showSelectedCheck
          selectedVariant="accent"
          description={t("settings.orchestrationPresets.noneDescription")}
          onSelect={handleSelectNone}
          testID="orchestration-preset-option-none"
        >
          {t("settings.orchestrationPresets.noneOption")}
        </DropdownMenuItem>

        {matches.length > 0 ? <DropdownMenuSeparator /> : null}

        {matches.map(({ preset, compatible }) => {
          const primaryLabel =
            providerLabels?.get(preset.primary.provider) ?? preset.primary.provider;
          const workersSummary = formatOrchestrationWorkersSummary(preset.workers, providerLabels);
          const topologyLine = `${t("settings.orchestrationPresets.summaryPrimary", {
            provider: primaryLabel,
          })} → ${t("settings.orchestrationPresets.summaryWorkers", {
            workers: workersSummary,
          })}`;
          const description = resolvePresetItemDescription({
            preset,
            compatible,
            primaryLabel,
            topologyLine,
            mismatchHint: t("settings.orchestrationPresets.primaryMismatchHint", {
              provider: primaryLabel,
            }),
          });

          return (
            <OrchestrationPresetMenuItem
              key={preset.id}
              preset={preset}
              selected={selectedPresetId === preset.id}
              compatible={compatible}
              description={description}
              onSelect={onSelectPreset}
            />
          );
        })}

        {onManagePresets ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              leading={manageIcon}
              onSelect={onManagePresets}
              testID="orchestration-preset-manage"
            >
              {t("settings.orchestrationPresets.managePresets")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function OrchestrationPresetMenuItem({
  preset,
  selected,
  compatible,
  description,
  onSelect,
}: {
  preset: OrchestrationPreset;
  selected: boolean;
  compatible: boolean;
  description: string;
  onSelect: (presetId: string) => void;
}) {
  const handleSelect = useCallback(() => {
    if (!compatible) return;
    onSelect(preset.id);
  }, [compatible, onSelect, preset.id]);

  const leading = useMemo(
    () => <PresetProviderGlyph provider={preset.primary.provider} dimmed={!compatible} />,
    [compatible, preset.primary.provider],
  );

  return (
    <DropdownMenuItem
      selected={selected}
      showSelectedCheck
      selectedVariant="accent"
      disabled={!compatible}
      muted={!compatible}
      leading={leading}
      description={description}
      onSelect={handleSelect}
      testID={`orchestration-preset-option-${preset.id}`}
    >
      {preset.name}
    </DropdownMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  toolbarControl: {
    height: 26,
    minWidth: 0,
    maxWidth: 188,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: "transparent",
  },
  toolbarActive: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.border,
  },
  toolbarIconOnly: {
    width: 26,
    flexShrink: 0,
    paddingHorizontal: 0,
    justifyContent: "center",
  },
  toolbarInteractive: {
    backgroundColor: theme.colors.surface2,
  },
  toolbarActiveInteractive: {
    backgroundColor: theme.colors.surface3,
  },
  toolbarValue: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
  },
  toolbarValueActive: {
    color: theme.colors.foreground,
  },
  providerGlyphWrap: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  providerGlyphDimmed: {
    opacity: 0.45,
  },
  sheetRow: {
    minHeight: 44,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginHorizontal: -theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    borderRadius: theme.borderRadius["2xl"],
  },
  sheetRowInteractive: {
    backgroundColor: theme.colors.surface3,
  },
  sheetGlyph: {
    width: 20,
    height: 20,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetLabel: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  sheetValue: {
    maxWidth: "48%",
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  disabled: {
    opacity: 0.5,
  },
}));
