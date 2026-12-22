import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MutableDaemonConfigSchema, OrchestrationPresetSchema } from "@getpaseo/protocol/messages";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { loadPersistedConfig } from "../../persisted-config.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createProviderSnapshotManagerStub } from "../../test-utils/session-stubs.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { buildPrimaryOrchestrationPrompt } from "../orchestration-presets.js";
import { createPaseoToolCatalog } from "./paseo-tools.js";

const workers = [{ name: "评审", provider: "agy" }];
const team = OrchestrationPresetSchema.parse({
  id: "team",
  name: "工程组",
  description: "开发与评审",
  workflowPrompt: "先评审",
  primary: {
    provider: "codex",
    model: "custom",
    modeId: "auto",
    thinkingOptionId: "high",
    featureValues: { fast: true },
    codexProviderInjectionId: "local",
    rolePrompt: "主持",
  },
  workers: [{ ...workers[0], id: "review" }],
});
const other = {
  ...team,
  id: "other",
  name: "设计组",
  primary: { provider: "agy", rolePrompt: "" },
};

async function setup(scope: "plain" | "active" | "worker" | "top" | "readonly" = "plain") {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-orchestration-tools-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const logger = createTestLogger();
  const store = new DaemonConfigStore(
    cwd,
    MutableDaemonConfigSchema.parse({
      relay: { enabled: false },
      mcp: { injectIntoAgents: false },
      orchestrationPresets: [team, other],
      codexProviderInjections: [
        { id: "local", name: "本地", modelProvider: "test", definition: { name: "test" } },
      ],
    }),
  );
  const agentStorage = new AgentStorage(join(cwd, "agents"), logger);
  const agentManager = new AgentManager({
    clients: createTestAgentClients(),
    registry: agentStorage,
    logger,
    resolveOrchestrationPreset: (id) => store.get().orchestrationPresets?.find((p) => p.id === id),
  });
  const caller = await agentManager.createAgent(
    {
      provider: "codex",
      cwd,
      orchestrationPresetId: scope === "active" || scope === "worker" ? team.id : undefined,
      orchestrationRoleId: scope === "worker" ? "review" : undefined,
    },
    undefined,
    { workspaceId: "workspace" },
  );
  onTestFinished(() => agentManager.closeAgent(caller.id));
  const setPreset = vi.spyOn(agentManager, "setOrchestrationPreset");
  const providers = createProviderSnapshotManagerStub();
  providers.listProviders.mockResolvedValue([
    { provider: "codex", enabled: true, status: "ready", modes: [{ id: "auto", label: "自动" }] },
    { provider: "agy", enabled: true, status: "ready" },
    { provider: "opencode", enabled: true, status: "ready" },
  ]);
  const catalog = createPaseoToolCatalog({
    agentManager,
    agentStorage,
    logger,
    callerAgentId: scope === "top" ? undefined : caller.id,
    daemonConfigStore: scope === "readonly" ? { get: () => store.get() } : store,
    providerSnapshotManager: providers.manager,
  });
  async function call(name: string, args: Record<string, unknown>) {
    const result = await catalog.executeTool(name, args);
    return result.structuredContent;
  }
  return { call, store, providers, setPreset, caller, agentStorage, cwd };
}

