// Fixture for status bar actions tests & screenshots: covers Git states, scripts, sharing
// (owner active / owner none / guest read-only / guest writable), offline reconnect, no workspace,
// non-git directory, context item, and right-click configuration menu.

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
  type GitActionKind,
  type HostProfile,
  type HostRuntimeSnapshot,
  PanelRegistryContext,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
  type WorkspaceScriptDescriptor,
} from "@/contracts";
import { clearGitWorkspaceState, type GitPort, GitPortContext } from "@/panels/diff";
import {
  notifyOutgoingSharesChanged,
  type ShareListResult,
  type SharingPort,
  SharingPortContext,
} from "@/sharing";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { createShellActions, ShellContext } from "./actions";
import { registerAllPanels } from "./register-panels";
import { setSidebarVisible } from "./state";
import { StatusBar } from "./StatusBar";
import { clearStatusBarShareState } from "./StatusBarSharing";

initThemeBus(BUILTIN_THEME_PRESETS);

type Scenario =
  | "active"
  | "unpushed"
  | "pr-mergeable"
  | "clean"
  | "non-git"
  | "scripts-multi"
  | "scripts-failed"
  | "not-sharing"
  | "guest-readonly"
  | "guest-writable"
  | "host-offline"
  | "no-workspace"
  | "git-lost";

