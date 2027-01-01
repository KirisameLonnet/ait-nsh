import { describe, expect, test } from "nsh/test";

import type { SubagentSummary } from "@/contracts";

import { flattenSubagents, subagentActions, subagentPillLabel, summarizeSubagents } from "./logic";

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
    expect(summarizeSubagents(rows)).toBe("1 needs input · 2 working");
    expect(subagentPillLabel(rows)).toBe("3 active");
    expect(subagentPillLabel(flattenSubagents([node("a")]))).toBe("1 done");
    expect(summarizeSubagents(flattenSubagents([node("a")]))).toBe("1 subagent");
  });

  test("offers guide only to running native agents and detach only to Ait agents", () => {
    expect(subagentActions(node("a", { kind: "provider_native", status: "running" }))).toEqual([
      "guide",
      "stop",
      "archive",
    ]);
    expect(subagentActions(node("a"))).toEqual(["detach", "archive"]);
  });
});
