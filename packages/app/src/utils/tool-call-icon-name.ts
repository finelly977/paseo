import type { ToolCallDetail, ToolCallIconName } from "@getpaseo/protocol/agent-types";
import { isPaseoToolName } from "@getpaseo/protocol/tool-name-normalization";
import { extractMcpService, extractShellProgram } from "./tool-call-command-program";

export type ToolBrandIconName =
  | "paseo"
  | "git"
  | "github"
  | "gitlab"
  | "gitea"
  | "forgejo"
  | "codeberg"
  | "node"
  | "npm"
  | "pnpm"
  | "yarn"
  | "bun"
  | "deno"
  | "python"
  | "rust"
  | "go"
  | "docker"
  | "kubernetes"
  | "typescript"
  | "powershell"
  | "feishu"
  | "linear"
  | "notion"
  | "slack"
  | "discord"
  | "figma"
  | "vercel"
  | "supabase"
  | "cloudflare"
  | "android"
  | "apple"
  | "agy"
  | "claude"
  | "codex"
  | "copilot"
  | "pi"
  | "test"
  | "globe"
  | "database"
  | "ssh"
  | "file_search"
  | "package"
  | "cpu"
  | "zap"
  | "network"
  | "storage";

export type ToolCallIcon = ToolCallIconName | ToolBrandIconName;

const TOOL_DETAIL_ICON_NAMES: Record<ToolCallDetail["type"], ToolCallIcon> = {
  shell: "square_terminal",
  read: "eye",
  edit: "pencil",
  write: "pencil",
  search: "search",
  fetch: "globe",
  worktree_setup: "git",
  sub_agent: "bot",
  plain_text: "wrench",
  plan: "brain",
  unknown: "wrench",
};

const SHELL_PROGRAM_ICONS: Record<string, ToolBrandIconName> = {
  // Git & Forges
  git: "git",
  "git-lfs": "git",
  lazygit: "git",
  tig: "git",
  gh: "github",
  glab: "gitlab",
  tea: "gitea",

  // JavaScript / TypeScript runtimes & package managers
  node: "node",
  nvm: "node",
  fnm: "node",
  volta: "node",
  tsx: "node",
  "ts-node": "node",
  npm: "npm",
  npx: "npm",
  pnpm: "pnpm",
  pnpx: "pnpm",
  yarn: "yarn",
  yarnpkg: "yarn",
  bun: "bun",
  bunx: "bun",
  deno: "deno",
  tsc: "typescript",
  tsgo: "typescript",
  oxlint: "typescript",
  oxfmt: "typescript",
  eslint: "typescript",
  prettier: "typescript",
  biome: "typescript",
  vite: "typescript",
  webpack: "typescript",
  esbuild: "typescript",
  rolldown: "typescript",
  rollup: "typescript",
  swc: "typescript",

  // Python
  python: "python",
  py: "python",
  pip: "python",
  uv: "python",
  uvx: "python",
  poetry: "python",
  pipenv: "python",
  conda: "python",
  ruff: "python",
  mypy: "python",
  black: "python",
  flake8: "python",
  uvicorn: "python",
  gunicorn: "python",

  // Rust & Go
  cargo: "rust",
  rustc: "rust",
  rustup: "rust",
  "cargo-clippy": "rust",
  rustfmt: "rust",
  go: "go",
  gofmt: "go",
  "golangci-lint": "go",

  // Containers & Orchestration
  docker: "docker",
  "docker-compose": "docker",
  podman: "docker",
  colima: "docker",
  buildx: "docker",
  kubectl: "kubernetes",
  helm: "kubernetes",
  k9s: "kubernetes",
  minikube: "kubernetes",
  kind: "kubernetes",
  kustomize: "kubernetes",

  // Cloud & Deploy
  vercel: "vercel",
  next: "vercel",
  turbo: "vercel",
  supabase: "supabase",
  wrangler: "cloudflare",
  cloudflared: "cloudflare",
  aws: "zap",
  gcloud: "zap",
  az: "zap",
  terraform: "zap",
  tofu: "zap",
  pulumi: "zap",
  flyctl: "zap",
  fly: "zap",
  railway: "zap",
  stripe: "zap",

  // Mobile / OS toolchains
  adb: "android",
  fastboot: "android",
  gradle: "android",
  gradlew: "android",
  expo: "android",
  eas: "android",
  xcodebuild: "apple",
  xcrun: "apple",
  swift: "apple",
  pod: "apple",
  simctl: "apple",
  brew: "apple",

  // Testing & QA
  vitest: "test",
  jest: "test",
  mocha: "test",
  ava: "test",
  playwright: "test",
  cypress: "test",
  pytest: "test",
  "ego-browser": "globe",
  "ego-lite": "globe",

  // Shells
  pwsh: "powershell",
  powershell: "powershell",

  // Agents & Paseo CLIs
  paseo: "paseo",
  agy: "agy",
  claude: "claude",
  codex: "codex",
  copilot: "copilot",
  pi: "pi",
  "lark-cli": "feishu",
  lark: "feishu",

  // Databases
  psql: "database",
  pg_dump: "database",
  mysql: "database",
  mariadb: "database",
  sqlite3: "database",
  sqlite: "database",
  duckdb: "database",
  mongosh: "database",
  mongo: "database",
  "redis-cli": "database",
  prisma: "database",
  "drizzle-kit": "database",

  // Web & HTTP
  curl: "globe",
  wget: "globe",
  http: "globe",
  httpie: "globe",
  xh: "globe",

  // SSH / Security
  ssh: "ssh",
  scp: "ssh",
  sftp: "ssh",
  rsync: "ssh",
  gpg: "ssh",
  openssl: "ssh",
  op: "ssh",

  // Search & Text processing
  rg: "file_search",
  ripgrep: "file_search",
  grep: "file_search",
  egrep: "file_search",
  ag: "file_search",
  fd: "file_search",
  find: "file_search",
  fzf: "file_search",
  jq: "file_search",
  yq: "file_search",
  awk: "file_search",
  sed: "file_search",

  // System package managers
  apt: "package",
  "apt-get": "package",
  winget: "package",
  choco: "package",
  scoop: "package",
  pacman: "package",
  dnf: "package",
  yum: "package",
  apk: "package",
  gem: "package",
  bundle: "package",
  composer: "package",

  // Native Compilers / Build systems
  gcc: "cpu",
  "g++": "cpu",
  clang: "cpu",
  "clang++": "cpu",
  cmake: "cpu",
  make: "cpu",
  ninja: "cpu",
  zig: "cpu",
  javac: "cpu",
  java: "cpu",
  mvn: "cpu",
  dotnet: "cpu",

  // Network diagnostics
  ping: "network",
  dig: "network",
  nslookup: "network",
  netstat: "network",
  ss: "network",
  lsof: "network",
  nc: "network",
  nmap: "network",
  tailscale: "network",
  ngrok: "network",

  // Archive / Filesystem inspection
  tar: "storage",
  zip: "storage",
  unzip: "storage",
  gzip: "storage",
  "7z": "storage",
  df: "storage",
  du: "storage",
  tree: "storage",
};

