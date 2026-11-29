import { StyleSheet } from "react-native-unistyles";
import { MOTION_PRESS_SCALE } from "@/styles/motion";

export function sidebarUtilityStyle({
  hovered = false,
  pressed,
  open = false,
}: {
  hovered?: boolean;
  pressed: boolean;
  open?: boolean;
}) {
  return [
    styles.control,
    hovered && styles.hovered,
    open && styles.open,
    pressed && styles.pressed,
  ];
}

const styles = StyleSheet.create((theme) => ({
  control: {
    width: { xs: 44, md: 28 },
    height: { xs: 44, md: 28 },
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  hovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  open: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
  },
  pressed: {
    transform: [{ scale: MOTION_PRESS_SCALE.iconButton }],
  },
}));
