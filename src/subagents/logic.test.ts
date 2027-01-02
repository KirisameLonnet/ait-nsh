import { describe, expect, test } from "nsh/test";

import type { Agent, ProviderDescriptor, SubagentSummary } from "@/contracts";

import { flattenSubagents, subagentActions, subagentFacts, subagentSegments } from "./logic";

const node = (id: string, patch: Partial<SubagentSummary> = {}): SubagentSummary => ({
  id,
  parentAgentId: "root",
  kind: "ait",
  title: id,
  status: "idle",
  updatedAt: 0,
  ...patch,
});

describe("subagent track", () => {
  test("flattens the tree and lifts children of archived agents", () => {
    const rows = flattenSubagents([
      node("a", { children: [node("b")] }),
      node("c", { status: "archived", children: [node("d")] }),
    ]);
    expect(rows.map((r) => [r.node.id, r.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["d", 0],
    ]);
  });

  test("summarizes what needs attention first", () => {
    const rows = flattenSubagents([
      node("a", { status: "running" }),
      node("b", { status: "waiting_permission" }),
      node("c", { status: "running" }),
    ]);
    expect(subagentSegments(rows)).toEqual([
      { mark: "needs_input", text: "1 needs input" },
      { mark: "running", text: "2 working" },
    ]);
    expect(
      subagentSegments(flattenSubagents([node("a", { status: "error" }), node("b", { status: "running" })])),
    ).toEqual([
      { mark: "failed", text: "1 failed" },
      { mark: "running", text: "1 working" },
    ]);
    expect(subagentSegments(flattenSubagents([node("a")]))).toEqual([{ text: "1 subagent" }]);
    expect(subagentSegments(flattenSubagents([node("a"), node("b")]))).toEqual([{ text: "2 subagents" }]);
  });

  test("offers guide only to running native agents and detach only to Ait agents", () => {
    expect(subagentActions(node("a", { kind: "provider_native", status: "running" }))).toEqual([
      "guide",
      "stop",
      "archive",
    ]);
    expect(subagentActions(node("a"))).toEqual(["detach", "archive"]);
  });

  test("names the model, thinking, mode and context a subagent runs with", () => {
    const agent = {
      providerId: "claude",
      modelId: "sonnet",
      thinkingOptionId: "high",
      modeId: "auto",
      contextUsage: { usedTokens: 50_000, maxTokens: 1_000_000, percent: 5 },
    } as unknown as Agent;
    const providers = [
      {
        id: "claude",
        models: [
          {
            id: "sonnet",
            label: "Sonnet",
            thinkingOptions: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    ] as unknown as ProviderDescriptor[];
    const modes = [{ id: "auto", label: "Auto" }];
    expect(subagentFacts(agent, providers, modes)).toBe("Sonnet · High · Auto · 50k / 1m tokens (5%)");
    expect(subagentFacts({ ...agent, modelId: "other", contextUsage: undefined }, [], [])).toBe("other · Auto");
    expect(subagentFacts(undefined, providers, modes)).toBe("");
  });
});
