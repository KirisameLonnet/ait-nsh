import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type LoadState,
  type ScheduleEntry,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { SchedulesView } from "./SchedulesView";

initThemeBus(BUILTIN_THEME_PRESETS);

const baseStore = createMockAitStore();
const baseClient = createMockDaemonClient();

const loadStateSig = signal<LoadState>({ status: "ready" });
const openedAgentsSig = signal<string[]>([]);
const reloadCountSig = signal(0);

const hostId = baseStore.hosts()[0]!.id;
const wsId = baseStore.workspaces()[0]!.id;

baseStore.upsertSchedule({
  id: `${hostId}/sch-active`,
  serverId: hostId,
  workspaceId: wsId,
  name: "Morning check",
  prompt: "Check repo status",
  status: "upcoming",
  cadence: { kind: "once", at: "2030-05-01T09:00:00.000Z" },
  providerId: "claude",
  modelId: "sonnet",
  runs: [
    {
      id: "run-1",
      scheduledFor: Date.parse("2030-05-01T09:00:00.000Z"),
      startedAt: Date.parse("2030-05-01T09:00:01.000Z"),
      endedAt: Date.parse("2030-05-01T09:00:05.000Z"),
      status: "succeeded",
      agentId: `${hostId}/agent-sched-1`,
      workspaceId: wsId,
      output: "Check passed cleanly",
    },
  ],
});

baseStore.upsertSchedule({
  id: `${hostId}/sch-ended`,
  serverId: hostId,
  workspaceId: wsId,
  name: "Done task",
  prompt: "Archived run",
  status: "completed",
  cadence: { kind: "every", intervalMinutes: 60 },
  providerId: "claude",
});

const store: AitStorePort = {
  ...baseStore,
  resourceState: (name) => (name === "schedules" ? loadStateSig() : undefined),
  reloadResource: (name) => {
    if (name === "schedules") {
      reloadCountSig.update((n) => n + 1);
      loadStateSig.set({ status: "ready" });
    }
  },
  openWorkspaceTarget: (target) => {
    if (target.kind === "agent") openedAgentsSig.update((list) => [...list, target.agentId]);
    baseStore.openWorkspaceTarget(target);
  },
};

const client = {
  ...baseClient,
  async inspectSchedule(_serverId: string, scheduleId: string): Promise<ScheduleEntry | null> {
    return store.schedules().find((s) => s.id === scheduleId) ?? null;
  },
  async getScheduleLogs(_serverId: string, scheduleId: string) {
    return store.schedules().find((s) => s.id === scheduleId)?.runs ?? [];
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={client}>
          <View class="flex-1 bg-background p-2">
            <View class="flex-row gap-2 pb-2">
              <View role="button" onPress={() => loadStateSig.set({ status: "error", error: "Boom" })}>
                <Text>set-error</Text>
              </View>
              <View role="button" onPress={() => loadStateSig.set({ status: "loading" })}>
                <Text>set-loading</Text>
              </View>
              <Text>opened:{openedAgentsSig().join(",")}</Text>
              <Text>reloads:{reloadCountSig()}</Text>
            </View>
            <SchedulesView />
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
