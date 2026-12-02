import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Logger } from "pino";
import { z } from "zod";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";

import {
  startCodexDesktopBridge,
  type CodexDesktopBridge,
  type DesktopToolTurn,
} from "./desktop-tools-bridge.js";
import type { CodexAppServerClient } from "./app-server-transport.js";
import { createCodexDesktopHelper } from "./desktop-tools-helper.js";
import { findExecutable } from "../../../../executable-resolution/executable-resolution.js";
import { resolvePaseoHome } from "../../../paseo-home.js";

const COMPUTER_PLUGIN = "computer-use@openai-bundled";
const CHROME_PLUGIN = "chrome@openai-bundled";
const CUA_PLUGIN = "unified-computer-use@openai-bundled";
const execFileAsync = promisify(execFile);
const ConfigurationSchema = z
  .object({
    mcp_servers: z.record(z.string(), z.unknown()).optional(),
    plugins: z
      .record(
        z.string(),
        z
          .object({
            enabled: z.boolean().optional(),
            mcp_servers: z.record(z.string(), z.unknown()).optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();
const CandidateSchema = z
  .object({
    command: z.string().nullish(),
    env: z.record(z.string(), z.string()).nullish(),
    enabled: z.boolean().optional(),
  })
  .passthrough();
const StdioSchema = z
  .object({
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()),
    enabled: z.boolean().optional(),
  })
  .passthrough();
const UnifiedPluginStdioSchema = z
  .object({
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
  })
  .passthrough();
const ServicesSchema = z.record(z.string(), z.string());
const CuaNodeRuntimeManifestSchema = z.object({
  platform: z.literal("windows"),
  arch: z.enum(["x64", "arm64"]),
  node_path: z.string().min(1),
  node_modules: z.string().min(1),
  node_repl_path: z.string().min(1),
});
const VersionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/);
const DesktopPluginCatalogSchema = z.object({
  marketplaces: z.array(
    z.object({
      plugins: z.array(
        z.object({
          id: z.string(),
          installed: z.boolean(),
          localVersion: z.string().nullish(),
        }),
      ),
    }),
  ),
});
const TurnNotificationSchema = z.object({
  threadId: z.string().min(1),
  turn: z.object({ id: z.string().min(1).optional(), status: z.string().optional() }),
});

interface TurnCompletion {
  turn: DesktopToolTurn;
  hookEvent: "Stop" | "Interrupt";
}

interface SharedBridge {
  users: number;
  ready: Promise<CodexDesktopBridge>;
  closing: Promise<void> | null;
}
const bridges = new Map<string, SharedBridge>();
const nativeHostInstallations = new Map<string, Promise<void>>();

export interface CodexDesktopTools {
  config: Record<string, unknown>;
  handleNotification(method: string, params: unknown): void;
  dispose(): Promise<void>;
}

interface DesktopToolsOptions {
  client: Pick<CodexAppServerClient, "request">;
  platform: NodeJS.Platform;
  configuration: unknown;
  overrides: Record<string, unknown>;
  logger: Logger;
  codexLaunchCommand?: string;
  runtimeDirectory?: string;
  resolveSystemProxy?: SystemProxyResolver;
  inheritedEnvironment?: NodeJS.ProcessEnv;
  startBridge?: typeof startCodexDesktopBridge;
  installChromeNativeHost?: ChromeNativeHostInstaller;
  resolveStoreInstallLocation?: () => Promise<string | null>;
}

interface SystemProxySettings {
  http: string;
  https: string;
}

type SystemProxyResolver = () => Promise<SystemProxySettings | null>;

interface ChromeNativeHostRuntimePaths {
  codexCliPath: string;
  nodePath: string;
  nodeReplPath: string;
}

type ChromeNativeHostInstaller = (
  installScriptPath: string,
  runtimePaths: ChromeNativeHostRuntimePaths,
) => Promise<void>;

interface ResolveCodexDesktopCliPathOptions {
  launchCommand?: string;
  configuredPath: string;
  platform: NodeJS.Platform;
  arch: string;
}

async function firstAccessibleFile(candidates: Iterable<string>): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  return null;
}

export async function resolveCodexDesktopCliPath({
  launchCommand,
  configuredPath,
  platform,
  arch,
}: ResolveCodexDesktopCliPathOptions): Promise<string> {
  if (platform !== "win32") return configuredPath;
  let target: { packageName: string; triple: string };
  if (arch === "arm64") {
    target = {
      packageName: "codex-win32-arm64",
      triple: "aarch64-pc-windows-msvc",
    };
  } else if (arch === "x64") {
    target = {
      packageName: "codex-win32-x64",
      triple: "x86_64-pc-windows-msvc",
    };
  } else {
    throw new Error(`Codex 桌面工具不支持当前 Windows 架构：${arch}`);
  }

  const candidates = new Set<string>();
  if (launchCommand) {
    if (path.extname(launchCommand).toLowerCase() === ".exe") candidates.add(launchCommand);
    const launcherDirectory = path.dirname(launchCommand);
    const packageRoots = [
      path.join(launcherDirectory, "node_modules", "@openai", "codex"),
      path.resolve(launcherDirectory, ".."),
    ];
    for (const packageRoot of packageRoots) {
      const executableParts = ["vendor", target.triple, "bin", "codex.exe"];
      candidates.add(
        path.join(packageRoot, "node_modules", "@openai", target.packageName, ...executableParts),
      );
      candidates.add(
        path.join(
          path.dirname(path.dirname(packageRoot)),
          "@openai",
          target.packageName,
          ...executableParts,
        ),
      );
      candidates.add(path.join(packageRoot, ...executableParts));
    }
  }
  candidates.add(configuredPath);
  const resolved = await firstAccessibleFile(candidates);
  if (resolved !== null) return resolved;
  throw new Error(
    "未找到当前 Codex CLI 的原生可执行文件；请检查 Paseo 的 Codex 命令配置或重新安装 Codex CLI",
  );
}

async function materializeCodexDesktopAuthLauncher(
  nativeCliPath: string,
  runtimeDirectory: string,
): Promise<string> {
  if (nativeCliPath.includes('"')) {
    throw new Error(`Codex CLI 路径包含 Windows 启动器无法处理的双引号：${nativeCliPath}`);
  }
  const escapedCliPath = nativeCliPath.replaceAll("%", "%%");
  const content = `@echo off\r\n"${escapedCliPath}" -c model_provider="openai" %*\r\n`;
  const digest = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const directory = path.join(runtimeDirectory, "codex-desktop-tools");
  const launcherPath = path.join(directory, `codex-openai-auth-${digest}.cmd`);
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(launcherPath, content, { flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    const existing = await readFile(launcherPath, "utf8");
    if (existing !== content) {
      throw new Error(`Paseo Codex 桌面工具启动器内容不匹配：${launcherPath}`, {
        cause: error,
      });
    }
  }
  return launcherPath;
}

function normalizeProxyUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("Windows 系统代理地址为空");
  const candidate = /^[a-z][a-z\d+.-]*:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(candidate);
  if (!parsed.hostname) {
    throw new Error(`Windows 系统代理地址无效：${trimmed}`);
  }
  return parsed.toString().replace(/\/$/u, "");
}

function parseWindowsProxyServer(value: string): SystemProxySettings {
  if (!value.includes("=")) {
    const proxy = normalizeProxyUrl(value);
    return { http: proxy, https: proxy };
  }
  const entries = new Map<string, string>();
  for (const segment of value.split(";")) {
    const separator = segment.indexOf("=");
    if (separator < 1) throw new Error(`Windows 系统代理配置无效：${value}`);
    const protocol = segment.slice(0, separator).trim().toLowerCase();
    const address = segment.slice(separator + 1).trim();
    if (protocol === "http" || protocol === "https") {
      entries.set(protocol, normalizeProxyUrl(address));
    }
  }
  const http = entries.get("http") ?? entries.get("https");
  const https = entries.get("https") ?? entries.get("http");
  if (!http || !https) throw new Error(`Windows 系统代理未提供 HTTP/HTTPS 地址：${value}`);
  return { http, https };
}

async function resolveWindowsSystemProxy(): Promise<SystemProxySettings | null> {
  const { stdout } = await execFileAsync(
    "reg.exe",
    ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
    { encoding: "utf8", timeout: 5000, windowsHide: true },
  );
  const enabled = /^\s*ProxyEnable\s+REG_DWORD\s+(?<value>0x[\da-f]+|\d+)\s*$/imu.exec(stdout);
  if (!enabled?.groups || Number.parseInt(enabled.groups.value, 0) === 0) return null;
  const server = /^\s*ProxyServer\s+REG_\w+\s+(?<value>.+?)\s*$/imu.exec(stdout);
  if (!server?.groups) throw new Error("Windows 已启用系统代理，但没有 ProxyServer 配置");
  return parseWindowsProxyServer(server.groups.value);
}

export async function resolveCodexNetworkEnvironment(
  env: NodeJS.ProcessEnv,
  logger: Logger,
): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== "win32") return env;
  const proxy = await applyDesktopNetworkEnvironment({}, env, resolveWindowsSystemProxy, logger);
  return { ...env, ...proxy };
}

