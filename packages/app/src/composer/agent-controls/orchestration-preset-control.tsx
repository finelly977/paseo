import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Check, ChevronRight, Layers, Minus, Settings2 } from "lucide-react-native";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import { getProviderIcon } from "@/components/provider-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { AgentControlIconGlyph } from "@/composer/agent-controls/control";
import { resolveOrchestrationPresetMatches } from "@/orchestration-presets/orchestration-preset-form";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import type { Theme } from "@/styles/theme";

const ThemedCheck = withUnistyles(Check);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedMinus = withUnistyles(Minus);
const ThemedSettings2 = withUnistyles(Settings2);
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
  surface: "menu" | "sheet";
}

function formatCompactTopology(
  preset: OrchestrationPreset,
  providerLabels?: ReadonlyMap<string, string>,
): string {
  const primaryLabel = providerLabels?.get(preset.primary.provider) ?? preset.primary.provider;
  const workerLabels = Array.from(
    new Set(
      preset.workers.map((worker) => providerLabels?.get(worker.provider) ?? worker.provider),
    ),
  );
  return `${primaryLabel} → ${workerLabels.join(" / ")}`;
}

function resolveTriggerValue(input: {
  isSwitching: boolean;
  selectedPreset: OrchestrationPreset | null;
  switchingLabel: string;
  noneLabel: string;
}): string {
  if (input.isSwitching) return input.switchingLabel;
  if (input.selectedPreset) return input.selectedPreset.name;
  return input.noneLabel;
}

function resolveTriggerInteractiveStyle(interactive: boolean, isSheet: boolean) {
  if (!interactive) return null;
  return isSheet ? styles.sheetRowInteractive : styles.menuTriggerInteractive;
}

interface PopoverOptionRowProps {
  testID: string;
  leading: ReactElement;
  title: string;
  subtitle?: string;
  selected?: boolean;
  disabled?: boolean;
  muted?: boolean;
  onPress: () => void;
}

function PopoverOptionRow({
  testID,
  leading,
  title,
  subtitle,
  selected = false,
  disabled = false,
  muted = false,
  onPress,
}: PopoverOptionRowProps) {
  const rowStyle = useCallback(
    ({ pressed, hovered = false }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.optionRow,
      selected && styles.optionRowSelected,
      !disabled && (hovered || pressed) && styles.optionRowInteractive,
      disabled && styles.optionRowDisabled,
    ],
    [disabled, selected],
  );

  const accessibilityState = useMemo(() => ({ selected, disabled }), [disabled, selected]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      style={rowStyle}
      testID={testID}
    >
      <View style={styles.optionLeading}>{leading}</View>
      <View style={styles.optionTextBlock}>
        <Text
          style={[styles.optionTitle, (muted || disabled) && styles.optionTitleMuted]}
          numberOfLines={1}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.optionSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.optionTrailing}>
        {selected ? <ThemedCheck size={13} uniProps={foregroundColorMapping} /> : null}
      </View>
    </Pressable>
  );
}

