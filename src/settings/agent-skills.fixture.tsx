import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore, type HostConnectionStatus } from "@/contracts";
import { Button } from "@/ui";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AgentSkillsSection } from "./AgentSkillsSection";
import {
  type AgentSkillsPort,
  AgentSkillsPortContext,
  type AgentSkillsStatus,
} from "./agent-skills-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const statusMode = signal<HostConnectionStatus>("online");
const supported = signal(true);
const failWrite = signal(false);
const last = signal("none");
const skillsState = signal<AgentSkillsStatus>({
  state: "drift",
  ops: [{ kind: "update", name: "orchestrate" }],
  available: ["orchestrate", "review"],
  installed: ["orchestrate"],
  selection: { mode: "all" },
});

const mockStore = createMockAitStore();
const store = {
  ...mockStore,
  hostSnapshot: (serverId: string) => ({
    ...mockStore.hostSnapshot(serverId),
    serverId,
    status: statusMode(),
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

const port: AgentSkillsPort = {
  supports: (_serverId, feature) => feature === "skillManagement" && supported(),
  async getStatus() {
    last.set("getStatus");
    return skillsState();
  },
  async reconcile() {
    if (failWrite()) throw new Error("network lost");
    const next: AgentSkillsStatus = {
      ...skillsState(),
      state: "up-to-date",
      ops: [],
      installed: skillsState().available,
    };
    skillsState.set(next);
    last.set("reconcile");
    return next;
  },
  async uninstall() {
    const next: AgentSkillsStatus = {
      ...skillsState(),
      state: "not-installed",
      ops: [],
      installed: [],
    };
    skillsState.set(next);
    last.set("uninstall");
    return next;
  },
  async saveSelection(_serverId, selection, confirmedRemovals) {
    if (selection.mode === "custom" && !confirmedRemovals && !selection.skills.includes("orchestrate")) {
      return {
        ...skillsState(),
        confirmationRequired: { removals: ["orchestrate"] },
      };
    }
    const next: AgentSkillsStatus = { ...skillsState(), selection };
    skillsState.set(next);
    last.set(`save:${selection.mode}`);
    return { ...next, confirmationRequired: null };
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <AgentSkillsPortContext.Provider value={port}>
          <View class="flex-1 gap-3 bg-background p-4">
            <View class="flex-row gap-2">
              <Button size="sm" variant="outline" onPress={() => failWrite.set(true)}>
                Fail writes
              </Button>
              <Button size="sm" variant="outline" onPress={() => supported.set(false)}>
                Unsupported
              </Button>
              <Button size="sm" variant="outline" onPress={() => statusMode.set("offline")}>
                Offline
              </Button>
            </View>
            <AgentSkillsSection serverId="s1" />
            <Text>{`last:${last()}`}</Text>
          </View>
        </AgentSkillsPortContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
