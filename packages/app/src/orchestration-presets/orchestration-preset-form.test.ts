import { describe, expect, it } from "vitest";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import {
  buildOrchestrationPresetFromDraft,
  buildTemplatePresetDraft,
  createDuplicatePreset,
  createOrchestrationPresetFormDraft,
  formatOrchestrationWorkersSummary,
  resolveOrchestrationPresetMatches,
  slugifyOrchestrationRoleId,
} from "./orchestration-preset-form";

const SAMPLE_PRESETS: OrchestrationPreset[] = [
  {
    id: "agy-codex",
    name: "Agy 主控 + Codex 实施",
    primary: {
      provider: "agy",
      rolePrompt: "主控协调",
    },
    workers: [
      {
        id: "codex-impl",
        name: "Codex 实施",
        provider: "codex",
        workspaceStrategy: "shared",
        rolePrompt: "负责后端",
      },
    ],
  },
  {
    id: "claude-codex",
    name: "Claude 架构 + Codex 隔离",
    primary: {
      provider: "claude",
      rolePrompt: "架构审查",
    },
    workers: [
      {
        id: "codex-wt",
        name: "Codex 并行",
        provider: "codex",
        workspaceStrategy: "worktree",
        rolePrompt: "独立开发",
      },
    ],
  },
];

describe("orchestration-preset-form", () => {
  it("slugifies ASCII role names and falls back for non-ASCII names", () => {
    expect(slugifyOrchestrationRoleId("Codex Implementer!", 1)).toBe("codex-implementer");
    expect(slugifyOrchestrationRoleId("后端实施工程师", 2)).toBe("worker-2");
    expect(slugifyOrchestrationRoleId("   ", 3)).toBe("worker-3");
  });

  it("builds valid presets from starter templates", () => {
    const agyDraft = buildTemplatePresetDraft("agy-codex", "zh-CN");
    const built = buildOrchestrationPresetFromDraft(agyDraft, "preset-1");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.preset.id).toBe("preset-1");
    expect(built.preset.primary.provider).toBe("agy");
    expect(built.preset.workers).toHaveLength(1);
    expect(built.preset.workers[0]?.provider).toBe("codex");
    expect(built.preset.workers[0]?.workspaceStrategy).toBe("shared");

    const claudeDraft = buildTemplatePresetDraft("claude-codex", "en");
    const builtClaude = buildOrchestrationPresetFromDraft(claudeDraft, "preset-2");
    expect(builtClaude.ok).toBe(true);
    if (!builtClaude.ok) return;
    expect(builtClaude.preset.primary.provider).toBe("claude");
    expect(builtClaude.preset.workers[0]?.workspaceStrategy).toBe("worktree");
  });

  it("validates required name, primary provider, workers, and duplicate role IDs", () => {
    const emptyDraft = createOrchestrationPresetFormDraft();
    expect(buildOrchestrationPresetFromDraft(emptyDraft)).toEqual({
      ok: false,
      error: { key: "settings.orchestrationPresets.validationNameRequired" },
    });

    const missingPrimary = { ...emptyDraft, name: "My Flow", primaryProvider: "  " };
    expect(buildOrchestrationPresetFromDraft(missingPrimary)).toEqual({
      ok: false,
      error: { key: "settings.orchestrationPresets.validationPrimaryProviderRequired" },
    });

    const missingWorkerFields = { ...emptyDraft, name: "My Flow" };
    expect(buildOrchestrationPresetFromDraft(missingWorkerFields)).toEqual({
      ok: false,
      error: { key: "settings.orchestrationPresets.validationWorkerFieldsRequired" },
    });

    const dupWorkersDraft = buildTemplatePresetDraft("agy-codex", "en");
    const firstWorker = dupWorkersDraft.workers[0]!;
    dupWorkersDraft.workers.push({ ...firstWorker, localKey: firstWorker.localKey + 99 });
    expect(buildOrchestrationPresetFromDraft(dupWorkersDraft)).toEqual({
      ok: false,
      error: {
        key: "settings.orchestrationPresets.validationDuplicateRoleId",
        params: { id: "codex-impl" },
      },
    });
  });

  it("strips codexProviderInjectionId for non-codex providers", () => {
    const draft = buildTemplatePresetDraft("agy-codex", "en");
    draft.primaryCodexProviderInjectionId = "stale-injection";
    const built = buildOrchestrationPresetFromDraft(draft, "clean-1");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.preset.primary.codexProviderInjectionId).toBeUndefined();
  });

  it("duplicates preset with a new id and cloned primary/workers", () => {
    const copy = createDuplicatePreset(SAMPLE_PRESETS[0]!, "（副本）");
    expect(copy.id).not.toBe(SAMPLE_PRESETS[0]!.id);
    expect(copy.name).toBe("Agy 主控 + Codex 实施（副本）");
    expect(copy.workers).toEqual(SAMPLE_PRESETS[0]!.workers);
    expect(copy.workers[0]).not.toBe(SAMPLE_PRESETS[0]!.workers[0]);
  });

  it("marks mismatched presets incompatible when provider is locked (live session) and compatible in draft", () => {
    const liveMatches = resolveOrchestrationPresetMatches({
      presets: SAMPLE_PRESETS,
      currentProvider: "agy",
      providerLocked: true,
    });
    expect(liveMatches.map((item) => [item.preset.id, item.compatible])).toEqual([
      ["agy-codex", true],
      ["claude-codex", false],
    ]);

    const draftMatches = resolveOrchestrationPresetMatches({
      presets: SAMPLE_PRESETS,
      currentProvider: "agy",
      providerLocked: false,
    });
    expect(draftMatches.map((item) => [item.preset.id, item.compatible])).toEqual([
      ["agy-codex", true],
      ["claude-codex", true],
    ]);
  });

  it("formats workers summary with provider labels", () => {
    const labels = new Map([["codex", "Codex CLI"]]);
    expect(formatOrchestrationWorkersSummary(SAMPLE_PRESETS[0]!.workers, labels)).toBe(
      "Codex 实施 (Codex CLI)",
    );
  });
});
