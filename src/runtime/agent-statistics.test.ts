import { describe, expect, test } from "nsh/test";

import { createAgentStatisticsPort, toAgentStatistics } from "./agent-statistics";
import { recordingCore } from "./testing";

describe("agent statistics port", () => {
  test("sends agent.statistics.get.request with bare agentId", async () => {
    const { core, sent } = recordingCore();
    const port = createAgentStatisticsPort(core);
    await port.get("s1", "s1/a1");
    expect(sent.filter((one) => one.method === "agent.statistics.get.request")).toEqual([
      { method: "agent.statistics.get.request", params: { agentId: "a1" } },
    ]);
  });

  test("preserves nulls for missing metrics rather than inventing zeroes", () => {
    const data = toAgentStatistics({
      calls: 2,
      running: false,
      partial: false,
      inputTokens: 100,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      outputTokens: 50,
      reasoningTokens: null,
      reportedCostUsd: null,
      generation: { tokens: 50, elapsedMs: 1000, contentOnly: false, requests: 1 },
    });
    expect(data.calls).toBe(2);
    expect(data.inputTokens).toBe(100);
    expect(data.cacheReadTokens).toBeNull();
    expect(data.reportedCostUsd).toBeNull();
    expect(data.generation).toEqual({ tokens: 50, elapsedMs: 1000, contentOnly: false, requests: 1 });
  });
});
