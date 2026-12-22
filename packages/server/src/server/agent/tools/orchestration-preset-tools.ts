import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { slugify } from "@getpaseo/protocol/branch-slug";
import {
  OrchestrationPresetSchema,
  OrchestrationPresetsSchema,
  OrchestrationWorkspaceStrategySchema,
  type CodexProviderInjection,
  type OrchestrationPreset,
  type OrchestrationPrimaryAgent,
} from "@getpaseo/protocol/messages";
import { z } from "zod";
import type { ManagedAgent } from "../agent-manager.js";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "../agent-sdk-types.js";
import { buildPrimaryOrchestrationPrompt } from "../orchestration-presets.js";
import type { PaseoToolHostDependencies } from "./paseo-tools.js";
import type { PaseoToolConfig, PaseoToolResult } from "./types.js";

interface OrchestrationToolOptions {
  host: PaseoToolHostDependencies;
  resolveCallerAgent: () => ManagedAgent | null;
  registerTool<Schema extends z.ZodType>(
    name: string,
    config: PaseoToolConfig & { inputSchema: Schema },
    handler: (input: z.infer<Schema>) => Promise<PaseoToolResult>,
  ): void;
}

const idInput = z.string().trim().min(1, "ID 不能为空");
const nameInput = z.string().trim().min(1, "名称不能为空");
const text = z.string().trim();
const featureInput = z.record(z.string(), z.unknown());
const primaryInput = z.object({
  provider: text
    .optional()
    .describe(
      "提供方 ID 或 provider/model 简写（如 agy、codex/gpt-5.4）；智能体会话内主角色可省略以继承当前提供方",
    ),
  model: text.optional().describe("可选模型 ID（省略则沿用提供方默认模型）"),
  modeId: text.optional().describe("可选权限/会话模式 ID（如 full-access、auto、plan）"),
  thinkingOptionId: text.optional().describe("可选思考强度 ID（如 high、xhigh）"),
  featureValues: featureInput.optional().describe("可选提供方扩展开关（如 { fast_mode: true }）"),
  features: featureInput.optional().describe("featureValues 的兼容别名"),
  codexProviderInjectionId: text
    .optional()
    .describe("仅 codex 角色可用，指定已配置的 Codex 服务商注入 ID"),
  rolePrompt: text.optional().describe("角色定位提示词"),
});
const primaryUpdate = primaryInput.extend({
  model: text.nullish().describe("模型 ID，传 null 清空"),
  modeId: text.nullish().describe("会话模式 ID，传 null 清空"),
  thinkingOptionId: text.nullish().describe("思考强度 ID，传 null 清空"),
  featureValues: featureInput.nullish().describe("扩展开关，传 null 清空"),
  features: featureInput.nullish().describe("featureValues 别名，传 null 清空"),
  codexProviderInjectionId: text.nullish().describe("Codex 服务商注入 ID，传 null 清空"),
  rolePrompt: text.nullish().describe("角色定位提示词，传 null 清空"),
});
const workersInput = z
  .array(
    primaryInput.extend({
      id: idInput
        .optional()
        .describe(
          "辅角色唯一 ID（用于 create_agent/send_agent_prompt 的 orchestrationRole）；省略时按名称自动生成并去重",
        ),
      name: nameInput.describe("辅角色名称"),
      provider: text
        .min(1, "请指定辅角色的提供方")
        .describe("辅角色提供方 ID 或 provider/model 简写（如 codex、codex/gpt-5.4）"),
      workspaceStrategy: OrchestrationWorkspaceStrategySchema.optional().describe(
        "工作区隔离策略：shared（共享当前工作区，默认）或 worktree（自动创建独立 Git worktree）",
      ),
    }),
  )
  .min(1, "至少需要一个辅角色");
