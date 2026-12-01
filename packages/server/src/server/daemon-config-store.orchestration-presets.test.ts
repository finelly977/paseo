import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { MutableDaemonConfigSchema, OrchestrationPresetSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "./daemon-config-store.js";
import { loadPersistedConfig } from "./persisted-config.js";
it("保存和清空编排时通知配置订阅者，重读磁盘与广播一致", () => {
  const dir = mkdtempSync(join(tmpdir(), "paseo-presets-"));
  try {
    const store = new DaemonConfigStore(
      dir,
      MutableDaemonConfigSchema.parse({
        relay: { enabled: false },
        mcp: { injectIntoAgents: false },
      }),
    );
    const listener = vi.fn();
    store.onChange(listener);
    const preset = OrchestrationPresetSchema.parse({
      id: "p",
      name: "评审",
      primary: { provider: "codex" },
      workers: [{ id: "review", name: "审查", provider: "agy" }],
    });
    for (const orchestrationPresets of [[preset], []]) {
      store.patch({ orchestrationPresets });
      expect(store.get().orchestrationPresets).toEqual(orchestrationPresets);
      expect(loadPersistedConfig(dir).daemon?.orchestrationPresets).toEqual(orchestrationPresets);
      expect(listener.mock.lastCall?.[0].orchestrationPresets).toEqual(orchestrationPresets);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
