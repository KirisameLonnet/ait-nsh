// Fixture for StatusBarSharing safety tests: host-scoped share list, cancellation on early return,
// late setShare/removeShare reply isolation, confirmStop host guard, and module-level writer lock.

import { batch, mount, signal, Text, View } from "nsh";
import { AlertDialog as BaseAlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  type HostProfile,
  type HostRuntimeSnapshot,
  PanelRegistryContext,
  type WorkspaceDescriptor,
} from "@/contracts";
import {
  notifyOutgoingSharesChanged,
  type ShareListResult,
  type ShareSetting,
  type SharingPort,
  SharingPortContext,
} from "@/sharing";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { createShellActions, ShellContext } from "./actions";
import { registerAllPanels } from "./register-panels";
import { clearStatusBarShareState, StatusBarSharing } from "./StatusBarSharing";

initThemeBus(BUILTIN_THEME_PRESETS);

type HostKey = "host-a" | "host-b" | "host-offline";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeShare(
  settingId: string,
  resourceKey: string,
  recipient: string,
  permission: ShareSetting["permission"] = "viewer",
): ShareSetting {
  return {
    settingId,
    shareId: `share-${settingId}`,
    resourceKind: "workspace",
    resourceKey,
    audience: "people",
    recipients: [recipient],
    permission,
    state: "accepted",
    displayName: "Workspace",
    missingRecipients: [],
  };
}