const createInput = z.object({
  id: idInput.optional().describe("可选编排唯一 ID；省略时按名称自动生成"),
  name: nameInput.describe("编排名称"),
  description: text.optional().describe("可选编排说明"),
  workflowPrompt: text.optional().describe("可选公共协作规范（自动注入主辅智能体）"),
  primary: primaryInput
    .optional()
    .describe("主智能体配置；智能体会话内可省略以默认使用当前会话提供方"),
  workers: workersInput.describe("至少 1 个辅智能体角色配置"),
  activate: z
    .boolean()
    .optional()
    .describe("为 true 时在保存成功后尝试立即启用到当前会话（无法启用时仍保留已保存编排）"),
});
const updateInput = z.object({
  presetId: idInput.describe("目标编排的 ID 或唯一名称"),
  name: nameInput.optional().describe("新的编排名称"),
  description: text.nullish().describe("新的说明，传 null 清空"),
  workflowPrompt: text.nullish().describe("新的公共协作规范，传 null 清空"),
  primary: primaryUpdate
    .optional()
    .describe("主智能体增量更新；更换 provider 时自动清理旧提供方的可选覆盖"),
  workers: workersInput.optional().describe("整体替换辅智能体角色列表（至少 1 个）"),
  activate: z.boolean().optional().describe("为 true 时在更新成功后尝试启用到当前会话"),
});
const saveOutput = {
  preset: OrchestrationPresetSchema,
  activated: z.boolean(),
  activationNote: z.string().optional(),
  instructions: z.string().optional(),
  warnings: z.array(z.string()).optional(),
};

type SaveInput = z.infer<typeof createInput> | z.infer<typeof updateInput>;
type RoleInput = z.infer<typeof primaryUpdate>;

function available(entries: { id: string; name: string }[]): string {
  return entries.map((entry) => `${entry.id}（${entry.name}）`).join("、") || "无";
}

function resolvePreset(presets: OrchestrationPreset[], key: string): OrchestrationPreset {
  const exact = presets.find((preset) => preset.id === key);
  if (exact) return exact;
  const matches = presets.filter((preset) => preset.name === key);
  if (matches.length === 1) return matches[0];
  const reason = matches.length ? "编排名称不唯一" : "未找到编排";
  throw new Error(`${reason}「${key}」，可用编排：${available(presets)}`);
}

