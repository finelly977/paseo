import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useFetchQuery } from "@/data/query";
import { StyleSheet } from "react-native-unistyles";
import { Clock, Ellipsis, X, ArrowUp } from "lucide-react-native";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import type { ScheduledAgentMessageSummary } from "@getpaseo/protocol/messages";
import { prepareScheduledDraft, type RestoredScheduledDraft } from "./scheduled-draft";
import {
  computeScheduledMessagesRefetchInterval,
  SCHEDULED_MESSAGES_STALE_TIME_MS,
} from "./scheduled-send-model";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { resolveProviderUserImage } from "@/attachments/provider-user-image";

export function ScheduledMessages({
  serverId,
  agentId,
  onRestore,
}: {
  serverId: string;
  agentId: string;
  onRestore: (draft: RestoredScheduledDraft) => void;
}) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const isPanelActive = useRetainedPanelActive();
  const query = useFetchQuery({
    queryKey: ["scheduled-agent-messages", serverId, agentId],
    dataShape: "list",
    staleTimeMs: SCHEDULED_MESSAGES_STALE_TIME_MS,
    enabled: connected && client !== null && isPanelActive,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (currentQuery) =>
      computeScheduledMessagesRefetchInterval({
        status: currentQuery.state.status,
        messages: currentQuery.state.data,
      }),
    queryFn: async () => {
      if (!client) throw new Error("主机已断开连接");
      return client.listScheduledAgentMessages(agentId);
    },
  });
  if (query.isError) return <Text style={styles.error}>读取定时消息失败，正在重试</Text>;
  if (!query.data?.length) return null;
  return (
    <View style={styles.track} testID="scheduled-message-list">
      {query.data.map((message) => (
        <ScheduledMessageRow
          key={message.id}
          message={message}
          serverId={serverId}
          onChange={query.refetch}
          onRestore={onRestore}
        />
      ))}
    </View>
  );
}
function ScheduledMessageRow({
  message,
  serverId,
  onChange,
  onRestore,
}: {
  message: ScheduledAgentMessageSummary;
  serverId: string;
  onChange: () => Promise<unknown>;
  onRestore: (draft: RestoredScheduledDraft) => void;
}) {
  const client = useHostRuntimeClient(serverId);
  const toast = useToast();
  const connected = useHostRuntimeIsConnected(serverId);
  const [pending, setPending] = useState(false);
  const sending = message.status === "sending";
  const attachmentLabel = [
    ...(message.imageCount > 0 ? [`${message.imageCount} 张图片`] : []),
    ...(message.attachmentCount > 0 ? [`${message.attachmentCount} 个附件`] : []),
  ].join(" · ");
  const title = message.text
    ? `${message.text}${message.imageCount || message.attachmentCount ? ` · ${attachmentLabel}` : ""}`
    : attachmentLabel;
  let label = `${new Date(message.sendAt).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 发送`;
  if (message.status === "failed") label = "发送失败";
  else if (sending) label = "正在发送";
  else if (Date.parse(message.sendAt) <= Date.now()) label = "等待当前回合结束";
  const run = useCallback(
    (action: "cancel" | "send") => {
      if (pending || !client) return;
      setPending(true);
      const operation = async () => {
        if (action === "cancel") {
          const draft = await prepareScheduledDraft(message, (image) =>
            resolveProviderUserImage({ image, serverId, client }),
          );
          await client.cancelScheduledAgentMessage(message.agentId, message.id);
          onRestore(draft);
        } else {
          await client.sendScheduledAgentMessageNow(message.agentId, message.id);
        }
      };
      void operation()
        .then(onChange)
        .catch((error) => {
          console.error("[Composer] Scheduled message action failed", error);
          toast.error(error instanceof Error ? error.message : "操作失败，请重试");
        })
        .finally(() => setPending(false));
    },
    [client, message, serverId, onChange, onRestore, pending, toast],
  );
  const send = useCallback(() => run("send"), [run]);
  const cancel = useCallback(() => run("cancel"), [run]);
  const clock = useMemo(() => <Clock size={12} color={styles.label.color} />, []);
  const ellipsis = useMemo(() => <Ellipsis size={14} color={styles.label.color} />, []);
  const arrow = useMemo(() => <ArrowUp size={14} color={styles.label.color} />, []);
  const cross = useMemo(() => <X size={14} color={styles.label.color} />, []);
  return (
    <View testID={`scheduled-message-${message.id}`}>
      <View style={styles.row}>
        {clock}
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.text} numberOfLines={1}>
          {title}
        </Text>
        <DropdownMenu>
          <DropdownMenuTrigger
            accessibilityLabel="定时消息操作"
            disabled={pending || sending || !connected}
            style={styles.menu}
          >
            {ellipsis}
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" minWidth={168}>
            <DropdownMenuItem onSelect={send} leading={arrow}>
              {message.status === "failed" ? "重试发送" : "立即发送"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={cancel} leading={cross}>
              取消并恢复到输入框
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
      {message.error ? <Text style={styles.error}>{message.error}</Text> : null}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  track: { gap: theme.spacing[1], marginBottom: theme.spacing[2] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], minHeight: 28 },
  label: { fontSize: theme.fontSize.xs, color: theme.colors.foregroundMuted },
  text: { flex: 1, minWidth: 0, fontSize: theme.fontSize.xs, color: theme.colors.foreground },
  error: { fontSize: theme.fontSize.xs, color: theme.colors.statusDanger },
  menu: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.base,
  },
}));
