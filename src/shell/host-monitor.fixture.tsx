// Fixture for HostMonitor UI tests and screenshots.
// Covers multi-host switching (Follow workspace / specific host), online live sampling,
// offline with reconnect, upgrade required, failed refresh with retry, and initial loading.

import { batch, mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  type HostMetricsSample,
  type HostProfile,
  type HostRuntimeSnapshot,
  type LoadState,
  PanelRegistryContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { createShellActions, ShellContext } from "./actions";
import { registerAllPanels } from "./register-panels";
import { setSidebarVisible } from "./state";
import { StatusBar } from "./StatusBar";

initThemeBus(BUILTIN_THEME_PRESETS);

type MonitorScenario = "online" | "offline" | "upgrade" | "failed" | "loading";

const BASE_TIME = Date.UTC(2027, 0, 2, 13, 0, 0);

function makeWaveHistory(
  count: number,
  seed: { cpuBase: number; cpuAmp: number; memBase: number; rxBase: number; txBase: number; gapAt?: number },
): HostMetricsSample[] {
  const out: HostMetricsSample[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = BASE_TIME + i * 2_000;
    const isGap = seed.gapAt !== undefined && i >= seed.gapAt && i <= seed.gapAt + 2;
    const wave = Math.sin(i * 0.35);
    const wave2 = Math.cos(i * 0.22);
    const cpu = isGap ? null : Math.max(2, Math.min(96, seed.cpuBase + wave * seed.cpuAmp + wave2 * 4));
    const memPct = Math.max(10, Math.min(92, seed.memBase + Math.sin(i * 0.14) * 5));
    const rx = isGap ? null : Math.max(0, Math.round(seed.rxBase * (1 + 0.55 * Math.sin(i * 0.4))));
    const tx = isGap ? null : Math.max(0, Math.round(seed.txBase * (1 + 0.45 * Math.cos(i * 0.32))));
    out.push({
      at,
      cpuPercent: cpu,
      memoryUsedBytes: Math.round((memPct / 100) * 32 * 1024 ** 3),
      memoryTotalBytes: 32 * 1024 ** 3,
      memoryPressurePercent: memPct,
      rxBytesPerSec: rx,
      txBytesPerSec: tx,
    });
  }
  return out;
}

function HostMonitorFixture() {
  const baseStore = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const commands = createCommandRegistry();
  const panels = createPanelRegistry();
  registerAllPanels(panels);

  const scenarioSig = signal<MonitorScenario>("online");
  const cleanShotSig = signal(false);
  void Storage.getItem("shots.clean").then((v) => {
    if (v === "1") cleanShotSig.set(true);
  });
  void Storage.getItem("shots.scenario").then((v) => {
    if (v === "online" || v === "offline" || v === "upgrade" || v === "failed" || v === "loading") {
      scenarioSig.set(v);
    }
  });

  const tickSig = signal(0);
  const logSig = signal<string[]>([]);
  const log = (entry: string) => logSig.update((all) => [...all, entry]);

  const studioHost: HostProfile = {
    ...baseStore.hosts()[0]!,
    id: "host-studio",
    name: "Studio Mac",
    daemonVersion: "0.12.4",
    platformOs: "macos",
  };
  const buildHost: HostProfile = {
    ...studioHost,
    id: "host-build",
    name: "Build Linux",
    isLocal: false,
    daemonVersion: "0.12.4",
    platformOs: "linux",
  };
  const offlineHost: HostProfile = {
    ...studioHost,
    id: "host-edge",
    name: "Edge Node",
    isLocal: false,
    daemonVersion: "0.11.9",
    platformOs: "linux",
  };

  const studioHistory = makeWaveHistory(32, {
    cpuBase: 28,
    cpuAmp: 14,
    memBase: 54,
    rxBase: 2.4 * 1024 * 1024,
    txBase: 640 * 1024,
    gapAt: 14,
  });
  const buildHistory = makeWaveHistory(24, {
    cpuBase: 72,
    cpuAmp: 12,
    memBase: 76,
    rxBase: 8.2 * 1024 * 1024,
    txBase: 3.1 * 1024 * 1024,
  });

  const studioSnapshot = (): HostRuntimeSnapshot => {
    const s = scenarioSig();
    const tick = tickSig();
    const latest = studioHistory[studioHistory.length - 1]!;
    const bumpedAt = latest.at + tick * 2_000;
    const bumpedCpu = tick > 0 ? 41 + tick * 2 : (latest.cpuPercent ?? 28);
    const offline = s === "offline";
    const loading = s === "loading";
    const upgrade = s === "upgrade";
    return {
      serverId: studioHost.id,
      status: offline ? "offline" : "online",
      latencyMs: offline ? undefined : 4,
      errorMessage: offline ? "Connection to daemon lost." : undefined,
      metrics: loading
        ? undefined
        : {
            cpuPercent: bumpedCpu,
            cpuPercentRaw: bumpedCpu,
            memoryUsedBytes: 17.8 * 1024 ** 3,
            memoryTotalBytes: 32 * 1024 ** 3,
            memoryPressurePercent: 56,
            disks: [
              { mount: "/", totalBytes: 1000 * 1024 ** 3, availableBytes: 412 * 1024 ** 3 },
              {
                mount: "/Volumes/Work",
                totalBytes: 2000 * 1024 ** 3,
                availableBytes: 760 * 1024 ** 3,
              },
            ],
            netRxBytesPerSec: 2.6 * 1024 * 1024,
            netTxBytesPerSec: 520 * 1024,
            platform: "macos",
            cpuCount: 12,
            uptimeSeconds: 4 * 86400 + 3 * 3600,
            sampledAt: bumpedAt,
            history: studioHistory,
          },
      features: {
        workspaceNotepad: true,
        hostQueue: true,
        browserAutomation: true,
        realtimeVoice: false,
        dictation: false,
        schedules: true,
        terminalProfiles: true,
        scripts: true,
        hostStats: !upgrade,
      },
    };
  };

  const buildSnapshot = (): HostRuntimeSnapshot => {
    const latest = buildHistory[buildHistory.length - 1]!;
    return {
      serverId: buildHost.id,
      status: "online",
      latencyMs: 18,
      metrics: {
        cpuPercent: latest.cpuPercent ?? 72,
        cpuPercentRaw: latest.cpuPercent ?? 72,
        memoryUsedBytes: 48.6 * 1024 ** 3,
        memoryTotalBytes: 64 * 1024 ** 3,
        disks: [
          { mount: "/", totalBytes: 500 * 1024 ** 3, availableBytes: 125 * 1024 ** 3 },
          { mount: "/data", totalBytes: 4000 * 1024 ** 3, availableBytes: 1620 * 1024 ** 3 },
        ],
        netRxBytesPerSec: 8.5 * 1024 * 1024,
        netTxBytesPerSec: 3.4 * 1024 * 1024,
        platform: "linux",
        cpuCount: 32,
        uptimeSeconds: 12 * 86400 + 7 * 3600,
        sampledAt: latest.at,
        history: buildHistory,
      },
      features: {
        workspaceNotepad: true,
        hostQueue: true,
        browserAutomation: true,
        realtimeVoice: false,
        dictation: false,
        schedules: true,
        terminalProfiles: true,
        scripts: true,
        hostStats: true,
      },
    };
  };

  const offlineSnapshot = (): HostRuntimeSnapshot => ({
    serverId: offlineHost.id,
    status: "offline",
    errorMessage: "SSH tunnel closed.",
    features: {
      workspaceNotepad: true,
      hostQueue: true,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: true,
      terminalProfiles: true,
      scripts: true,
      hostStats: true,
    },
  });

  const store = {
    ...baseStore,
    hosts: () => [studioHost, buildHost, offlineHost],
    allHosts: () => [studioHost, buildHost, offlineHost],
    activeServerId: () => studioHost.id,
    hostSnapshot: (id: string) => {
      if (id === studioHost.id) return studioSnapshot();
      if (id === buildHost.id) return buildSnapshot();
      if (id === offlineHost.id) return offlineSnapshot();
      return undefined;
    },
    resourceState: (name: string, scopeId: string): LoadState | undefined => {
      if (name === "hostStats" && scopeId === studioHost.id && scenarioSig() === "failed") {
        return { status: "error", error: "Stats request timed out." };
      }
      return undefined;
    },
    retryHostConnection(serverId: string) {
      log(`reconnect:${serverId}`);
    },
    retryHostStats(serverId: string) {
      log(`retryStats:${serverId}`);
    },
  };

  setSidebarVisible(true);
  const shell = createShellActions(store, baseDaemon, panels, () => "desktop");

  const setScenario = (next: MonitorScenario) => {
    batch(() => {
      scenarioSig.set(next);
    });
  };

  return (
    <Window id="main">
      {() => (
        <AitStoreContext.Provider value={store}>
          <DaemonClientContext.Provider value={baseDaemon}>
            <CommandRegistryContext.Provider value={commands}>
              <PanelRegistryContext.Provider value={panels}>
                <ShellContext.Provider value={shell}>
                  <View class="flex-1 flex-col bg-ait-sidebar">
                    <View class="flex-1 flex-col justify-between gap-2 p-2 pb-0">
                      <View class="min-h-0 flex-1 flex-col justify-between rounded-xl bg-background p-4">
                        <If
                          when={!cleanShotSig()}
                          else={
                            <View class="gap-1.5">
                              <Text class="text-sm font-medium text-foreground">
                                Workspace Session
                              </Text>
                              <Text class="text-xs text-muted-foreground">
                                Host monitor preview backdrop
                              </Text>
                            </View>
                          }
                        >
                          <View class="flex-row flex-wrap gap-1">
                            {(["online", "offline", "upgrade", "failed", "loading"] as const).map(
                              (name) => (
                                <View
                                  role="button"
                                  accessibilityLabel={`scenario ${name}`}
                                  onPress={() => setScenario(name)}
                                  class="rounded bg-card px-2 py-1"
                                >
                                  <Text class="text-xs text-foreground">{`scenario ${name}`}</Text>
                                </View>
                              ),
                            )}
                            <View
                              role="button"
                              accessibilityLabel="tick sample"
                              onPress={() => tickSig.update((n) => n + 1)}
                              class="rounded bg-card px-2 py-1"
                            >
                              <Text class="text-xs text-foreground">tick sample</Text>
                            </View>
                          </View>
                          <Text accessibilityLabel="log" class="text-xs text-muted-foreground">
                            {logSig().join("|")}
                          </Text>
                        </If>
                      </View>
                    </View>
                    <StatusBar />
                  </View>
                </ShellContext.Provider>
              </PanelRegistryContext.Provider>
            </CommandRegistryContext.Provider>
          </DaemonClientContext.Provider>
        </AitStoreContext.Provider>
      )}
    </Window>
  );
}

mount(() => <HostMonitorFixture />);