function uniqueId(base: string, taken: Set<string>): string {
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${base}-${suffix}`;
  taken.add(candidate);
  return candidate;
}

function optionalText(value: string | null | undefined, current?: string) {
  return value === null ? undefined : value || current;
}

function roleFeatures({ features, featureValues }: RoleInput, current?: Record<string, unknown>) {
  if (features === undefined && featureValues === undefined) return current;
  if (!features && !featureValues) return undefined;
  if (features && featureValues) {
    for (const [key, value] of Object.entries(features)) {
      if (Object.hasOwn(featureValues, key) && !isDeepStrictEqual(featureValues[key], value)) {
        throw new Error(`features 与 featureValues 的「${key}」设置冲突`);
      }
    }
  }
  return { ...features, ...featureValues };
}

function resolveRoleProvider(input: RoleInput, defaultProvider?: string) {
  const source = input.provider || defaultProvider;
  if (!source) throw new Error("顶层调用必须指定 primary.provider");
  const slash = source.indexOf("/");
  if (slash < 0) return { provider: source, model: input.model };
  const provider = source.slice(0, slash).trim();
  const model = source.slice(slash + 1).trim();
  if (!provider || !model) throw new Error("请使用提供方 ID 或 provider/model 格式");
  if (input.model === null) {
    throw new Error(`提供方中已指定模型「${model}」，不能同时将 model 设为 null`);
  }
  if (input.model && model !== input.model) {
    throw new Error(`提供方中的模型「${model}」与 model「${input.model}」冲突`);
  }
  return { provider, model };
}

function normalizeRole(
  input: RoleInput,
  previous?: OrchestrationPrimaryAgent,
  callerProvider?: string,
): OrchestrationPrimaryAgent {
  const { provider, model: requestedModel } = resolveRoleProvider(
    input,
    previous?.provider ?? callerProvider,
  );
  // 角色定位与提供方无关；切换提供方时不能沿用旧的运行设置。
  const base = previous?.provider === provider ? previous : undefined;
  const model = optionalText(requestedModel, base?.model);
  const modeId = optionalText(input.modeId, base?.modeId);
  const thinkingOptionId = optionalText(input.thinkingOptionId, base?.thinkingOptionId);
  const codexProviderInjectionId = optionalText(
    input.codexProviderInjectionId,
    base?.codexProviderInjectionId,
  );
  const featureValues = roleFeatures(input, base?.featureValues);
  return {
    provider,
    rolePrompt: input.rolePrompt === null ? "" : (input.rolePrompt ?? previous?.rolePrompt ?? ""),
    ...(model && { model }),
    ...(modeId && { modeId }),
    ...(thinkingOptionId && { thinkingOptionId }),
    ...(codexProviderInjectionId && { codexProviderInjectionId }),
    ...(featureValues && { featureValues }),
  };
}

function normalizeWorkers(workers: z.infer<typeof workersInput>) {
  const taken = new Set(workers.flatMap((worker) => (worker.id ? [worker.id] : [])));
  return workers.map((worker, index) => ({
    ...normalizeRole(worker),
    id: worker.id ?? uniqueId(slugify(worker.name) || `worker-${index + 1}`, taken),
    name: worker.name,
    workspaceStrategy: worker.workspaceStrategy,
  }));
}

function buildPreset(input: SaveInput, presets: OrchestrationPreset[], callerProvider?: string) {
  let current: OrchestrationPreset | undefined;
  let id: string;
  if ("presetId" in input) {
    current = resolvePreset(presets, input.presetId);
    id = current.id;
  } else {
    id =
      input.id ??
      uniqueId(
        slugify(input.name) || `orch_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`,
        new Set(presets.map((preset) => preset.id)),
      );
  }
  const description = optionalText(input.description, current?.description);
  const workflowPrompt = optionalText(input.workflowPrompt, current?.workflowPrompt);
  return OrchestrationPresetSchema.parse({
    id,
    name: input.name ?? current?.name,
    ...(description && { description }),
    ...(workflowPrompt && { workflowPrompt }),
    primary: normalizeRole(input.primary ?? {}, current?.primary, callerProvider),
    workers: input.workers ? normalizeWorkers(input.workers) : current?.workers,
  });
}

function validateRoles(
  preset: OrchestrationPreset,
  providers: ProviderSnapshotEntry[],
  injections: CodexProviderInjection[],
) {
  for (const role of [preset.primary, ...preset.workers]) {
    const entry = providers.find((item) => item.provider === role.provider);
    if (providers.length && !entry) {
      throw new Error(
        `未知提供方「${role.provider}」，可用提供方：${providers.map((item) => item.provider).join("、")}`,
      );
    }
    if (role.codexProviderInjectionId) {
      if (role.provider !== "codex") throw new Error("只有 codex 角色可以指定服务商注入");
      if (!injections.some((item) => item.id === role.codexProviderInjectionId)) {
        throw new Error(
          `未找到注入「${role.codexProviderInjectionId}」，可用注入：${available(injections)}`,
        );
      }
    }
    if (
      role.modeId &&
      entry?.status === "ready" &&
      entry.modes?.length &&
      !entry.modes.some((mode) => mode.id === role.modeId)
    ) {
      throw new Error(
        `${role.provider} 不支持模式「${role.modeId}」，可用 modeId：${entry.modes.map((mode) => mode.id).join("、")}`,
      );
    }
  }
}

async function roleWarnings(
  preset: OrchestrationPreset,
  providers: ProviderSnapshotEntry[],
  host: PaseoToolHostDependencies,
) {
  const warnings: string[] = [];
  const cache = new Map<string, AgentModelDefinition[]>();
  for (const role of [preset.primary, ...preset.workers]) {
    const { provider, model, thinkingOptionId } = role;
    const label = "name" in role ? `辅角色「${role.name}」` : "主角色";
    const entry = providers.find((item) => item.provider === provider);
    if (entry && (!entry.enabled || entry.status !== "ready")) {
      warnings.push(`${label}的提供方 ${provider} ${entry.enabled ? "尚未就绪" : "未启用"}`);
    }
    if (!model || role.codexProviderInjectionId) continue;
    let models = cache.get(provider);
    if (!models) {
      try {
        models = await host.providerSnapshotManager.listModels({ provider, wait: false });
      } catch (err) {
        host.logger.error({ err, provider }, "读取模型缓存失败，跳过编排模型核对");
        continue;
      }
      cache.set(provider, models);
    }
    if (!models.length) continue;
    const match = models.find(
      (item) => item.id === model || ("alias" in item && item.alias === model),
    );
    if (!match) {
      warnings.push(`${label}的提供方 ${provider} 缓存中没有模型「${model}」，请核对模型 ID`);
    } else if (
      thinkingOptionId &&
      match.thinkingOptions?.length &&
      !match.thinkingOptions.some((option) => option.id === thinkingOptionId)
    ) {
      warnings.push(
        `${label}的模型 ${model} 缓存中没有思考选项「${thinkingOptionId}」，请核对 thinkingOptionId`,
      );
    }
  }
  return warnings;
}

export function registerOrchestrationPresetTools({
  host,
  resolveCallerAgent,
  registerTool,
}: OrchestrationToolOptions): void {
  const { daemonConfigStore, agentManager, callerAgentId, providerSnapshotManager } = host;

  registerTool(
    "list_orchestrations",
    {
      annotations: { readOnlyHint: true },
      title: "列出编排",
      description: "查看已保存的编排、当前会话启用的编排及可选的 Codex 服务商注入。",
      inputSchema: z.object({}),
      outputSchema: {
        presets: z.array(OrchestrationPresetSchema),
        activePresetId: z.string().nullable(),
        codexProviderInjections: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            modelProvider: z.string(),
          }),
        ),
      },
    },
    async () => {
      const config = daemonConfigStore?.get();
      return {
        content: [],
        structuredContent: {
          presets: config?.orchestrationPresets ?? [],
          activePresetId: resolveCallerAgent()?.config.orchestrationPresetId ?? null,
          codexProviderInjections: (config?.codexProviderInjections ?? []).map(
            ({ id, name, modelProvider }) => ({ id, name, modelProvider }),
          ),
        },
      };
    },
  );

  async function syncCaller(
    input: SaveInput,
    preset: OrchestrationPreset,
    caller: ManagedAgent | null,
    warnings: string[],
  ) {
    const active =
      "presetId" in input &&
      caller?.config.orchestrationPresetId === preset.id &&
      !caller.config.orchestrationRoleId;
    if (!input.activate && !active) return { activated: false };
    const provider = preset.primary.provider;
    if (!callerAgentId || !caller) {
      return { activated: false, activationNote: `已保存编排，请在 ${provider} 智能体会话中启用` };
    }
    if (caller.config.orchestrationRoleId) {
      return {
        activated: false,
        activationNote: "已保存编排，辅角色不能切换编排，请在主会话或普通会话中启用",
      };
    }
    if (caller.provider !== provider) {
      if (active) {
        await agentManager.setOrchestrationPreset(callerAgentId, null);
        warnings.push(
          `已更新编排，因主提供方变更为 ${provider} 与当前会话 ${caller.provider} 不匹配，已自动退出当前会话编排`,
        );
      }
      return {
        activated: false,
        ...(input.activate && {
          activationNote: `已保存编排，主提供方 ${provider} 与当前会话 ${caller.provider} 不匹配，请新建 ${provider} 会话`,
        }),
      };
    }
    if (!active) await agentManager.setOrchestrationPreset(callerAgentId, preset.id);
    return { activated: true, instructions: buildPrimaryOrchestrationPrompt(preset) };
  }

  async function save(input: SaveInput): Promise<PaseoToolResult> {
    if (!daemonConfigStore?.patch) throw new Error("当前守护进程未启用编排配置写入");
    const providers = await providerSnapshotManager.listProviders();
    const caller = resolveCallerAgent();
    // 读取到写入之间不等待异步操作，避免并发保存覆盖其他会话的修改。
    const config = daemonConfigStore.get();
    const presets = config.orchestrationPresets ?? [];
    const preset = buildPreset(input, presets, caller?.provider);
    validateRoles(preset, providers, config.codexProviderInjections ?? []);
    const next =
      "presetId" in input
        ? presets.map((item) => (item.id === preset.id ? preset : item))
        : [...presets, preset];
    daemonConfigStore.patch({ orchestrationPresets: OrchestrationPresetsSchema.parse(next) });

    const warnings: string[] = [];
    const activation = await syncCaller(input, preset, caller, warnings);
    warnings.push(...(await roleWarnings(preset, providers, host)));
    return {
      content: [],
      structuredContent: {
        preset,
        ...activation,
        ...(warnings.length && { warnings }),
      },
    };
  }

  registerTool(
    "create_orchestration",
    {
      title: "创建编排",
      description:
        "保存多智能体编排。会话内可省略主提供方，顶层调用需指定 primary.provider。角色可用 provider/model 简写。传 activate: true 尝试在当前会话启用。",
      inputSchema: createInput,
      outputSchema: saveOutput,
    },
    save,
  );

  registerTool(
    "update_orchestration",
    {
      title: "更新编排",
      description:
        "按 ID 或唯一名称更新编排。可选设置传 null 清空，workers 整体替换。传 activate: true 尝试在当前会话启用。",
      inputSchema: updateInput,
      outputSchema: saveOutput,
    },
    save,
  );

  registerTool(
    "apply_orchestration",
    {
      title: "切换当前会话编排",
      description: "主会话或普通会话可按 ID 或唯一名称启用编排，传 presetId: null 退出。",
      inputSchema: z.object({
        presetId: idInput.nullable().describe("要启用的编排 ID 或唯一名称；传 null 退出当前编排"),
      }),
      outputSchema: { preset: OrchestrationPresetSchema.nullable(), instructions: z.string() },
    },
    async ({ presetId }) => {
      const caller = resolveCallerAgent();
      if (!callerAgentId || !caller) throw new Error("仅智能体会话可以切换编排");
      if (caller.config.orchestrationRoleId) throw new Error("仅主会话或普通会话可以切换编排");
      const preset =
        presetId === null
          ? null
          : resolvePreset(daemonConfigStore?.get().orchestrationPresets ?? [], presetId);
      await agentManager.setOrchestrationPreset(callerAgentId, preset?.id ?? null);
      return {
        content: [],
        structuredContent: {
          preset,
          instructions: preset
            ? buildPrimaryOrchestrationPrompt(preset)
            : "当前会话已退出多智能体编排。",
        },
      };
    },
  );

  registerTool(
    "delete_orchestration",
    {
      title: "删除编排",
      description: "按 ID 或唯一名称删除编排。当前会话若正在使用该编排会自动退出，不删除历史会话。",
      inputSchema: z.object({
        presetId: idInput.describe("要删除的编排 ID 或唯一名称"),
      }),
      outputSchema: {
        deletedId: z.string(),
        deletedName: z.string(),
        deactivatedCurrentSession: z.boolean(),
      },
    },
    async ({ presetId }) => {
      if (!daemonConfigStore?.patch) throw new Error("当前守护进程未启用编排配置写入");
      const presets = daemonConfigStore.get().orchestrationPresets ?? [];
      const preset = resolvePreset(presets, presetId);
      const deactivatedCurrentSession =
        resolveCallerAgent()?.config.orchestrationPresetId === preset.id;
      daemonConfigStore.patch({
        orchestrationPresets: presets.filter((item) => item.id !== preset.id),
      });
      if (callerAgentId && deactivatedCurrentSession) {
        await agentManager.setOrchestrationPreset(callerAgentId, null);
      }
      return {
        content: [],
        structuredContent: {
          deletedId: preset.id,
          deletedName: preset.name,
          deactivatedCurrentSession,
        },
      };
    },
  );
}
