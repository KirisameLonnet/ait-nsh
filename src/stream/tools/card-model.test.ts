import { describe, expect, test } from "nsh/test";

import type { Agent, ToolCallDetail } from "@/contracts";

import type { ToolCallStreamItem } from "../work-details";
import {
  buildAgentLaunchCardModel,
  buildAgentListCardModel,
  buildBrowserCardModel,
  buildGenericCardModel,
  buildScheduleCardModel,
  buildTerminalCardModel,
  buildWorkspaceCardModel,
  describeToolCallRow,
  isMonoField,
  parseProviderAndModel,
  unwrapMcpPayload,
} from "./index";

function mkTool(toolName: string, detail: ToolCallDetail): ToolCallStreamItem {
  return {
    id: "tc-card",
    turnId: "t1",
    createdAt: 1000,
    kind: "tool_call",
    source: "agent",
    toolName,
    status: "done",
    detail,
  };
}

describe("card-model structured decomposition & MCP unwrapping", () => {
  test("unwraps MCP structuredContent and JSON-encoded text blocks safely", () => {
    expect(
      unwrapMcpPayload({
        content: [{ type: "text", text: '{"agentId":"a1","status":"running"}' }],
      }),
    ).toEqual({ agentId: "a1", status: "running" });

    expect(
      unwrapMcpPayload({
        structuredContent: { workspaceId: "w1" },
        content: [{ type: "text", text: "ignored duplicate" }],
      }),
    ).toEqual({ workspaceId: "w1" });

    expect(unwrapMcpPayload('{"broken": true')).toBe('{"broken": true');
  });

  test("decomposes nested objects in generic cards instead of dumping raw JSON", () => {
    const tool = mkTool("mcp__github__create_review", {
      kind: "unknown",
      rawName: "mcp__github__create_review",
      fields: {
        input: {
          prompt: "Please review the **diff** carefully.",
          repo: "acme/app",
          path: "/workspace/acme/src/index.ts",
          settings: { modeId: "auto", thinkingOptionId: "high" },
        },
        output: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                reviewId: "rev-9",
                meta: { approved: true, comments: 3 },
              }),
            },
          ],
        },
      },
    });
    const row = describeToolCallRow(tool);
    const card = buildGenericCardModel(tool, row);

    expect(card.sections.map((s) => s.title)).toEqual(["Prompt", "Details", "Result"]);
    expect(card.sections[0]!.prose[0]!.text).toContain("review the **diff**");

    const detailLabels = card.sections[1]!.fields.map((f) => [f.label, f.value, f.mono]);
    expect(detailLabels).toContainEqual(["Mode", "auto", false]);
    expect(detailLabels).toContainEqual(["Thinking", "high", false]);
    expect(detailLabels).toContainEqual(["Path", "/workspace/acme/src/index.ts", true]);

    const resultFields = card.sections[2]!.fields;
    expect(resultFields.some((f) => f.label === "Approved" && f.value === "Yes")).toBe(true);
    expect(resultFields.some((f) => f.value.includes("{"))).toBe(false);
    expect(card.rawJson).toContain('"reviewId": "rev-9"');
  });

  test("classifies mono fields strictly to code/command/path/id keys", () => {
    expect(isMonoField("cwd", "/repo/app")).toBe(true);
    expect(isMonoField("command", "npm test")).toBe(true);
    expect(isMonoField("branchName", "feat/tool-rows")).toBe(true);
    expect(isMonoField("title", "Typography Audit")).toBe(false);
    expect(isMonoField("modeId", "auto")).toBe(false);
  });

  test("parses provider/model strings into icon keys and model labels", () => {
    expect(parseProviderAndModel("antigravity/gemini-4-neon")).toEqual({
      providerId: "antigravity",
      providerLabel: "Antigravity",
      modelLabel: "gemini-4-neon",
    });
    expect(parseProviderAndModel("anthropic", "claude-sonnet-4-6")).toEqual({
      providerId: "claude",
      providerLabel: "Claude",
      modelLabel: "claude-sonnet-4-6",
    });
  });
});

