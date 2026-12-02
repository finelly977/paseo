import type { OrchestrationPreset, OrchestrationWorkerRole } from "@getpaseo/protocol/messages";

export function assertOrchestrationProvider(preset: OrchestrationPreset, provider: string): void {
  if (preset.primary.provider !== provider)
    throw new Error(
      `该编排要求主智能体为 ${preset.primary.provider}，当前会话为 ${provider}，请新建会话使用`,
    );
}

export function buildPrimaryOrchestrationPrompt(preset: OrchestrationPreset): string {
  return [
    `多智能体编排：${preset.name}`,
    `主智能体定位：${preset.primary.rolePrompt}`,
    `公共工作流：${preset.workflowPrompt ?? "未指定"}`,
    "可派发的辅智能体角色：",
    ...preset.workers.map(
      (role) =>
        `- ${role.name}（id: ${role.id}；提供方：${role.provider}${role.model ? "/" + role.model : ""}；工作区：${role.workspaceStrategy}）：${role.rolePrompt}`,
    ),
    '首次派发角色时，调用 create_agent(orchestrationRole: "<roleId>") 创建子智能体，自动应用角色配置、工作区策略与定位提示词。',
    '同一角色的后续任务优先调用 send_agent_prompt(orchestrationRole: "<roleId>", prompt: "...")，也可指定已有 agentId，以保留上下文与缓存。',
    "不确定已有子智能体时，调用 get_active_orchestration 查看 workers 列表。仅在需要并行执行或隔离全新上下文时再次调用 create_agent。",
  ].join("\n");
}

export function buildWorkerOrchestrationPrompt(
  preset: OrchestrationPreset,
  role: OrchestrationWorkerRole,
): string {
  return `所属编排：${preset.name}\n角色：${role.name}（${role.id}）\n角色定位：${role.rolePrompt}\n公共工作流：${preset.workflowPrompt ?? "未指定"}`;
}

export function buildOrchestrationSwitchSyncPrompt(preset: OrchestrationPreset | null): string {
  return preset
    ? `【编排同步】当前编排已切换为「${preset.name}」。\n${buildPrimaryOrchestrationPrompt(preset)}\n请立即简短确认已切换，并从后续任务开始按新编排执行。`
    : "【编排同步】已退出多智能体编排模式，恢复普通独立会话工作方式。请立即简短确认。";
}

export function resolveOrchestrationWorker(
  preset: OrchestrationPreset | null,
  roleKey: string,
): OrchestrationWorkerRole;
export function resolveOrchestrationWorker(
  preset: OrchestrationPreset | null,
  roleKey?: string,
  providerModel?: string,
): OrchestrationWorkerRole | undefined;
export function resolveOrchestrationWorker(
  preset: OrchestrationPreset | null,
  roleKey?: string,
  providerModel?: string,
): OrchestrationWorkerRole | undefined {
  if (roleKey !== undefined) {
    if (!preset) throw new Error("当前会话未启用编排，不能指定辅智能体角色");
    const exact = preset.workers.find((role) => role.id === roleKey);
    if (exact) return exact;
    const matches = preset.workers.filter((role) => role.name === roleKey);
    if (matches.length === 1) return matches[0];
    throw new Error(
      `无法唯一确定角色「${roleKey}」，可用角色：${preset.workers.map((role) => role.id + "（" + role.name + "）").join("、")}`,
    );
  }
  const matches = preset?.workers.filter((role) => role.provider === providerModel?.split("/")[0]);
  return matches?.length === 1 ? matches[0] : undefined;
}
