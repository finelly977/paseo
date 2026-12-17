import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";

const SETUP_COMMANDS = new Set([
  "cd",
  "set-location",
  "sl",
  "pushd",
  "popd",
  "export",
  "set",
  "unset",
  "chcp",
  "source",
  ".",
  "alias",
  "umask",
  "true",
  ":",
]);

const PREFIX_WRAPPERS = new Set([
  "sudo",
  "doas",
  "env",
  "command",
  "exec",
  "nohup",
  "time",
  "watch",
  "xargs",
  "nice",
  "ionice",
  "strace",
  "ltrace",
  "caffeinate",
  "rtk",
  "wsl",
  "wsl.exe",
]);

const SHELL_WRAPPERS = new Set([
  "bash",
  "sh",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "pwsh",
  "powershell",
  "cmd",
]);

const RUNNER_EXECUTABLES = new Set(["npx", "pnpx", "bunx", "uvx"]);

const KNOWN_SCRIPT_TOOLS = new Set([
  "vitest",
  "jest",
  "mocha",
  "playwright",
  "cypress",
  "pytest",
  "oxlint",
  "oxfmt",
  "eslint",
  "prettier",
  "biome",
  "tsc",
  "tsgo",
  "vite",
  "webpack",
  "esbuild",
  "rolldown",
  "next",
  "turbo",
  "expo",
  "prisma",
  "drizzle-kit",
  "tsx",
  "ts-node",
  "ruff",
  "mypy",
  "black",
  "flake8",
  "wrangler",
  "vercel",
  "supabase",
  "knip",
]);

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function tokenizeCommand(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (!ch) continue;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      // Keep Windows drive paths intact (e.g. C:\Program Files\...) unless escaping quote/space
      const next = segment[i + 1];
      if (next === '"' || next === "'" || next === " ") {
        escaping = true;
        continue;
      }
      current += ch;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function splitChainedSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];
    if (!ch) continue;

    if (quote) {
      if (ch === quote && command[i - 1] !== "\\") {
        quote = null;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    segments.push(current.trim());
  }
  return segments;
}

function normalizeExecutableName(rawToken: string): string {
  let token = stripOuterQuotes(rawToken).replace(/^[(&!]+/, "");
  // Strip PowerShell call operator `&`
  if (token === "&") return "";

  const normalizedPath = token.replace(/\\/g, "/");
  const lastSlash = normalizedPath.lastIndexOf("/");
  if (lastSlash >= 0) {
    token = normalizedPath.slice(lastSlash + 1);
  }

  let lower = token.toLowerCase();
  lower = lower.replace(/\.(exe|cmd|bat|ps1|sh|mjs|cjs|js)$/i, "");
  // Normalize python3.12 / python3 -> python, pip3 -> pip
  if (/^python3(\.\d+)?$/.test(lower)) return "python";
  if (/^pip3(\.\d+)?$/.test(lower)) return "pip";
  if (/^node\d+$/.test(lower)) return "node";
  return lower;
}

function isEnvAssignment(token: string): boolean {
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) return true;
  if (/^\$env:[A-Za-z0-9_]+=/i.test(token)) return true;
  if (/^\[[A-Za-z0-9_.]+\]::/.test(token)) return true;
  return false;
}

function extractInlineShellCommand(tokens: string[], startIndex: number): string | null {
  for (let i = startIndex; i < tokens.length; i += 1) {
    const arg = tokens[i]?.toLowerCase() ?? "";
    if (
      arg === "-c" ||
      arg === "-lc" ||
      arg === "-cl" ||
      arg === "/c" ||
      arg === "-command" ||
      arg === "-encodedcommand"
    ) {
      const next = tokens[i + 1];
      if (next) return next;
    }
  }
  return null;
}

function skipFlags(
  tokens: string[],
  startIndex: number,
  takeValueFlags?: ReadonlySet<string>,
): number {
  let i = startIndex;
  while (i < tokens.length) {
    const token = tokens[i];
    if (!token) break;
    if (token === "--") {
      return i + 1;
    }
    if (!token.startsWith("-")) {
      return i;
    }
    if (takeValueFlags?.has(token.toLowerCase())) {
      i += 2;
      continue;
    }
    i += 1;
  }
  return i;
}

const NODE_PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const EXEC_SUBCOMMANDS = new Set(["exec", "dlx", "x"]);
const RUNNER_VALUE_FLAGS = new Set(["-p", "--package", "--from"]);
const UV_VALUE_FLAGS = new Set(["--with", "-p", "--python"]);

