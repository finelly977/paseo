import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Alert, Text, View, type AccessibilityActionEvent } from "react-native";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  Copy,
  GitBranch,
  GripVertical,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import { useCodexProviderInjections } from "@/codex-provider-injections/use-codex-provider-injections";
import { DraggableList, type DraggableRenderItemInfo } from "@/components/draggable-list";
import { getProviderIcon } from "@/components/provider-icons";
import { Button } from "@/components/ui/button";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import {
  OrchestrationPresetEditModal,
  type OrchestrationPresetEditTarget,
} from "./orchestration-preset-editor-modal";
import { createDuplicatePreset } from "./orchestration-preset-form";
import { useOrchestrationPresets } from "./use-orchestration-presets";

const ThemedPlus = withUnistyles(Plus);
const ThemedGrip = withUnistyles(GripVertical);
const ThemedCopy = withUnistyles(Copy);
const ThemedPencil = withUnistyles(Pencil);
const ThemedTrash = withUnistyles(Trash2);
const ThemedArrowRight = withUnistyles(ArrowRight);
const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedSparkles = withUnistyles(Sparkles);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const accentColorMapping = (theme: Theme) => ({ color: theme.colors.accent });

const addIcon = <ThemedPlus size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const dragIcon = <ThemedGrip size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const copyIcon = <ThemedCopy size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const editIcon = <ThemedPencil size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const removeIcon = <ThemedTrash size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const arrowIcon = <ThemedArrowRight size={12} uniProps={mutedColorMapping} />;
const worktreeIcon = <ThemedGitBranch size={11} uniProps={accentColorMapping} />;
const sparklesIcon = <ThemedSparkles size={13} uniProps={accentColorMapping} />;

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

function ProviderChipIcon({ provider }: { provider: string }): ReactElement {
  return (
    <ThemedDynamicProviderIcon provider={provider} size={13} uniProps={foregroundColorMapping} />
  );
}

function sameOrder(a: readonly OrchestrationPreset[], b: readonly OrchestrationPreset[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.id === b[index]?.id);
}

function presetKey(entry: OrchestrationPreset): string {
  return entry.id;
}