function StatusBarFixture() {
  const baseStore = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const commands = createCommandRegistry();
  const panels = createPanelRegistry();
  registerAllPanels(panels);

  const scenarioSig = signal<Scenario>("active");
  const cleanShotSig = signal(false);
  void Storage.getItem("shots.clean").then((v) => {
    if (v === "1") cleanShotSig.set(true);
  });
  const logSig = signal<string[]>([]);
  const log = (entry: string) => logSig.update((all) => [...all, entry]);

  const ownerHost: HostProfile = {
    ...baseStore.hosts()[0]!,
    id: "host-local",
    name: "Local Workstation",
  };
  const guestReadOnlyHost: HostProfile = {
    ...ownerHost,
    id: "host-guest-ro",
    name: "Shared Mac",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: "view",
    share: {
      resourceKind: "workspace",
      resourceKey: "ws-1",
      displayName: "Ait Client",
      role: "viewer",
      canSendMessage: false,
      allows: [],
    },
  };
  const guestWritableHost: HostProfile = {
    ...ownerHost,
    id: "host-guest-rw",
    name: "Shared Studio",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: "edit",
    share: {
      resourceKind: "workspace",
      resourceKey: "ws-1",
      displayName: "Ait Client",
      role: "collaborator",
      canSendMessage: true,
      allows: ["checkout.commit.request", "checkout.push.request", "workspace.script.start.request"],
    },
  };

  const gitProject: ProjectDescriptor = {
    id: "proj-1",
    serverId: "host-local",
    name: "ait-nsh",
    rootPath: "/workspace/ait-nsh",
    git: true,
  };
  const nonGitProject: ProjectDescriptor = {
    id: "proj-plain",
    serverId: "host-local",
    name: "notes",
    rootPath: "/workspace/notes",
    git: false,
  };

  const sharesSig = signal<ShareListResult>({
    groups: [{ groupId: "grp-core", name: "Core Team", status: "active", myRole: "admin" }],
    shares: [
      {
        settingId: "set-direct",
        shareId: "share-direct",
        resourceKind: "workspace",
        resourceKey: "ws-1",
        audience: "people",
        recipients: ["alice@example.com", "bob@example.com"],
        permission: "viewer",
        state: "accepted",
        displayName: "NSH UI Foundation",
        missingRecipients: [],
      },
      {
        settingId: "set-group",
        shareId: "share-group",
        resourceKind: "project",
        resourceKey: "proj-1",
        groupId: "grp-core",
        audience: "group",
        recipients: [],
        permission: "collaborator",
        state: "accepted",
        displayName: "ait-nsh",
        missingRecipients: [],
      },
    ],
  });

  const activeHost = (): HostProfile => {
    const s = scenarioSig();
    if (s === "guest-readonly") return guestReadOnlyHost;
    if (s === "guest-writable") return guestWritableHost;
    return ownerHost;
  };

  const activeSnapshot = (): HostRuntimeSnapshot => {
    const h = activeHost();
    const offline = scenarioSig() === "host-offline";
    return {
      serverId: h.id,
      status: offline ? "offline" : "online",
      latencyMs: offline ? undefined : 4,
      errorMessage: offline ? "Daemon disconnected" : undefined,
      metrics: {
        cpuPercent: 18,
        memoryUsedBytes: 12 * 1024 * 1024 * 1024,
        memoryTotalBytes: 32 * 1024 * 1024 * 1024,
        disks: [{ mount: "/", totalBytes: 500 * 1024 ** 3, availableBytes: 240 * 1024 ** 3 }],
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

  const activeWorkspace = (): WorkspaceDescriptor | undefined => {
    const s = scenarioSig();
    if (s === "no-workspace") return undefined;
    const h = activeHost();
    const base: WorkspaceDescriptor = {
      id: "ws-1",
      serverId: h.id,
      projectId: s === "non-git" ? nonGitProject.id : gitProject.id,
      projectName: s === "non-git" ? nonGitProject.name : gitProject.name,
      title: "NSH UI Foundation",
      branch: s === "non-git" ? undefined : s === "clean" ? "main" : "feat/statusbar",
      baseBranch: "main",
      path: "/workspace/ait-nsh",
      isolation: "worktree",
      status: "done",
      unread: false,
      pinned: false,
      viewerOnly: s === "guest-readonly" ? true : undefined,
      updatedAt: 1,
      labelIds: [],
      diffStats:
        s === "non-git"
          ? undefined
          : s === "clean"
            ? { additions: 0, deletions: 0, filesChanged: 0, isDirty: false, aheadOfOrigin: 0, behindOrigin: 0 }
            : s === "unpushed" || s === "git-lost"
              ? { additions: 0, deletions: 0, filesChanged: 0, isDirty: false, aheadOfOrigin: 2, behindOrigin: 0 }
              : s === "pr-mergeable"
                ? { additions: 0, deletions: 0, filesChanged: 0, isDirty: false, aheadOfOrigin: 0, behindOrigin: 0 }
                : { additions: 184, deletions: 42, filesChanged: 6, isDirty: true, aheadOfOrigin: 2, behindOrigin: 0 },
      pr:
        s === "active" || s === "guest-readonly" || s === "host-offline"
          ? {
              number: 164,
              title: "Status bar actions",
              state: "open",
              url: "https://example.invalid/pr/164",
              checksStatus: "passing",
            }
          : s === "pr-mergeable"
            ? {
                number: 164,
                title: "Status bar actions",
                state: "open",
                url: "https://example.invalid/pr/164",
                checksStatus: "passing",
              }
            : undefined,
    };
    return base;
  };

  const activeScripts = (): readonly WorkspaceScriptDescriptor[] => {
    const s = scenarioSig();
    if (s === "no-workspace") return [];
    if (s === "scripts-multi") {
      return [
        { id: "web", name: "web", kind: "service", command: "npm run dev", status: "healthy", url: "http://localhost:3000", terminalId: "term-1" },
        { id: "api", name: "api", kind: "service", command: "cargo run", status: "running", url: "http://localhost:8080", terminalId: "term-2" },
      ];
    }
    if (s === "scripts-failed") {
      return [
        { id: "api", name: "api", kind: "service", command: "cargo run", status: "error", exitCode: 1, terminalId: "term-2" },
      ];
    }
    return [
      { id: "web", name: "web", kind: "service", command: "npm run dev", status: "healthy", url: "http://localhost:3000", terminalId: "term-1" },
      { id: "lint", name: "lint", kind: "script", command: "npm run lint", status: "idle" },
    ];
  };

  const activeAgent = () => ({
    ...baseStore.agentsForWorkspace(baseStore.workspaces()[0]!.id)[0]!,
    id: "agent-1",
    serverId: activeHost().id,
    workspaceId: "ws-1",
    status: "idle" as const,
    unread: false,
    contextUsage: { usedTokens: 350_000, maxTokens: 1_000_000, percent: 35, costUsd: 0.42 },
  });

  const store = {
    ...baseStore,
    hosts: () => [activeHost()],
    allHosts: () => [activeHost()],
    hostSnapshot: (id: string) => (id === activeHost().id ? activeSnapshot() : undefined),
    activeServerId: () => activeHost().id,
    projects: () => [gitProject, nonGitProject],
    workspaces: () => {
      const ws = activeWorkspace();
      return ws ? [ws] : [];
    },
    workspaceById: (id: string) => {
      const ws = activeWorkspace();
      return ws?.id === id ? ws : undefined;
    },
    activeWorkspaceId: () => activeWorkspace()?.id ?? null,
    activeWorkspace: () => activeWorkspace(),
    agentsForWorkspace: () => (activeWorkspace() ? [activeAgent()] : []),
    agentById: (id: string) => (id === "agent-1" ? activeAgent() : undefined),
    openPanels: () =>
      activeWorkspace()
        ? [
            {
              panelId: "panel-agent-1",
              serverId: activeHost().id,
              workspaceId: "ws-1",
              zone: "center" as const,
              target: { kind: "agent" as const, agentId: "agent-1" },
            },
          ]
        : [],
    activePanelId: () => (activeWorkspace() ? "panel-agent-1" : null),
    workspaceScripts: () => activeScripts(),
    retryHostConnection(serverId: string) {
      log(`reconnect:${serverId}`);
    },
    openWorkspaceTarget(target: { kind: string }) {
      log(`openTarget:${target.kind}`);
    },
  };

  const daemon = {
    ...baseDaemon,
    forServer: () => daemon,
    async runGitAction(_wsId: string, action: GitActionKind, params?: Record<string, unknown>) {
      log(`git:${action}:${JSON.stringify(params ?? {})}`);
      if (scenarioSig() === "git-lost") {
        throw Object.assign(new Error("Connection lost"), { code: "core_connection_lost" });
      }
    },
    async runWorkspaceScript(_wsId: string, scriptId: string, action: "start" | "stop" | "restart") {
      log(`script:${scriptId}:${action}`);
    },
  };

  const gitPort: GitPort = {
    host: () => ({
      online: scenarioSig() !== "host-offline",
      supportsCommitsList: true,
      supportsRefresh: true,
      supportsSetBase: true,
      supportsRenameBranch: true,
      supportsMergeFromBase: true,
    }),
    listCommits: async () => ({ baseRef: "main", commits: [] }),
    branchSuggestions: async () => ({ branches: ["main", "feat/statusbar"], branchDetails: [] }),
    validateBranch: async () => ({ exists: true, resolvedRef: "main", isRemote: false, error: null }),
    switchBranch: async (_ws, branch) => ({ branch }),
    setBase: async () => {},
    renameBranch: async (_ws, branch) => ({ currentBranch: branch }),
    stashList: async () => [],
    stashSave: async () => {},
    stashPop: async () => {},
    mergeFromBase: async () => {},
    async refresh(wsId: string) {
      log(`gitRefresh:${wsId}`);
    },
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
    host: () => ({
      online: scenarioSig() !== "host-offline",
      isGuest: scenarioSig() === "guest-readonly" || scenarioSig() === "guest-writable",
      sharePermission:
        scenarioSig() === "guest-readonly"
          ? "view"
          : scenarioSig() === "guest-writable"
            ? "edit"
            : null,
      supportsSharing: true,
      supportsTasks: true,
    }),
    account: () => ({
      signedIn: true,
      centerUrl: "https://hub.ait-app.com",
      userName: "owner",
      accountId: "acc-1",
    }),
    async listShares() {
      if (scenarioSig() === "not-sharing") {
        return { shares: [], groups: [] };
      }
      return sharesSig();
    },
    listGroups: async () => sharesSig().groups,
    async setShare(_sid, input) {
      log(`shareSet:${input.resourceKind}:${input.resourceKey}:${String(input.permission)}`);
      const prev = sharesSig().shares.find(
        (s) => s.resourceKind === input.resourceKind && s.resourceKey === input.resourceKey && (s.groupId ?? undefined) === input.groupId,
      )!;
      const updated = { ...prev, permission: input.permission };
      sharesSig.update((cur) => ({
        ...cur,
        shares: cur.shares.map((s) => (s.settingId === prev.settingId ? updated : s)),
      }));
      return updated;
    },
    async removeShare(_sid, input) {
      log(`shareRemove:${input.resourceKind}:${input.resourceKey}`);
      sharesSig.update((cur) => ({
        ...cur,
        shares: cur.shares.filter(
          (s) =>
            !(
              s.resourceKind === input.resourceKind &&
              s.resourceKey === input.resourceKey &&
              (s.groupId ?? undefined) === input.groupId
            ),
        ),
      }));
      return { removed: true };
    },
    listTasks: async () => [],
    submitTask: async () => ({ id: "t-1" }),
    createInvitation: async () => "https://hub.ait-app.com/dash/share-invite#token",
    soleRecipient: async () => null,
  };

  setSidebarVisible(true);
  const shell = createShellActions(store, daemon, panels, () => "desktop");

  const setScenario = (next: Scenario) => {
    clearGitWorkspaceState("ws-1");
    clearStatusBarShareState();
    batch(() => {
      scenarioSig.set(next);
      notifyOutgoingSharesChanged();
    });
  };

  return (
    <Window id="main">
      {() => (
        <AitStoreContext.Provider value={store}>
          <DaemonClientContext.Provider value={daemon}>
            <CommandRegistryContext.Provider value={commands}>
              <PanelRegistryContext.Provider value={panels}>
                <GitPortContext.Provider value={gitPort}>
                  <SharingPortContext.Provider value={sharingPort}>
                    <ShellContext.Provider value={shell}>
                      <View class="flex-1 flex-col bg-ait-sidebar">
                        <View class="flex-1 flex-col justify-between gap-2 p-2 pb-0">
                          <View class="min-h-0 flex-1 flex-col justify-between rounded-xl bg-background p-4">
                            <If
                              when={!cleanShotSig()}
                              else={
                                <View class="gap-1.5">
                                  <Text class="text-sm font-medium text-foreground">
                                    NSH UI Foundation
                                  </Text>
                                  <Text class="text-xs text-muted-foreground">
                                    Workspace conversation panel
                                  </Text>
                                </View>
                              }
                            >
                              <View class="flex-row flex-wrap gap-1">
                                {(
                                  [
                                    "active",
                                    "unpushed",
                                    "pr-mergeable",
                                    "clean",
                                    "non-git",
                                    "scripts-multi",
                                    "scripts-failed",
                                    "not-sharing",
                                    "guest-readonly",
                                    "guest-writable",
                                    "host-offline",
                                    "no-workspace",
                                    "git-lost",
                                  ] as const
                                ).map((name) => (
                                  <View
                                    role="button"
                                    accessibilityLabel={`scenario ${name}`}
                                    onPress={() => setScenario(name)}
                                    class="rounded bg-card px-2 py-1"
                                  >
                                    <Text class="text-xs text-foreground">{`scenario ${name}`}</Text>
                                  </View>
                                ))}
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
                  </SharingPortContext.Provider>
                </GitPortContext.Provider>
              </PanelRegistryContext.Provider>
            </CommandRegistryContext.Provider>
          </DaemonClientContext.Provider>
        </AitStoreContext.Provider>
      )}
    </Window>
  );
}

mount(() => <StatusBarFixture />);