function resolveScopedTarget(
  tokens: string[],
  startIndex: number,
  valueFlags?: ReadonlySet<string>,
): string | null {
  const targetIdx = skipFlags(tokens, startIndex, valueFlags);
  const target = tokens[targetIdx];
  if (!target) return null;
  return normalizeExecutableName(target.replace(/^@[^/]+\//, "")) || null;
}

function unwrapPythonRunner(
  program: string,
  next: string,
  tokens: string[],
  idx: number,
): string | null {
  if (program === "uv" && (next === "run" || next === "tool")) {
    return resolveScopedTarget(tokens, idx + 2, UV_VALUE_FLAGS) ?? "uv";
  }
  if ((program === "poetry" || program === "pipenv") && next === "run") {
    return resolveScopedTarget(tokens, idx + 2) ?? program;
  }
  if ((program === "python" || program === "py") && next === "-m") {
    const mod = tokens[idx + 2]?.toLowerCase();
    return mod && KNOWN_SCRIPT_TOOLS.has(mod) ? mod : "python";
  }
  return null;
}

function unwrapPackageManagerCommand(program: string, tokens: string[], idx: number): string {
  const next = tokens[idx + 1]?.toLowerCase() ?? "";
  if (RUNNER_EXECUTABLES.has(program)) {
    return resolveScopedTarget(tokens, idx + 1, RUNNER_VALUE_FLAGS) ?? program;
  }

  const pythonUnwrapped = unwrapPythonRunner(program, next, tokens, idx);
  if (pythonUnwrapped) return pythonUnwrapped;

  if (!NODE_PACKAGE_MANAGERS.has(program)) return program;
  if (EXEC_SUBCOMMANDS.has(next)) {
    return resolveScopedTarget(tokens, idx + 2) ?? program;
  }
  if (next === "run") {
    const script = tokens[idx + 2]?.toLowerCase();
    if (script && KNOWN_SCRIPT_TOOLS.has(script)) return script;
  }
  return program;
}

function extractProgramFromSegment(segment: string, depth: number): string | null {
  if (depth > 3) return null;
  const trimmed = segment.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  const tokens = tokenizeCommand(trimmed);
  let idx = 0;

  while (idx < tokens.length) {
    const raw = tokens[idx];
    if (!raw) break;
    if (raw === "&" || raw === "(" || isEnvAssignment(raw)) {
      idx += 1;
      continue;
    }

    const program = normalizeExecutableName(raw);
    if (!program) {
      idx += 1;
      continue;
    }

    if (SETUP_COMMANDS.has(program)) {
      return null;
    }

    if (program === "timeout") {
      idx = skipFlags(tokens, idx + 1, new Set(["-k", "-s", "--signal"]));
      // Skip duration arg (e.g. `timeout 30 git status`)
      if (tokens[idx] && /^\d+(\.\d+)?[smhd]?$/i.test(tokens[idx] ?? "")) {
        idx += 1;
      }
      continue;
    }

    if (PREFIX_WRAPPERS.has(program)) {
      idx = skipFlags(tokens, idx + 1, new Set(["-u", "-d", "-e", "--distribution"]));
      continue;
    }

    if (SHELL_WRAPPERS.has(program)) {
      const inner = extractInlineShellCommand(tokens, idx + 1);
      if (inner) {
        const innerProgram = extractShellProgram(inner, depth + 1);
        if (innerProgram) return innerProgram;
      }
      return program;
    }

    return unwrapPackageManagerCommand(program, tokens, idx);
  }

  return null;
}

export function extractShellProgram(command: string, depth = 0): string | null {
  if (!command || !command.trim() || depth > 3) return null;
  const segments = splitChainedSegments(command);
  let fallback: string | null = null;

  for (const segment of segments) {
    const program = extractProgramFromSegment(segment, depth);
    if (!program) continue;
    if (!SHELL_WRAPPERS.has(program)) {
      return program;
    }
    fallback ??= program;
  }

  return fallback;
}

function readServerNameFromDetail(detail?: ToolCallDetail): string | null {
  if (!detail || detail.type !== "unknown") return null;
  const input = detail.input;
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const candidate =
    record.ServerName ?? record.serverName ?? record.server ?? record.mcpServer ?? null;
  return typeof candidate === "string" && candidate.trim() ? candidate.trim().toLowerCase() : null;
}

export function extractMcpService(toolName: string, detail?: ToolCallDetail): string | null {
  const lower = toolName.trim().toLowerCase();
  if (!lower) return null;

  if (lower === "call_mcp_tool") {
    return readServerNameFromDetail(detail);
  }

  // Claude / Codex double-underscore MCP format: mcp__<server>__<tool>
  if (lower.startsWith("mcp__")) {
    const rest = lower.slice(5);
    const sep = rest.indexOf("__");
    return sep > 0 ? rest.slice(0, sep) : rest || null;
  }

  // Antigravity / Paseo single-underscore MCP format: mcp_<server>_<tool>
  if (lower.startsWith("mcp_")) {
    const rest = lower.slice(4);
    const sep = rest.indexOf("_");
    return sep > 0 ? rest.slice(0, sep) : rest || null;
  }

  // Slash or colon namespaced MCP format: github/create_issue, linear:list_issues
  const slashIdx = lower.indexOf("/");
  if (slashIdx > 0 && !lower.includes(" ")) {
    return lower.slice(0, slashIdx);
  }
  const colonIdx = lower.indexOf(":");
  if (colonIdx > 0 && !lower.includes(" ")) {
    return lower.slice(0, colonIdx);
  }

  return null;
}
