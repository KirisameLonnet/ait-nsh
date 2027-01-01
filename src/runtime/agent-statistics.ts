// `AgentStatisticsPort` over `agent.statistics.get.request`.

import type { AgentGenerationRate, AgentStatisticsData, AgentStatisticsPort } from "../usage/agent-statistics-port";
import { type CorePort, request } from "./host";
import { bareId } from "./keys";
import { num, obj, str } from "./wire";

const nullableNum = (value: unknown): number | null => {
  const n = num(value);
  return n === undefined ? null : n;
};

const generationOf = (raw: unknown): AgentGenerationRate | null => {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const one = obj(raw);
  const tokens = num(one.tokens);
  const elapsedMs = num(one.elapsedMs);
  const requests = num(one.requests);
  if (tokens === undefined || elapsedMs === undefined || requests === undefined || elapsedMs <= 0) {
    return null;
  }
  return {
    tokens,
    elapsedMs,
    contentOnly: one.contentOnly === true,
    requests,
  };
};

export function toAgentStatistics(raw: unknown): AgentStatisticsData {
  const one = obj(raw);
  return {
    turnId: str(one.turnId) ?? null,
    turnRequests: nullableNum(one.turnRequests),
    turnOutputTokens: nullableNum(one.turnOutputTokens),
    running: one.running === true,
    calls: num(one.calls) ?? 0,
    partial: one.partial === true,
    requests: nullableNum(one.requests),
    inputTokens: nullableNum(one.inputTokens),
    cacheReadTokens: nullableNum(one.cacheReadTokens),
    cacheWriteTokens: nullableNum(one.cacheWriteTokens),
    cacheWrite1hTokens: nullableNum(one.cacheWrite1hTokens),
    childTokens: nullableNum(one.childTokens),
    ...(typeof one.childPartial === "boolean" ? { childPartial: one.childPartial } : {}),
    outputTokens: nullableNum(one.outputTokens),
    reasoningTokens: nullableNum(one.reasoningTokens),
    reportedCostUsd: nullableNum(one.reportedCostUsd),
    durationMs: nullableNum(one.durationMs),
    firstTextMs: nullableNum(one.firstTextMs),
    firstTokenMs: nullableNum(one.firstTokenMs),
    requestDurationMs: nullableNum(one.requestDurationMs),
    generation: generationOf(one.generation),
  };
}

export function createAgentStatisticsPort(core: CorePort): AgentStatisticsPort {
  return {
    supports(serverId, feature) {
      return core.hosts().find((view) => view.serverId === serverId)?.features.includes(feature) ?? false;
    },
    async get(serverId, agentId) {
      const answer = await request(core, serverId, "agent.statistics.get.request", {
        agentId: bareId(agentId),
      });
      return toAgentStatistics(answer);
    },
  };
}