describe("创建编排", () => {
  it("继承主提供方，生成不重复的 ID，拆分模型路径，合并功能设置并在保存后启用", async () => {
    const { call, store, providers, caller, setPreset, cwd } = await setup();
    const changed = vi.fn();
    store.onChange(changed);
    const result = await call("create_orchestration", {
      name: " Team ",
      primary: { rolePrompt: "主控", features: { fast: true } },
      workers: [
        {
          name: "Code Review",
          provider: "opencode/anthropic/claude",
          model: "anthropic/claude",
          features: { edit: { auto: false } },
          featureValues: { edit: { auto: false }, read: true },
        },
        { name: "Code Review", provider: "codex/gpt-5.4", workspaceStrategy: "worktree" },
        { name: "Code Review", provider: "agy" },
        { name: "中文", provider: "agy" },
      ],
      activate: true,
    });
    const preset = OrchestrationPresetSchema.parse({
      id: "team-2",
      name: "Team",
      primary: { provider: "codex", rolePrompt: "主控", featureValues: { fast: true } },
      workers: [
        {
          id: "code-review",
          name: "Code Review",
          provider: "opencode",
          model: "anthropic/claude",
          featureValues: { edit: { auto: false }, read: true },
        },
        {
          id: "code-review-2",
          name: "Code Review",
          provider: "codex",
          model: "gpt-5.4",
          workspaceStrategy: "worktree",
        },
        { id: "code-review-3", name: "Code Review", provider: "agy" },
        { id: "worker-4", name: "中文", provider: "agy" },
      ],
    });
    expect(result).toEqual({
      preset,
      activated: true,
      instructions: buildPrimaryOrchestrationPrompt(preset),
    });
    expect(loadPersistedConfig(cwd).daemon?.orchestrationPresets).toEqual([team, other, preset]);
    expect(changed).toHaveBeenCalledBefore(setPreset);
    expect(setPreset).toHaveBeenCalledWith(caller.id, preset.id);
    expect(providers.listModels).toHaveBeenCalledWith({ provider: "opencode", wait: false });
    expect(await call("list_orchestrations", {})).toMatchObject({ activePresetId: preset.id });
  });

  it.each([
    ["plain", "agy", /agy.*codex/],
    ["worker", "codex", /辅角色/],
    ["top", "codex", /智能体会话/],
  ] as const)("无法启用时仍保存编排：%s", async (scope, provider, reason) => {
    const { call, store, setPreset } = await setup(scope);
    const result = await call("create_orchestration", {
      name: "新编排",
      primary: { provider },
      workers,
      activate: true,
    });
    const preset = store.get().orchestrationPresets?.at(-1);
    expect(preset).toMatchObject({ id: expect.stringMatching(/^orch_/), name: "新编排" });
    expect(result).toEqual({
      preset,
      activated: false,
      activationNote: expect.stringMatching(reason),
    });
    expect(setPreset).not.toHaveBeenCalled();
  });

  it("顶层调用没有当前编排，创建时必须指定主提供方", async () => {
    const { call } = await setup("top");
    expect(await call("list_orchestrations", {})).toMatchObject({ activePresetId: null });
    await expect(call("create_orchestration", { name: "组", workers })).rejects.toThrow(
      "primary.provider",
    );
  });

  it.each([
    [{ id: " team " }, /ID 重复.*team/],
    [{ id: " " }, /ID/],
    [{ name: " " }, /名称/],
    [{ workers: [] }, /至少/],
    [
      {
        workers: [
          { ...workers[0], id: "r" },
          { ...workers[0], id: " r " },
        ],
      },
      /ID 重复.*r/,
    ],
    [{ workers: [{ ...workers[0], id: " " }] }, /ID/],
    [{ workers: [{ name: "开发", provider: "openai" }] }, /openai.*codex.*agy/],
    [{ primary: { modeId: "wrong" } }, /wrong.*auto/],
    [{ workers: [{ ...workers[0], codexProviderInjectionId: "local" }] }, /codex/],
    [{ primary: { codexProviderInjectionId: "bad" } }, /bad.*local.*本地/],
    [{ primary: { provider: "codex/a", model: "b" } }, /模型.*冲突/],
    [{ primary: { featureValues: { fast: false }, features: { fast: true } } }, /fast.*冲突/],
  ] as const)("无效设置不写入：%j", async (fields, error) => {
    const { call, store } = await setup();
    await expect(call("create_orchestration", { name: "组", workers, ...fields })).rejects.toThrow(
      error,
    );
    expect(store.get().orchestrationPresets).toEqual([team, other]);
  });

  it("未就绪的提供方、缓存外模型及不匹配的思考选项只提醒，按别名匹配并跳过注入模型", async () => {
    const { call, providers, store } = await setup();
    providers.listProviders.mockResolvedValue([
      { provider: "codex", enabled: true, status: "ready" },
      { provider: "agy", enabled: false, status: "unavailable" },
      { provider: "opencode", enabled: true, status: "loading" },
    ]);
    const model = {
      provider: "codex",
      id: "gpt",
      alias: "default",
      label: "GPT",
      thinkingOptions: [{ id: "low", label: "低" }],
    };
    providers.listModels.mockResolvedValue([model]);
    const result = await call("create_orchestration", {
      name: "组",
      primary: { model: "default", thinkingOptionId: "max" },
      workers: [
        ...workers,
        { name: "编写", provider: "opencode", modeId: "custom" },
        { name: "审查", provider: "codex/unknown" },
        { name: "注入", provider: "codex/injected", codexProviderInjectionId: "local" },
      ],
    });
    expect(result).toMatchObject({
      activated: false,
      warnings: [
        expect.stringContaining("max"),
        expect.stringContaining("agy"),
        expect.stringContaining("opencode"),
        expect.stringContaining("unknown"),
      ],
    });
    expect(store.get().orchestrationPresets).toHaveLength(3);
  });

  it("可用提供方为空或模型缓存读取失败时仍保存", async () => {
    const { call, providers } = await setup();
    providers.listProviders.mockResolvedValue([]);
    providers.listModels.mockRejectedValue(new Error("缓存不可用"));
    expect(
      await call("create_orchestration", {
        name: "组",
        workers: [{ name: "开发", provider: "new/test" }],
      }),
    ).toMatchObject({ activated: false, preset: { primary: { provider: "codex" } } });
  });
});

