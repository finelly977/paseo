import Svg, { Circle, Path, Rect } from "react-native-svg";

export interface ToolBrandIconProps {
  size?: number;
  color?: string;
}

export function GitLogoIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M21.007 10.978L13.022 2.993a1.47 1.47 0 00-2.08 0L9.286 4.65l2.102 2.102a1.747 1.747 0 012.212 2.226l2.026 2.026a1.748 1.748 0 11-1.05 1.004l-1.89-1.89v4.97a1.75 1.75 0 11-1.44-.052v-5.016a1.75 1.75 0 01-.95-2.297L8.223 5.65 2.993 10.88a1.47 1.47 0 000 2.08l7.985 7.985a1.47 1.47 0 002.08 0l7.949-7.887a1.47 1.47 0 000-2.08z"
        fill={color}
      />
    </Svg>
  );
}

export function NodeJsIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 2L3.5 6.9v9.8L12 21.6l8.5-4.9V6.9L12 2zm0 2.3l6.5 3.75v7.5L12 19.3l-6.5-3.75v-7.5L12 4.3z"
        fill={color}
      />
      <Path d="M10 9v6l4-3-4-3z" fill={color} />
    </Svg>
  );
}

export function NpmIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M2 7v10h6v-7h3v7h3V7H2zm14 0v10h3v-7h1.5v7H22V7h-6z" fill={color} />
    </Svg>
  );
}

export function PnpmIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="3" y="3" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="9.4" y="3" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="15.8" y="3" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="9.4" y="9.4" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="15.8" y="9.4" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="3" y="15.8" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="9.4" y="15.8" width="5.2" height="5.2" rx="0.8" fill={color} />
      <Rect x="15.8" y="15.8" width="5.2" height="5.2" rx="0.8" fill={color} />
    </Svg>
  );
}

export function YarnIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth="2" />
      <Path
        d="M6.5 8.5c3.2 1.2 6.8 3.6 9.5 8"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <Path
        d="M16.8 6.8c-2.6 2.8-5.4 6.2-8.8 9.2"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function BunIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 4C6.8 4 3 7.6 3 12.2c0 4.2 3.8 7.3 9 7.3s9-3.1 9-7.3C21 7.6 17.2 4 12 4zm-3.2 8.8a1.2 1.2 0 110-2.4 1.2 1.2 0 010 2.4zm6.4 0a1.2 1.2 0 110-2.4 1.2 1.2 0 010 2.4zm-3.2 2.4c-1.1 0-1.9-.5-2.2-1.2h4.4c-.3.7-1.1 1.2-2.2 1.2z"
        fill={color}
      />
    </Svg>
  );
}

export function DenoIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="9" stroke={color} strokeWidth="1.8" />
      <Path
        d="M8.5 16.5c.4-3.8 2.4-6.8 5.2-7.5 1.8-.4 3.3.3 3.8 1.5.5 1.2-.2 2.5-1.6 2.8l-2 .4.5 3.3"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="14.5" cy="10.8" r="0.9" fill={color} />
    </Svg>
  );
}

export function PythonIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M11.9 2.5c-4.4 0-4.1 1.9-4.1 1.9v2h4.2v.6H6.1S3 6.7 3 11.2s2.7 4.4 2.7 4.4h1.6v-2.1s-.1-2.7 2.7-2.7h4.6s2.6 0 2.6-2.5V5c0-2.5-2.2-2.5-5.3-2.5zM9.6 4.1a.9.9 0 110 1.8.9.9 0 010-1.8z"
        fill={color}
      />
      <Path
        d="M12.1 21.5c4.4 0 4.1-1.9 4.1-1.9v-2H12v-.6h5.9s3.1.3 3.1-4.2-2.7-4.4-2.7-4.4h-1.6v2.1s.1 2.7-2.7 2.7H9.4s-2.6 0-2.6 2.5V19c0 2.5 2.2 2.5 5.3 2.5zm2.3-1.6a.9.9 0 110-1.8.9.9 0 010 1.8z"
        fill={color}
      />
    </Svg>
  );
}

export function RustIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="7.5" stroke={color} strokeWidth="2" strokeDasharray="3 2" />
      <Path
        d="M9.5 15.5V8.5h3.2a2.2 2.2 0 010 4.4H9.5m3 0l2.3 2.6"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function GoIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M2.5 9.5h3.5M1.8 12h3.2M3 14.5h3"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <Path
        d="M13 8.2a3.8 3.8 0 100 7.6c1.9 0 3.3-1.2 3.5-3.2h-3.1"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="19.5" cy="12" r="2.7" stroke={color} strokeWidth="2" />
    </Svg>
  );
}

