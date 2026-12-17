import type { ComponentType } from "react";
import {
  Bot,
  Brain,
  Cpu,
  Database,
  Eye,
  FileSearch,
  FlaskConical,
  Globe,
  HardDrive,
  KeyRound,
  MicVocal,
  Network,
  Package,
  Pencil,
  Search,
  Sparkles,
  Wrench,
  Zap,
} from "lucide-react-native";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { AgyIcon } from "@/components/icons/agy-icon";
import { ClaudeIcon } from "@/components/icons/claude-icon";
import { CodebergIcon } from "@/components/icons/codeberg-icon";
import { CodexIcon } from "@/components/icons/codex-icon";
import { CommandIcon } from "@/components/icons/command-icon";
import { CopilotIcon } from "@/components/icons/copilot-icon";
import { DiscordIcon } from "@/components/icons/discord-icon";
import { ForgejoIcon } from "@/components/icons/forgejo-icon";
import { GiteaIcon } from "@/components/icons/gitea-icon";
import { GitHubIcon } from "@/components/icons/github-icon";
import { GitLabIcon } from "@/components/icons/gitlab-icon";
import { PaseoLogo } from "@/components/icons/paseo-logo";
import { PiIcon } from "@/components/icons/pi-icon";
import {
  AndroidIcon,
  AppleIcon,
  BunIcon,
  CloudflareIcon,
  DenoIcon,
  DockerIcon,
  FeishuIcon,
  FigmaIcon,
  GitLogoIcon,
  GoIcon,
  KubernetesIcon,
  LinearIcon,
  NodeJsIcon,
  NotionIcon,
  NpmIcon,
  PnpmIcon,
  PowerShellIcon,
  PythonIcon,
  RustIcon,
  SlackIcon,
  SupabaseIcon,
  TypeScriptIcon,
  VercelIcon,
  YarnIcon,
} from "@/components/icons/tool-brand-icons";
import { resolveToolCallIconName, type ToolCallIcon } from "./tool-call-icon-name";

export type ToolCallIconComponent = ComponentType<{ size?: number; color?: string }>;

const ICON_COMPONENTS: Record<ToolCallIcon, ToolCallIconComponent> = {
  wrench: Wrench,
  square_terminal: CommandIcon,
  eye: Eye,
  pencil: Pencil,
  search: Search,
  bot: Bot,
  sparkles: Sparkles,
  brain: Brain,
  mic_vocal: MicVocal,
  paseo: PaseoLogo,
  git: GitLogoIcon,
  github: GitHubIcon,
  gitlab: GitLabIcon,
  gitea: GiteaIcon,
  forgejo: ForgejoIcon,
  codeberg: CodebergIcon,
  node: NodeJsIcon,
  npm: NpmIcon,
  pnpm: PnpmIcon,
  yarn: YarnIcon,
  bun: BunIcon,
  deno: DenoIcon,
  python: PythonIcon,
  rust: RustIcon,
  go: GoIcon,
  docker: DockerIcon,
  kubernetes: KubernetesIcon,
  typescript: TypeScriptIcon,
  powershell: PowerShellIcon,
  feishu: FeishuIcon,
  linear: LinearIcon,
  notion: NotionIcon,
  slack: SlackIcon,
  discord: DiscordIcon,
  figma: FigmaIcon,
  vercel: VercelIcon,
  supabase: SupabaseIcon,
  cloudflare: CloudflareIcon,
  android: AndroidIcon,
  apple: AppleIcon,
  agy: AgyIcon,
  claude: ClaudeIcon,
  codex: CodexIcon,
  copilot: CopilotIcon,
  pi: PiIcon,
  test: FlaskConical,
  globe: Globe,
  database: Database,
  ssh: KeyRound,
  file_search: FileSearch,
  package: Package,
  cpu: Cpu,
  zap: Zap,
  network: Network,
  storage: HardDrive,
};

export function componentForToolCallIcon(name: ToolCallIcon): ToolCallIconComponent {
  return ICON_COMPONENTS[name];
}

export function resolveToolCallIcon(
  toolName: string,
  detail?: ToolCallDetail,
): ToolCallIconComponent {
  return componentForToolCallIcon(resolveToolCallIconName(toolName, detail));
}
