import type {
  Agent,
  AgentModeOption,
  ProviderDescriptor,
  SubagentSummary,
  WorkspaceTabTarget,
} from "@/contracts";
import type { TrackSegment } from "@/ui";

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

/**
 * What the pill says: every state something is in, with its own mark and count, the most urgent
 * first. A plain count once nothing is happening.
 */
export function subagentSegments(rows: readonly SubagentRow[]): readonly TrackSegment[] {
  const count = (status: SubagentSummary["status"]) =>
    rows.filter((row) => row.node.status === status).length;
  const waiting = count("waiting_permission");
  const failed = count("error");
  const running = count("running");
  const segments: TrackSegment[] = [];
  if (waiting) {
    segments.push({ mark: "needs_input", text: `${waiting} ${waiting === 1 ? "needs" : "need"} input` });
  }
  if (failed) segments.push({ mark: "failed", text: `${failed} failed` });
  if (running) segments.push({ mark: "running", text: `${running} working` });
  if (segments.length) return segments;
  return [{ text: `${rows.length} ${rows.length === 1 ? "subagent" : "subagents"}` }];
}

const tokens = (count: number) =>
  count >= 1_000_000
    ? `${Math.round(count / 1_000_000)}m`
    : count >= 1_000
      ? `${Math.round(count / 1_000)}k`
      : String(Math.round(count));

/** `"bypassPermissions"` -> `"Bypass permissions"`, for a mode of a provider whose labels are not here. */
const sentence = (id: string) => {
  const words = id.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The quiet line under a subagent's title: model, thinking, mode and how full its context is. */
export function subagentFacts(
  agent: Agent | undefined,
  providers: readonly ProviderDescriptor[],
  modes: readonly AgentModeOption[],
): string {
  if (!agent?.modelId) return "";
  const model = providers
    .find((one) => one.id === agent.providerId)
    ?.models.find((one) => one.id === agent.modelId);
  const levels = model?.thinkingOptions ?? [];
  const thinking = (levels.find((one) => one.id === agent.thinkingOptionId) ?? levels[0])?.label;
  const mode = modes.find((one) => one.id === agent.modeId)?.label ?? sentence(agent.modeId);
  const usage = agent.contextUsage;
  const context =
    usage && usage.maxTokens > 0
      ? `${tokens(usage.usedTokens)} / ${tokens(usage.maxTokens)} tokens (${Math.min(100, Math.round(usage.percent))}%)`
      : "";
  return [model?.label ?? agent.modelId, thinking, mode, context].filter(Boolean).join(" · ");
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
