import { useCallback } from "react";
import { Text, type PressableStateCallbackType } from "react-native";
import { ChevronDown } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import type { Theme } from "@/styles/theme";

const ThemedChevronDown = withUnistyles(ChevronDown);
const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function SupplierMenuItem({
  supplier,
  selected,
  onSelect,
}: {
  supplier: string;
  selected: boolean;
  onSelect: (supplier: string | null) => void;
}) {
  const handleSelect = useCallback(() => onSelect(supplier), [onSelect, supplier]);
  return (
    <DropdownMenuItem
      selected={selected}
      onSelect={handleSelect}
      testID={`model-supplier-filter-${supplier}`}
    >
      {supplier}
    </DropdownMenuItem>
  );
}

/**
 * 多上游供应商智能体（如 Pi、OMP、OpenCode）的轻量供应商筛选下拉。
 * 单供应商或无上游区分的智能体不渲染。
 */
export function ModelSupplierFilter({
  suppliers,
  selectedSupplier,
  onSelectSupplier,
}: {
  suppliers: readonly string[];
  selectedSupplier: string | null;
  onSelectSupplier: (supplier: string | null) => void;
}) {
  const selectAll = useCallback(() => onSelectSupplier(null), [onSelectSupplier]);
  const isFiltered = selectedSupplier !== null;
  const triggerStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.trigger,
      isFiltered && styles.triggerActive,
      (Boolean(hovered) || pressed) && styles.triggerHovered,
    ],
    [isFiltered],
  );

  if (suppliers.length < 2) return null;

  return (
    <DropdownMenu compact selectionCloseScope="current">
      <DropdownMenuTrigger
        accessibilityLabel={selectedSupplier ? `供应商筛选：${selectedSupplier}` : "按供应商筛选"}
        style={triggerStyle}
        testID="model-supplier-filter-trigger"
      >
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.triggerText, isFiltered && styles.triggerTextActive]}
        >
          {selectedSupplier ?? "全部"}
        </Text>
        <ThemedChevronDown
          size={11}
          uniProps={isFiltered ? foregroundColorMapping : foregroundMutedColorMapping}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" width={180} maxHeight={260} scrollable>
        <DropdownMenuItem
          selected={selectedSupplier === null}
          onSelect={selectAll}
          testID="model-supplier-filter-all"
        >
          全部供应商
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {suppliers.map((supplier) => (
          <SupplierMenuItem
            key={supplier}
            supplier={supplier}
            selected={selectedSupplier === supplier}
            onSelect={onSelectSupplier}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => {
  const triggerFontSize = Math.max(11, Math.round(theme.fontSize.base * 0.75));
  return {
    trigger: {
      height: 24,
      maxWidth: 96,
      paddingHorizontal: 6,
      borderRadius: theme.borderRadius.md,
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      flexShrink: 0,
      userSelect: "none",
    },
    triggerActive: {
      backgroundColor: theme.colors.surface2,
    },
    triggerHovered: {
      backgroundColor: theme.colors.surface3,
    },
    triggerText: {
      fontSize: triggerFontSize,
      lineHeight: Math.ceil(triggerFontSize * 1.3),
      color: theme.colors.foregroundMuted,
      fontWeight: theme.fontWeight.normal,
      flexShrink: 1,
      minWidth: 0,
    },
    triggerTextActive: {
      color: theme.colors.foreground,
      fontWeight: theme.fontWeight.medium,
    },
  };
});
