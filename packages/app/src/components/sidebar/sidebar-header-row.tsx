import { useCallback, useMemo, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { LucideIcon } from "lucide-react-native";
import { HEADER_INNER_HEIGHT, HEADER_INNER_HEIGHT_MOBILE } from "@/constants/layout";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { ICON_SIZE } from "@/styles/theme";
import type { Theme } from "@/styles/theme";
import { Shortcut } from "@/components/ui/shortcut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import type { ShortcutKey } from "@/utils/format-shortcut";

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function primaryButtonStyle({ hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.buttonPrimary, Boolean(hovered) && styles.buttonPrimaryHovered];
}

type SidebarHeaderRowVariant = "header" | "compact" | "primary";

interface SidebarHeaderRowProps {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  isActive?: boolean;
  testID?: string;
  nativeID?: string;
  accessibilityLabel?: string;
  /**
   * "header" (default): a sidebar-height row with its own bottom separator —
   * the lone header at the top of a sidebar (settings "Back to workspace").
   * "compact": a workspace-row-height row with no separator, for entries that
   * sit in a header group whose wrapper owns the single divider.
   * "primary": an elevated quiet primary action button at the top of the sidebar
   * (e.g. "New workspace"), anchoring the hierarchy without using accent fill.
   */
  variant?: SidebarHeaderRowVariant;
  shortcutKeys?: ShortcutKey[][] | null;
}

export function SidebarHeaderRow({
  icon: Icon,
  label,
  onPress,
  isActive = false,
  testID,
  nativeID,
  accessibilityLabel,
  variant = "header",
  shortcutKeys = null,
}: SidebarHeaderRowProps) {
  const ThemedIcon = useMemo(() => withUnistyles(Icon), [Icon]);
  const [fitsShortcut, setFitsShortcut] = useState(false);
  const handlePrimaryLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    setFitsShortcut(nativeEvent.layout.width >= 232);
  }, []);

  const containerStyle = useMemo(() => {
    if (variant === "primary") return styles.containerPrimary;
    if (variant === "compact") return styles.containerCompact;
    return styles.container;
  }, [variant]);

  const buttonStyle = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.button,
      variant === "compact" && styles.buttonCompact,
      (Boolean(hovered) || isActive) && styles.buttonHovered,
    ],
    [isActive, variant],
  );

  const renderChildren = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) => {
      const isHighlighted = Boolean(state.hovered) || isActive;
      const iconMapping = isHighlighted ? foregroundColorMapping : foregroundMutedColorMapping;
      return (
        <>
          <ThemedIcon size={ICON_SIZE.sm} strokeWidth={1.75} uniProps={iconMapping} />
          <Text numberOfLines={1} style={styles.label}>
            {label}
          </Text>
          {shortcutKeys && state.hovered ? (
            <View style={styles.shortcut} dataSet={COMPACT_LABEL_DATASET}>
              <Shortcut chord={shortcutKeys} textStyle={styles.shortcutText} />
            </View>
          ) : null}
        </>
      );
    },
    [ThemedIcon, isActive, label, shortcutKeys],
  );

  const primaryIcon = useMemo(
    () => (
      <View style={styles.primaryIconWell} aria-hidden>
        <ThemedIcon size={ICON_SIZE.sm} strokeWidth={1.8} uniProps={foregroundColorMapping} />
      </View>
    ),
    [ThemedIcon],
  );
  const primaryShortcut = useMemo(() => {
    if (
      !isWeb ||
      !fitsShortcut ||
      !shortcutKeys ||
      shortcutKeys.length !== 1 ||
      shortcutKeys[0].length > 3
    ) {
      return null;
    }
    return (
      <View style={styles.primaryShortcut} aria-hidden>
        <Shortcut
          chord={shortcutKeys}
          style={styles.primaryKeycap}
          textStyle={styles.shortcutText}
        />
      </View>
    );
  }, [fitsShortcut, shortcutKeys]);

  if (variant === "primary") {
    const action = (
      <Button
        variant="secondary"
        size="sm"
        onPress={onPress}
        testID={testID}
        nativeID={nativeID}
        accessibilityLabel={accessibilityLabel ?? label}
        leftIcon={primaryIcon}
        trailing={primaryShortcut}
        style={primaryButtonStyle}
        textStyle={styles.labelPrimary}
        numberOfLines={1}
      >
        {label}
      </Button>
    );
    return (
      <View style={containerStyle} dataSet={COMPACT_LABEL_DATASET}>
        <Tooltip delayDuration={450}>
          <TooltipTrigger asChild>
            <View onLayout={handlePrimaryLayout}>{action}</View>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" offset={6}>
            <View style={styles.tooltipRow} dataSet={COMPACT_LABEL_DATASET}>
              <Text style={styles.tooltipText}>{label}</Text>
              {shortcutKeys ? (
                <Shortcut chord={shortcutKeys} textStyle={styles.shortcutText} />
              ) : null}
            </View>
          </TooltipContent>
        </Tooltip>
      </View>
    );
  }

  const button = (
    <Pressable
      onPress={onPress}
      testID={testID}
      nativeID={nativeID}
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={buttonStyle}
    >
      {renderChildren}
    </Pressable>
  );

  return <View style={containerStyle}>{button}</View>;
}

const styles = StyleSheet.create((theme) => ({
  container: {
    height: {
      xs: HEADER_INNER_HEIGHT_MOBILE,
      md: HEADER_INNER_HEIGHT,
    },
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    userSelect: "none",
  },
  containerCompact: {
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    userSelect: "none",
  },
  containerPrimary: {
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    userSelect: "none",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    // Match the sidebar workspace-row shape (height, padding, radius) so the
    // compact header entries sit tight against the workspace list below.
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
  },
  // Compact header entries (New workspace / History) sit tighter than the
  // workspace-row shape the base button mirrors.
  buttonCompact: {
    minHeight: 32,
    paddingVertical: theme.spacing[1.5],
    // Match the project rows' inner padding so the icons align on one vertical
    // edge with the workspace list below (base button uses a wider spacing[3]).
    paddingHorizontal: theme.spacing[2],
  },
  buttonPrimary: {
    justifyContent: "flex-start",
    minHeight: { xs: 44, md: 38 },
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    backgroundColor: theme.colors.surfaceSidebarSelected,
    borderColor: theme.colors.borderAccent,
  },
  buttonPrimaryHovered: {
    backgroundColor: theme.colors.surface3,
  },
  primaryIconWell: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
  },
  primaryShortcut: {
    display: { xs: "none", md: "flex" },
    marginLeft: "auto",
    flexShrink: 0,
  },
  primaryKeycap: {
    borderColor: theme.colors.borderAccent,
    borderWidth: theme.borderWidth[1],
    backgroundColor: theme.colors.surfaceSidebar,
  },
  buttonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  label: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundSidebar,
  },
  labelPrimary: {
    color: theme.colors.foregroundSidebar,
    flexShrink: 1,
    minWidth: 0,
    fontSize: Math.round(theme.fontSize.base * 0.9375),
    lineHeight: Math.ceil(theme.fontSize.base * 0.9375 * 1.35),
  },
  shortcut: {
    marginLeft: "auto",
    flexShrink: 0,
  },
  shortcutText: {
    fontSize: Math.round(theme.fontSize.base * 0.75),
    lineHeight: Math.ceil(theme.fontSize.base * 0.75 * 1.4),
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: Math.round(theme.fontSize.base * 0.8125),
    color: theme.colors.popoverForeground,
  },
}));