describe("更新编排", () => {
  it("按名称部分更新，不移动编排；按 ID 清空字段并整体替换辅角色", async () => {
    const { call, store, setPreset, providers } = await setup("active");
    const updated = {
      ...team,
      name: "开发组",
      primary: { ...team.primary, rolePrompt: "分派任务" },
    };
    expect(
      await call("update_orchestration", {
        presetId: " 工程组 ",
        name: " 开发组 ",
        description: "  ",
        primary: { model: "  ", rolePrompt: "分派任务" },
      }),
    ).toEqual({
      preset: updated,
      activated: true,
      instructions: buildPrimaryOrchestrationPrompt(updated),
    });
    expect(store.get().orchestrationPresets).toEqual([updated, other]);
    expect(setPreset).not.toHaveBeenCalled();
    expect(providers.listModels).not.toHaveBeenCalled();

    const result = await call("update_orchestration", {
      presetId: team.id,
      description: null,
      workflowPrompt: null,
      primary: {
        model: null,
        modeId: null,
        thinkingOptionId: null,
        features: null,
        codexProviderInjectionId: null,
      },
      workers: [{ name: "Dev", provider: "codex/gpt", features: { fast: false } }],
    });
    const cleared = OrchestrationPresetSchema.parse({
      id: team.id,
      name: "开发组",
      primary: { provider: "codex", rolePrompt: "分派任务" },
      workers: [
        {
          id: "dev",
          name: "Dev",
          provider: "codex",
          model: "gpt",
          featureValues: { fast: false },
        },
      ],
    });
    expect(result).toEqual({
      preset: cleared,
      activated: true,
      instructions: buildPrimaryOrchestrationPrompt(cleared),
    });
    expect(store.get().orchestrationPresets).toEqual([cleared, other]);
  });

  it("主提供方改变时移除旧设置，保留角色定位并自动退出不匹配的会话", async () => {
    const { call, caller, agentStorage, setPreset, store } = await setup("active");
    const result = await call("update_orchestration", {
      presetId: team.id,
      primary: { provider: "agy" },
    });
    const updated = { ...team, primary: { provider: "agy", rolePrompt: "主持" } };
    expect(result).toEqual({
      preset: updated,
      activated: false,
      warnings: [expect.stringMatching(/agy.*codex.*自动退出/)],
    });
    expect(store.get().orchestrationPresets).toEqual([updated, other]);
    expect(setPreset).toHaveBeenCalledWith(caller.id, null);
    expect((await agentStorage.get(caller.id))?.config?.orchestrationPresetId).toBeUndefined();
  });

  it("更换主提供方时采用新指定的模型和功能，允许更新后立即启用", async () => {
    const { call, caller, setPreset } = await setup();
    const result = await call("update_orchestration", {
      presetId: other.id,
      primary: { provider: "codex/new", features: { fast: true } },
      activate: true,
    });
    const preset = {
      ...other,
      primary: { provider: "codex", model: "new", featureValues: { fast: true }, rolePrompt: "" },
    };
    expect(result).toEqual({
      preset,
      activated: true,
      instructions: buildPrimaryOrchestrationPrompt(preset),
    });
    expect(setPreset).toHaveBeenCalledWith(caller.id, other.id);
  });

  it("更新同样校验辅角色，失败时不影响原编排和会话绑定", async () => {
    const { call, store, setPreset } = await setup("active");
    await expect(
      call("update_orchestration", {
        presetId: team.id,
        workers: [{ name: "错误", provider: "unknown" }],
      }),
    ).rejects.toThrow(/unknown.*codex/);
    expect(store.get().orchestrationPresets).toEqual([team, other]);
    expect(setPreset).not.toHaveBeenCalled();
  });

  it("更新时 provider/model 与 model: null 冲突直接报错，辅角色普通更新不误报激活提示", async () => {
    const { call, setPreset } = await setup("worker");
    await expect(
      call("update_orchestration", {
        presetId: team.id,
        primary: { provider: "codex/gpt-5.4", model: null },
      }),
    ).rejects.toThrow(/不能同时将 model 设为 null/);
    const result = await call("update_orchestration", {
      presetId: team.id,
      description: "由辅角色补充说明",
    });
    expect(result).toEqual({
      preset: { ...team, description: "由辅角色补充说明" },
      activated: false,
    });
    expect(setPreset).not.toHaveBeenCalled();
  });

  it("创建并激活后可立即通过 get_active_orchestration 读到新编排", async () => {
    const { call } = await setup();
    const created = (await call("create_orchestration", {
      name: "自建协作",
      workers: [{ id: "impl", name: "实施", provider: "agy" }],
      activate: true,
    })) as { preset: { id: string; name: string }; activated: boolean };
    expect(created.activated).toBe(true);
    expect(await call("get_active_orchestration", {})).toEqual({
      preset: created.preset,
      workers: [],
    });
  });

  it("并发新增和更新不会互相覆盖", async () => {
    const { call, store } = await setup();
    await Promise.all([
      call("create_orchestration", { name: "Team", workers }),
      call("update_orchestration", { presetId: team.id, name: "新组" }),
      call("create_orchestration", { name: "Team", workers }),
    ]);
    expect(store.get().orchestrationPresets?.map(({ id, name }) => [id, name])).toEqual([
      ["team", "新组"],
      ["other", "设计组"],
      ["team-2", "Team"],
      ["team-3", "Team"],
    ]);
  });
});

