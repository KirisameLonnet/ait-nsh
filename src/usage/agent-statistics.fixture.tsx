import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { Button } from "@/ui";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AgentStatistics } from "./AgentStatistics";
import {
  type AgentStatisticsData,
  type AgentStatisticsPort,
  AgentStatisticsPortContext,
} from "./agent-statistics-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const mode = signal<"full" | "empty" | "error">("full");
const mockStore = createMockAitStore();
const store = {
  ...mockStore,
  hostSnapshot: (serverId: string) => ({
    ...mockStore.hostSnapshot(serverId),
    serverId,
    status: "online" as const,
    features: mockStore.hostSnapshot(serverId)?.features ?? {
      workspaceNotepad: false,
      hostQueue: false,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: false,
      terminalProfiles: false,
      scripts: false,
    },
  }),
};

const sampleFull: AgentStatisticsData = {
  turnId: "t1",
  turnRequests: 2,
  turnOutputTokens: 120,
  running: false,
  calls: 3,
  partial: false,
  requests: 4,
  inputTokens: 1000,
  cacheReadTokens: 500,
  cacheWriteTokens: 500,
  cacheWrite1hTokens: null,
  childTokens: null,
  outputTokens: 300,
  reasoningTokens: 80,
  reportedCostUsd: 0.0123,
  durationMs: 2500,
  firstTextMs: null,
  firstTokenMs: 400,
  requestDurationMs: 2000,
  generation: { tokens: 100, elapsedMs: 2000, contentOnly: false, requests: 2 },
};

const sampleEmpty: AgentStatisticsData = {
  ...sampleFull,
  calls: 0,
  inputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  reportedCostUsd: null,
  generation: null,
};

const port: AgentStatisticsPort = {
  supports: (_serverId, feature) => feature === "agentStatistics",
  async get() {
    if (mode() === "error") throw new Error("boom");
    return mode() === "empty" ? sampleEmpty : sampleFull;
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <AgentStatisticsPortContext.Provider value={port}>
          <View class="flex-1 gap-3 bg-background p-4">
            <View class="flex-row gap-2">
              <Button size="sm" variant="outline" onPress={() => mode.set("full")}>
                Full
              </Button>
              <Button size="sm" variant="outline" onPress={() => mode.set("empty")}>
                Empty
              </Button>
              <Button size="sm" variant="outline" onPress={() => mode.set("error")}>
                Error
              </Button>
            </View>
            <If when={mode() === "full"}>
              <AgentStatistics serverId="s1" agentId="a1" />
            </If>
            <If when={mode() === "empty"}>
              <AgentStatistics serverId="s1" agentId="a2" />
            </If>
            <If when={mode() === "error"}>
              <AgentStatistics serverId="s1" agentId="a3" />
            </If>
          </View>
        </AgentStatisticsPortContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
