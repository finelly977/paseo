const testTheme = {
  colorScheme: "light",
  colors: {
    foreground: "#111111",
    foregroundSidebar: "#222222",
    foregroundMuted: "#666666",
    foregroundExtraMuted: "#999999",
    statusSuccess: "#15803d",
    statusDanger: "#b91c1c",
    statusWarning: "#d97706",
    statusMerged: "#7c3aed",
    accent: "#2563eb",
    accentForeground: "#ffffff",
    destructive: "#dc2626",
    destructiveForeground: "#ffffff",
    surface0: "#ffffff",
    surface1: "#fafafa",
    surface2: "#f4f4f5",
    surface3: "#e4e4e7",
    surfaceSidebar: "#f6f7f9",
    surfaceSidebarHover: "#eef1f5",
    surfaceSidebarSelected: "#e3e8ef",
    border: "#e4e4e7",
    borderAccent: "#a1a1aa",
    palette: {
      amber: { 500: "#f59e0b" },
      blue: { 300: "#93c5fd" },
      green: { 800: "#166534", 900: "#14532d" },
      red: { 300: "#fca5a5", 800: "#991b1b", 900: "#7f1d1d" },
      white: "#ffffff",
    },
  },
  borderWidth: { 1: 1 },
  spacing: { 0: 0, 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 7: 28, 8: 32 },
  fontSize: {
    xs: 12,
    sidebar: 15,
    sm: 14,
    base: 16,
  },
  fontFamily: {
    ui: "sans-serif",
    mono: "monospace",
  },
  fontWeight: {
    normal: "400",
    medium: "500",
    semibold: "600",
  },
  borderRadius: {
    sm: 4,
    base: 4,
    md: 6,
    lg: 8,
    xl: 12,
    full: 9999,
  },
  shadow: {
    sm: {},
    md: {},
    lg: {},
  },
  iconSize: { sm: 16 },
  opacity: { 50: 0.5 },
};

type StyleFactory<T> = (theme: typeof testTheme) => T;

function isStyleFactory<T>(styles: T | StyleFactory<T>): styles is StyleFactory<T> {
  return typeof styles === "function";
}

export const StyleSheet = {
  create: <T>(styles: T | StyleFactory<T>): T =>
    isStyleFactory(styles) ? styles(testTheme) : styles,
};

export const withUnistyles = <T>(Component: T): T => Component;

export const useUnistyles = () => ({
  theme: testTheme,
  rt: {},
  breakpoint: undefined,
});

export const UnistylesRuntime = {
  setTheme: () => undefined,
  themeName: "light",
};
