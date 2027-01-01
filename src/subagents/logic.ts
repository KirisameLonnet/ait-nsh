import type { SubagentSummary, WorkspaceTabTarget } from "@/contracts";

export interface SubagentRow {
  readonly node: SubagentSummary;
  readonly depth: number;
}

/** Depth-first rows; archived agents are dropped and their children move up a level. */
export function flattenSubagents(
  nodes: readonly SubagentSummary[],
  depth = 0,
): readonly SubagentRow[] {
  return nodes.flatMap((node) => {
    const own = node.status === "archived" ? [] : [{ node, depth }];
    return [...own, ...flattenSubagents(node.children ?? [], depth + own.length)];
  });
}

export function isSubagentActive(node: SubagentSummary): boolean {
  return node.status === "running" || node.status === "waiting_permission";
}

/** `"1 needs input · 2 working"`, or a plain count when nothing is in motion. */
export function summarizeSubagents(rows: readonly SubagentRow[]): string {
  const count = (status: SubagentSummary["status"]) =>
    rows.filter((row) => row.node.status === status).length;
  const waiting = count("waiting_permission");
  const running = count("running");
  const failed = count("error");
  const parts = [
    waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} input` : "",
    failed ? `${failed} failed` : "",
    running ? `${running} working` : "",
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return `${rows.length} ${rows.length === 1 ? "subagent" : "subagents"}`;
}

/** The collapsed pill: as few words as possible; the dot and tooltip carry the rest. */
export function subagentPillLabel(rows: readonly SubagentRow[]): string {
  const active = rows.filter((row) => isSubagentActive(row.node)).length;
  if (active) return `${active} active`;
  const failed = rows.filter((row) => row.node.status === "error").length;
  return failed ? `${failed} failed` : `${rows.length} done`;
}

export function subagentTarget(node: SubagentSummary): WorkspaceTabTarget {
  return node.kind === "ait"
    ? { kind: "agent", agentId: node.id }
    : { kind: "provider_subagent", parentAgentId: node.parentAgentId, subagentId: node.id };
}

export type SubagentAction = "guide" | "stop" | "detach" | "archive";

export function subagentActions(node: SubagentSummary): readonly SubagentAction[] {
  const actions: SubagentAction[] = [];
  const active = isSubagentActive(node);
  // Mid-turn guidance exists for provider-native agents; Ait agents have their own composer.
  if (active && node.kind === "provider_native") actions.push("guide");
  if (active) actions.push("stop");
  if (node.kind === "ait") actions.push("detach");
  actions.push("archive");
  return actions;
}
