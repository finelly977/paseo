import { useCallback } from "react";
import type { OrchestrationPreset } from "@getpaseo/protocol/messages";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useSessionStore } from "@/stores/session-store";

export function useOrchestrationPresets(serverId: string | null): {
  presets: OrchestrationPreset[] | null;
  isSupported: boolean;
  savePresets: (next: OrchestrationPreset[]) => Promise<void>;
} {
  const { config, patchConfig } = useDaemonConfig(serverId);
  const isSupported = useSessionStore(
    (state) => state.sessions[serverId ?? ""]?.serverInfo?.features?.orchestrationPresets === true,
  );
  const savePresets = useCallback(
    async (next: OrchestrationPreset[]) => {
      await patchConfig({ orchestrationPresets: next });
    },
    [patchConfig],
  );

  return {
    presets: config ? (config.orchestrationPresets ?? []) : null,
    isSupported,
    savePresets,
  };
}
