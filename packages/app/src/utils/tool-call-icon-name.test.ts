import { describe, expect, it } from "vitest";
import { extractMcpService, extractShellProgram } from "./tool-call-command-program";
import { resolveToolCallIconName } from "./tool-call-icon-name";

describe("resolveToolCallIconName", () => {
  it("uses the bot icon for task sub-agent details", () => {
    const icon = resolveToolCallIconName("Task", {
      type: "sub_agent",
      subAgentType: "Explore",
      description: "Inspect repository",
      log: "[Read] README.md",
    });

    expect(icon).toBe("bot");
  });

  it("uses the bot icon for task calls without canonical detail", () => {
    const icon = resolveToolCallIconName("Task", {
      type: "unknown",
      input: null,
      output: null,
    });

    expect(icon).toBe("bot");
    expect(resolveToolCallIconName("Task")).toBe("bot");
  });

  it("keeps the brain icon override for thinking calls with unknown detail", () => {
    const icon = resolveToolCallIconName("thinking", {
      type: "unknown",
      input: null,
      output: null,
    });

    expect(icon).toBe("brain");
  });

  it("uses the custom icon from plain_text detail", () => {
    const icon = resolveToolCallIconName("custom_tool", {
      type: "plain_text",
      label: "Background task completed",
      icon: "sparkles",
      text: "notification payload",
    });

    expect(icon).toBe("sparkles");
  });

  it("does not special-case skill tool names", () => {
    const icon = resolveToolCallIconName("skill", {
      type: "plain_text",
      label: "Skill output",
    });

    expect(icon).toBe("wrench");
  });

  it("resolves dedicated icons for shell commands including wrappers and chains", () => {
    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "cd E:\\paseo && git status --short",
      }),
    ).toBe("git");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "Set-Location E:\\paseo; npx vitest run src/tasks-board/model.test.ts",
      }),
    ).toBe("test");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: 'pwsh -NoProfile -Command "gh pr list --state open"',
      }),
    ).toBe("github");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "NODE_ENV=test pnpm --filter @getpaseo/app build",
      }),
    ).toBe("pnpm");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "uv run --with pytest pytest tests/unit",
      }),
    ).toBe("test");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "/usr/bin/python3.12 script.py",
      }),
    ).toBe("python");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "docker compose up -d",
      }),
    ).toBe("docker");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "cargo test --workspace",
      }),
    ).toBe("rust");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "kubectl get pods -A",
      }),
    ).toBe("kubernetes");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "curl -fsSL https://example.com",
      }),
    ).toBe("globe");

    expect(
      resolveToolCallIconName("shell", {
        type: "shell",
        command: "unknown_custom_binary --flag",
      }),
    ).toBe("square_terminal");
  });

  it("resolves dedicated icons for MCP servers across naming conventions", () => {
    expect(resolveToolCallIconName("mcp__github__list_pull_requests")).toBe("github");
    expect(resolveToolCallIconName("mcp_paseo_list_agents")).toBe("paseo");
    expect(resolveToolCallIconName("mcp_agy-fast_fast_batch_search")).toBe("agy");
    expect(resolveToolCallIconName("mcp__feishu__read_doc")).toBe("feishu");
    expect(resolveToolCallIconName("linear:list_issues")).toBe("linear");
    expect(resolveToolCallIconName("notion/search_pages")).toBe("notion");
    expect(resolveToolCallIconName("mcp__postgres__query")).toBe("database");
    expect(
      resolveToolCallIconName("call_mcp_tool", {
        type: "unknown",
        input: { ServerName: "context7", ToolName: "query-docs" },
        output: null,
      }),
    ).toBe("globe");
  });

  it("uses globe for web_search and fetch, and git for worktree_setup", () => {
    expect(
      resolveToolCallIconName("search", {
        type: "search",
        query: "react native svg",
        toolName: "web_search",
      }),
    ).toBe("globe");
    expect(
      resolveToolCallIconName("fetch", {
        type: "fetch",
        url: "https://example.com",
      }),
    ).toBe("globe");
    expect(
      resolveToolCallIconName("worktree", {
        type: "worktree_setup",
        worktreePath: "/tmp/wt",
        branchName: "feat/tasks",
        log: "",
        commands: [],
      }),
    ).toBe("git");
  });
});

describe("extractShellProgram & extractMcpService", () => {
  it("strips Windows executable suffixes and unwraps bash -lc / timeout / sudo", () => {
    expect(extractShellProgram('sudo timeout 30 "C:\\Program Files\\Git\\bin\\git.exe" log')).toBe(
      "git",
    );
    expect(extractShellProgram('bash -lc "FOO=1 rg pattern src"')).toBe("rg");
  });

  it("extracts MCP service names cleanly", () => {
    expect(extractMcpService("mcp__slack__post_message")).toBe("slack");
    expect(extractMcpService("mcp_paseo_browser_snapshot")).toBe("paseo");
    expect(extractMcpService("plain_tool")).toBeNull();
  });
});