const PROXY_ENV_NAMES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
] as const;

function hasProxyEnvironment(env: NodeJS.ProcessEnv | Record<string, string>): boolean {
  return PROXY_ENV_NAMES.some((name) => Boolean(env[name]?.trim()));
}

function copyProxyEnvironment(
  target: Record<string, string>,
  source: NodeJS.ProcessEnv | Record<string, string>,
): Record<string, string> {
  const result = { ...target };
  for (const name of PROXY_ENV_NAMES) {
    const value = source[name];
    if (value) result[name] = value;
  }
  return result;
}

async function applyDesktopNetworkEnvironment(
  source: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  resolver: SystemProxyResolver,
  logger: Logger,
): Promise<Record<string, string>> {
  if (hasProxyEnvironment(source)) return source;
  if (hasProxyEnvironment(inherited)) return copyProxyEnvironment(source, inherited);
  let proxy: SystemProxySettings | null;
  try {
    proxy = await resolver();
  } catch (error) {
    logger.warn({ err: error }, "Failed to read Windows system proxy for Codex desktop tools");
    return source;
  }
  if (proxy === null) return source;
  return { ...source, HTTP_PROXY: proxy.http, HTTPS_PROXY: proxy.https };
}

async function resolveExecutablePath(command: string): Promise<string> {
  if (path.isAbsolute(command)) {
    const resolved = await firstAccessibleFile([command]);
    if (resolved !== null) return resolved;
  } else {
    const resolved = await findExecutable(command);
    if (resolved !== null) return resolved;
  }
  throw new Error(`未找到 Codex 桌面工具运行文件：${command}`);
}