describe("dedicated Ait tool card models", () => {
  test("agent_create extracts live store status, provider/model, prompt, and flattened settings", () => {
    const tool = mkTool("mcp__ait__agent_create", {
      kind: "unknown",
      rawName: "mcp__ait__agent_create",
      fields: {
        input: {
          title: "Typography Audit",
          provider: "antigravity/gemini-4-neon",
          cwd: "/workspace/demo-app",
          settings: { modeId: "auto", thinkingOptionId: "high" },
          initialPrompt: "Audit heading sizes across settings.",
        },
        output: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                agentId: "ag-42",
                agent: { id: "ag-42", title: "Typography Audit", status: "running" },
              }),
            },
          ],
        },
      },
    });
    const liveAgent: Agent = {
      id: "s1/ag-42",
      serverId: "s1",
      workspaceId: "w1",
      title: "Typography Audit (Renamed)",
      status: "idle",
      providerId: "antigravity",
      modelId: "gemini-4-neon",
      modeId: "auto",
      unread: false,
      subagents: [],
      createdAt: 1000,
      updatedAt: 2000,
    };
    const row = describeToolCallRow(tool);
    const card = buildAgentLaunchCardModel(tool, row, liveAgent, "s1");

    expect(card.targetAgentId).toBe("ag-42");
    expect(card.title).toBe("Typography Audit (Renamed)");
    expect(card.providerId).toBe("antigravity");
    expect(card.modelLabel).toBe("gemini-4-neon");
    expect(card.status).toBe("idle");
    expect(card.prompt).toBe("Audit heading sizes across settings.");
    expect(card.details.some((f) => f.label === "Mode" && f.value === "auto")).toBe(true);
    expect(card.details.some((f) => f.label === "Thinking" && f.value === "high")).toBe(true);
  });

  test("agent_list and agent_activity_read populate agent rows and activities", () => {
    const listTool = mkTool("mcp__ait__agent_list", {
      kind: "unknown",
      rawName: "mcp__ait__agent_list",
      fields: {
        input: { limit: 10 },
        output: {
          agents: [
            { id: "ag-1", title: "Panel polish", provider: "claude", status: "running" },
            { id: "ag-2", title: "Diff fix", provider: "codex", status: "idle" },
          ],
        },
      },
    });
    const listCard = buildAgentListCardModel(listTool, describeToolCallRow(listTool));
    expect(listCard.agents).toHaveLength(2);
    expect(listCard.agents[0]!.title).toBe("Panel polish");
    expect(listCard.agents[1]!.providerId).toBe("codex");

    const actTool = mkTool("mcp__ait__agent_activity_read", {
      kind: "unknown",
      rawName: "mcp__ait__agent_activity_read",
      fields: {
        input: { agentId: "ag-1", limit: 5 },
        output: { entries: [{ summary: "Ran unit tests" }, { summary: "Updated docs" }] },
      },
    });
    const actCard = buildAgentListCardModel(actTool, describeToolCallRow(actTool));
    expect(actCard.agents[0]!.id).toBe("ag-1");
    expect(actCard.activities).toEqual(["Ran unit tests", "Updated docs"]);
  });

  test("workspace, terminal, schedule, and browser screenshot card models extract key fields & images", () => {
    const ws = buildWorkspaceCardModel(
      mkTool("mcp__ait__workspace_create", {
        kind: "unknown",
        rawName: "mcp__ait__workspace_create",
        fields: { input: { branchName: "feat/cards", isolation: "worktree", hostId: "build-1" } },
      }),
      describeToolCallRow(
        mkTool("mcp__ait__workspace_create", {
          kind: "unknown",
          rawName: "mcp__ait__workspace_create",
          fields: {},
        }),
      ),
    );
    expect(ws.heading).toBe("feat/cards");
    expect(ws.fields.some((f) => f.label === "Branch" && f.mono)).toBe(true);

    const term = buildTerminalCardModel(
      mkTool("mcp__ait__terminal_capture", {
        kind: "unknown",
        rawName: "mcp__ait__terminal_capture",
        fields: { input: { terminalId: "term-1", lines: 20 }, output: { output: "$ ok\nready" } },
      }),
      describeToolCallRow(
        mkTool("mcp__ait__terminal_capture", {
          kind: "unknown",
          rawName: "mcp__ait__terminal_capture",
          fields: {},
        }),
      ),
    );
    expect(term.outputText).toBe("$ ok\nready");

    const sched = buildScheduleCardModel(
      mkTool("mcp__ait__schedule_create", {
        kind: "unknown",
        rawName: "mcp__ait__schedule_create",
        fields: {
          input: { name: "Nightly check", cron: "0 2 * * *", prompt: "Run smoke suite." },
        },
      }),
      describeToolCallRow(
        mkTool("mcp__ait__schedule_create", {
          kind: "unknown",
          rawName: "mcp__ait__schedule_create",
          fields: {},
        }),
      ),
    );
    expect(sched.heading).toBe("Nightly check");
    expect(sched.prompt).toBe("Run smoke suite.");
    expect(sched.fields.some((f) => f.label === "Cron" && f.mono)).toBe(true);

    const shot = buildBrowserCardModel(
      mkTool("mcp__ait__browser_screenshot", {
        kind: "unknown",
        rawName: "mcp__ait__browser_screenshot",
        fields: {
          input: { url: "https://example.test/dashboard" },
          output: {
            content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
          },
        },
      }),
      describeToolCallRow(
        mkTool("mcp__ait__browser_screenshot", {
          kind: "unknown",
          rawName: "mcp__ait__browser_screenshot",
          fields: {},
        }),
      ),
    );
    expect(shot.images).toEqual(["data:image/png;base64,iVBORw0KGgo="]);
  });
});
