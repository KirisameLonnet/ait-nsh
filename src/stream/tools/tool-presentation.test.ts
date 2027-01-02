import { describe, expect, test } from "nsh/test";

import type { ToolCallDetail } from "@/contracts";

import type { ToolCallStreamItem } from "../work-details";
import {
  describeToolCallRow,
  formatGenericToolName,
  formatLiveElapsed,
  getAitToolLeafName,
  isAitToolName,
  LIVE_ELAPSED_THRESHOLD_MS,
  MAX_SUMMARY_CHARS,
  parseMcpToolName,
  resolveRunningStartMs,
  resolveToolRowIcon,
  stripShellBoilerplate,
} from "./index";

function mkTool(
  toolName: string,
  detail: ToolCallDetail,
  opts?: { summary?: string; status?: ToolCallStreamItem["status"] },
): ToolCallStreamItem {
  return {
    id: "tc-1",
    turnId: "t-1",
    createdAt: 1000,
    kind: "tool_call",
    source: "agent",
    toolName,
    summary: opts?.summary,
    status: opts?.status ?? "done",
    detail,
  };
}

describe("tool-name normalization & MCP parsing", () => {
  test("recognizes Ait MCP and dotted namespaces while excluding speak", () => {
    expect(isAitToolName("mcp__ait__agent_create")).toBe(true);
    expect(isAitToolName("mcp__ait_dev__workspace_list")).toBe(true);
    expect(isAitToolName("ait.agent_prompt")).toBe(true);
    expect(isAitToolName("mcp__ait__speak")).toBe(false);
    expect(isAitToolName("mcp__github__list_issues")).toBe(false);
    expect(getAitToolLeafName("mcp__ait__agent_create")).toBe("agent_create");
    expect(getAitToolLeafName("ait.browser_navigate")).toBe("browser_navigate");
    expect(getAitToolLeafName("mcp__github__list_issues")).toBeNull();
  });

  test("parses third-party MCP names and hides mcp__ / __ internals", () => {
    expect(parseMcpToolName("mcp__github__list_pull_requests")).toEqual({
      server: "github",
      tool: "list_pull_requests",
    });
    expect(formatGenericToolName("mcp__github__list_pull_requests")).toBe(
      "GitHub · List pull requests",
    );
    expect(formatGenericToolName("mcp__custom_docs__search_articles")).toBe(
      "Custom Docs · Search articles",
    );
    expect(formatGenericToolName("ToolSearch")).toBe("Tool search");
    expect(formatGenericToolName("CronDelete")).toBe("Cron delete");
    expect(formatGenericToolName("   ")).toBe("Tool");
  });
});

describe("shell command boilerplate stripping", () => {
  test("strips leading cd, export, and set prefixes while preserving quoted delimiters", () => {
    expect(stripShellBoilerplate("cd ~/worktrees/outline && nsh check")).toBe("nsh check");
    expect(
      stripShellBoilerplate(
        'cd ~/worktrees/notify; export PATH="$HOME/.local/share/rustup-nsh/bin:$HOME/.local/bin:$PATH"; npm test',
      ),
    ).toBe("npm test");
    expect(stripShellBoilerplate('cd "/tmp/dir && with; chars" && ls -la')).toBe("ls -la");
    expect(stripShellBoilerplate("set -euo pipefail; cd /repo && cargo test --lib")).toBe(
      "cargo test --lib",
    );
    expect(stripShellBoilerplate("cd /repo\nexport FOO=1\ngit status")).toBe("git status");
  });

  test("never strips a command down to empty string", () => {
    expect(stripShellBoilerplate("cd ~/worktrees/outline")).toBe("cd ~/worktrees/outline");
    expect(stripShellBoilerplate("export PATH=/usr/bin")).toBe("export PATH=/usr/bin");
    expect(stripShellBoilerplate("   ")).toBe("");
  });
});