function PresetOptionRow({
  preset,
  selected,
  compatible,
  subtitle,
  onSelect,
}: {
  preset: OrchestrationPreset;
  selected: boolean;
  compatible: boolean;
  subtitle: string;
  onSelect: (presetId: string) => void;
}) {
  const handlePress = useCallback(() => {
    if (!compatible) return;
    onSelect(preset.id);
  }, [compatible, onSelect, preset.id]);

  const leading = useMemo(
    () => (
      <ThemedDynamicProviderIcon
        provider={preset.primary.provider}
        size={13}
        uniProps={compatible ? foregroundColorMapping : mutedColorMapping}
      />
    ),
    [compatible, preset.primary.provider],
  );

  return (
    <PopoverOptionRow
      testID={`orchestration-preset-option-${preset.id}`}
      leading={leading}
      title={preset.name}
      subtitle={subtitle}
      selected={selected}
      disabled={!compatible}
      muted={!compatible}
      onPress={handlePress}
    />
  );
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
}: OrchestrationPresetControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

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
  const isActivePreset = Boolean(selectedPreset);
  const effectiveDisabled = disabled || isSwitching;
  const label = t("settings.orchestrationPresets.toolbarLabel");
  const displayValue = resolveTriggerValue({
    isSwitching,
    selectedPreset,
    switchingLabel: t("settings.orchestrationPresets.switching"),
    noneLabel: t("settings.orchestrationPresets.noneOption"),
  });

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (!nextOpen) onClose?.();
    },
    [onClose],
  );

  const handleSelectNone = useCallback(() => {
    setOpen(false);
    onSelectPreset(null);
  }, [onSelectPreset]);

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      setOpen(false);
      onSelectPreset(presetId);
    },
    [onSelectPreset],
  );

  const handleManage = useCallback(() => {
    setOpen(false);
    onManagePresets?.();
  }, [onManagePresets]);

  const triggerStyle = useCallback(
    ({
      pressed,
      hovered = false,
      open: triggerOpen,
    }: PressableStateCallbackType & { open: boolean }) => [
      isSheet ? styles.sheetRow : styles.menuTrigger,
      resolveTriggerInteractiveStyle(hovered || pressed || triggerOpen, isSheet),
      effectiveDisabled ? styles.disabled : null,
    ],
    [effectiveDisabled, isSheet],
  );

  const noneIcon = useMemo(() => <ThemedMinus size={13} uniProps={mutedColorMapping} />, []);
  const manageIcon = useMemo(() => <ThemedSettings2 size={13} uniProps={mutedColorMapping} />, []);

  const triggerGlyph = isSwitching ? (
    <ThemedLoadingSpinner size="small" uniProps={mutedColorMapping} />
  ) : (
    <AgentControlIconGlyph
      icon={Layers}
      size={isSheet ? 16 : 13}
      tone={isActivePreset ? "foreground" : "muted"}
    />
  );

  return (
    <DropdownMenu compact open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger
        disabled={effectiveDisabled}
        style={triggerStyle}
        accessibilityLabel={`${label}: ${displayValue}`}
        testID="agent-orchestration-preset-selector"
      >
        <View style={isSheet ? styles.sheetGlyph : styles.menuGlyph}>{triggerGlyph}</View>
        <Text
          dataSet={isSheet ? undefined : COMPACT_LABEL_DATASET}
          style={isSheet ? styles.sheetLabel : styles.menuLabel}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Text
          dataSet={isSheet ? undefined : COMPACT_LABEL_DATASET}
          style={[
            isSheet ? styles.sheetValue : styles.menuValue,
            !isSheet && isActivePreset ? styles.menuValueActive : null,
          ]}
          numberOfLines={1}
        >
          {displayValue}
        </Text>
        {!isSheet ? <ThemedChevronRight size={13} uniProps={mutedColorMapping} /> : null}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        side={isSheet ? "top" : "right"}
        align={isSheet ? "start" : "end"}
        offset={6}
        width={256}
        maxHeight={340}
        scrollable
        style={styles.popoverSurface}
        testID="agent-orchestration-preset-menu"
      >
        <View dataSet={COMPACT_LABEL_DATASET} style={styles.popoverBody}>
          <PopoverOptionRow
            testID="orchestration-preset-option-none"
            leading={noneIcon}
            title={t("settings.orchestrationPresets.noneOption")}
            selected={selectedPresetId === null}
            onPress={handleSelectNone}
          />

          {matches.length > 0 ? <View style={styles.separator} /> : null}

          {matches.map(({ preset, compatible }) => {
            const primaryLabel =
              providerLabels?.get(preset.primary.provider) ?? preset.primary.provider;
            const subtitle = compatible
              ? formatCompactTopology(preset, providerLabels)
              : t("settings.orchestrationPresets.primaryMismatchHint", {
                  provider: primaryLabel,
                });

            return (
              <PresetOptionRow
                key={preset.id}
                preset={preset}
                selected={selectedPresetId === preset.id}
                compatible={compatible}
                subtitle={subtitle}
                onSelect={handleSelectPreset}
              />
            );
          })}

          {onManagePresets ? (
            <>
              <View style={styles.separator} />
              <PopoverOptionRow
                testID="orchestration-preset-manage"
                leading={manageIcon}
                title={t("settings.orchestrationPresets.managePresets")}
                muted
                onPress={handleManage}
              />
            </>
          ) : null}
        </View>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  menuTrigger: {
    flex: 1,
    minWidth: 0,
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  menuTriggerInteractive: {
    backgroundColor: theme.colors.surface3,
  },
  menuGlyph: {
    width: 14,
    height: 14,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  menuLabel: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
    lineHeight: 16,
  },
  menuValue: {
    flex: 1,
    minWidth: 0,
    textAlign: "right",
    color: theme.colors.foregroundMuted,
    fontSize: 12.5,
    lineHeight: 16,
  },
  menuValueActive: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  popoverSurface: {
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingVertical: 0,
  },
  popoverBody: {
    padding: 4,
    gap: 2,
  },
  separator: {
    height: 1,
    backgroundColor: theme.colors.border,
    marginVertical: 4,
    marginHorizontal: 4,
  },
  optionRow: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 5,
    borderRadius: theme.borderRadius.md,
  },
  optionRowSelected: {
    backgroundColor: theme.colors.surface3,
  },
  optionRowInteractive: {
    backgroundColor: theme.colors.surface3,
  },
  optionRowDisabled: {
    opacity: 0.45,
  },
  optionLeading: {
    width: 16,
    height: 16,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  optionTextBlock: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  optionTitle: {
    color: theme.colors.foreground,
    fontSize: 13,
    lineHeight: 17,
    fontWeight: theme.fontWeight.normal,
  },
  optionTitleMuted: {
    color: theme.colors.foregroundMuted,
  },
  optionSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: 11.5,
    lineHeight: 15,
  },
  optionTrailing: {
    width: 16,
    height: 16,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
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
