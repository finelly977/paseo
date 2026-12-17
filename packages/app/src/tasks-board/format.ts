import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import { formatDuration } from "@/utils/time";

export function formatTaskDuration(ms: number): string {
  return formatDuration(Math.max(0, ms));
}

export function formatTaskRelativeTime(timestampMs: number, nowMs: number, isZh: boolean): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 15) return isZh ? "刚刚" : "just now";
  if (diffSec < 60) return isZh ? `${diffSec} 秒前` : `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return isZh ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return isZh ? `${diffHour} 小时前` : `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 14) return isZh ? `${diffDay} 天前` : `${diffDay}d ago`;
  const date = new Date(timestampMs);
  return isZh
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatTaskDateTime(timestampMs: number, isZh: boolean): string {
  const date = new Date(timestampMs);
  return date.toLocaleString(isZh ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatTaskClockTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatTaskCostUsd(costUsd: number | null | undefined): string | null {
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd <= 0) {
    return null;
  }
  if (costUsd < 0.01) {
    return `$${costUsd.toFixed(4)}`;
  }
  return `$${costUsd.toFixed(2)}`;
}

export function formatTaskTokens(tokens: number | null | undefined): string | null {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    return null;
  }
  return formatTokenCount(tokens);
}

export function formatMiddleEllipsisPath(rawPath: string, maxLength = 44): string {
  const normalized = rawPath.trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  const head = Math.max(10, Math.floor((maxLength - 3) * 0.42));
  const tail = Math.max(12, maxLength - 3 - head);
  return `${normalized.slice(0, head)}...${normalized.slice(normalized.length - tail)}`;
}

export function extractBaseName(rawPath: string | null | undefined): string {
  if (!rawPath) return "";
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized || normalized === "/") return normalized;
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function readFirstQuestionText(input: Record<string, unknown> | undefined): string | null {
  if (!input) return null;
  const direct = input.question ?? input.prompt ?? input.message;
  if (typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }
  const questions = input.questions;
  if (Array.isArray(questions) && questions.length > 0) {
    const first = questions[0];
    if (first && typeof first === "object" && "question" in first) {
      const text = (first as { question?: unknown }).question;
      if (typeof text === "string" && text.trim()) {
        return text.trim();
      }
    }
  }
  return null;
}

function readCommandSummary(request: AgentPermissionRequest): string | null {
  if (request.detail?.type === "shell" && request.detail.command.trim()) {
    return request.detail.command.trim();
  }
  const cmd = request.input?.command ?? request.input?.cmd;
  if (typeof cmd === "string" && cmd.trim()) {
    return cmd.trim();
  }
  const filePath = request.input?.filePath ?? request.input?.file_path ?? request.input?.path;
  if (typeof filePath === "string" && filePath.trim()) {
    return filePath.trim();
  }
  return null;
}

function resolvePermissionFallbackTitle(request: AgentPermissionRequest, isZh: boolean): string {
  const explicit = request.title?.trim();
  if (explicit) return explicit;
  if (request.kind === "question") {
    return isZh ? "等待回答问题" : "Question waiting for answer";
  }
  if (request.kind === "plan") {
    return isZh ? "计划等待确认" : "Plan waiting for approval";
  }
  if (request.kind === "mode") {
    return isZh ? "模式切换等待确认" : "Mode change waiting for approval";
  }
  return request.name?.trim() || (isZh ? "权限等待批准" : "Permission required");
}

export function describePermissionRequest(
  request: AgentPermissionRequest,
  isZh: boolean,
): { title: string; summary: string | null } {
  const questionText = request.kind === "question" ? readFirstQuestionText(request.input) : null;
  const fallbackTitle = resolvePermissionFallbackTitle(request, isZh);

  const summary =
    questionText ?? request.description?.trim() ?? readCommandSummary(request) ?? null;

  return {
    title: fallbackTitle,
    summary: summary && summary !== fallbackTitle ? summary : null,
  };
}

const KNOWN_PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  pi: "Pi",
  omp: "Oh My Pi",
  opencode: "OpenCode",
  copilot: "Copilot",
  gemini: "Gemini",
  kiro: "Kiro",
  minimax: "MiniMax",
};

export function formatProviderDisplayName(provider: string, knownLabel?: string | null): string {
  if (knownLabel && knownLabel.trim()) {
    return knownLabel.trim();
  }
  const lower = provider.trim().toLowerCase();
  if (KNOWN_PROVIDER_LABELS[lower]) {
    return KNOWN_PROVIDER_LABELS[lower];
  }
  if (!provider.trim()) {
    return "Agent";
  }
  return provider.slice(0, 1).toUpperCase() + provider.slice(1);
}

export function simplifyModelLabel(modelId: string | null | undefined): {
  modelLabel: string | null;
  supplierLabel: string | null;
} {
  const raw = modelId?.trim();
  if (!raw) {
    return { modelLabel: null, supplierLabel: null };
  }
  const slashIndex = raw.indexOf("/");
  if (slashIndex > 0 && slashIndex < raw.length - 1) {
    const supplier = raw.slice(0, slashIndex).trim();
    const rest = raw.slice(slashIndex + 1).trim();
    const lastSlash = rest.lastIndexOf("/");
    return {
      modelLabel: lastSlash >= 0 ? rest.slice(lastSlash + 1) : rest,
      supplierLabel: supplier || null,
    };
  }
  return { modelLabel: raw, supplierLabel: null };
}
