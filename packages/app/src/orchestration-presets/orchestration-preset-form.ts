import type {
  OrchestrationPreset,
  OrchestrationPrimaryAgent,
  OrchestrationWorkerRole,
  OrchestrationWorkspaceStrategy,
} from "@getpaseo/protocol/messages";

export type OrchestrationTemplateId = "agy-codex" | "claude-codex";

export interface OrchestrationWorkerRoleDraft {
  localKey: number;
  id: string;
  idManuallyEdited: boolean;
  idAutoResetKey: number;
  name: string;
  provider: string;
  model: string;
  modeId: string;
  thinkingOptionId: string;
  codexProviderInjectionId: string;
  workspaceStrategy: OrchestrationWorkspaceStrategy;
  rolePrompt: string;
}

export interface OrchestrationPresetFormDraft {
  name: string;
  description: string;
  workflowPrompt: string;
  primaryProvider: string;
  primaryModel: string;
  primaryModeId: string;
  primaryThinkingOptionId: string;
  primaryCodexProviderInjectionId: string;
  primaryRolePrompt: string;
  workers: OrchestrationWorkerRoleDraft[];
}

export type OrchestrationPresetValidationError =
  | { key: "settings.orchestrationPresets.validationNameRequired" }
  | { key: "settings.orchestrationPresets.validationPrimaryProviderRequired" }
  | { key: "settings.orchestrationPresets.validationWorkersRequired" }
  | { key: "settings.orchestrationPresets.validationWorkerFieldsRequired" }
  | {
      key: "settings.orchestrationPresets.validationDuplicateRoleId";
      params: { id: string };
    };

export type BuildOrchestrationPresetResult =
  | { ok: true; preset: OrchestrationPreset }
  | { ok: false; error: OrchestrationPresetValidationError };

export interface OrchestrationPresetMatchItem {
  preset: OrchestrationPreset;
  compatible: boolean;
}

let nextWorkerDraftKey = 0;

function allocateWorkerLocalKey(): number {
  nextWorkerDraftKey += 1;
  return nextWorkerDraftKey;
}