function StatusBarSharingSafetyFixture() {
  const baseStore = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const commands = createCommandRegistry();
  const panels = createPanelRegistry();
  registerAllPanels(panels);

  const activeHostSig = signal<HostKey>("host-a");
  const mountedSig = signal(true);
  const deferListSig = signal(false);
  const deferWriteSig = signal(false);
  const failWriteLostSig = signal(false);
  const failListForSig = signal<HostKey | null>(null);
  const switchToBOnNextStopSig = signal(false);
  const logSig = signal<string[]>([]);
  const log = (entry: string) => logSig.update((all) => [...all, entry]);

  const origShow = BaseAlertDialog.show.bind(BaseAlertDialog);
  BaseAlertDialog.show = (options) => {
    if (switchToBOnNextStopSig()) {
      switchToBOnNextStopSig.set(false);
      switchHost("host-b");
    }
    return origShow(options);
  };

  const pendingLists = new Map<HostKey, Deferred<ShareListResult>>();
  const pendingWrites: Deferred<void>[] = [];

  const shareA = signal<ShareListResult>({
    groups: [],
    shares: [makeShare("set-1", "ws-1", "alice@host-a.test")],
  });
  const shareB = signal<ShareListResult>({
    groups: [],
    shares: [makeShare("set-1", "ws-1", "bob@host-b.test")],
  });

  const makeHost = (id: HostKey, name: string): HostProfile => ({
    ...baseStore.hosts()[0]!,
    id,
    name,
  });
  const hosts: Record<HostKey, HostProfile> = {
    "host-a": makeHost("host-a", "Host A"),
    "host-b": makeHost("host-b", "Host B"),
    "host-offline": makeHost("host-offline", "Host Offline"),
  };

  const makeWorkspace = (sid: HostKey): WorkspaceDescriptor => ({
    ...baseStore.workspaces()[0]!,
    id: "ws-1",
    serverId: sid,
    title: `WS on ${sid}`,
  });

  const currentWs = () => makeWorkspace(activeHostSig());

  const makeSnapshot = (sid: HostKey): HostRuntimeSnapshot => ({
    serverId: sid,
    status: sid === "host-offline" ? "offline" : "online",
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
  });

  const store = {
    ...baseStore,
    hosts: () => Object.values(hosts),
    allHosts: () => Object.values(hosts),
    hostSnapshot: (id: string) => makeSnapshot((id as HostKey) in hosts ? (id as HostKey) : "host-a"),
    activeServerId: () => activeHostSig(),
    workspaces: () => [currentWs()],
    workspaceById: () => currentWs(),
    activeWorkspaceId: () => "ws-1",
    activeWorkspace: () => currentWs(),
    openPanels: () => [],
    activePanelId: () => null,
  };

  const sharingPort: SharingPort = {
    sharedTimeline: async () => ({
      entries: [],
      epoch: "1",
      reset: false,
      hasOlder: false,
      startCursor: null,
      running: false,
    }),
    sendShared: async () => {},
    host: (sid) => ({
      online: sid !== "host-offline",
      isGuest: false,
      sharePermission: null,
      supportsSharing: true,
      supportsTasks: true,
    }),
    account: () => ({
      signedIn: true,
      centerUrl: "https://hub.ait-app.com",
      userName: "owner",
      accountId: "acc-1",
    }),
    async listShares(sid) {
      log(`list:${sid}`);
      if (failListForSig() === sid) {
        throw new Error(`list failed on ${sid}`);
      }
      const key = sid as HostKey;
      const result = () => (key === "host-a" ? shareA() : key === "host-b" ? shareB() : { groups: [], shares: [] });
      if (deferListSig()) {
        const d = deferred<ShareListResult>();
        pendingLists.set(key, d);
        return await d.promise;
      }
      return result();
    },
    listGroups: async () => [],
    async setShare(sid, input) {
      log(`setShare:${sid}:${input.resourceKind}:${input.resourceKey}:${String(input.permission)}`);
      if (deferWriteSig()) {
        const d = deferred<void>();
        pendingWrites.push(d);
        await d.promise;
      }
      if (failWriteLostSig()) {
        throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
      }
      const sig = sid === "host-a" ? shareA : shareB;
      const prev = sig().shares[0]!;
      const updated = { ...prev, permission: input.permission };
      sig.set({ groups: [], shares: [updated] });
      return updated;
    },
    async removeShare(sid, input) {
      log(`removeShare:${sid}:${input.resourceKind}:${input.resourceKey}`);
      if (deferWriteSig()) {
        const d = deferred<void>();
        pendingWrites.push(d);
        await d.promise;
      }
      if (failWriteLostSig()) {
        throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
      }
      const sig = sid === "host-a" ? shareA : shareB;
      sig.set({ groups: [], shares: [] });
      return { removed: true };
    },
    listTasks: async () => [],
    submitTask: async () => ({ id: "t-1" }),
    createInvitation: async () => "https://hub.ait-app.com/dash/share-invite#token",
    soleRecipient: async () => null,
  };

  const shell = createShellActions(store, baseDaemon, panels, () => "desktop");

  const resolveList = (sid: HostKey) => {
    const d = pendingLists.get(sid);
    if (!d) return;
    pendingLists.delete(sid);
    d.resolve(sid === "host-a" ? shareA() : sid === "host-b" ? shareB() : { groups: [], shares: [] });
  };

  const resolveWrites = () => {
    const all = pendingWrites.splice(0);
    for (const d of all) d.resolve();
  };

  const switchHost = (next: HostKey) => {
    batch(() => {
      activeHostSig.set(next);
    });
  };

  return (
    <Window id="main">
      {() => (
        <AitStoreContext.Provider value={store}>
          <DaemonClientContext.Provider value={baseDaemon}>
            <CommandRegistryContext.Provider value={commands}>
              <PanelRegistryContext.Provider value={panels}>
                <SharingPortContext.Provider value={sharingPort}>
                  <ShellContext.Provider value={shell}>
                    <View class="flex-1 justify-between bg-background p-4">
                      <View class="gap-2">
                        <View class="flex-row flex-wrap gap-1">
                          <View role="button" accessibilityLabel="host a" onPress={() => switchHost("host-a")}>
                            <Text class="text-xs">host a</Text>
                          </View>
                          <View role="button" accessibilityLabel="host b" onPress={() => switchHost("host-b")}>
                            <Text class="text-xs">host b</Text>
                          </View>
                          <View role="button" accessibilityLabel="host offline" onPress={() => switchHost("host-offline")}>
                            <Text class="text-xs">host offline</Text>
                          </View>
                          <View role="button" accessibilityLabel="defer list on" onPress={() => deferListSig.set(true)}>
                            <Text class="text-xs">defer list on</Text>
                          </View>
                          <View role="button" accessibilityLabel="defer list off" onPress={() => deferListSig.set(false)}>
                            <Text class="text-xs">defer list off</Text>
                          </View>
                          <View role="button" accessibilityLabel="resolve list a" onPress={() => resolveList("host-a")}>
                            <Text class="text-xs">resolve list a</Text>
                          </View>
                          <View role="button" accessibilityLabel="resolve list b" onPress={() => resolveList("host-b")}>
                            <Text class="text-xs">resolve list b</Text>
                          </View>
                          <View role="button" accessibilityLabel="defer write on" onPress={() => deferWriteSig.set(true)}>
                            <Text class="text-xs">defer write on</Text>
                          </View>
                          <View role="button" accessibilityLabel="defer write off" onPress={() => deferWriteSig.set(false)}>
                            <Text class="text-xs">defer write off</Text>
                          </View>
                          <View role="button" accessibilityLabel="resolve writes" onPress={resolveWrites}>
                            <Text class="text-xs">resolve writes</Text>
                          </View>
                          <View role="button" accessibilityLabel="write lost on" onPress={() => failWriteLostSig.set(true)}>
                            <Text class="text-xs">write lost on</Text>
                          </View>
                          <View role="button" accessibilityLabel="write lost off" onPress={() => failWriteLostSig.set(false)}>
                            <Text class="text-xs">write lost off</Text>
                          </View>
                          <View role="button" accessibilityLabel="fail list a" onPress={() => failListForSig.set("host-a")}>
                            <Text class="text-xs">fail list a</Text>
                          </View>
                          <View role="button" accessibilityLabel="fail list none" onPress={() => failListForSig.set(null)}>
                            <Text class="text-xs">fail list none</Text>
                          </View>
                          <View role="button" accessibilityLabel="toggle mount" onPress={() => mountedSig.update((v) => !v)}>
                            <Text class="text-xs">toggle mount</Text>
                          </View>
                          <View role="button" accessibilityLabel="bump version" onPress={() => notifyOutgoingSharesChanged()}>
                            <Text class="text-xs">bump version</Text>
                          </View>
                          <View
                            role="button"
                            accessibilityLabel="arm switch to b on stop"
                            onPress={() => switchToBOnNextStopSig.set(true)}
                          >
                            <Text class="text-xs">arm switch to b on stop</Text>
                          </View>
                          <View
                            role="button"
                            accessibilityLabel="reset share state"
                            onPress={() => clearStatusBarShareState()}
                          >
                            <Text class="text-xs">reset share state</Text>
                          </View>
                        </View>
                        <Text accessibilityLabel="log" class="text-xs text-muted-foreground">
                          {logSig().join("|")}
                        </Text>
                      </View>
                      <View class="flex-row justify-end">
                        <If when={mountedSig()}>
                          <StatusBarSharing visible showLabel />
                        </If>
                      </View>
                    </View>
                  </ShellContext.Provider>
                </SharingPortContext.Provider>
              </PanelRegistryContext.Provider>
            </CommandRegistryContext.Provider>
          </DaemonClientContext.Provider>
        </AitStoreContext.Provider>
      )}
    </Window>
  );
}

mount(() => <StatusBarSharingSafetyFixture />);