export function DockerIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="6" y="7" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="9.6" y="7" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="13.2" y="7" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="9.6" y="3.8" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="2.5" y="10.2" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="6" y="10.2" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="9.6" y="10.2" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Rect x="13.2" y="10.2" width="2.8" height="2.6" rx="0.4" fill={color} />
      <Path
        d="M2 13.8h15.8c1.5 0 2.5-.5 3.2-1.4.4.8.4 2-.3 2.9-.7.9-1.7 1.3-2.6 1.4-1.3 2.4-4 3.5-7.4 3.5-4.7 0-8.1-2.2-8.7-6.4z"
        fill={color}
      />
    </Svg>
  );
}

export function KubernetesIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 2.5l7.5 4.3v10.4L12 21.5l-7.5-4.3V6.8L12 2.5z"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <Circle cx="12" cy="12" r="2.6" stroke={color} strokeWidth="1.8" />
      <Path
        d="M12 5.2v4.2M12 14.6v4.2M6.2 8.7l3.6 2M14.2 13.3l3.6 2M17.8 8.7l-3.6 2M9.8 13.3l-3.6 2"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function TypeScriptIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="3" y="3" width="18" height="18" rx="3" stroke={color} strokeWidth="1.8" />
      <Path d="M6.5 10.5h5M9 10.5v6.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      <Path
        d="M17.2 11.4c-.5-.6-1.2-.9-2-.9-1.1 0-1.9.6-1.9 1.5 0 2.1 4.1 1.3 4.1 3.5 0 1-.9 1.7-2.2 1.7-1 0-1.8-.3-2.3-1"
        stroke={color}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function PowerShellIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5.2 4.5h15.3c1.1 0 1.8.9 1.5 2l-2.8 11.5c-.2.9-1 1.5-2 1.5H3.5c-1.1 0-1.8-.9-1.5-2L4.8 6c.2-.9 1-1.5 2-1.5z"
        stroke={color}
        strokeWidth="1.8"
      />
      <Path
        d="M7.8 9l3.6 3-4.2 3M12.5 15h4"
        stroke={color}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function FeishuIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M4 5.5l14.5 5.2-6.3 2.5L4 5.5z" fill={color} />
      <Path d="M4 5.5l4.2 13 4-5.3L4 5.5z" fill={color} fillOpacity={0.72} />
      <Path d="M12.2 13.2l7.8-2.5-6.8 8.3-1-5.8z" fill={color} fillOpacity={0.86} />
    </Svg>
  );
}

export function LinearIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="9" stroke={color} strokeWidth="1.8" />
      <Path
        d="M4.8 14.5l4.7 4.7M3.8 10.6l9.6 9.6M6.2 6.8l11 11"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function NotionIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="3.5" y="3.5" width="17" height="17" rx="2.5" stroke={color} strokeWidth="1.8" />
      <Path
        d="M8.5 16.5v-9l7 9v-9"
        stroke={color}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function SlackIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M9 4.5v15M15 4.5v15M4.5 9h15M4.5 15h15"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function FigmaIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M9.5 3h5a2.5 2.5 0 010 5h-5a2.5 2.5 0 010-5zm0 5h2.5v5H9.5a2.5 2.5 0 010-5zm0 5h2.5v2.5a2.5 2.5 0 11-2.5-2.5z"
        stroke={color}
        strokeWidth="1.8"
      />
      <Circle cx="14.5" cy="10.5" r="2.5" stroke={color} strokeWidth="1.8" />
    </Svg>
  );
}

export function VercelIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M12 4L21.5 20H2.5L12 4z" fill={color} />
    </Svg>
  );
}

export function SupabaseIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M13.5 2.5L4.5 13.8h7l-1 7.7 9-11.3h-7l1-7.7z" fill={color} />
    </Svg>
  );
}

export function CloudflareIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6.5 17.5h11.8a3.2 3.2 0 00.5-6.4 5 5 0 00-9.6-1.1 3.8 3.8 0 00-2.7 7.5z"
        stroke={color}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function AndroidIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 15.5a7 7 0 0114 0v1.5H5v-1.5z"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <Path
        d="M8.5 9.2L6.8 6.5M15.5 9.2l1.7-2.7"
        stroke={color}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <Circle cx="9.5" cy="13.5" r="0.9" fill={color} />
      <Circle cx="14.5" cy="13.5" r="0.9" fill={color} />
    </Svg>
  );
}

export function AppleIcon({ size = 14, color = "currentColor" }: ToolBrandIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M16.2 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.1.8s-1.6-.7-2.7-.7c-1.4 0-2.7.8-3.4 2-1.4 2.5-.4 6.2 1 8.2.7 1 1.5 2.1 2.6 2 1 0 1.4-.7 2.7-.7 1.2 0 1.6.7 2.7.7 1.1 0 1.8-1 2.5-2 .8-1.1 1.1-2.2 1.1-2.3 0 0-2.2-.8-2.2-3.1zM14.1 6.3c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6 1 .1 2-.5 2.5-1.2z"
        fill={color}
      />
    </Svg>
  );
}
