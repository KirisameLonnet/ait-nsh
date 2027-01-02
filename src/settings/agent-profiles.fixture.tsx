import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore, type ProviderDescriptor } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { AgentProfilesSection } from "./AgentProfilesSection";
import {
  type AgentProfileRecord,
  type AgentProfilesPort,
  AgentProfilesPortContext,
} from "./agent-profiles-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const profiles = signal<readonly AgentProfileRecord[]>([
  {
    id: "p1",
    name: "UI Work",
    icon: "palette",
    provider: "codex",
    model: "m1",
    notes: "Use for components",
    futureMeta: "preserve-me",
  },
]);
const savedJson = signal("none");
const failSaves = signal(false);

const codex: ProviderDescriptor = {
  id: "codex",
  name: "Codex",
  status: "available",
  enabled: true,
  source: "builtin",
  authState: "unknown",
  models: [{ id: "m1", providerId: "codex", label: "Model One" }],
};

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
  providers: () => [codex],
};

const port: AgentProfilesPort = {
  supports: (_serverId, feature) => feature === "agentProfiles",
  list: async () => profiles(),
  saveAll: async (_serverId, next) => {
    if (failSaves()) throw new Error("write rejected");
    profiles.set(next);
    savedJson.set(JSON.stringify(next));
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <AgentProfilesPortContext.Provider value={port}>
          <View class="flex-1 gap-3 bg-background p-4">
            <View class="flex-row gap-2">
              <Button
                size="sm"
                variant="outline"
                onPress={() => {
                  profiles.set([]);
                  failSaves.set(true);
                }}
              >
                Empty and fail saves
              </Button>
            </View>
            <Text>{`saved:${savedJson()}`}</Text>
            <AgentProfilesSection serverId="s1" />
          </View>
        </AgentProfilesPortContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