export function OrchestrationPresetSettings({ serverId }: { serverId: string }): ReactElement {
  const { t, i18n } = useTranslation();
  const connected = useHostRuntimeIsConnected(serverId);
  const { presets, isSupported, savePresets } = useOrchestrationPresets(serverId);
  const { entries: providerEntries } = useProvidersSnapshot(serverId, { enabled: connected });
  const { injections: codexInjections } = useCodexProviderInjections(serverId);
  const [ordered, setOrdered] = useState<OrchestrationPreset[]>(presets ?? []);
  const [editTarget, setEditTarget] = useState<OrchestrationPresetEditTarget | null>(null);
  const [reordering, setReordering] = useState(false);

  useEffect(() => {
    setOrdered(presets ?? []);
  }, [presets]);

  const providerLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of providerEntries ?? []) {
      map.set(entry.provider, entry.label ?? entry.provider);
    }
    return map;
  }, [providerEntries]);

  const openCreate = useCallback(() => setEditTarget({ mode: "create" }), []);
  const openCreateAgyCodex = useCallback(
    () => setEditTarget({ mode: "create", template: "agy-codex" }),
    [],
  );
  const openCreateClaudeCodex = useCallback(
    () => setEditTarget({ mode: "create", template: "claude-codex" }),
    [],
  );
  const closeEditor = useCallback(() => setEditTarget(null), []);
  const openEdit = useCallback(
    (preset: OrchestrationPreset) => setEditTarget({ mode: "edit", preset }),
    [],
  );

  const persistOrder = useCallback(
    async (next: OrchestrationPreset[]) => {
      if (reordering || sameOrder(ordered, next)) return;
      const previous = ordered;
      setOrdered(next);
      setReordering(true);
      try {
        await savePresets(next);
      } catch (error) {
        setOrdered(previous);
        Alert.alert(t("common.errors.unableToSave"), toErrorMessage(error));
      } finally {
        setReordering(false);
      }
    },
    [ordered, reordering, savePresets, t],
  );

  const move = useCallback(
    (id: string, offset: -1 | 1) => {
      const index = ordered.findIndex((entry) => entry.id === id);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= ordered.length) return;
      const next = [...ordered];
      const [entry] = next.splice(index, 1);
      if (!entry) return;
      next.splice(target, 0, entry);
      void persistOrder(next);
    },
    [ordered, persistOrder],
  );

  const duplicate = useCallback(
    async (preset: OrchestrationPreset) => {
      const suffix = i18n.language?.toLowerCase().startsWith("zh") ? "（副本）" : " (Copy)";
      const copy = createDuplicatePreset(preset, suffix);
      const index = ordered.findIndex((entry) => entry.id === preset.id);
      const next = [...ordered];
      next.splice(index >= 0 ? index + 1 : next.length, 0, copy);
      try {
        await savePresets(next);
        setOrdered(next);
      } catch (error) {
        Alert.alert(t("common.errors.unableToSave"), toErrorMessage(error));
      }
    },
    [i18n.language, ordered, savePresets, t],
  );

  const remove = useCallback(
    async (id: string) => {
      const entry = ordered.find((item) => item.id === id);
      if (!entry) return;
      if (
        !(await confirmDialog({
          title: t("settings.orchestrationPresets.removeConfirmTitle"),
          message: t("settings.orchestrationPresets.removeConfirmMessage", {
            name: entry.name,
          }),
          confirmLabel: t("common.actions.remove"),
          cancelLabel: t("common.actions.cancel"),
          destructive: true,
        }))
      ) {
        return;
      }
      try {
        const next = ordered.filter((item) => item.id !== id);
        await savePresets(next);
        setOrdered(next);
      } catch (error) {
        Alert.alert(t("common.errors.unableToSave"), toErrorMessage(error));
      }
    },
    [ordered, savePresets, t],
  );

  const save = useCallback(
    async (preset: OrchestrationPreset) => {
      const exists = ordered.some((entry) => entry.id === preset.id);
      const next = exists
        ? ordered.map((entry) => (entry.id === preset.id ? preset : entry))
        : [...ordered, preset];
      await savePresets(next);
      setOrdered(next);
    },
    [ordered, savePresets],
  );

  const handleDragEnd = useCallback(
    (next: OrchestrationPreset[]) => void persistOrder(next),
    [persistOrder],
  );

  const requestDuplicate = useCallback(
    (preset: OrchestrationPreset) => void duplicate(preset),
    [duplicate],
  );
  const requestRemove = useCallback((id: string) => void remove(id), [remove]);

  const renderItem = useCallback(
    (info: DraggableRenderItemInfo<OrchestrationPreset>) => (
      <OrchestrationPresetRow
        {...info}
        first={info.index === 0}
        last={info.index === ordered.length - 1}
        disabled={reordering}
        providerLabels={providerLabels}
        onEdit={openEdit}
        onDuplicate={requestDuplicate}
        onRemove={requestRemove}
        onMove={move}
      />
    ),
    [move, openEdit, ordered.length, providerLabels, reordering, requestDuplicate, requestRemove],
  );

  const trailing = useMemo(
    () => (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={addIcon}
        onPress={openCreate}
        disabled={!presets || reordering}
        accessibilityLabel={t("settings.orchestrationPresets.add")}
        testID="orchestration-presets-add-button"
      >
        {t("settings.orchestrationPresets.add")}
      </Button>
    ),
    [openCreate, presets, reordering, t],
  );

  if (!connected || !isSupported) {
    return (
      <View>
        <Text style={styles.pageDescription}>{t("settings.orchestrationPresets.description")}</Text>
        <SettingsSection title={t("settings.orchestrationPresets.configuredTitle")}>
          <View style={settingsStyles.card}>
            <View style={styles.empty}>
              <Text style={styles.muted}>
                {connected
                  ? t("settings.orchestrationPresets.unsupported")
                  : t("settings.orchestrationPresets.unavailable")}
              </Text>
            </View>
          </View>
        </SettingsSection>
      </View>
    );
  }

  return (
    <>
      <Text style={styles.pageDescription}>{t("settings.orchestrationPresets.description")}</Text>
      <SettingsSection
        title={t("settings.orchestrationPresets.configuredTitle")}
        trailing={trailing}
      >
        <View style={settingsStyles.card}>
          {ordered.length > 0 ? (
            <DraggableList
              data={ordered}
              keyExtractor={presetKey}
              renderItem={renderItem}
              onDragEnd={handleDragEnd}
              scrollEnabled={false}
              useDragHandle
              extraData={reordering}
            />
          ) : (
            <View style={styles.empty}>
              <Text style={styles.muted}>{t("settings.orchestrationPresets.empty")}</Text>
              <View style={styles.emptyActions}>
                <Button
                  size="sm"
                  leftIcon={addIcon}
                  onPress={openCreate}
                  testID="orchestration-presets-empty-add"
                >
                  {t("settings.orchestrationPresets.add")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={sparklesIcon}
                  onPress={openCreateAgyCodex}
                >
                  {t("settings.orchestrationPresets.templateAgyCodex")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={sparklesIcon}
                  onPress={openCreateClaudeCodex}
                >
                  {t("settings.orchestrationPresets.templateClaudeCodex")}
                </Button>
              </View>
            </View>
          )}
        </View>
      </SettingsSection>

      {editTarget ? (
        <OrchestrationPresetEditModal
          key={
            editTarget.mode === "edit"
              ? `edit:${editTarget.preset.id}`
              : `create:${editTarget.template ?? "blank"}`
          }
          target={editTarget}
          entries={providerEntries}
          codexInjections={codexInjections ?? []}
          onClose={closeEditor}
          onSave={save}
        />
      ) : null}
    </>
  );
}

function OrchestrationPresetRow({
  item,
  drag,
  isActive,
  dragHandleProps,
  first,
  last,
  disabled,
  providerLabels,
  onEdit,
  onDuplicate,
  onRemove,
  onMove,
}: DraggableRenderItemInfo<OrchestrationPreset> & {
  first: boolean;
  last: boolean;
  disabled: boolean;
  providerLabels: ReadonlyMap<string, string>;
  onEdit: (preset: OrchestrationPreset) => void;
  onDuplicate: (preset: OrchestrationPreset) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, offset: -1 | 1) => void;
}): ReactElement {
  const { t } = useTranslation();
  const primaryProviderLabel = providerLabels.get(item.primary.provider) ?? item.primary.provider;

  const actions = useMemo(
    () => [
      ...(!first
        ? [{ name: "decrement" as const, label: t("settings.host.agentProfiles.moveUp") }]
        : []),
      ...(!last
        ? [{ name: "increment" as const, label: t("settings.host.agentProfiles.moveDown") }]
        : []),
    ],
    [first, last, t],
  );
  const accessibilityMove = useCallback(
    (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === "decrement" && !first) onMove(item.id, -1);
      if (event.nativeEvent.actionName === "increment" && !last) onMove(item.id, 1);
    },
    [first, item.id, last, onMove],
  );
  const handleDrag = useCallback(() => {
    if (!disabled) drag();
  }, [disabled, drag]);
  const handleEdit = useCallback(() => onEdit(item), [item, onEdit]);
  const handleDuplicate = useCallback(() => onDuplicate(item), [item, onDuplicate]);
  const handleRemove = useCallback(() => onRemove(item.id), [item.id, onRemove]);

  return (
    <View
      style={[
        settingsStyles.row,
        first ? null : settingsStyles.rowBorder,
        styles.row,
        isActive ? styles.dragging : null,
      ]}
      testID={`orchestration-preset-row-${item.id}`}
    >
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {item.name}
        </Text>
        {item.description ? (
          <Text style={settingsStyles.rowHint} numberOfLines={2}>
            {item.description}
          </Text>
        ) : null}

        <View style={styles.topologyRow} dataSet={COMPACT_LABEL_DATASET}>
          <View style={styles.primaryPill}>
            <ProviderChipIcon provider={item.primary.provider} />
            <Text style={styles.primaryPillText} numberOfLines={1}>
              {t("settings.orchestrationPresets.summaryPrimary", {
                provider: primaryProviderLabel,
              })}
              {item.primary.model ? ` · ${item.primary.model}` : ""}
            </Text>
          </View>

          {arrowIcon}

          <View style={styles.workerPillsWrap}>
            {item.workers.map((worker) => {
              const workerProviderLabel = providerLabels.get(worker.provider) ?? worker.provider;
              return (
                <View key={worker.id} style={styles.workerPill}>
                  <ProviderChipIcon provider={worker.provider} />
                  <Text style={styles.workerPillText} numberOfLines={1}>
                    {worker.name} ({workerProviderLabel})
                  </Text>
                  {worker.workspaceStrategy === "worktree" ? (
                    <View style={styles.worktreeTag}>
                      {worktreeIcon}
                      <Text style={styles.worktreeTagText}>Worktree</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      </View>

      <View style={styles.actions}>
        <Button
          {...(disabled ? {} : (dragHandleProps?.attributes as object | undefined))}
          {...(disabled ? {} : (dragHandleProps?.listeners as object | undefined))}
          variant="ghost"
          size="sm"
          leftIcon={dragIcon}
          onLongPress={handleDrag}
          disabled={disabled}
          accessibilityLabel={t("settings.orchestrationPresets.reorder")}
          accessibilityActions={actions}
          onAccessibilityAction={accessibilityMove}
        />
        <Button
          variant="ghost"
          size="sm"
          leftIcon={copyIcon}
          onPress={handleDuplicate}
          disabled={disabled}
          accessibilityLabel={t("settings.orchestrationPresets.duplicate")}
        />
        <Button
          variant="ghost"
          size="sm"
          leftIcon={editIcon}
          onPress={handleEdit}
          accessibilityLabel={t("common.actions.edit")}
        />
        <Button
          variant="ghost"
          size="sm"
          leftIcon={removeIcon}
          onPress={handleRemove}
          accessibilityLabel={t("common.actions.remove")}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  pageDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
    marginBottom: theme.spacing[6],
    maxWidth: 660,
  },
  empty: {
    padding: theme.spacing[6],
    alignItems: "center",
    gap: theme.spacing[4],
  },
  emptyActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: theme.spacing[2],
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
    maxWidth: 480,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
  },
  row: {
    minHeight: 82,
    paddingVertical: theme.spacing[3],
    alignItems: "flex-start",
  },
  dragging: {
    backgroundColor: theme.colors.surface2,
  },
  topologyRow: {
    marginTop: theme.spacing[2],
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  primaryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  primaryPillText: {
    color: theme.colors.foreground,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: theme.fontWeight.medium,
  },
  workerPillsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  workerPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  workerPillText: {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
    lineHeight: 16,
  },
  worktreeTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingLeft: theme.spacing[1],
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border,
  },
  worktreeTagText: {
    color: theme.colors.accent,
    fontSize: 10,
    fontWeight: theme.fontWeight.medium,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
  },
}));
