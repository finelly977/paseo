import { describe, expect, it } from "vitest";
import {
  MutableDaemonConfigPatchSchema,
  OrchestrationPresetSchema,
  OrchestrationPresetsSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages.js";
const role = { id: "r", name: "审查", provider: "agy" };
const preset = { id: "p", name: "协作", primary: { provider: "codex" }, workers: [role] };
describe("编排配置协议", () => {
  it("补齐基础字段，允许清空配置", () => {
    expect(
      MutableDaemonConfigPatchSchema.parse({ orchestrationPresets: [preset] }).orchestrationPresets,
    ).toEqual([
      {
        ...preset,
        primary: { provider: "codex", rolePrompt: "" },
        workers: [{ ...role, workspaceStrategy: "shared", rolePrompt: "" }],
      },
    ]);
    expect(OrchestrationPresetsSchema.parse([])).toEqual([]);
  });
  it("拒绝重复标识、空角色及非法工作区策略", () => {
    expect(() => OrchestrationPresetsSchema.parse([preset, { ...preset, id: " p " }])).toThrow();
    for (const workers of [
      [],
      [role, { ...role, id: " r " }],
      [{ ...role, workspaceStrategy: "copy" }],
    ])
      expect(() => OrchestrationPresetSchema.parse({ ...preset, workers })).toThrow();
  });
  it.each(["p", null])("双向切换消息：%s", (presetId) => {
    const fields = { agentId: "a", requestId: "q", presetId };
    const req = { type: "agent.orchestration_preset.apply.request", ...fields };
    const res = {
      type: "agent.orchestration_preset.apply.response",
      payload: { ...fields, synced: true },
    };
    expect(SessionInboundMessageSchema.parse(req)).toEqual(req);
    expect(SessionOutboundMessageSchema.parse(res)).toEqual(res);
  });
});