describe("切换和删除编排", () => {
  it("按 ID 和唯一名称启用，传 null 退出，提供方不匹配时保留原绑定", async () => {
    const { call, caller, setPreset } = await setup();
    const apply = (presetId: string | null) => call("apply_orchestration", { presetId });
    for (const key of [team.name, team.id]) {
      expect(await apply(key)).toEqual({
        preset: team,
        instructions: buildPrimaryOrchestrationPrompt(team),
      });
      expect(setPreset).toHaveBeenLastCalledWith(caller.id, team.id);
      await expect(apply(other.id)).rejects.toThrow(/agy.*codex/);
      expect(await call("list_orchestrations", {})).toMatchObject({ activePresetId: team.id });
      expect(await apply(null)).toEqual({
        preset: null,
        instructions: expect.stringContaining("退出"),
      });
      expect(setPreset).toHaveBeenLastCalledWith(caller.id, null);
    }
  });

  it.each(["worker", "top"] as const)("%s 不能启用或退出编排", async (scope) => {
    const { call, setPreset } = await setup(scope);
    for (const presetId of [team.id, null]) {
      await expect(call("apply_orchestration", { presetId })).rejects.toThrow(
        scope === "worker" ? /主会话或普通会话/ : /智能体会话/,
      );
    }
    expect(setPreset).not.toHaveBeenCalled();
  });

  it("按名称删除其他编排不影响会话，按 ID 删除正在使用的编排则解除绑定", async () => {
    const { call, store, caller, setPreset, cwd, agentStorage } = await setup("active");
    expect(await call("delete_orchestration", { presetId: other.name })).toEqual({
      deletedId: other.id,
      deletedName: other.name,
      deactivatedCurrentSession: false,
    });
    expect(setPreset).not.toHaveBeenCalled();
    expect(store.get().orchestrationPresets).toEqual([team]);
    expect(await call("delete_orchestration", { presetId: team.id })).toEqual({
      deletedId: team.id,
      deletedName: team.name,
      deactivatedCurrentSession: true,
    });
    expect(setPreset).toHaveBeenCalledWith(caller.id, null);
    expect(await agentStorage.get(caller.id)).toMatchObject({ id: caller.id });
    expect(await call("list_orchestrations", {})).toMatchObject({
      presets: [],
      activePresetId: null,
    });
    expect(loadPersistedConfig(cwd).daemon?.orchestrationPresets).toEqual([]);
  });

  it("重名或不存在时列出可用编排，精确 ID 优先于名称", async () => {
    const { call, store } = await setup();
    await call("create_orchestration", { id: "duplicate", name: team.name, workers });
    await call("create_orchestration", { id: "shadow", name: team.id, workers });
    await expect(call("delete_orchestration", { presetId: team.name })).rejects.toThrow(
      /不唯一.*team.*duplicate/,
    );
    await expect(call("update_orchestration", { presetId: "missing" })).rejects.toThrow(
      /missing.*team.*other/,
    );
    expect(await call("apply_orchestration", { presetId: team.id })).toMatchObject({
      preset: team,
    });
    expect(store.get().orchestrationPresets).toHaveLength(4);
  });

  it("只读配置允许启用编排，三个写工具均明确拒绝", async () => {
    const { call } = await setup("readonly");
    expect(await call("apply_orchestration", { presetId: team.id })).toMatchObject({
      preset: team,
    });
    for (const tool of ["create_orchestration", "update_orchestration", "delete_orchestration"]) {
      await expect(call(tool, { presetId: team.id, name: "组", workers })).rejects.toThrow(
        "未启用编排配置写入",
      );
    }
  });
});