describe("describeToolCallRow presentation & icons", () => {
  test("maps built-in details to vendor icons, names, and cleaned summaries", () => {
    const shell = describeToolCallRow(
      mkTool("bash", {
        kind: "shell",
        command: 'cd ~/proj && export NODE_ENV=test; npm run verify',
      }),
    );
    expect(shell.icon).toBe("square_terminal");
    expect(shell.displayName).toBe("Shell");
    expect(shell.summary).toBe("npm run verify");

    const shellDesc = describeToolCallRow(
      mkTool("bash", {
        kind: "shell",
        command: "cd ~/proj && long-raw-command --flag",
        description: "Verify stream unit tests",
      }),
    );
    expect(shellDesc.displayName).toBe("Shell");
    expect(shellDesc.summary).toBe("Verify stream unit tests");

    const read = describeToolCallRow(
      mkTool("read", { kind: "read", path: "/repo/src/stream/ThinkingTrace.tsx", content: "" }),
      { cwd: "/repo" },
    );
    expect(read.icon).toBe("eye");
    expect(read.displayName).toBe("Read");
    expect(read.summary).toBe("src/stream/ThinkingTrace.tsx");
    expect(read.filePath).toBe("/repo/src/stream/ThinkingTrace.tsx");

    const edit = describeToolCallRow(
      mkTool("edit", { kind: "edit", path: "/repo/src/app.ts" }),
      { cwd: "/repo" },
    );
    expect(edit.icon).toBe("pencil");
    expect(edit.displayName).toBe("Edit");
    expect(edit.summary).toBe("src/app.ts");

    const search = describeToolCallRow(
      mkTool("grep", { kind: "search", mode: "grep", query: "ToolCallRow", matches: [] }),
    );
    expect(search.icon).toBe("search");
    expect(search.displayName).toBe("Search");
    expect(search.summary).toBe("ToolCallRow");

    const fetchCall = describeToolCallRow(
      mkTool("fetch", { kind: "fetch", url: "https://example.com/spec" }),
    );
    expect(fetchCall.icon).toBe("search");
    expect(fetchCall.displayName).toBe("Fetch");
    expect(fetchCall.summary).toBe("https://example.com/spec");

    const sub = describeToolCallRow(
      mkTool("task", {
        kind: "sub_agent",
        subAgentType: "Explore",
        title: "Locate shimmer helpers",
        activities: [],
      }),
    );
    expect(sub.icon).toBe("bot");
    expect(sub.displayName).toBe("Explore");
    expect(sub.summary).toBe("Locate shimmer helpers");
  });

  test("maps mcp__ait__* tools (current, former aliases, unknown future) with Ait brand icon", () => {
    const create = describeToolCallRow(
      mkTool("mcp__ait__agent_create", {
        kind: "unknown",
        rawName: "mcp__ait__agent_create",
        fields: {
          input: { title: "Tool rows polish", provider: "codex", initialPrompt: "Implement rows" },
          output: { agentId: "ag-42" },
        },
      }),
    );
    expect(create.icon).toBe("ait");
    expect(create.isAitTool).toBe(true);
    expect(create.displayName).toBe("Create agent");
    expect(create.summary).toBe("Tool rows polish");
    expect(create.targetAgentId).toBe("ag-42");
    expect(create.card).toBe("ait_agent_launch");

    const check = describeToolCallRow(
      mkTool("mcp__ait__agent_get", {
        kind: "unknown",
        rawName: "mcp__ait__agent_get",
        fields: { input: { agentId: "ag-42" } },
      }),
      { resolveAgentTitle: (id) => (id === "ag-42" ? "Tool rows polish" : undefined) },
    );
    expect(check.icon).toBe("ait");
    expect(check.displayName).toBe("Check agent");
    expect(check.summary).toBe("Tool rows polish");

    const formerAlias = describeToolCallRow(
      mkTool("mcp__ait__create_workspace", {
        kind: "unknown",
        rawName: "mcp__ait__create_workspace",
        fields: { input: { branchName: "feat/tool-rows", hostId: "build-node" } },
      }),
    );
    expect(formerAlias.icon).toBe("ait");
    expect(formerAlias.displayName).toBe("Create workspace");
    expect(formerAlias.summary).toBe("on build-node · feat/tool-rows");

    const futureAit = describeToolCallRow(
      mkTool("mcp__ait__custom_future_action", {
        kind: "unknown",
        rawName: "mcp__ait__custom_future_action",
        fields: { input: { name: "demo-target" } },
      }),
    );
    expect(futureAit.icon).toBe("ait");
    expect(futureAit.displayName).toBe("Custom future action");
    expect(futureAit.summary).toBe("demo-target");
  });

  test("maps third-party MCP tools cleanly without leaking internal prefixes", () => {
    const gh = describeToolCallRow(
      mkTool("mcp__github__list_issues", {
        kind: "unknown",
        rawName: "mcp__github__list_issues",
        fields: { input: { repo: "org/repo", state: "open" } },
      }),
    );
    expect(gh.icon).toBe("wrench");
    expect(gh.isAitTool).toBe(false);
    expect(gh.mcpServer).toBe("github");
    expect(gh.displayName).toBe("GitHub · List issues");
    expect(gh.summary).toBe("org/repo");
    expect(gh.displayName).not.toContain("mcp__");
  });

  test("handles missing fields, malformed JSON, huge payloads, and special tools safely", () => {
    const missing = describeToolCallRow(
      mkTool("mcp__ait__agent_create", {
        kind: "unknown",
        rawName: "mcp__ait__agent_create",
        fields: {},
      }),
    );
    expect(missing.displayName).toBe("Create agent");
    expect(missing.summary).toBeUndefined();

    const badJson = describeToolCallRow(
      mkTool("mcp__linear__create_issue", {
        kind: "unknown",
        rawName: "mcp__linear__create_issue",
        fields: { input: '{"title": "Broken json without closing quote' },
      }),
    );
    expect(badJson.displayName).toBe("Linear · Create issue");
    expect(badJson.summary).toBe('{"title": "Broken json without closing quote');

    const huge = "x".repeat(200_000);
    const hugeRes = describeToolCallRow(
      mkTool("bash", { kind: "shell", command: huge }),
    );
    expect(hugeRes.summary).toBeDefined();
    expect(hugeRes.summary!.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    expect(hugeRes.summary!.endsWith("…")).toBe(true);

    const ask = describeToolCallRow(
      mkTool("ask_user_question", {
        kind: "unknown",
        rawName: "ask_user_question",
        fields: { input: { questions: [{ question: "Which preset should we use?" }] } },
      }),
    );
    expect(ask.displayName).toBe("Ask user");
    expect(ask.summary).toBe("Which preset should we use?");

    expect(resolveToolRowIcon("speak")).toBe("mic_vocal");
    expect(resolveToolRowIcon("thinking")).toBe("brain");
    expect(resolveToolRowIcon("custom", { kind: "plain_text", icon: "sparkles", text: "" })).toBe(
      "sparkles",
    );
  });

  test("formats live elapsed time only past threshold and sanitizes synthetic timestamps", () => {
    expect(formatLiveElapsed(0)).toBe("");
    expect(formatLiveElapsed(LIVE_ELAPSED_THRESHOLD_MS - 1)).toBe("");
    expect(formatLiveElapsed(LIVE_ELAPSED_THRESHOLD_MS)).toBe("3s");
    expect(formatLiveElapsed(65_400)).toBe("1m 5s");

    const now = 1_800_000_000_000;
    expect(resolveRunningStartMs(7030, now)).toBe(now);
    expect(resolveRunningStartMs(now - 5_000, now)).toBe(now - 5_000);
    expect(resolveRunningStartMs(now + 5_000, now)).toBe(now);
  });
});
