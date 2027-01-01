import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  type AitStorePort,
  DaemonClientContext,
  type DaemonClientPort,
  type ScheduleEntry,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { QuotaFailureNotice, QuotaResumeCard } from "./QuotaResumeCard";

initThemeBus(BUILTIN_THEME_PRESETS);

const FAILURE_ID = "22222222-2222-4222-8222-222222222222";
const schedulesSig = signal<ScheduleEntry[]>([]);
const hostOnlineSig = signal(true);
const supportsSchedulesSig = signal(true);
const failSaveSig = signal(false);
const logSig = signal<string[]>([]);

const mockStore = {
  activeServerId: () => "s1",
  hostSnapshot: () => ({
    serverId: "s1",
    status: hostOnlineSig() ? "online" : "offline",
    features: {
      workspaceNotepad: true,
      hostQueue: true,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: supportsSchedulesSig(),
      terminalProfiles: false,
      scripts: false,
    },
  }),
  schedules: () => schedulesSig(),
  upsertSchedule: (entry: ScheduleEntry) => {
    schedulesSig.update((prev) => [...prev.filter((s) => s.id !== entry.id), entry]);
  },
  removeSchedule: (id: string) => {
    schedulesSig.update((prev) => prev.filter((s) => s.id !== id));
  },
} as unknown as AitStorePort;

const mockDaemon = {
  forServer: () => mockDaemon,
  saveSchedule: async (entry: ScheduleEntry) => {
    if (failSaveSig()) throw new Error("Schedule rejected by host");
    logSig.update((prev) => [...prev, `save:${entry.quotaFailureId}:${entry.targetAgentId}:${entry.cadence.kind}`]);
    return {
      ...entry,
      id: "s1/sch-resume-1",
      nextRunAt: entry.cadence.kind === "once" ? Date.parse(entry.cadence.at) : undefined,
    };
  },
  deleteSchedule: async (_serverId: string, scheduleId: string) => {
    logSig.update((prev) => [...prev, `delete:${scheduleId}`]);
  },
} as unknown as DaemonClientPort;

const futureReset = new Date(Date.now() + 60 * 60_000).toISOString();

mount(() => (
  <AitStoreContext.Provider value={mockStore}>
    <DaemonClientContext.Provider value={mockDaemon}>
      <View class="gap-3 p-4">
        <QuotaFailureNotice message="Claude usage limit reached until reset." />
        <QuotaResumeCard
          serverId="s1"
          workspaceId="s1/w1"
          agentId="s1/a1"
          providerId="claude-code"
          failure={{ id: FAILURE_ID, resetsAt: futureReset, window: "5h" }}
        />
        <View class="flex-row gap-2">
          <View role="button" onPress={() => hostOnlineSig.update((v) => !v)}>
            <Text>toggle-online</Text>
          </View>
          <View role="button" onPress={() => supportsSchedulesSig.update((v) => !v)}>
            <Text>toggle-schedules</Text>
          </View>
          <View role="button" onPress={() => failSaveSig.update((v) => !v)}>
            <Text>toggle-fail</Text>
          </View>
        </View>
        <Text>{logSig().join("|")}</Text>
      </View>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
