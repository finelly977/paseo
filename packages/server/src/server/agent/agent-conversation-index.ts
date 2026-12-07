import { createHash } from "node:crypto";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";

export const LEGACY_CONVERSATION_INDEX_LIMIT = 50;
const CONVERSATION_INDEX_TEXT_LIMIT = 320;
const CONVERSATION_INDEX_PREVIEW_LIMIT = 640;

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}

export function buildAgentConversationIndex(rows: readonly AgentTimelineRow[]) {
  // 助手片段的投影仅拼接原文；图片边界只阻止合并，不改变预览文本。
  const entries: Array<{
    messageId: string | null;
    clientMessageId: string | null;
    text: string;
    assistantPreview: string;
    timestamp: string;
    seqStart: number;
  }> = [];
  let current: (typeof entries)[number] | null = null;

  for (const entry of rows) {
    if (entry.item.type === "user_message") {
      current = {
        messageId: entry.item.messageId ?? null,
        clientMessageId: entry.item.clientMessageId ?? null,
        text: truncate(entry.item.text, CONVERSATION_INDEX_TEXT_LIMIT),
        assistantPreview: "",
        timestamp: entry.timestamp,
        seqStart: entry.seq,
      };
      entries.push(current);
      continue;
    }
    if (
      entry.item.type !== "assistant_message" ||
      !current ||
      current.assistantPreview.length >= CONVERSATION_INDEX_PREVIEW_LIMIT
    ) {
      continue;
    }
    current.assistantPreview += truncate(
      entry.item.text,
      CONVERSATION_INDEX_PREVIEW_LIMIT - current.assistantPreview.length,
    );
  }

  return entries;
}

export function getAgentConversationIndexVersion(
  epoch: string,
  entries: ReturnType<typeof buildAgentConversationIndex>,
): string {
  // 记录可原位修正，不能只用条数或最大序号判定索引未变。
  return createHash("sha256").update(epoch).update(JSON.stringify(entries)).digest("hex");
}

export function buildConversationIndexCache(
  epoch: string,
  revision: number,
  rows: readonly AgentTimelineRow[],
) {
  const entries = buildAgentConversationIndex(rows);
  const full = { entries, version: getAgentConversationIndexVersion(epoch, entries) };
  const tail = entries.slice(-LEGACY_CONVERSATION_INDEX_LIMIT);
  const legacy =
    entries.length <= LEGACY_CONVERSATION_INDEX_LIMIT
      ? full
      : { entries: tail, version: getAgentConversationIndexVersion(epoch, tail) };
  return { epoch, revision, full, legacy };
}
