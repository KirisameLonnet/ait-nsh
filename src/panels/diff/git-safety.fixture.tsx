// Fixture for GitActionsMenu + GitDialogs safety tests (items 4 & 5):
// - Pinning serverId + workspaceId when dialogs open without losing typed text
// - performSwitch & popStash keeping pinned workspaceId across awaits
// - Shared busy / unknown-outcome lock across executeGitActionOnce, Merge from base,
//   SwitchBranchDialog, RenameBranchDialog, and StashDialog.

import { keymap, mount, signal, Text, View } from "nsh";
import { AlertDialog as BaseAlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type GitActionKind,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import {
  clearGitWorkspaceState,
  executeGitActionOnce,
  gitWorkspaceUnknownOutcome,
  isGitWorkspaceLocked,
} from "./git-actions-model";
import { GitActionsMenu } from "./GitActionsMenu";
import { type GitPort, GitPortContext } from "./git-port";

initThemeBus(BUILTIN_THEME_PRESETS);

type WsKey = "a" | "b";

function GitSafetyFixture() {
  const baseStore = createMockAitStore();
  const baseDaemon = createMockDaemonClient();

  const activeWsSig = signal<WsKey>("a");
  const lostNextWriteSig = signal(false);
  const switchToBOnNextAlertSig = signal(false);
  const refreshFailSig = signal(false);
  const logSig = signal<string[]>([]);
  const log = (entry: string) => logSig.update((all) => [...all, entry]);

  keymap.bind("f9", () => activeWsSig.set("b"), { overFocused: true });

  const origShow = BaseAlertDialog.show.bind(BaseAlertDialog);
  BaseAlertDialog.show = (options) => {
    if (switchToBOnNextAlertSig()) {
      switchToBOnNextAlertSig.set(false);
      queueMicrotask(() => activeWsSig.set("b"));
    }
    return origShow(options);
  };

  const projectA: ProjectDescriptor = {
    id: "proj-a",
    serverId: "host-a",
    name: "repo-a",
    rootPath: "/repo-a",
    git: true,
  };
  const projectB: ProjectDescriptor = {
    id: "proj-b",
    serverId: "host-b",
    name: "repo-b",
    rootPath: "/repo-b",
    git: true,
  };

  const wsA: WorkspaceDescriptor = {
    ...baseStore.workspaces()[0]!,
    id: "host-a/ws-a",
    serverId: "host-a",
    projectId: "proj-a",
    projectName: "repo-a",
    title: "Workspace A",
    branch: "feat/a",
    baseBranch: "main",
    diffStats: {
      additions: 12,
      deletions: 3,
      filesChanged: 2,
      isDirty: true,
      aheadOfOrigin: 1,
      behindOrigin: 0,
    },
  };

  const wsB: WorkspaceDescriptor = {
    ...baseStore.workspaces()[0]!,
    id: "host-b/ws-b",
    serverId: "host-b",
    projectId: "proj-b",
    projectName: "repo-b",
    title: "Workspace B",
    branch: "feat/b",
    baseBranch: "main",
    diffStats: {
      additions: 4,
      deletions: 1,
      filesChanged: 1,
      isDirty: true,
      aheadOfOrigin: 0,
      behindOrigin: 0,
    },
  };

  const currentWs = () => (activeWsSig() === "a" ? wsA : wsB);

  const hostA = { ...baseStore.hosts()[0]!, id: "host-a", name: "Host A" };
  const hostB = { ...baseStore.hosts()[0]!, id: "host-b", name: "Host B" };

  const store = {
    ...baseStore,
    hosts: () => [hostA, hostB],
    allHosts: () => [hostA, hostB],
    hostSnapshot: (serverId: string) => ({
      serverId,
      status: "online" as const,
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
    projects: (serverId?: string) =>
      serverId === "host-a" ? [projectA] : serverId === "host-b" ? [projectB] : [projectA, projectB],
    workspaces: () => [wsA, wsB],
    workspaceById: (id: string) => (id === wsA.id ? wsA : id === wsB.id ? wsB : undefined),
    activeServerId: () => currentWs().serverId,
    activeWorkspaceId: () => currentWs().id,
    activeWorkspace: () => currentWs(),
  };

  const makeDaemon = (scopedServer?: string) => ({
    ...baseDaemon,
    forServer: (sid: string) => makeDaemon(sid),
    async runGitAction(workspaceId: string, action: GitActionKind, params?: Record<string, unknown>) {
      log(`action:${scopedServer ?? ""}:${workspaceId}:${action}:${JSON.stringify(params ?? {})}`);
      if (lostNextWriteSig()) {
        lostNextWriteSig.set(false);
        throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
      }
    },
  });
  const daemon = makeDaemon();

  const maybeLost = () => {
    if (lostNextWriteSig()) {
      lostNextWriteSig.set(false);
      throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
    }
  };

  const gitPort: GitPort = {
    host: () => ({
      online: true,
      supportsCommitsList: true,
      supportsRefresh: true,
      supportsSetBase: true,
      supportsRenameBranch: true,
      supportsMergeFromBase: true,
    }),
    listCommits: async () => ({ baseRef: "main", commits: [] }),
    branchSuggestions: async (wsId) => {
      log(`branches:${wsId}`);
      return { branches: ["main", "feat/target"], branchDetails: [] };
    },
    validateBranch: async () => ({ exists: true, resolvedRef: "main", isRemote: false, error: null }),
    async switchBranch(wsId, branch) {
      log(`switch:${wsId}:${branch}`);
      maybeLost();
      return { branch };
    },
    async setBase(wsId, baseRef) {
      log(`setBase:${wsId}:${baseRef}`);
      maybeLost();
    },
    async renameBranch(wsId, branch) {
      log(`rename:${wsId}:${branch}`);
      maybeLost();
      return { currentBranch: branch };
    },
    async stashList(wsId, paseoOnly) {
      log(`stashList:${wsId}:${String(paseoOnly ?? false)}`);
      return [{ index: 0, message: "wip", branch: "feat/target", isPaseo: true }];
    },
    async stashSave(wsId, branch) {
      log(`stashSave:${wsId}:${branch ?? ""}`);
      maybeLost();
    },
    async stashPop(wsId, idx) {
      log(`stashPop:${wsId}:${idx}`);
      maybeLost();
    },
    async mergeFromBase(wsId, baseRef) {
      log(`mergeFromBase:${wsId}:${baseRef ?? ""}`);
      maybeLost();
    },
    async refresh(wsId) {
      log(`refresh:${wsId}`);
      if (refreshFailSig()) {
        throw new Error("refresh failed");
      }
    },
  };

  return (
    <Window id="main">
      {() => (
        <AitStoreContext.Provider value={store}>
          <DaemonClientContext.Provider value={daemon}>
            <GitPortContext.Provider value={gitPort}>
              <View class="flex-1 gap-2 bg-background p-4">
                <View class="flex-row flex-wrap gap-1">
                  <View role="button" accessibilityLabel="ws a" onPress={() => activeWsSig.set("a")}>
                    <Text class="text-xs">ws a</Text>
                  </View>
                  <View role="button" accessibilityLabel="ws b" onPress={() => activeWsSig.set("b")}>
                    <Text class="text-xs">ws b</Text>
                  </View>
                  <View role="button" accessibilityLabel="arm lost" onPress={() => lostNextWriteSig.set(true)}>
                    <Text class="text-xs">arm lost</Text>
                  </View>
                  <View role="button" accessibilityLabel="arm switch b on alert" onPress={() => switchToBOnNextAlertSig.set(true)}>
                    <Text class="text-xs">arm switch b on alert</Text>
                  </View>
                  <View role="button" accessibilityLabel="refresh fail on" onPress={() => refreshFailSig.set(true)}>
                    <Text class="text-xs">refresh fail on</Text>
                  </View>
                  <View role="button" accessibilityLabel="refresh fail off" onPress={() => refreshFailSig.set(false)}>
                    <Text class="text-xs">refresh fail off</Text>
                  </View>
                  <View
                    role="button"
                    accessibilityLabel="try push ws a"
                    onPress={() => {
                      void executeGitActionOnce({
                        daemon,
                        serverId: "host-a",
                        workspaceId: "host-a/ws-a",
                        action: "push",
                      }).then((ok) => log(`pushA:${String(ok)}`));
                    }}
                  >
                    <Text class="text-xs">try push ws a</Text>
                  </View>
                  <View role="button" accessibilityLabel="reset git state" onPress={() => clearGitWorkspaceState()}>
                    <Text class="text-xs">reset git state</Text>
                  </View>
                </View>

                <View class="flex-row items-center gap-2">
                  <Text accessibilityLabel="active ws" class="text-xs">
                    {currentWs().id}
                  </Text>
                  <Text accessibilityLabel="ws a lock" class="text-xs">
                    {`lockA:${String(isGitWorkspaceLocked(wsA.id))}:${gitWorkspaceUnknownOutcome(wsA.id)?.actionLabel ?? "none"}`}
                  </Text>
                  <GitActionsMenu workspaceId={currentWs().id} />
                </View>

                <Text accessibilityLabel="log" class="text-xs text-muted-foreground">
                  {logSig().join("|")}
                </Text>
              </View>
            </GitPortContext.Provider>
          </DaemonClientContext.Provider>
        </AitStoreContext.Provider>
      )}
    </Window>
  );
}

mount(() => <GitSafetyFixture />);
