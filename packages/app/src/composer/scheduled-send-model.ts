import type { ScheduledAgentMessageSummary } from "@getpaseo/protocol/messages";

const SCHEDULED_POLL_DUE_INTERVAL_MS = 2_000;
const SCHEDULED_POLL_MAX_WAITING_INTERVAL_MS = 30_000;
const SCHEDULED_POLL_DUE_SOON_WINDOW_MS = 5_000;
const SCHEDULED_POLL_ERROR_RETRY_MS = 15_000;

export const SCHEDULED_MESSAGES_STALE_TIME_MS = 5_000;

export function parseSendDelayMinutes(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const minutes = Number(value);
  return Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 10080 ? minutes : null;
}

export function computeScheduledMessagesRefetchInterval(input: {
  status: "pending" | "error" | "success";
  messages: readonly Pick<ScheduledAgentMessageSummary, "status" | "sendAt">[] | undefined;
  now?: number;
}): number | false {
  if (input.status === "error") {
    return SCHEDULED_POLL_ERROR_RETRY_MS;
  }
  const messages = input.messages;
  if (!messages || messages.length === 0) {
    return false;
  }
  const now = input.now ?? Date.now();
  let earliestWaitingAt = Number.POSITIVE_INFINITY;
  for (const message of messages) {
    if (message.status === "sending") {
      return SCHEDULED_POLL_DUE_INTERVAL_MS;
    }
    if (message.status !== "waiting") {
      continue;
    }
    const sendAt = Date.parse(message.sendAt);
    if (!Number.isFinite(sendAt) || sendAt <= now + SCHEDULED_POLL_DUE_SOON_WINDOW_MS) {
      return SCHEDULED_POLL_DUE_INTERVAL_MS;
    }
    if (sendAt < earliestWaitingAt) {
      earliestWaitingAt = sendAt;
    }
  }
  if (!Number.isFinite(earliestWaitingAt)) {
    // 仅剩 failed 等需手动重试的消息时不再后台轮询。
    return false;
  }
  const waitMs = earliestWaitingAt - now - SCHEDULED_POLL_DUE_INTERVAL_MS;
  return Math.min(
    Math.max(waitMs, SCHEDULED_POLL_DUE_INTERVAL_MS),
    SCHEDULED_POLL_MAX_WAITING_INTERVAL_MS,
  );
}
