// Fixture for ScriptsPopoverBody write-once safety tests: popover unmount/remount persistence,
// serverId + workspaceId isolation, and checkStatus reload gating.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type LoadState,
  type WorkspaceDescriptor,
  type WorkspaceScriptDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { clearScriptsState, ScriptsPopoverBody } from "./ScriptsMenu";

initThemeBus(BUILTIN_THEME_PRESETS);

type ScriptRunMode = "ok" | "pending" | "lost";
type ReloadMode = "ready" | "error" | "offline";

function ScriptsSafetyFixture() {
  const baseStore = createMockAitStore();
  const baseDaemon = createMockDaemonClient();

  const openSig = signal(true);
  const hostOnlineSig = signal(true);
  const activeKeySig = signal<"a" | "b">("a");
  const runModeSig = signal<ScriptRunMode>("ok");
  const reloadModeSig = signal<ReloadMode>("ready");
  const stateByScope = new Map<string, LoadState>();
  const logSig = signal<string[]>([]);
  const log = (entry: string) => logSig.update((all) => [...all, entry]);

  let resolvePending: (() => void) | null = null;

  const wsA: WorkspaceDescriptor = {
    ...baseStore.workspaces()[0]!,
    id: "host-a/ws-1",
    serverId: "host-a",
    title: "Workspace A",
  };
  const wsB: WorkspaceDescriptor = {
    ...baseStore.workspaces()[0]!,
    id: "host-b/ws-1",
    serverId: "host-b",
    title: "Workspace B",
  };
  const currentWs = () => (activeKeySig() === "a" ? wsA : wsB);

  const scripts: readonly WorkspaceScriptDescriptor[] = [
    { id: "lint", name: "lint", kind: "script", command: "npm run lint", status: "idle" },
  ];

  const store = {
    ...baseStore,
    workspaces: () => [wsA, wsB],
    workspaceById: (id: string) => (id === wsA.id ? wsA : id === wsB.id ? wsB : undefined),
    activeServerId: () => currentWs().serverId,
    activeWorkspaceId: () => currentWs().id,
    activeWorkspace: () => currentWs(),
    hostSnapshot: (serverId: string) => ({
      serverId,
      status: hostOnlineSig() ? ("online" as const) : ("offline" as const),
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
    }),
    workspaceScripts: () => scripts,
    resourceState: (name: string, scopeId: string) =>
      name === "scripts" ? stateByScope.get(scopeId) : undefined,
    async reloadResource(name: string, scopeId: string) {
      log(`reload:${name}:${scopeId}`);
      if (name !== "scripts") return;
      const mode = reloadModeSig();
      if (mode === "ready") {
        stateByScope.set(scopeId, { status: "ready" });
      } else if (mode === "offline") {
        stateByScope.set(scopeId, { status: "offline" });
      } else {
        stateByScope.set(scopeId, { status: "error", error: "Host read failed" });
      }
    },
  };

  const makeDaemon = (scopedServer?: string) => ({
    ...baseDaemon,
    forServer: (sid: string) => makeDaemon(sid),
    async runWorkspaceScript(workspaceId: string, scriptId: string, action: string) {
      log(`run:${scopedServer ?? ""}:${workspaceId}:${scriptId}:${action}`);
      const mode = runModeSig();
      if (mode === "lost") {
        throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
      }
      if (mode === "pending") {
        await new Promise<void>((resolve) => {
          resolvePending = resolve;
        });
      }
    },
  });

  const daemon = makeDaemon();

  return (
    <Window id="main">
      {() => (
        <AitStoreContext.Provider value={store}>
          <DaemonClientContext.Provider value={daemon}>
            <View class="flex-1 gap-2 bg-background p-4">
              <View class="flex-row flex-wrap gap-1">
                <View role="button" accessibilityLabel="toggle popover" onPress={() => openSig.update((v) => !v)}>
                  <Text class="text-xs">toggle popover</Text>
                </View>
                <View role="button" accessibilityLabel="switch ws-a" onPress={() => activeKeySig.set("a")}>
                  <Text class="text-xs">switch ws-a</Text>
                </View>
                <View role="button" accessibilityLabel="switch ws-b" onPress={() => activeKeySig.set("b")}>
                  <Text class="text-xs">switch ws-b</Text>
                </View>
                <View role="button" accessibilityLabel="mode pending" onPress={() => runModeSig.set("pending")}>
                  <Text class="text-xs">mode pending</Text>
                </View>
                <View role="button" accessibilityLabel="mode lost" onPress={() => runModeSig.set("lost")}>
                  <Text class="text-xs">mode lost</Text>
                </View>
                <View role="button" accessibilityLabel="mode ok" onPress={() => runModeSig.set("ok")}>
                  <Text class="text-xs">mode ok</Text>
                </View>
                <View role="button" accessibilityLabel="resolve pending" onPress={() => { resolvePending?.(); resolvePending = null; }}>
                  <Text class="text-xs">resolve pending</Text>
                </View>
                <View role="button" accessibilityLabel="reload ready" onPress={() => reloadModeSig.set("ready")}>
                  <Text class="text-xs">reload ready</Text>
                </View>
                <View role="button" accessibilityLabel="reload error" onPress={() => reloadModeSig.set("error")}>
                  <Text class="text-xs">reload error</Text>
                </View>
                <View role="button" accessibilityLabel="reload offline" onPress={() => reloadModeSig.set("offline")}>
                  <Text class="text-xs">reload offline</Text>
                </View>
                <View role="button" accessibilityLabel="host offline" onPress={() => hostOnlineSig.set(false)}>
                  <Text class="text-xs">host offline</Text>
                </View>
                <View role="button" accessibilityLabel="host online" onPress={() => hostOnlineSig.set(true)}>
                  <Text class="text-xs">host online</Text>
                </View>
                <View role="button" accessibilityLabel="reset scripts state" onPress={() => clearScriptsState()}>
                  <Text class="text-xs">reset scripts state</Text>
                </View>
              </View>

              <If when={openSig()}>
                <ScriptsPopoverBody
                  workspaceId={currentWs().id}
                  serverId={currentWs().serverId}
                  readOnly={false}
                  hostOnline={hostOnlineSig()}
                  onOpenTerminal={() => {}}
                />
              </If>

              <Text accessibilityLabel="log" class="text-xs text-muted-foreground">
                {logSig().join("|")}
              </Text>
            </View>
          </DaemonClientContext.Provider>
        </AitStoreContext.Provider>
      )}
    </Window>
  );
}

mount(() => <ScriptsSafetyFixture />);
