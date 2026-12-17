import { ModelLibraryList } from "@/model-library/model-list";
import { ModelSupplierFilter } from "@/model-library/supplier-filter";
import { useModelLibrary, type ModelLibrary } from "@/model-library/use-model-library";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
} from "react-native";
import { Check, RefreshCw, Search, Settings2, Star } from "lucide-react-native";
import { FastModeToggle } from "./fast-mode-indicator";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ModelProviderGlyph } from "@/components/model-browser";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  collectUpstreamProviders,
  filterAndRankModelRows,
  getAllProviderModelRows,
  getProviderModelRows,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { AgentControlIconGlyph } from "./control";
import type { DesktopAgentControlsContentProps } from "./index";
import { resolveDesktopModelMenuHeight } from "./layout";
import { ThinkingSlider } from "./thinking-slider";
import { isMaxEffort } from "./max-effort";

type Controls = DesktopAgentControlsContentProps;
const NO_THINKING_OPTIONS: NonNullable<Controls["thinkingOptions"]> = [];
const MutedLoadingSpinner = withUnistyles(LoadingSpinner, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
interface ChoiceProps {
  id: string;
  label: string;
  tooltip?: string;
  provider?: string;
  selected?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
  onSelect: (id: string) => void;
  testID?: string;
  icon?: typeof Settings2;
}

function MenuChoice({
  id,
  label,
  tooltip = label,
  provider,
  selected = false,
  disabled = false,
  iconOnly = false,
  onSelect,
  testID,
  icon,
}: ChoiceProps) {
  const select = useCallback(() => onSelect(id), [id, onSelect]);
  const state = useMemo(() => ({ selected }), [selected]);
  const style = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType) => [
      iconOnly && styles.railButton,
      !iconOnly && styles.row,
      (hovered || pressed || (iconOnly && selected)) && styles.active,
      disabled && styles.disabled,
    ],
    [disabled, iconOnly, selected],
  );
  const glyphSize = 16;
  return (
    <Tooltip delayDuration={400} enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={state}
          disabled={disabled}
          onPress={select}
          style={style}
          testID={testID}
        >
          {provider ? (
            <ModelProviderGlyph provider={provider} size={iconOnly ? 18 : glyphSize} />
          ) : null}
          {icon ? <AgentControlIconGlyph icon={icon} size={glyphSize} /> : null}
          {!iconOnly ? (
            <Text numberOfLines={1} style={styles.label}>
              {label}
            </Text>
          ) : null}
          {!iconOnly && selected ? <AgentControlIconGlyph icon={Check} size={14} /> : null}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" maxWidth={420}>
        <Text style={styles.tooltip}>{tooltip}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function ModelChoices({
  active,
  providers,
  query,
  favoritesOnly,
  selectedSupplier,
  controls,
  library,
}: {
  active: ProviderSelectorProvider | undefined;
  providers: ProviderSelectorProvider[];
  query: string;
  favoritesOnly: boolean;
  selectedSupplier: string | null;
  controls: Controls;
  library: ModelLibrary;
}) {
  const { onRetryModelProvider } = controls;
  const catalogRows = useMemo(() => getAllProviderModelRows(providers), [providers]);
  const rows = useMemo(() => {
    let entries = providers;
    if (!favoritesOnly) entries = active ? [active] : [];
    const scopedRows = getAllProviderModelRows(entries).filter(
      (row) => favoritesOnly || !selectedSupplier || row.upstreamProvider === selectedSupplier,
    );
    return filterAndRankModelRows(scopedRows, query.trim().toLowerCase());
  }, [active, favoritesOnly, providers, query, selectedSupplier]);
  const retry = useCallback(() => {
    if (active) onRetryModelProvider?.(active.id);
  }, [active, onRetryModelProvider]);
  if (!favoritesOnly && !active) return <Text style={styles.empty}>当前主机没有可选模型</Text>;
  if (!favoritesOnly && active?.modelSelection.kind === "loading")
    return (
      <View style={styles.state}>
        <MutedLoadingSpinner size={14} />
        <Text style={styles.muted}>正在读取模型…</Text>
      </View>
    );
  if (!favoritesOnly && active?.modelSelection.kind === "error")
    return (
      <View style={styles.state}>
        <Text style={styles.muted}>{active.modelSelection.message}</Text>
        {onRetryModelProvider ? (
          <MenuChoice
            id="retry"
            label={controls.isRetryingModelProvider ? "重试中…" : "重新加载"}
            onSelect={retry}
            disabled={controls.isRetryingModelProvider}
          />
        ) : null}
      </View>
    );
  return (
    <ModelLibraryList
      rows={rows}
      catalogRows={catalogRows}
      library={library}
      favoritesOnly={favoritesOnly}
      hideUpstreamSupplier={!favoritesOnly && Boolean(selectedSupplier)}
      selectedProvider={controls.provider}
      selectedModel={controls.selectedModelId ?? ""}
      onSelect={controls.handleDesktopModelSelect}
      disabled={controls.modelDisabled}
    />
  );
}

export function DesktopThinkingMenuContent({ controls }: { controls: Controls }) {
  const options = controls.thinkingOptions ?? NO_THINKING_OPTIONS;
  const { handleThinkingSelect } = controls;
  const selectedIndex = options.findIndex(
    (option) => option.id === controls.selectedThinkingOptionId,
  );
  const select = useCallback(
    (index: number) => handleThinkingSelect(options[index].id),
    [handleThinkingSelect, options],
  );
  return (
    <View dataSet={COMPACT_LABEL_DATASET} style={styles.thinking} testID="agent-thinking-menu">
      <View style={styles.thinkingHeader}>
        <Text style={styles.muted}>思考强度</Text>
        <Text style={styles.label}>{controls.displayThinking}</Text>
        <FastModeToggle
          features={controls.features}
          disabled={controls.disabled}
          onSetFeature={controls.onSetFeature}
        />
      </View>
      <View style={styles.thinkingEnds}>
        <Text style={styles.muted}>更快</Text>
        <Text style={styles.muted}>更深入</Text>
      </View>
      <ThinkingSlider
        options={options}
        selectedIndex={selectedIndex}
        disabled={controls.disabled}
        maxed={isMaxEffort(options, controls.selectedThinkingOptionId)}
        onSelect={select}
      />
    </View>
  );
}

function MenuFooter({
  orchestration,
  advanced,
}: {
  orchestration?: ReactNode;
  advanced: ReactNode;
}) {
  if (!orchestration && !advanced) return null;
  return (
    <View style={styles.footer}>
      {orchestration ? <View style={styles.footerPrimary}>{orchestration}</View> : null}
      {advanced ? (
        <DropdownMenu compact selectionCloseScope="current">
          <DropdownMenuTrigger accessibilityLabel="更多模型选项" style={styles.more}>
            <AgentControlIconGlyph icon={Settings2} size={14} />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" width={250} maxHeight={300} scrollable>
            {advanced}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </View>
  );
}

/** 当前会话只展示模型；新会话同时保留智能体切换与收藏。 */
export function DesktopModelMenuContent({
  controls,
  orchestration,
  advanced,
}: {
  controls: Controls;
  orchestration?: ReactNode;
  advanced: ReactNode;
}) {
  const { height } = useWindowDimensions();
  const [providerId, setProviderId] = useState(controls.provider);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedSupplier, setSelectedSupplier] = useState<string | null>(null);
  const library = useModelLibrary(controls.modelSelectorServerId);
  const providers = useMemo(
    () =>
      controls.providerLocked
        ? controls.modelSelectorProviders.filter((entry) => entry.id === controls.provider)
        : controls.modelSelectorProviders,
    [controls.modelSelectorProviders, controls.provider, controls.providerLocked],
  );
  const active = providers.find((entry) => entry.id === providerId) ?? providers[0];
  const activeSuppliers = useMemo(
    () => (favoritesOnly || !active ? [] : collectUpstreamProviders(getProviderModelRows(active))),
    [active, favoritesOnly],
  );
  const effectiveSupplier =
    selectedSupplier && activeSuppliers.includes(selectedSupplier) ? selectedSupplier : null;
  const selectProvider = useCallback((id: string) => {
    setProviderId(id);
    setFavoritesOnly(false);
    setSelectedSupplier(null);
    setQuery("");
  }, []);
  const showFavorites = useCallback(() => {
    setFavoritesOnly(true);
    setSelectedSupplier(null);
    setQuery("");
  }, []);
  const { onRetryModelProvider } = controls;
  const retryActive = useCallback(() => {
    if (active) onRetryModelProvider?.(active.id);
  }, [active, onRetryModelProvider]);
  const modelCount = favoritesOnly
    ? getAllProviderModelRows(providers).filter((row) =>
        library.preferences.favorites.includes(row.favoriteKey),
      ).length
    : getMenuModelCount(active);
  const showSupplierFilter = activeSuppliers.length >= 2;
  const showSearch =
    !controls.providerLocked ||
    favoritesOnly ||
    showSupplierFilter ||
    modelCount === null ||
    modelCount > 7;
  const reservedHeight =
    (controls.canSelectThinking ? 120 : 0) + (orchestration || advanced ? 38 : 0);
  const menuHeight = resolveDesktopModelMenuHeight(height, modelCount, showSearch, reservedHeight);
  return (
    <View style={styles.menu} testID="desktop-model-picker-content">
      <View style={styles.columns(menuHeight)}>
        {!controls.providerLocked ? (
          <ScrollView
            style={styles.rail}
            contentContainerStyle={styles.railContent}
            testID="agent-model-provider-rail"
          >
            <MenuChoice
              id="favorites"
              label="收藏模型"
              icon={Star}
              iconOnly
              selected={favoritesOnly}
              onSelect={showFavorites}
            />
            {providers.map((entry) => (
              <MenuChoice
                key={entry.id}
                id={entry.id}
                label={entry.label}
                provider={entry.id}
                iconOnly
                selected={!favoritesOnly && entry.id === active?.id}
                disabled={controls.disabled}
                onSelect={selectProvider}
              />
            ))}
          </ScrollView>
        ) : null}
        <View style={styles.models}>
          {showSearch ? (
            <View style={styles.search}>
              <AgentControlIconGlyph icon={Search} size={14} />
              <TextInput
                autoFocus
                value={query}
                onChangeText={setQuery}
                placeholder={favoritesOnly ? "搜索收藏模型…" : "搜索模型…"}
                accessibilityLabel="搜索模型"
                testID="agent-model-search"
                style={styles.input}
              />
              <ModelSupplierFilter
                suppliers={activeSuppliers}
                selectedSupplier={effectiveSupplier}
                onSelectSupplier={setSelectedSupplier}
              />
              {!favoritesOnly && onRetryModelProvider ? (
                <MenuChoice
                  id="refresh"
                  label="刷新模型目录"
                  icon={RefreshCw}
                  iconOnly
                  onSelect={retryActive}
                  disabled={controls.isRetryingModelProvider || !active}
                />
              ) : null}
            </View>
          ) : null}
          <ModelChoices
            active={active}
            providers={providers}
            controls={controls}
            library={library}
            query={query}
            favoritesOnly={favoritesOnly}
            selectedSupplier={effectiveSupplier}
          />
        </View>
      </View>
      {controls.canSelectThinking ? (
        <View style={styles.thinkingSection}>
          <DesktopThinkingMenuContent controls={controls} />
        </View>
      ) : null}
      <MenuFooter orchestration={orchestration} advanced={advanced} />
    </View>
  );
}

function getMenuModelCount(active: ProviderSelectorProvider | undefined): number | null {
  if (!active || active.modelSelection.kind !== "models") return null;
  return active.modelSelection.rows.length;
}

const styles = StyleSheet.create((theme) => ({
  menu: { minHeight: 0 },
  columns: (height: number) => ({ flexDirection: "row", height }),
  rail: {
    width: 38,
    flexGrow: 0,
    flexShrink: 0,
  },
  railContent: { padding: 4, gap: 4 },
  railButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
  },
  models: { flex: 1, minWidth: 0 },
  search: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginHorizontal: 8,
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: 30,
    padding: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    outlineWidth: 0,
  },
  row: {
    minHeight: 28,
    paddingVertical: 3,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: theme.borderRadius.md,
  },
  label: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: Math.ceil(theme.fontSize.base * 1.45),
  },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base * 0.75 },
  disabled: { opacity: 0.5 },
  active: { backgroundColor: theme.colors.surface3 },
  thinkingSection: { borderTopWidth: 1, borderTopColor: theme.colors.border },
  thinking: { padding: theme.spacing[2], gap: theme.spacing[2] },
  thinkingHeader: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  thinkingEnds: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: theme.spacing[1],
  },
  empty: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base * 0.875, padding: 8 },
  state: { padding: 8, gap: 6, alignItems: "flex-start" },
  footer: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 4,
    flexDirection: "row",
    alignItems: "center",
  },
  footerPrimary: {
    flex: 1,
    minWidth: 0,
  },
  more: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
  },
  tooltip: { maxWidth: 420, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