const MCP_SERVICE_RULES: ReadonlyArray<readonly [readonly string[], ToolBrandIconName]> = [
  [["paseo"], "paseo"],
  [["agy", "antigravity"], "agy"],
  [["github"], "github"],
  [["gitlab"], "gitlab"],
  [["gitea"], "gitea"],
  [["forgejo"], "forgejo"],
  [["codeberg"], "codeberg"],
  [["feishu", "lark"], "feishu"],
  [["linear"], "linear"],
  [["notion"], "notion"],
  [["slack"], "slack"],
  [["discord"], "discord"],
  [["figma"], "figma"],
  [["vercel"], "vercel"],
  [["supabase"], "supabase"],
  [["cloudflare"], "cloudflare"],
  [["docker"], "docker"],
  [["kube", "k8s"], "kubernetes"],
  [
    ["browser", "chrome", "playwright", "context7", "web", "fetch", "firecrawl", "tavily", "exa"],
    "globe",
  ],
  [["postgres", "mysql", "sqlite", "mongo", "redis", "sql", "db"], "database"],
  [["sentry", "stripe", "datadog", "aws"], "zap"],
];

function resolveMcpServiceIcon(service: string): ToolBrandIconName | null {
  const lower = service.trim().toLowerCase();
  if (!lower) return null;

  for (const [keywords, icon] of MCP_SERVICE_RULES) {
    if (keywords.some((keyword) => lower.includes(keyword))) {
      return icon;
    }
  }
  return null;
}

function resolveDetailSpecificIcon(
  toolName: string,
  detail: ToolCallDetail | undefined,
): ToolCallIcon | null {
  if (detail?.type === "shell") {
    const program = extractShellProgram(detail.command);
    return (program && SHELL_PROGRAM_ICONS[program]) || "square_terminal";
  }
  if (detail?.type === "search" && detail.toolName === "web_search") {
    return "globe";
  }
  const mcpService = extractMcpService(toolName, detail);
  return mcpService ? resolveMcpServiceIcon(mcpService) : null;
}

export function resolveToolCallIconName(toolName: string, detail?: ToolCallDetail): ToolCallIcon {
  const lowerName = toolName.trim().toLowerCase();

  if (detail?.type === "plain_text" && detail.icon) {
    return detail.icon;
  }

  // Thoughts are rendered through ToolCall with unknown or plain_text detail payloads.
  if (
    lowerName === "thinking" &&
    (!detail || detail.type === "unknown" || detail.type === "plain_text")
  ) {
    return "brain";
  }
  if (lowerName === "speak") return "mic_vocal";
  if (isPaseoToolName(lowerName)) return "paseo";
  if (lowerName === "task") return "bot";

  const specific = resolveDetailSpecificIcon(toolName, detail);
  if (specific) return specific;

  return detail ? TOOL_DETAIL_ICON_NAMES[detail.type] : "wrench";
}
