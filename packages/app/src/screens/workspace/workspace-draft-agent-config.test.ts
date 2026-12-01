import { describe, expect, it } from "vitest";
import { buildWorkspaceDraftAgentConfig } from "./workspace-draft-agent-config";

describe("workspace-draft-agent-config", () => {
  it("builds chat-only config for workspace draft agents", () => {
    expect(
      buildWorkspaceDraftAgentConfig({
        provider: "codex",
        cwd: "/tmp/project",
        modeId: "auto",
        model: "gpt-5.4",
        codexProviderInjectionId: "proxy-provider",
        thinkingOptionId: "high",
        orchestrationPresetId: "agy-codex",
      }),
    ).toEqual({
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "auto",
      model: "gpt-5.4",
      codexProviderInjectionId: "proxy-provider",
      thinkingOptionId: "high",
      orchestrationPresetId: "agy-codex",
    });
  });
});
