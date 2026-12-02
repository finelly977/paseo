import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { acquireCodexDesktopTools, resolveCodexDesktopCliPath } from "./desktop-tools.js";
import type { DesktopToolTurn, startCodexDesktopBridge } from "./desktop-tools-bridge.js";

const logger = createTestLogger();
const COMPUTER_PLUGIN = "computer-use@openai-bundled";
const CHROME_PLUGIN = "chrome@openai-bundled";
const CUA_PLUGIN = "unified-computer-use@openai-bundled";
const unusedClient = {
  async request(): Promise<unknown> {
    throw new Error("Unexpected desktop tool request");
  },
};

interface ToolRequest {
  method: string;
  params: unknown;
}

describe("Codex 独立桌面工具配置", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.toReversed()) await cleanup();
    cleanups.length = 0;
  });

  async function fixture(localVersion: string | null = "26.908.40834") {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-desktop-tools-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const pluginPath = path.join(
      home,
      "plugins/cache/openai-bundled/unified-computer-use/26.908.40834/.mcp.json",
    );
    const moduleDirectory = path.join(home, "node_modules");
    const sdkPath = path.join(moduleDirectory, "@oai/sky");
    const codexCliPath = path.join(home, "codex.exe");
    const nodeReplPath = path.join(home, "node_repl.exe");
    const chromePluginPath = path.join(home, "plugins/cache/openai-bundled/chrome/latest");
    const browserServicePath = path.join(chromePluginPath, "scripts/browser-service.mjs");
    const installScriptPath = path.join(chromePluginPath, "scripts/installManifest.mjs");
    const helperName =
      process.arch === "arm64" ? "codex-computer-use-arm64.exe" : "codex-computer-use.exe";
    const files = [
      codexCliPath,
      nodeReplPath,
      browserServicePath,
      installScriptPath,
      path.join(sdkPath, "package.json"),
      path.join(sdkPath, "bin/windows", helperName),
      path.join(
        sdkPath,
        "dist/project/cua/sky_js/src/targets/windows/internal/helper_transport.js",
      ),
    ];
    for (const file of files) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "");
    }
    const env = {
      CODEX_HOME: home,
      NODE_REPL_NODE_MODULE_DIRS: moduleDirectory,
      NODE_REPL_NODE_PATH: process.execPath,
      NODE_REPL_TRUSTED_SERVICES: '{"browser":"@oai/browser-desktop/service"}',
      SKY_CUA_NATIVE_PIPE: "1",
      SKY_CUA_NATIVE_PIPE_DIRECTORY: "old-app-pipe",
      BROWSER_USE_AVAILABLE_BACKENDS: "chrome,iab",
      BROWSER_USE_CODEX_APP_VERSION: "26.908.40834",
      CODEX_CLI_PATH: codexCliPath,
    };
    const cua = {
      command: "node.exe",
      args: ["cua-repl.mjs"],
      enabled: true,
      enabled_tools: ["js", "js_reset", "turn_ended"],
      startup_timeout_sec: 120,
      env: { ...env, CUA_REPL_ENABLED_SURFACES: "browser" },
    };
    async function writePlugin() {
      await mkdir(path.dirname(pluginPath), { recursive: true });
      await writeFile(pluginPath, JSON.stringify({ mcpServers: { cua_repl: cua } }));
    }
    await writePlugin();
    const configuration = {
      plugins: {
        [COMPUTER_PLUGIN]: { enabled: true },
        [CHROME_PLUGIN]: { enabled: true },
        [CUA_PLUGIN]: { enabled: true },
      },
      mcp_servers: { node_repl: { command: nodeReplPath, enabled: true, env } },
    };
    const installedPlugin = {
      id: CUA_PLUGIN,
      installed: true,
      localVersion,
    };
    const catalog = { marketplaces: [{ name: "openai-bundled", plugins: [installedPlugin] }] };
    const starts: Parameters<typeof startCodexDesktopBridge>[0][] = [];
    const endedTurns: DesktopToolTurn[] = [];
    const requests: ToolRequest[] = [];
    const nativeHostInstalls: Array<{
      installScriptPath: string;
      runtimePaths: Record<string, string>;
    }> = [];
    let stops = 0;
    const options = {
      platform: "win32" as const,
      configuration,
      overrides: {},
      logger,
      runtimeDirectory: path.join(home, "paseo-runtime"),
      inheritedEnvironment: {},
      async resolveSystemProxy() {
        return null;
      },
      client: {
        async request(method: string, params: unknown) {
          requests.push({ method, params });
          if (method === "config/read") return { config: configuration };
          if (method === "plugin/list") return catalog;
          if (method === "mcpServer/tool/call") return { content: [], isError: false };
          throw new Error(`Unexpected request: ${method}`);
        },
      },
      async installChromeNativeHost(script: string, runtimePaths: Record<string, string>) {
        nativeHostInstalls.push({ installScriptPath: script, runtimePaths });
      },
      async startBridge(input: Parameters<typeof startCodexDesktopBridge>[0]) {
        starts.push(input);
        return {
          pipePath: "paseo-owned-pipe",
          async endTurn(turn: DesktopToolTurn) {
            endedTurns.push(turn);
          },
          async dispose() {
            stops++;
          },
        };
      },
    };
    async function acquire() {
      const tools = await acquireCodexDesktopTools(options);
      if (tools === null) throw new Error("Expected managed desktop tools");
      cleanups.push(() => tools.dispose());
      return tools;
    }
    return {
      home,
      pluginPath,
      sdkPath,
      codexCliPath,
      nodeReplPath,
      browserServicePath,
      installScriptPath,
      configuration,
      installedPlugin,
      catalog,
      cua,
      writePlugin,
      options,
      acquire,
      starts,
      requests,
      endedTurns,
      nativeHostInstalls,
      stopCount: () => stops,
    };
  }

  test("App 版本已过期时按 Codex 登记的本地插件版本读取统一工具，不拼接旧版目录", async () => {
    const f = await fixture();
    f.configuration.mcp_servers.node_repl.env.BROWSER_USE_CODEX_APP_VERSION = "26.907.11111";

    const tools = await f.acquire();
    expect(tools.config["mcp_servers.cua_repl"]).toMatchObject({
      args: f.cua.args,
      env: { BROWSER_USE_CODEX_APP_VERSION: "26.908.40834" },
    });
    expect(f.requests).toEqual([
      {
        method: "plugin/list",
        params: { forceRefetch: false, marketplaceKinds: ["local"] },
      },
    ]);
    expect(f.configuration.mcp_servers.node_repl.env.BROWSER_USE_CODEX_APP_VERSION).toBe(
      "26.907.11111",
    );
  });

  test("本地保留多个插件版本时只读取 Codex 登记的版本，不猜测最新目录", async () => {
    const f = await fixture("26.907.11111");
    const registeredPath = path.join(
      f.home,
      "plugins/cache/openai-bundled/unified-computer-use/26.907.11111/.mcp.json",
    );
    await mkdir(path.dirname(registeredPath), { recursive: true });
    await writeFile(
      registeredPath,
      JSON.stringify({ mcpServers: { cua_repl: { ...f.cua, args: ["registered-cua.mjs"] } } }),
    );

    const tools = await f.acquire();
    expect(tools.config["mcp_servers.cua_repl"]).toMatchObject({ args: ["registered-cua.mjs"] });
  });

  test.each(["未登记", "未安装"])("统一插件%s时明确失败，不使用残留缓存", async (state) => {
    const f = await fixture();
    if (state === "未登记") f.catalog.marketplaces = [];
    else f.installedPlugin.installed = false;

    await expect(f.acquire()).rejects.toThrow("未找到已安装的 Codex 统一桌面工具插件");
    expect(f.stopCount()).toBe(1);
  });

  test.each([null, "", "../26.908.40834"])(
    "本地版本无效（%s）时不回退到旧 App 版本",
    async (version) => {
      const f = await fixture(version);
      await expect(f.acquire()).rejects.toThrow("Codex 统一桌面工具插件的本地版本无效");
      expect(f.stopCount()).toBe(1);
    },
  );

  test("登记版本缺少配置时显示可恢复错误，不改用其他缓存版本", async () => {
    const f = await fixture("26.909.11111");
    await expect(f.acquire()).rejects.toThrow(
      "Codex 统一桌面工具插件（26.909.11111）的配置文件缺失，请在 Codex App 中重新安装插件后重试",
    );
    expect(f.stopCount()).toBe(1);
  });

  test("已登记插件配置损坏时保留解析错误并释放宿主", async () => {
    const f = await fixture();
    await writeFile(f.pluginPath, "not-json");
    await expect(f.acquire()).rejects.toThrow(SyntaxError);
    expect(f.stopCount()).toBe(1);
  });

  test("本地插件目录读取失败时保留原始错误，不隐藏失败", async () => {
    const f = await fixture();
    const error = new Error("本地插件目录不可读取");
    f.options.client = {
      async request() {
        throw error;
      },
    };
    await expect(f.acquire()).rejects.toBe(error);
    expect(f.stopCount()).toBe(1);
  });

  test("未启用统一插件时不请求插件目录，继续使用已有 Node REPL", async () => {
    const f = await fixture();
    f.configuration.plugins[CUA_PLUGIN].enabled = false;
    const tools = await f.acquire();
    expect(tools.config["mcp_servers.node_repl.env"]).toMatchObject({
      SKY_CUA_NATIVE_PIPE_DIRECTORY: "paseo-owned-pipe",
    });
    expect(tools.config).not.toHaveProperty("mcp_servers.cua_repl");
    expect(f.requests).toEqual([]);
  });

  test("Codex 更新后从当前 npm 启动器解析新的原生 CLI，不沿用失效的哈希路径", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-codex-cli-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const launcher = path.join(home, "bin", "codex.cmd");
    const nativeCli = path.join(
      home,
      "bin",
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      process.arch === "arm64" ? "codex-win32-arm64" : "codex-win32-x64",
      "vendor",
      process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
      "bin",
      "codex.exe",
    );
    await mkdir(path.dirname(nativeCli), { recursive: true });
    await Promise.all([writeFile(launcher, ""), writeFile(nativeCli, "")]);

    await expect(
      resolveCodexDesktopCliPath({
        launchCommand: launcher,
        configuredPath: path.join(home, "Codex", "bin", "old-hash", "codex.exe"),
        platform: "win32",
        arch: process.arch,
      }),
    ).resolves.toBe(nativeCli);
  });

  test("Codex App 更新后重新解析整组桌面运行时路径，不沿用已删除的哈希目录", async () => {
    const f = await fixture();
    const runtimeRoot = path.join(f.home, "runtimes", "cua_node");
    const oldBin = path.join(runtimeRoot, "old-runtime", "bin");
    const currentDirectory = path.join(runtimeRoot, "current-runtime");
    const currentBin = path.join(currentDirectory, "bin");
    const currentModules = path.join(currentBin, "node_modules");
    const currentNode = path.join(currentBin, "node.exe");
    const currentRepl = path.join(currentBin, "node_repl.exe");
    const helperName =
      process.arch === "arm64" ? "codex-computer-use-arm64.exe" : "codex-computer-use.exe";
    const currentFiles = [
      currentNode,
      currentRepl,
      path.join(currentModules, "@oai/sky/package.json"),
      path.join(currentModules, "@oai/sky/bin/windows", helperName),
      path.join(
        currentModules,
        "@oai/sky/dist/project/cua/sky_js/src/targets/windows/internal/helper_transport.js",
      ),
    ];
    for (const file of currentFiles) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "");
    }
    await writeFile(
      path.join(currentDirectory, "manifest.json"),
      JSON.stringify({
        platform: "windows",
        arch: process.arch,
        node_path: "bin/node.exe",
        node_modules: "bin/node_modules",
        node_repl_path: "bin/node_repl.exe",
      }),
    );
    const staleNode = path.join(oldBin, "node.exe");
    const staleRepl = path.join(oldBin, "node_repl.exe");
    const staleModules = path.join(oldBin, "node_modules");
    const nodeServer = f.configuration.mcp_servers.node_repl;
    nodeServer.command = staleRepl;
    Object.assign(nodeServer.env, {
      NODE_REPL_NODE_PATH: staleNode,
      NODE_REPL_NODE_MODULE_DIRS: staleModules,
      NODE_REPL_TRUSTED_CODE_PATHS: `${f.home};${staleModules}`,
    });
    f.cua.command = staleRepl;
    Object.assign(f.cua.env, {
      NODE_REPL_NODE_PATH: staleNode,
      NODE_REPL_NODE_MODULE_DIRS: staleModules,
      NODE_REPL_TRUSTED_CODE_PATHS: `${f.home};${staleModules}`,
      CUA_REPL_ENABLED_SURFACES: "",
    });
    await f.writePlugin();

    const tools = await f.acquire();
    expect(tools.config).toMatchObject({
      "mcp_servers.node_repl.command": currentRepl,
      "mcp_servers.node_repl.env": {
        NODE_REPL_NODE_PATH: currentNode,
        NODE_REPL_NODE_MODULE_DIRS: currentModules,
        NODE_REPL_TRUSTED_CODE_PATHS: `${f.home};${currentModules}`,
      },
      "mcp_servers.cua_repl": {
        command: currentRepl,
        env: {
          NODE_REPL_NODE_PATH: currentNode,
          NODE_REPL_NODE_MODULE_DIRS: currentModules,
          NODE_REPL_TRUSTED_CODE_PATHS: `${f.home};${currentModules}`,
          CUA_REPL_ENABLED_SURFACES: "browser,computer",
        },
      },
    });
  });

  test.skipIf(process.platform !== "win32")(
    "用已注册的商店版运行时替换旧安装包路径，并让两个服务使用同一版本",
    async () => {
      const f = await fixture();
      const installed = path.join(
        f.home,
        "WindowsApps",
        "OpenAI.Codex_26.1111.9664.0_x64__2p2nqsd0c76g0",
      );
      const resources = path.join(installed, "app", "resources");
      const current = path.join(resources, "cua_node");
      const bin = path.join(current, "bin");
      const modules = path.join(bin, "node_modules");
      const cli = path.join(resources, "codex.exe");
      const helper =
        process.arch === "arm64" ? "codex-computer-use-arm64.exe" : "codex-computer-use.exe";
      for (const file of [
        cli,
        path.join(bin, "node.exe"),
        path.join(bin, "node_repl.exe"),
        path.join(modules, "@oai/sky/package.json"),
        path.join(modules, "@oai/sky/bin/windows", helper),
        path.join(
          modules,
          "@oai/sky/dist/project/cua/sky_js/src/targets/windows/internal/helper_transport.js",
        ),
      ]) {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "");
      }
      await writeFile(
        path.join(current, "manifest.json"),
        JSON.stringify({
          platform: "windows",
          arch: process.arch,
          node_path: "bin/node.exe",
          node_modules: "bin/node_modules",
          node_repl_path: "bin/node_repl.exe",
        }),
      );
      const staleResources = path.join(
        f.home,
        "WindowsApps",
        "OpenAI.Codex_26.1111.2228.0_x64__2p2nqsd0c76g0",
        "app",
        "resources",
      );
      const staleBin = path.join(staleResources, "cua_node", "bin");
      const staleModules = path.join(staleBin, "node_modules");
      for (const server of [f.configuration.mcp_servers.node_repl, f.cua]) {
        server.command = path.join(staleBin, "node_repl.exe");
        Object.assign(server.env, {
          NODE_REPL_NODE_PATH: path.join(staleBin, "node.exe"),
          NODE_REPL_NODE_MODULE_DIRS: staleModules,
          NODE_REPL_TRUSTED_CODE_PATHS: `${f.home};${staleModules};${path.dirname(staleBin)}`,
          CODEX_CLI_PATH: path.join(staleResources, "codex.exe"),
        });
      }
      await f.writePlugin();
      await expect(
        acquireCodexDesktopTools({
          ...f.options,
          async resolveStoreInstallLocation() {
            return null;
          },
        }),
      ).rejects.toThrow("未找到当前注册的 Codex 商店版");
      expect(f.nativeHostInstalls).toHaveLength(0);
      let lookups = 0;
      const tools = await acquireCodexDesktopTools({
        ...f.options,
        async resolveStoreInstallLocation() {
          lookups++;
          return installed;
        },
      });
      try {
        const env = {
          NODE_REPL_NODE_PATH: path.join(bin, "node.exe"),
          NODE_REPL_NODE_MODULE_DIRS: modules,
          NODE_REPL_TRUSTED_CODE_PATHS: `${f.home};${modules};${current}`,
        };
        expect(tools?.config).toMatchObject({
          "mcp_servers.node_repl.command": path.join(bin, "node_repl.exe"),
          "mcp_servers.node_repl.env": env,
          "mcp_servers.cua_repl": { command: path.join(bin, "node_repl.exe"), env },
        });
        expect(f.nativeHostInstalls[0].runtimePaths.nodePath).toBe(path.join(bin, "node.exe"));
        expect(lookups).toBe(1);
      } finally {
        await tools?.dispose();
      }
    },
  );

  test("会话独立接管管道，保留工具限制且不修改官方配置文件", async () => {
    const f = await fixture();
    const original = await readFile(f.pluginPath, "utf8");
    const first = await f.acquire();
    const second = await f.acquire();
    expect(f.starts).toHaveLength(1);
    expect(first.config).toMatchObject({
      "mcp_servers.node_repl.env": {
        SKY_CUA_NATIVE_PIPE_DIRECTORY: "paseo-owned-pipe",
        BROWSER_USE_AVAILABLE_BACKENDS: "chrome",
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({
          browser: f.browserServicePath,
          sky: "@oai/sky/service",
        }),
      },
      "mcp_servers.cua_repl": {
        enabled_tools: ["js", "js_reset", "turn_ended"],
        startup_timeout_sec: 120,
        env: {
          CUA_REPL_ENABLED_SURFACES: "browser,computer",
          SKY_CUA_NATIVE_PIPE_DIRECTORY: "paseo-owned-pipe",
          BROWSER_USE_AVAILABLE_BACKENDS: "chrome",
        },
      },
      "plugins.unified-computer-use@openai-bundled.mcp_servers.cua_repl.enabled": false,
    });
    expect(await readFile(f.pluginPath, "utf8")).toBe(original);
    const desktopEnv = first.config["mcp_servers.node_repl.env"] as Record<string, string>;
    expect(f.nativeHostInstalls).toEqual([
      {
        installScriptPath: f.installScriptPath,
        runtimePaths: {
          codexCliPath: desktopEnv.CODEX_CLI_PATH,
          nodePath: process.execPath,
          nodeReplPath: f.nodeReplPath,
        },
      },
    ]);
    expect(f.configuration.mcp_servers.node_repl.env.SKY_CUA_NATIVE_PIPE_DIRECTORY).toBe(
      "old-app-pipe",
    );
    await first.dispose();
    expect(f.stopCount()).toBe(0);
    await second.dispose();
    await second.dispose();
    expect(f.stopCount()).toBe(1);
  });

  test("桌面工具认证使用独立启动器，不受会话自定义模型服务商影响", async () => {
    const f = await fixture();
    const tools = await f.acquire();
    const env = tools.config["mcp_servers.node_repl.env"] as Record<string, string>;

    expect(path.extname(env.CODEX_CLI_PATH).toLowerCase()).toBe(".cmd");
    expect(await readFile(env.CODEX_CLI_PATH, "utf8")).toBe(
      `@echo off\r\n"${f.codexCliPath}" -c model_provider="openai" %*\r\n`,
    );
    expect(f.configuration.mcp_servers.node_repl.env.CODEX_CLI_PATH).toBe(f.codexCliPath);
    expect(f.nativeHostInstalls[0]?.runtimePaths.codexCliPath).toBe(env.CODEX_CLI_PATH);
  });

  test("桌面工具认证自动沿用 Windows 系统代理", async () => {
    const f = await fixture();
    f.options.resolveSystemProxy = async () => ({
      http: "http://127.0.0.1:10808",
      https: "http://127.0.0.1:10808",
    });

    const tools = await f.acquire();
    expect(tools.config).toMatchObject({
      "mcp_servers.node_repl.env": {
        HTTP_PROXY: "http://127.0.0.1:10808",
        HTTPS_PROXY: "http://127.0.0.1:10808",
      },
      "mcp_servers.cua_repl": {
        env: {
          HTTP_PROXY: "http://127.0.0.1:10808",
          HTTPS_PROXY: "http://127.0.0.1:10808",
        },
      },
    });
  });

  test("用户显式配置的代理优先于 Windows 系统代理", async () => {
    const f = await fixture();
    f.configuration.mcp_servers.node_repl.env.HTTP_PROXY = "http://127.0.0.1:2080";
    f.configuration.mcp_servers.node_repl.env.HTTPS_PROXY = "http://127.0.0.1:2080";
    f.options.resolveSystemProxy = async () => {
      throw new Error("显式代理存在时不应读取系统代理");
    };

    const tools = await f.acquire();
    expect(tools.config).toMatchObject({
      "mcp_servers.node_repl.env": {
        HTTP_PROXY: "http://127.0.0.1:2080",
        HTTPS_PROXY: "http://127.0.0.1:2080",
      },
      "mcp_servers.cua_repl": {
        env: {
          HTTP_PROXY: "http://127.0.0.1:2080",
          HTTPS_PROXY: "http://127.0.0.1:2080",
        },
      },
    });
  });

  test("会话启动时修复 Codex 与 Chrome 更新后失效的运行路径", async () => {
    const f = await fixture();
    const launcher = path.join(f.home, "npm", "codex.cmd");
    const nativeCli = path.join(
      f.home,
      "npm",
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      process.arch === "arm64" ? "codex-win32-arm64" : "codex-win32-x64",
      "vendor",
      process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
      "bin",
      "codex.exe",
    );
    await mkdir(path.dirname(nativeCli), { recursive: true });
    await Promise.all([writeFile(launcher, ""), writeFile(nativeCli, "")]);
    f.configuration.mcp_servers.node_repl.env.CODEX_CLI_PATH = path.join(
      f.home,
      "Codex/bin/removed-hash/codex.exe",
    );
    f.configuration.mcp_servers.node_repl.env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify({
      browser: path.join(f.home, "plugins/cache/openai-bundled/browser/removed/service.mjs"),
    });
    f.options.codexLaunchCommand = launcher;

    const tools = await f.acquire();
    const desktopEnv = tools.config["mcp_servers.node_repl.env"] as Record<string, string>;
    const desktopCliPath = desktopEnv.CODEX_CLI_PATH;

    expect(tools.config).toMatchObject({
      "mcp_servers.node_repl.env": {
        CODEX_CLI_PATH: desktopCliPath,
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({
          browser: f.browserServicePath,
          sky: "@oai/sky/service",
        }),
      },
      "mcp_servers.cua_repl": {
        env: {
          CODEX_CLI_PATH: desktopCliPath,
          NODE_REPL_TRUSTED_SERVICES: JSON.stringify({
            browser: f.browserServicePath,
            sky: "@oai/sky/service",
          }),
        },
      },
    });
    expect(await readFile(desktopCliPath, "utf8")).toBe(
      `@echo off\r\n"${nativeCli}" -c model_provider="openai" %*\r\n`,
    );
    expect(f.nativeHostInstalls[0]?.runtimePaths.codexCliPath).toBe(desktopCliPath);
  });

  test("Chrome 原生宿主注册失败会明确报错，并允许下次启动重试", async () => {
    const f = await fixture();
    let attempts = 0;
    f.options.installChromeNativeHost = async () => {
      attempts++;
      if (attempts === 1) throw new Error("注册失败");
    };

    await expect(f.acquire()).rejects.toThrow("注册失败");
    expect(f.starts).toHaveLength(0);
    await f.acquire();
    expect(attempts).toBe(2);
  });

  test.each(["linux", "darwin"] as const)("%s 不启用 Windows 桌面组件", async (platform) => {
    await expect(
      acquireCodexDesktopTools({
        platform,
        configuration: {},
        overrides: {},
        logger,
        client: unusedClient,
      }),
    ).resolves.toBeNull();
  });

  test.each([
    {
      name: "插件关闭",
      configuration: {
        plugins: { [COMPUTER_PLUGIN]: { enabled: false }, [CHROME_PLUGIN]: { enabled: false } },
      },
    },
    { name: "没有桌面 MCP", configuration: {} },
    {
      name: "用户禁用 Node REPL",
      configuration: { mcp_servers: { node_repl: { enabled: false } } },
    },
    {
      name: "非 App 原生管道配置",
      configuration: { mcp_servers: { node_repl: { command: "custom-node", env: {} } } },
    },
  ])("$name 时保留现有启动方式", async ({ configuration }) => {
    await expect(
      acquireCodexDesktopTools({
        platform: "win32",
        configuration,
        overrides: {},
        logger,
        client: unusedClient,
      }),
    ).resolves.toBeNull();
  });

  test("未知界面类型明确报错且释放已创建的宿主", async () => {
    const f = await fixture();
    f.cua.env.CUA_REPL_ENABLED_SURFACES = "unexpected";
    await f.writePlugin();
    await expect(f.acquire()).rejects.toThrow("surface");
    expect(f.stopCount()).toBe(1);
  });

  test.each([
    { "mcp_servers.node_repl.env.SKY_CUA_NATIVE_PIPE_DIRECTORY": "用户管道" },
    { "mcp_servers.cua_repl": { enabled: false } },
    { mcp_servers: { node_repl: { command: "user-runtime" } } },
    { mcp_servers: { cua_repl: { enabled: false } } },
    { ["plugins." + COMPUTER_PLUGIN + ".enabled"]: false },
    { plugins: { [CHROME_PLUGIN]: { enabled: false } } },
  ])("不覆盖用户显式提供的会话配置 %j", async (overrides) => {
    await expect(
      acquireCodexDesktopTools({
        platform: "win32",
        configuration: {},
        overrides,
        logger,
        client: unusedClient,
      }),
    ).resolves.toBeNull();
  });

  test("不把用户关闭的统一插件服务重新注册为启用的全局服务", async () => {
    const f = await fixture();
    const configuration = {
      ...f.configuration,
      plugins: {
        ...f.configuration.plugins,
        [CUA_PLUGIN]: { enabled: true, mcp_servers: { cua_repl: { enabled: false } } },
      },
    };
    await expect(acquireCodexDesktopTools({ ...f.options, configuration })).resolves.toBeNull();
    expect(f.starts).toHaveLength(0);
  });

  test("仅启用 Chrome 时不启动桌面控制组件且不提供内置浏览器", async () => {
    const f = await fixture();
    f.configuration.plugins[COMPUTER_PLUGIN].enabled = false;
    const tools = await f.acquire();
    expect(f.starts).toHaveLength(0);
    expect(tools.config).toMatchObject({
      "mcp_servers.node_repl.env": {
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ browser: f.browserServicePath }),
        BROWSER_USE_AVAILABLE_BACKENDS: "chrome",
      },
      "mcp_servers.cua_repl": { env: { CUA_REPL_ENABLED_SURFACES: "browser" } },
    });
  });

  test("仅启用 Computer Use 时提供原生应用界面而不启用浏览器", async () => {
    const f = await fixture();
    f.configuration.plugins[CHROME_PLUGIN].enabled = false;
    const tools = await f.acquire();
    expect(tools.config).toMatchObject({
      "mcp_servers.node_repl.env": {
        NODE_REPL_TRUSTED_SERVICES: '{"sky":"@oai/sky/service"}',
        BROWSER_USE_AVAILABLE_BACKENDS: "",
      },
      "mcp_servers.cua_repl": { enabled: true, env: { CUA_REPL_ENABLED_SURFACES: "computer" } },
    });
    expect(f.nativeHostInstalls).toHaveLength(0);
  });

  test("按运行时声明的目录顺序定位 SDK，不假定它总在第一项", async () => {
    const f = await fixture();
    const env = f.configuration.mcp_servers.node_repl.env;
    env.NODE_REPL_NODE_MODULE_DIRS =
      path.join(f.home, "other-node-modules") + ";" + env.NODE_REPL_NODE_MODULE_DIRS;
    await f.acquire();
    expect(f.starts).toHaveLength(1);
  });

  test("缺失 SDK 时明确失败，不留下监听服务", async () => {
    const f = await fixture();
    f.configuration.mcp_servers.node_repl.env.NODE_REPL_NODE_MODULE_DIRS = path.join(
      f.home,
      "missing-runtime",
    );
    await expect(f.acquire()).rejects.toThrow("未找到 Codex Computer Use SDK");
    expect(f.starts).toHaveLength(0);
  });

  test("非法受信任服务配置不回退为空对象，且不启动宿主", async () => {
    const f = await fixture();
    f.configuration.mcp_servers.node_repl.env.NODE_REPL_TRUSTED_SERVICES = "not-json";
    await expect(f.acquire()).rejects.toThrow(SyntaxError);
    expect(f.stopCount()).toBe(0);
  });

  test("不重新提交 config/read 的归一化空值，避免破坏 Codex 的 TOML 解析", async () => {
    const f = await fixture();
    const configuration = {
      ...f.configuration,
      mcp_servers: {
        node_repl: {
          ...f.configuration.mcp_servers.node_repl,
          tool_timeout_sec: null,
          enabled_tools: null,
        },
      },
    };
    const tools = await acquireCodexDesktopTools({ ...f.options, configuration });
    if (tools === null) throw new Error("Expected managed desktop tools");
    cleanups.push(() => tools.dispose());
    expect(Object.keys(tools.config)).toEqual([
      "mcp_servers.node_repl.command",
      "mcp_servers.node_repl.env",
      "plugins.unified-computer-use@openai-bundled.mcp_servers.cua_repl.enabled",
      "mcp_servers.cua_repl",
    ]);
  });

  test("停止回合时调用官方清理工具，并按回合释放原生组件", async () => {
    const f = await fixture();
    const tools = await f.acquire();
    tools.handleNotification("turn/started", { threadId: "thread", turn: { id: "turn" } });
    tools.handleNotification("turn/completed", {
      threadId: "thread",
      turn: { id: "turn", status: "interrupted" },
    });
    await tools.dispose();
    expect(f.requests).toEqual([
      {
        method: "plugin/list",
        params: { forceRefetch: false, marketplaceKinds: ["local"] },
      },
      ...["node_repl", "cua_repl"].map((server) => ({
        method: "mcpServer/tool/call",
        params: {
          threadId: "thread",
          server,
          tool: "turn_ended",
          arguments: {
            hook_event_name: "Interrupt",
            session_id: "thread",
            turn_id: "turn",
          },
        },
      })),
    ]);
    expect(f.endedTurns).toEqual([{ sessionId: "thread", turnId: "turn" }]);
  });

  test("兼容新版拆分布局：browser 插件提供 browser-service.mjs，chrome 插件提供 installManifest.mjs，且忽略禁用的无 env cua_repl 占位", async () => {
    const f = await fixture("26.1120.50957");
    // 移除 chrome/latest 里的旧版 browser-service.mjs，并放一个陈旧版本在 chrome/26.900.1 中验证不会误选旧版。
    await rm(f.browserServicePath, { force: true });
    const staleChromeBrowserService = path.join(
      f.home,
      "plugins/cache/openai-bundled/chrome/26.900.1/scripts/browser-service.mjs",
    );
    const oldBrowserService = path.join(
      f.home,
      "plugins/cache/openai-bundled/browser/26.1117.41037/scripts/browser-service.mjs",
    );
    const currentBrowserService = path.join(
      f.home,
      "plugins/cache/openai-bundled/browser/26.1120.50957/scripts/browser-service.mjs",
    );
    const unifiedPlaceholderPath = path.join(
      f.home,
      "plugins/cache/openai-bundled/unified-computer-use/26.1120.50957/.mcp.json",
    );
    for (const file of [staleChromeBrowserService, oldBrowserService, currentBrowserService]) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "");
    }
    await mkdir(path.dirname(unifiedPlaceholderPath), { recursive: true });
    await writeFile(
      unifiedPlaceholderPath,
      JSON.stringify({
        mcpServers: {
          cua_repl: {
            command: "node",
            args: [],
            enabled: false,
            enabled_tools: ["js", "js_reset", "turn_ended"],
          },
        },
      }),
    );

    const tools = await f.acquire();
    expect(tools.config["mcp_servers.node_repl.env"]).toMatchObject({
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({
        browser: currentBrowserService,
        sky: "@oai/sky/service",
      }),
    });
    expect(
      tools.config["plugins.unified-computer-use@openai-bundled.mcp_servers.cua_repl.enabled"],
    ).toBe(false);
    expect(tools.config).not.toHaveProperty("mcp_servers.cua_repl");
    expect(f.nativeHostInstalls).toHaveLength(1);
    expect(f.nativeHostInstalls[0]?.installScriptPath).toBe(f.installScriptPath);

    tools.handleNotification("turn/started", { threadId: "thread-split", turn: { id: "turn-1" } });
    tools.handleNotification("turn/completed", {
      threadId: "thread-split",
      turn: { id: "turn-1", status: "completed" },
    });
    await tools.dispose();
    expect(
      f.requests.filter((request) => request.method === "mcpServer/tool/call").map((r) => r.params),
    ).toEqual([
      {
        threadId: "thread-split",
        server: "node_repl",
        tool: "turn_ended",
        arguments: {
          hook_event_name: "Stop",
          session_id: "thread-split",
          turn_id: "turn-1",
        },
      },
    ]);
  });

  test("缺少 browser-service.mjs 时明确提示未找到 Codex Chrome 插件运行时", async () => {
    const f = await fixture();
    await rm(f.browserServicePath, { force: true });
    await expect(f.acquire()).rejects.toThrow("未找到 Codex Chrome 插件运行时");
    expect(f.starts).toHaveLength(0);
  });
});