interface CuaRuntimeLocation {
  api: typeof path.win32 | typeof path.posix;
  root: string;
  directory: string;
  relativePath: string;
}

function parseStoreCuaRuntime(value: string): { resources: string; directory: string } | null {
  const api = path.win32;
  if (!api.isAbsolute(value)) return null;
  let directory = api.normalize(value);
  while (api.basename(directory).toLowerCase() !== "cua_node") {
    const parent = api.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
  const resources = api.dirname(directory);
  const app = api.dirname(resources);
  const pkg = api.dirname(app);
  if (
    api.basename(resources).toLowerCase() !== "resources" ||
    api.basename(app).toLowerCase() !== "app" ||
    api.basename(api.dirname(pkg)).toLowerCase() !== "windowsapps" ||
    !/^OpenAI\.Codex_\d+(?:\.\d+){3}_(?:x64|arm64)__2p2nqsd0c76g0$/i.test(api.basename(pkg))
  )
    return null;
  return { resources, directory };
}

async function resolveRegisteredCodexStoreInstall(): Promise<string | null> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference = 'Stop'; Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation",
    ],
    { windowsHide: true, timeout: 10_000 },
  );
  return stdout.trim() || null;
}

async function resolveStoreCuaRuntime(
  source: z.infer<typeof StdioSchema>,
  location: NonNullable<ReturnType<typeof parseStoreCuaRuntime>>,
  resolveInstallLocation: () => Promise<string | null>,
): Promise<z.infer<typeof StdioSchema>> {
  const installed = await resolveInstallLocation();
  if (!installed)
    throw new Error("未找到当前注册的 Codex 商店版，请打开 Codex App 完成更新后重试。");
  const api = path.win32;
  const resources = api.join(installed, "app", "resources");
  const directory = api.join(resources, "cua_node");
  const manifest = CuaNodeRuntimeManifestSchema.parse(
    JSON.parse(await readFile(api.join(directory, "manifest.json"), "utf8")),
  );
  if (manifest.arch !== process.arch) {
    throw new Error(`Codex 商店版桌面运行时架构不匹配：${manifest.arch}`);
  }
  const node = resolveRuntimeManifestPath(api, directory, manifest.node_path);
  const repl = resolveRuntimeManifestPath(api, directory, manifest.node_repl_path);
  const modules = resolveRuntimeManifestPath(api, directory, manifest.node_modules);
  await Promise.all([access(node), access(repl), access(modules)]);

  const rewrite = (value: string) =>
    value
      .split(";")
      .map((entry) => {
        const parsed = parseStoreCuaRuntime(entry);
        if (!parsed) return entry;
        const relative = api.relative(parsed.directory, entry);
        if (api.basename(relative).toLowerCase() === "node_modules") return modules;
        return api.join(directory, relative);
      })
      .join(";");
  const cli = requiredEnv(source.env, "CODEX_CLI_PATH");
  const trusted = source.env.NODE_REPL_TRUSTED_CODE_PATHS;
  return {
    ...source,
    command: repl,
    env: {
      ...source.env,
      NODE_REPL_NODE_PATH: node,
      NODE_REPL_NODE_MODULE_DIRS: rewrite(requiredEnv(source.env, "NODE_REPL_NODE_MODULE_DIRS")),
      CODEX_CLI_PATH: sameWindowsPath(cli, api.join(location.resources, "codex.exe"))
        ? api.join(resources, "codex.exe")
        : cli,
      ...(trusted ? { NODE_REPL_TRUSTED_CODE_PATHS: rewrite(trusted) } : {}),
    },
  };
}

function parseCuaRuntimeLocation(value: string): CuaRuntimeLocation | null {
  const api = value.includes("\\") || /^[a-z]:[\\/]/iu.test(value) ? path.win32 : path.posix;
  const directory = api.dirname(api.dirname(value));
  const root = api.dirname(directory);
  if (
    api.basename(root).toLowerCase() !== "cua_node" ||
    api.basename(api.dirname(root)).toLowerCase() !== "runtimes"
  )
    return null;
  const relativePath = api.relative(directory, value);
  if (!relativePath || relativePath.startsWith("..") || api.isAbsolute(relativePath)) return null;
  return { api, root, directory, relativePath };
}

function sameWindowsPath(left: string, right: string): boolean {
  return path.win32.resolve(left).toLowerCase() === path.win32.resolve(right).toLowerCase();
}