export function generateOrchestrationPresetId(): string {
  return `orch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function slugifyOrchestrationRoleId(name: string, fallbackIndex: number): string {
  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || `worker-${fallbackIndex}`;
}

export function createEmptyWorkerDraft(
  index: number,
  defaultProvider = "codex",
): OrchestrationWorkerRoleDraft {
  return {
    localKey: allocateWorkerLocalKey(),
    id: `worker-${index}`,
    idManuallyEdited: false,
    idAutoResetKey: 0,
    name: "",
    provider: defaultProvider,
    model: "",
    modeId: "",
    thinkingOptionId: "",
    codexProviderInjectionId: "",
    workspaceStrategy: "shared",
    rolePrompt: "",
  };
}

function workerToDraft(worker: OrchestrationWorkerRole): OrchestrationWorkerRoleDraft {
  return {
    localKey: allocateWorkerLocalKey(),
    id: worker.id,
    idManuallyEdited: true,
    idAutoResetKey: 0,
    name: worker.name,
    provider: worker.provider,
    model: worker.model ?? "",
    modeId: worker.modeId ?? "",
    thinkingOptionId: worker.thinkingOptionId ?? "",
    codexProviderInjectionId: worker.codexProviderInjectionId ?? "",
    workspaceStrategy: worker.workspaceStrategy ?? "shared",
    rolePrompt: worker.rolePrompt ?? "",
  };
}

export function createOrchestrationPresetFormDraft(
  preset?: OrchestrationPreset,
  defaultPrimaryProvider = "agy",
  defaultWorkerProvider = "codex",
): OrchestrationPresetFormDraft {
  if (!preset) {
    return {
      name: "",
      description: "",
      workflowPrompt: "",
      primaryProvider: defaultPrimaryProvider,
      primaryModel: "",
      primaryModeId: "",
      primaryThinkingOptionId: "",
      primaryCodexProviderInjectionId: "",
      primaryRolePrompt: "",
      workers: [createEmptyWorkerDraft(1, defaultWorkerProvider)],
    };
  }
  return {
    name: preset.name,
    description: preset.description ?? "",
    workflowPrompt: preset.workflowPrompt ?? "",
    primaryProvider: preset.primary.provider,
    primaryModel: preset.primary.model ?? "",
    primaryModeId: preset.primary.modeId ?? "",
    primaryThinkingOptionId: preset.primary.thinkingOptionId ?? "",
    primaryCodexProviderInjectionId: preset.primary.codexProviderInjectionId ?? "",
    primaryRolePrompt: preset.primary.rolePrompt ?? "",
    workers: preset.workers.length
      ? preset.workers.map(workerToDraft)
      : [createEmptyWorkerDraft(1, defaultWorkerProvider)],
  };
}

export function createDuplicatePreset(
  preset: OrchestrationPreset,
  suffix = " (Copy)",
): OrchestrationPreset {
  return {
    ...preset,
    id: generateOrchestrationPresetId(),
    name: `${preset.name}${suffix}`,
    primary: { ...preset.primary },
    workers: preset.workers.map((worker) => ({ ...worker })),
  };
}

export function buildTemplatePresetDraft(
  template: OrchestrationTemplateId,
  language?: string,
): OrchestrationPresetFormDraft {
  const isZh = language?.toLowerCase().startsWith("zh") ?? false;
  if (template === "agy-codex") {
    return {
      name: isZh ? "Agy 主控 + Codex 实施" : "Agy Lead + Codex Worker",
      description: isZh
        ? "由 Agy 负责规划、前端体验与验收，Codex 专注后端架构与批量实现"
        : "Agy leads planning, frontend polish, and review while Codex handles backend implementation",
      workflowPrompt: isZh
        ? "主辅智能体需保持清晰接口契约：先明确文件归属与协议定义，再并行推进；交付前必须运行定向类型检查与单元测试。"
        : "Maintain explicit file ownership and interface contracts before parallel edits; run targeted typechecks and tests before reporting done.",
      primaryProvider: "agy",
      primaryModel: "",
      primaryModeId: "",
      primaryThinkingOptionId: "",
      primaryCodexProviderInjectionId: "",
      primaryRolePrompt: isZh
        ? "你是主控协调 Agent。负责理解用户目标、拆解子任务、明确协议与边界，通过 Paseo MCP 的 create_agent(orchestrationRole) 派发 Codex 实施后端逻辑；同时你负责前端交互打磨、端到端集成验收与最终汇报。"
        : "You are the primary coordinator. Decompose requirements, define contracts, dispatch backend implementation to Codex via create_agent(orchestrationRole), own frontend polish and end-to-end integration review, and report concisely.",
      workers: [
        {
          localKey: allocateWorkerLocalKey(),
          id: "codex-impl",
          idManuallyEdited: true,
          idAutoResetKey: 0,
          name: isZh ? "Codex 实施工程师" : "Codex Implementer",
          provider: "codex",
          model: "",
          modeId: "full-access",
          thinkingOptionId: "",
          codexProviderInjectionId: "",
          workspaceStrategy: "shared",
          rolePrompt: isZh
            ? "你是后端与核心逻辑实施工程师。严格遵循主 Agent 约定的协议与文件边界，不要改动未分配的前端目录；完成后运行对应单测与类型检查，并简明回报改动清单与验证结果。"
            : "You own backend and core implementation strictly within the assigned file boundaries. Do not modify unassigned frontend files; run targeted tests and typechecks before reporting.",
        },
      ],
    };
  }

  return {
    name: isZh ? "Claude 架构 + Codex 隔离开发" : "Claude Architect + Codex Worktree",
    description: isZh
      ? "Claude 负责系统设计与审查，Codex 在独立 Worktree 中并行实现特性"
      : "Claude leads architecture and review while Codex implements features in an isolated worktree",
    workflowPrompt: isZh
      ? "所有改动保持小步可验证，接口变更同步更新测试；辅 Agent 在独立 Worktree 完成后由主 Agent 审阅并合并。"
      : "Keep changes incremental and well-tested; auxiliary workers implement in isolated worktrees for primary review before integration.",
    primaryProvider: "claude",
    primaryModel: "",
    primaryModeId: "",
    primaryThinkingOptionId: "",
    primaryCodexProviderInjectionId: "",
    primaryRolePrompt: isZh
      ? "你是主架构师与代码审阅者。先调研代码库并制定清晰方案，再派发给 Codex 辅 Agent 在独立 Worktree 中实现；完成后严格审阅 diff、验证测试并统筹交付。"
      : "You are the lead architect and reviewer. Research the codebase, define clear implementation specs, dispatch work to Codex in an isolated worktree, review the diff, verify tests, and deliver.",
    workers: [
      {
        localKey: allocateWorkerLocalKey(),
        id: "codex-worker",
        idManuallyEdited: true,
        idAutoResetKey: 0,
        name: isZh ? "Codex 并行开发者" : "Codex Worktree Worker",
        provider: "codex",
        model: "",
        modeId: "full-access",
        thinkingOptionId: "",
        codexProviderInjectionId: "",
        workspaceStrategy: "worktree",
        rolePrompt: isZh
          ? "你在独立 Worktree 中完成主 Agent 分配的功能开发与测试编写，保持提交边界整洁，完成全部测试后回报变更摘要与文件路径。"
          : "Implement the assigned feature and tests inside your isolated worktree. Keep changes scoped and report the diff summary and test results.",
      },
    ],
  };
}

function normalizeOptionalString(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildPrimaryAgent(draft: OrchestrationPresetFormDraft): OrchestrationPrimaryAgent {
  const provider = draft.primaryProvider.trim();
  const model = normalizeOptionalString(draft.primaryModel);
  const modeId = normalizeOptionalString(draft.primaryModeId);
  const thinkingOptionId = normalizeOptionalString(draft.primaryThinkingOptionId);
  const codexProviderInjectionId =
    provider === "codex"
      ? normalizeOptionalString(draft.primaryCodexProviderInjectionId)
      : undefined;
  return {
    provider,
    ...(model ? { model } : {}),
    ...(modeId ? { modeId } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(codexProviderInjectionId ? { codexProviderInjectionId } : {}),
    rolePrompt: draft.primaryRolePrompt.trim(),
  };
}

function buildWorkerRole(draft: OrchestrationWorkerRoleDraft): OrchestrationWorkerRole {
  const provider = draft.provider.trim();
  const model = normalizeOptionalString(draft.model);
  const modeId = normalizeOptionalString(draft.modeId);
  const thinkingOptionId = normalizeOptionalString(draft.thinkingOptionId);
  const codexProviderInjectionId =
    provider === "codex" ? normalizeOptionalString(draft.codexProviderInjectionId) : undefined;
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    provider,
    ...(model ? { model } : {}),
    ...(modeId ? { modeId } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(codexProviderInjectionId ? { codexProviderInjectionId } : {}),
    workspaceStrategy: draft.workspaceStrategy,
    rolePrompt: draft.rolePrompt.trim(),
  };
}

export function buildOrchestrationPresetFromDraft(
  draft: OrchestrationPresetFormDraft,
  existingId?: string,
): BuildOrchestrationPresetResult {
  const name = draft.name.trim();
  if (!name) {
    return { ok: false, error: { key: "settings.orchestrationPresets.validationNameRequired" } };
  }
  const primaryProvider = draft.primaryProvider.trim();
  if (!primaryProvider) {
    return {
      ok: false,
      error: { key: "settings.orchestrationPresets.validationPrimaryProviderRequired" },
    };
  }
  if (draft.workers.length === 0) {
    return {
      ok: false,
      error: { key: "settings.orchestrationPresets.validationWorkersRequired" },
    };
  }

  const seenIds = new Set<string>();
  const workers: OrchestrationWorkerRole[] = [];
  for (const worker of draft.workers) {
    const id = worker.id.trim();
    const workerName = worker.name.trim();
    const workerProvider = worker.provider.trim();
    if (!id || !workerName || !workerProvider) {
      return {
        ok: false,
        error: { key: "settings.orchestrationPresets.validationWorkerFieldsRequired" },
      };
    }
    if (seenIds.has(id)) {
      return {
        ok: false,
        error: {
          key: "settings.orchestrationPresets.validationDuplicateRoleId",
          params: { id },
        },
      };
    }
    seenIds.add(id);
    workers.push(buildWorkerRole(worker));
  }

  const description = normalizeOptionalString(draft.description);
  const workflowPrompt = normalizeOptionalString(draft.workflowPrompt);
  return {
    ok: true,
    preset: {
      id: existingId ?? generateOrchestrationPresetId(),
      name,
      ...(description ? { description } : {}),
      ...(workflowPrompt ? { workflowPrompt } : {}),
      primary: buildPrimaryAgent(draft),
      workers,
    },
  };
}

export function resolveOrchestrationPresetMatches(input: {
  presets: readonly OrchestrationPreset[];
  currentProvider: string | null;
  providerLocked: boolean;
}): OrchestrationPresetMatchItem[] {
  const { presets, currentProvider, providerLocked } = input;
  return presets.map((preset) => ({
    preset,
    compatible: !providerLocked || !currentProvider || preset.primary.provider === currentProvider,
  }));
}

export function formatOrchestrationWorkersSummary(
  workers: readonly OrchestrationWorkerRole[],
  providerLabels?: ReadonlyMap<string, string>,
): string {
  return workers
    .map((worker) => {
      const providerLabel = providerLabels?.get(worker.provider) ?? worker.provider;
      return worker.name ? `${worker.name} (${providerLabel})` : providerLabel;
    })
    .join(" · ");
}
