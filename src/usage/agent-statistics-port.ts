// What the Agent Statistics view needs from the Host: one read-only call for
// `agent.statistics.get.request`. Every optional metric stays `null` when the Host does not report
// it; views omit null fields rather than inventing zeroes.

import { context } from "nsh";

export interface AgentGenerationRate {
  readonly tokens: number;
  readonly elapsedMs: number;
  readonly contentOnly: boolean;
  readonly requests: number;
}

export interface AgentStatisticsData {
  readonly turnId: string | null;
  readonly turnRequests: number | null;
  readonly turnOutputTokens: number | null;
  readonly running: boolean;
  readonly calls: number;
  readonly partial: boolean;
  readonly requests: number | null;
  readonly inputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly cacheWrite1hTokens: number | null;
  readonly childTokens: number | null;
  readonly childPartial?: boolean;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly reportedCostUsd: number | null;
  readonly durationMs: number | null;
  readonly firstTextMs: number | null;
  readonly firstTokenMs: number | null;
  readonly requestDurationMs: number | null;
  readonly generation: AgentGenerationRate | null;
}

export interface AgentStatisticsPort {
  supports(serverId: string, feature: string): boolean;
  get(serverId: string, agentId: string): Promise<AgentStatisticsData>;
}

export const AgentStatisticsPortContext = context<AgentStatisticsPort | undefined>(undefined);

export function useAgentStatisticsPort(): AgentStatisticsPort | undefined {
  return AgentStatisticsPortContext();
}