function resolveRuntimeManifestPath(
  api: CuaRuntimeLocation["api"],
  directory: string,
  declaredPath: string,
): string {
  const candidate = api.resolve(directory, declaredPath);
  const relative = api.relative(directory, candidate);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${api.sep}`) ||
    api.isAbsolute(relative)
  ) {
    throw new Error(`Codex 桌面运行时清单路径越界：${declaredPath}`);
  }
  return candidate;
}

function rewriteRuntimePathList(
  value: string,
  location: CuaRuntimeLocation,
  replacementDirectory: string,
): string {
  const rewritten = value
    .split(";")
    .filter(Boolean)
    .map((entry) => {
      const parsed = parseCuaRuntimeLocation(entry);
      if (!parsed || !sameWindowsPath(parsed.root, location.root)) return entry;
      return location.api.join(replacementDirectory, parsed.relativePath);
    });
  return [...new Map(rewritten.map((entry) => [entry.toLowerCase(), entry])).values()].join(";");
}

async function resolveCurrentCuaNodeRuntime(
  source: z.infer<typeof StdioSchema>,
  platform: NodeJS.Platform,
  resolveStoreInstallLocation: () => Promise<string | null>,
): Promise<z.infer<typeof StdioSchema>> {
  if (platform !== "win32") return source;
  const moduleDirectories = requiredEnv(source.env, "NODE_REPL_NODE_MODULE_DIRS")
    .split(";")
    .filter(Boolean);
  const declaredPaths = [
    source.command,
    requiredEnv(source.env, "NODE_REPL_NODE_PATH"),
    ...moduleDirectories,
  ];
  const storeLocation = declaredPaths.map(parseStoreCuaRuntime).find((entry) => entry !== null);
  if (storeLocation)
    return resolveStoreCuaRuntime(source, storeLocation, resolveStoreInstallLocation);
  const location = declaredPaths.map(parseCuaRuntimeLocation).find((entry) => entry !== null);
  if (!location) return source;
  let runtimeDirectories;
  try {
    runtimeDirectories = await readdir(location.root, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return source;
    throw error;
  }
  const candidates = await Promise.all(
    runtimeDirectories
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const directory = location.api.join(location.root, entry.name);
        const manifestPath = location.api.join(directory, "manifest.json");
        let raw: string;
        try {
          raw = await readFile(manifestPath, "utf8");
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
          throw error;
        }
        const manifest = CuaNodeRuntimeManifestSchema.parse(JSON.parse(raw));
        if (manifest.arch !== process.arch) return null;
        const paths = {
          node: resolveRuntimeManifestPath(location.api, directory, manifest.node_path),
          modules: resolveRuntimeManifestPath(location.api, directory, manifest.node_modules),
          repl: resolveRuntimeManifestPath(location.api, directory, manifest.node_repl_path),
        };
        if ((await firstAccessibleFile([paths.node])) === null) return null;
        if ((await firstAccessibleFile([paths.repl])) === null) return null;
        if ((await firstAccessibleFile([paths.modules])) === null) return null;
        return { directory, paths, modifiedAt: (await stat(directory)).mtimeMs };
      }),
  );
  const current = candidates
    .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
    .sort((left, right) => right.modifiedAt - left.modifiedAt)[0];
  if (!current) return source;
  const env: Record<string, string> = {
    ...source.env,
    NODE_REPL_NODE_PATH: current.paths.node,
    NODE_REPL_NODE_MODULE_DIRS: rewriteRuntimePathList(
      requiredEnv(source.env, "NODE_REPL_NODE_MODULE_DIRS"),
      location,
      current.directory,
    ),
  };
  if (env.NODE_REPL_TRUSTED_CODE_PATHS) {
    env.NODE_REPL_TRUSTED_CODE_PATHS = rewriteRuntimePathList(
      env.NODE_REPL_TRUSTED_CODE_PATHS,
      location,
      current.directory,
    );
  }
  return { ...source, command: current.paths.repl, env };
}

interface ChromePluginRuntime {
  browserServicePath: string;
  installScriptPath: string;
}

async function readUnifiedDesktopPlugin(
  client: Pick<CodexAppServerClient, "request">,
  codexHome: string,
): Promise<z.infer<typeof StdioSchema> | null> {
  // App 写入的环境版本可能落后于已更新的插件，只信任 Codex 本地目录登记的版本。
  const catalog = DesktopPluginCatalogSchema.parse(
    await client.request(
      "plugin/list",
      { forceRefetch: false, marketplaceKinds: ["local"] },
      15000,
    ),
  );
  const installed = catalog.marketplaces
    .flatMap((marketplace) => marketplace.plugins)
    .find((plugin) => plugin.id === CUA_PLUGIN);
  if (!installed || !installed.installed) {
    throw new Error(
      "未找到已安装的 Codex 统一桌面工具插件，请在 Codex App 中安装并启用 Computer Use 或 Chrome 插件后重试",
    );
  }
  const version = VersionSchema.safeParse(installed.localVersion);
  if (!version.success) {
    throw new Error("Codex 统一桌面工具插件的本地版本无效，请在 Codex App 中重新安装插件后重试", {
      cause: version.error,
    });
  }
  const pluginPath = path.join(
    codexHome,
    "plugins/cache/openai-bundled/unified-computer-use",
    version.data,
    ".mcp.json",
  );
  let raw: string;
  try {
    raw = await readFile(pluginPath, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    throw new Error(
      `Codex 统一桌面工具插件（${version.data}）的配置文件缺失，请在 Codex App 中重新安装插件后重试`,
      { cause: error },
    );
  }
  const plugin = z
    .object({ mcpServers: z.object({ cua_repl: UnifiedPluginStdioSchema }) })
    .parse(JSON.parse(raw));
  const cuaServer = plugin.mcpServers.cua_repl;
  // 新版 Codex App 将桌面工具收归 node_repl，unified-computer-use 的 cua_repl 仅保留无 env 的禁用占位。
  if (cuaServer.enabled === false && cuaServer.env === undefined) {
    return null;
  }
  return StdioSchema.parse(cuaServer);
}

async function pluginCacheDirectories(codexHome: string, pluginName: string): Promise<string[]> {
  const root = path.join(codexHome, "plugins", "cache", "openai-bundled", pluginName);
  const candidates = [path.join(root, "latest")];
  try {
    const versions = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && entry.name !== "latest")
      .map((entry) => entry.name)
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
    candidates.push(...versions.map((version) => path.join(root, version)));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  return candidates;
}

async function resolveChromePluginRuntime(codexHome: string): Promise<ChromePluginRuntime> {
  // 新版 Codex App 将 browser-service.mjs 拆分到 browser 插件，而 installManifest.mjs 留在 chrome 插件；
  // 兼容旧版合并在 chrome/latest 内的布局：优先检查 chrome/latest，再查 browser 插件，最后回退 chrome 版本目录。
  const [chromeDirs, browserDirs] = await Promise.all([
    pluginCacheDirectories(codexHome, "chrome"),
    pluginCacheDirectories(codexHome, "browser"),
  ]);
  const [chromeLatest, ...chromeVersions] = chromeDirs;
  const browserServiceCandidates = [
    ...(chromeLatest ? [path.join(chromeLatest, "scripts", "browser-service.mjs")] : []),
    ...browserDirs.map((directory) => path.join(directory, "scripts", "browser-service.mjs")),
    ...chromeVersions.map((directory) => path.join(directory, "scripts", "browser-service.mjs")),
  ];
  const installScriptCandidates = [...chromeDirs, ...browserDirs].map((directory) =>
    path.join(directory, "scripts", "installManifest.mjs"),
  );
  const [browserServicePath, installScriptPath] = await Promise.all([
    firstAccessibleFile(browserServiceCandidates),
    firstAccessibleFile(installScriptCandidates),
  ]);
  if (browserServicePath !== null && installScriptPath !== null) {
    return { browserServicePath, installScriptPath };
  }
  throw new Error("未找到 Codex Chrome 插件运行时，请先安装并启用官方 Chrome 插件");
}

async function installOfficialChromeNativeHost(
  installScriptPath: string,
  runtimePaths: ChromeNativeHostRuntimePaths,
): Promise<void> {
  const loaded: unknown = await import(pathToFileURL(installScriptPath).href);
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("install" in loaded) ||
    typeof loaded.install !== "function"
  ) {
    throw new Error(`Codex Chrome 插件安装脚本未导出 install：${installScriptPath}`);
  }
  await loaded.install({ appServerRuntimePaths: runtimePaths });
}

async function ensureChromeNativeHost(
  installScriptPath: string,
  runtimePaths: ChromeNativeHostRuntimePaths,
  installer: ChromeNativeHostInstaller,
): Promise<void> {
  const installIdentity = await realpath(installScriptPath);
  const key = [
    installIdentity,
    runtimePaths.codexCliPath,
    runtimePaths.nodePath,
    runtimePaths.nodeReplPath,
  ]
    .map((value) => path.resolve(value).toLowerCase())
    .join("\0");
  let installation = nativeHostInstallations.get(key);
  if (!installation) {
    installation = installer(installScriptPath, runtimePaths).catch((error) => {
      if (nativeHostInstallations.get(key) === installation) nativeHostInstallations.delete(key);
      throw error;
    });
    nativeHostInstallations.set(key, installation);
  }
  await installation;
}

async function prepareDesktopRuntime(
  options: DesktopToolsOptions,
  source: z.infer<typeof StdioSchema>,
  chrome: boolean,
  resolveStoreInstallLocation: () => Promise<string | null>,
): Promise<{ source: z.infer<typeof StdioSchema>; browserServicePath: string | null }> {
  source = await resolveCurrentCuaNodeRuntime(
    source,
    options.platform,
    resolveStoreInstallLocation,
  );
  const configuredCli = requiredEnv(source.env, "CODEX_CLI_PATH");
  const nativeCodexCliPath = await resolveCodexDesktopCliPath({
    launchCommand: options.codexLaunchCommand,
    configuredPath: configuredCli,
    platform: options.platform,
    arch: process.arch,
  });
  const codexCliPath = await materializeCodexDesktopAuthLauncher(
    nativeCodexCliPath,
    options.runtimeDirectory ?? path.join(resolvePaseoHome(), "runtime"),
  );
  const env = await applyDesktopNetworkEnvironment(
    { ...source.env, CODEX_CLI_PATH: codexCliPath },
    options.inheritedEnvironment ?? process.env,
    options.resolveSystemProxy ?? resolveWindowsSystemProxy,
    options.logger,
  );
  if (!chrome) return { source: { ...source, env }, browserServicePath: null };

  const runtime = await resolveChromePluginRuntime(requiredEnv(env, "CODEX_HOME"));
  const services = ServicesSchema.parse(JSON.parse(requiredEnv(env, "NODE_REPL_TRUSTED_SERVICES")));
  services.browser = runtime.browserServicePath;
  env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify(services);
  const nodePath = await resolveExecutablePath(requiredEnv(env, "NODE_REPL_NODE_PATH"));
  const nodeReplPath = await resolveExecutablePath(source.command);
  await ensureChromeNativeHost(
    runtime.installScriptPath,
    { codexCliPath, nodePath, nodeReplPath },
    options.installChromeNativeHost ?? installOfficialChromeNativeHost,
  );
  return {
    source: { ...source, command: nodeReplPath, env },
    browserServicePath: runtime.browserServicePath,
  };
}

function replaceBrowserService(
  source: Record<string, string>,
  browserServicePath: string | null,
): Record<string, string> {
  if (browserServicePath === null) return source;
  const services = ServicesSchema.parse(
    JSON.parse(requiredEnv(source, "NODE_REPL_TRUSTED_SERVICES")),
  );
  services.browser = browserServicePath;
  return {
    ...source,
    NODE_REPL_TRUSTED_SERVICES: JSON.stringify(services),
  };
}

function hasDesktopOverride(overrides: Record<string, unknown>): boolean {
  const keys = Object.keys(overrides);
  const pluginKeys = [COMPUTER_PLUGIN, CHROME_PLUGIN, CUA_PLUGIN];
  const roots = [
    "mcp_servers.node_repl",
    "mcp_servers.cua_repl",
    ...pluginKeys.map((plugin) => `plugins.${plugin}`),
  ];
  const hasFlatOverride = keys.some((key) =>
    roots.some((root) => key === root || key.startsWith(`${root}.`)),
  );
  if (hasFlatOverride) return true;
  const plugins = overrides.plugins;
  if (
    typeof plugins === "object" &&
    plugins !== null &&
    pluginKeys.some((plugin) => plugin in plugins)
  )
    return true;
  const nested = overrides.mcp_servers;
  return (
    typeof nested === "object" && nested !== null && ("node_repl" in nested || "cua_repl" in nested)
  );
}

function requiredEnv(env: Record<string, string>, name: string): string {
  const value = env[name];
  if (!value || !value.trim()) throw new Error(`Codex desktop runtime is missing ${name}`);
  return value;
}

type DesktopSurface = "computer" | "browser";

function configuredDesktopSurfaces(env: Record<string, string>): DesktopSurface[] {
  const value = env.CUA_REPL_ENABLED_SURFACES;
  if (value === undefined) {
    throw new Error("Codex desktop runtime is missing CUA_REPL_ENABLED_SURFACES");
  }
  return value
    .split(",")
    .map((surface) => surface.trim())
    .filter(Boolean)
    .map((surface) => {
      if (surface !== "computer" && surface !== "browser") {
        throw new Error(`Unsupported Codex desktop surface: ${surface}`);
      }
      return surface;
    });
}

async function acquireBridge(options: DesktopToolsOptions, env: Record<string, string>) {
  const home = requiredEnv(env, "CODEX_HOME");
  const cli = requiredEnv(env, "CODEX_CLI_PATH");
  const nodePath = requiredEnv(env, "NODE_REPL_NODE_PATH");
  const moduleDirectories = requiredEnv(env, "NODE_REPL_NODE_MODULE_DIRS")
    .split(";")
    .filter(Boolean);
  let sdk: string | null = null;
  for (const directory of moduleDirectories) {
    const candidate = path.join(directory, "@oai", "sky");
    try {
      await access(candidate);
      sdk = candidate;
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  if (sdk === null)
    throw new Error("未找到 Codex Computer Use SDK，请先通过 Codex App 安装桌面工具运行时");
  const helperPath = path.join(
    sdk,
    "bin",
    "windows",
    process.arch === "arm64" ? "codex-computer-use-arm64.exe" : "codex-computer-use.exe",
  );
  const modulePath = path.join(
    sdk,
    "dist/project/cua/sky_js/src/targets/windows/internal/helper_transport.js",
  );
  await Promise.all([access(helperPath), access(modulePath), access(nodePath), access(cli)]);
  const key = [home, helperPath, cli, nodePath]
    .map((file) => path.resolve(file).toLowerCase())
    .join("\0");
  let shared = bridges.get(key);
  if (shared?.closing) {
    await shared.closing;
    shared = bridges.get(key);
  }
  if (!shared) {
    const start = options.startBridge ?? startCodexDesktopBridge;
    const ready = start({
      pipePath: `\\\\.\\pipe\\codex-computer-use-paseo-${randomUUID()}`,
      logger: options.logger,
      async createHelper() {
        return createCodexDesktopHelper({
          nodePath,
          modulePath,
          helperPath,
          codexHome: home,
          cliPath: cli,
          logger: options.logger,
        });
      },
    });
    shared = { users: 0, ready, closing: null };
    bridges.set(key, shared);
  }
  const entry = shared;
  entry.users++;
  let bridge: CodexDesktopBridge;
  try {
    bridge = await entry.ready;
  } catch (error) {
    entry.users--;
    if (bridges.get(key) === entry) bridges.delete(key);
    throw error;
  }
  let release: Promise<void> | null = null;
  return {
    pipePath: bridge.pipePath,
    endTurn: (turn: DesktopToolTurn) => bridge.endTurn(turn),
    dispose() {
      release ??= (async () => {
        entry.users--;
        if (entry.users !== 0) return;
        entry.closing = (async () => {
          await bridge.dispose();
          if (bridges.get(key) === entry) bridges.delete(key);
        })();
        await entry.closing;
      })();
      return release;
    },
  };
}

interface RuntimeEnvOptions {
  source: Record<string, string>;
  computer: boolean;
  chrome: boolean;
  pipePath: string | null;
}

function runtimeEnv({
  source,
  computer,
  chrome,
  pipePath,
}: RuntimeEnvOptions): Record<string, string> {
  const services = ServicesSchema.parse(
    JSON.parse(requiredEnv(source, "NODE_REPL_TRUSTED_SERVICES")),
  );
  if (computer) services.sky ??= "@oai/sky/service";
  else delete services.sky;
  if (!chrome) delete services.browser;
  const configuredBackends = source.BROWSER_USE_AVAILABLE_BACKENDS;
  const available = configuredBackends
    ? configuredBackends.split(",").map((backend) => backend.trim())
    : [];
  const backends = available.filter((backend) => chrome && backend !== "iab");
  return {
    ...source,
    NODE_REPL_TRUSTED_SERVICES: JSON.stringify(services),
    NODE_REPL_INSTRUCTIONS_USE_CASE_BROWSER: "",
    ...(!chrome ? { NODE_REPL_INSTRUCTIONS_USE_CASE_CHROME: "" } : {}),
    BROWSER_USE_AVAILABLE_BACKENDS: backends.join(","),
    ...(pipePath === null
      ? {}
      : { SKY_CUA_NATIVE_PIPE: "1", SKY_CUA_NATIVE_PIPE_DIRECTORY: pipePath }),
  };
}

interface DesktopConnectionOptions {
  client: Pick<CodexAppServerClient, "request">;
  cwd: string | undefined;
  configuration: unknown;
  overrides: Record<string, unknown>;
  logger: Logger;
  codexLaunchCommand?: string;
}

export async function connectCodexDesktopTools(
  options: DesktopConnectionOptions,
): Promise<CodexDesktopTools | null> {
  if (process.platform !== "win32" || hasDesktopOverride(options.overrides)) return null;
  return acquireCodexDesktopTools({
    client: options.client,
    platform: process.platform,
    configuration: options.configuration,
    overrides: options.overrides,
    logger: options.logger,
    codexLaunchCommand: options.codexLaunchCommand,
  });
}

interface DesktopRuntimeSelection {
  source: z.infer<typeof StdioSchema>;
  computer: boolean;
  chrome: boolean;
  unified: boolean;
}

function selectDesktopRuntime(raw: unknown): DesktopRuntimeSelection | null {
  const configuration = ConfigurationSchema.parse(raw);
  const customCuaServer = configuration.mcp_servers?.cua_repl;
  const cuaOverrides = configuration.plugins?.[CUA_PLUGIN]?.mcp_servers?.cua_repl;
  if (customCuaServer !== undefined || cuaOverrides !== undefined) return null;
  const nodeRepl = configuration.mcp_servers?.node_repl;
  if (nodeRepl === undefined) return null;
  const candidate = CandidateSchema.parse(nodeRepl);
  if (candidate.enabled === false || candidate.env?.SKY_CUA_NATIVE_PIPE !== "1") return null;
  const computer = configuration.plugins?.[COMPUTER_PLUGIN]?.enabled === true;
  const chrome = configuration.plugins?.[CHROME_PLUGIN]?.enabled === true;
  if (!computer && !chrome) return null;
  const source = StdioSchema.parse(nodeRepl);
  const unified = configuration.plugins?.[CUA_PLUGIN]?.enabled === true;
  return { source, computer, chrome, unified };
}

export async function acquireCodexDesktopTools(
  options: DesktopToolsOptions,
): Promise<CodexDesktopTools | null> {
  if (options.platform !== "win32" || hasDesktopOverride(options.overrides)) return null;
  const runtime = selectDesktopRuntime(options.configuration);
  if (runtime === null) return null;
  const { computer, chrome, unified } = runtime;
  // 两个 MCP 服务共享一次包注册查询，避免更新过程中混用不同版本。
  let storeInstall: Promise<string | null> | undefined;
  const resolveStoreInstallLocation = () =>
    (storeInstall ??= (
      options.resolveStoreInstallLocation ?? resolveRegisteredCodexStoreInstall
    )());
  const prepared = await prepareDesktopRuntime(
    options,
    runtime.source,
    chrome,
    resolveStoreInstallLocation,
  );
  const source = prepared.source;
  const bridge = computer ? await acquireBridge(options, source.env) : null;
  try {
    const pipePath = bridge?.pipePath ?? null;
    const env = runtimeEnv({ source: source.env, computer, chrome, pipePath });
    // config/read 包含归一化后的 null 字段，不能把整份服务对象重新写成 TOML 覆盖。
    const config: Record<string, unknown> = {
      "mcp_servers.node_repl.command": source.command,
      "mcp_servers.node_repl.env": env,
    };
    const servers = ["node_repl"];
    if (unified) {
      const cuaServer = await readUnifiedDesktopPlugin(
        options.client,
        requiredEnv(source.env, "CODEX_HOME"),
      );
      config["plugins.unified-computer-use@openai-bundled.mcp_servers.cua_repl.enabled"] = false;
      if (cuaServer !== null) {
        const cua = await resolveCurrentCuaNodeRuntime(
          cuaServer,
          options.platform,
          resolveStoreInstallLocation,
        );
        const configuredSurfaces = configuredDesktopSurfaces(cua.env);
        const surfaces = configuredSurfaces.filter(
          (surface) => (surface === "computer" && computer) || (surface === "browser" && chrome),
        );
        if (chrome && !surfaces.includes("browser")) surfaces.push("browser");
        if (computer && !surfaces.includes("computer")) surfaces.push("computer");
        const cuaSource = replaceBrowserService(
          copyProxyEnvironment(
            { ...cua.env, CODEX_CLI_PATH: source.env.CODEX_CLI_PATH },
            source.env,
          ),
          prepared.browserServicePath,
        );
        const cuaEnv = runtimeEnv({
          source: cuaSource,
          computer: surfaces.includes("computer"),
          chrome: surfaces.includes("browser"),
          pipePath,
        });
        const enabled = cua.enabled !== false && surfaces.length > 0;
        config["mcp_servers.cua_repl"] = {
          ...cua,
          enabled,
          env: {
            ...cuaEnv,
            CUA_REPL_ENABLED_SURFACES: surfaces.join(","),
          },
        };
        if (enabled) servers.push("cua_repl");
      }
    }
    const activeTurns = new Map<string, string>();
    const cleanups = new Set<Promise<void>>();
    let disposed = false;

    async function finishTurn({ turn, hookEvent }: TurnCompletion): Promise<void> {
      const hooks = servers.map(async (server) => {
        const response = await options.client.request(
          "mcpServer/tool/call",
          {
            threadId: turn.sessionId,
            server,
            tool: "turn_ended",
            arguments: {
              hook_event_name: hookEvent,
              session_id: turn.sessionId,
              turn_id: turn.turnId,
            },
          },
          15000,
        );
        const result = CallToolResultSchema.parse(response);
        if (result.isError) throw new Error(`Codex ${server} turn_ended failed`, { cause: result });
      });
      const results = await Promise.allSettled([...hooks, bridge?.endTurn(turn)]);
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length > 0)
        throw new AggregateError(errors, "Failed to end Codex desktop tool turn");
    }

    function handleNotification(method: string, params: unknown): void {
      if (disposed || (method !== "turn/started" && method !== "turn/completed")) return;
      try {
        const notification = TurnNotificationSchema.parse(params);
        const sessionId = notification.threadId;
        if (method === "turn/started") {
          const turnId = z.string().parse(notification.turn.id);
          activeTurns.set(sessionId, turnId);
          return;
        }
        const turnId = notification.turn.id ?? activeTurns.get(sessionId);
        if (turnId === undefined) throw new Error("Codex desktop cleanup is missing the turn id");
        if (activeTurns.get(sessionId) === turnId) activeTurns.delete(sessionId);
        const hookEvent = notification.turn.status === "interrupted" ? "Interrupt" : "Stop";
        const cleanup = finishTurn({ turn: { sessionId, turnId }, hookEvent })
          .catch((error) => {
            if (disposed)
              options.logger.debug(
                { err: error },
                "Desktop cleanup interrupted by session shutdown",
              );
            else
              options.logger.error(
                { err: error, sessionId, turnId },
                "Codex desktop turn cleanup failed",
              );
          })
          .finally(() => cleanups.delete(cleanup));
        cleanups.add(cleanup);
      } catch (error) {
        options.logger.error(
          { err: error, method },
          "Invalid Codex desktop lifecycle notification",
        );
      }
    }
    return {
      config,
      handleNotification,
      async dispose() {
        disposed = true;
        activeTurns.clear();
        await Promise.all([bridge?.dispose(), ...cleanups]);
      },
    };
  } catch (error) {
    try {
      await bridge?.dispose();
    } catch (cleanupError) {
      options.logger.error(
        { err: cleanupError, setupError: error },
        "Failed to release Codex desktop tools after initialization failed",
      );
    }
    throw error;
  }
}
