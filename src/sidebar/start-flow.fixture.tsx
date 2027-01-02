import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  InteractionContext,
  type HostProfile,
  type HostRuntimeSnapshot,
  type InteractionPort,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/contracts";
import { fakeComposer } from "@/composer/fake-port";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { NewWorkspacePage } from "./NewWorkspaceFlow";
import { newWorkspaceOpen, openNewWorkspace, setNewProjectOpen, setNewWorkspaceOpen } from "./state";
import { SidebarDialogs } from "./WorkspaceDialogs";

initThemeBus(BUILTIN_THEME_PRESETS);

const baseStore = createMockAitStore();
const lateWorkspaces = signal<readonly WorkspaceDescriptor[]>([]);
const store = {
  ...baseStore,
  workspaces: () => [...baseStore.workspaces(), ...lateWorkspaces()],
};
const baseDaemon = createMockDaemonClient();
const callsSig = signal<string[]>([]);
const record = (entry: string) => callsSig.update((all) => [...all, entry]);

const extraHost: HostProfile = {
  id: "host-remote",
  name: "Build Server",
  isLocal: false,
  preferredKind: "directTcp",
  endpoints: [{ id: "ep-tcp", kind: "directTcp", label: "10.0.0.5:7316", host: "10.0.0.5", port: 7316, active: true }],
};
const offlineSnap: HostRuntimeSnapshot = {
  serverId: "host-remote",
  status: "offline",
  features: {
    workspaceNotepad: false,
    hostQueue: true,
    browserAutomation: false,
    realtimeVoice: false,
    dictation: false,
    schedules: false,
    terminalProfiles: true,
    scripts: false,
  },
};

/** `late`: answers before its list names the workspace. `slow`: answers once told to. */
const hostMode = signal<"answers" | "late" | "slow" | "refuses">("answers");
let answer = () => {};

const daemon = {
  ...baseDaemon,
  forServer() {
    return daemon;
  },
  async probeCheckout() {
    return { worktree: true, copies: false };
  },
  async suggestBranches(_sid: string, _cwd: string, query?: string) {
    const all = [
      { name: "main", ahead: 0, behind: 0 },
      { name: "feat/remote-branch", ahead: 2, behind: 1 },
    ];
    return query ? all.filter((b) => b.name.includes(query)) : all;
  },
  async searchForgeByCwd() {
    return [
      {
        kind: "change_request" as const,
        number: 42,
        title: "Fix login redirect",
        url: "https://github.com/example/ait-nsh/pull/42",
        state: "open",
        labels: [],
        headRefName: "fix/login-redirect",
        baseRefName: "main",
      },
    ];
  },
  async suggestHostDirectories(_sid: string, query: string) {
    const dirs = ["/workspace/ait-nsh", "/workspace/new-repo", "/workspace/tools"];
    return query ? dirs.filter((d) => d.includes(query)) : dirs;
  },
  async addProject(rootPath: string): Promise<ProjectDescriptor> {
    record(`addProject:${rootPath}`);
    const name = rootPath.split("/").filter(Boolean).pop() ?? "repo";
    return { id: `proj-${name}`, serverId: "host-local", name, rootPath, git: true };
  },
  async createWorkspace(payload: Parameters<typeof baseDaemon.createWorkspace>[0]) {
    const pr = payload.changeRequest;
    record(
      `createWorkspace:${payload.projectId}:${payload.isolation}:${payload.baseBranch ?? ""}${pr ? `:${pr.forge}#${pr.number}:${pr.headRefName}` : ""}`,
    );
    if (hostMode() === "refuses") throw new Error("Disk is full");
    if (hostMode() === "slow") await new Promise<void>((done) => (answer = done));
    return { workspaceId: hostMode() === "answers" ? "wks-foundation" : "wks-late" };
  },
  async createAgent(workspaceId: string, config: Parameters<typeof baseDaemon.createAgent>[1]) {
    record(`createAgent:${workspaceId}`);
    return baseDaemon.createAgent("wks-foundation", config);
  },
  async sendPrompt(_agentId: string, payload: { readonly text: string }) {
    record(`sendPrompt:${payload.text}`);
  },
};

const drafts = new Map<string, ReturnType<typeof fakeComposer>>();
const interaction: InteractionPort = {
  composer: (id) => {
    let found = drafts.get(id);
    if (!found) {
      found = fakeComposer(() => {}, () => "queue");
      drafts.set(id, found);
    }
    return found;
  },
  draft: (_serverId, draftId) => {
    let found = drafts.get(draftId);
    if (!found) {
      found = fakeComposer(() => {}, () => "queue");
      drafts.set(draftId, found);
    }
    return found;
  },
  createFromDraft: async () => "agent-created",
  attachment: async () => null,
  follow: () => ({} as ReturnType<InteractionPort["follow"]>),
  session: () => ({} as ReturnType<InteractionPort["session"]>),
};
const modeSig = signal<"new-workspace" | "add-project-online" | "add-project-offline">("new-workspace");

openNewWorkspace();

function StartFlowFixture() {
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <InteractionContext.Provider value={interaction}>
          <View class="flex-1 bg-background">
            <View class="flex-row flex-wrap gap-2 p-2">
              <View
                role="button"
                onPress={() => {
                  store.upsertHost(extraHost, offlineSnap);
                  store.upsertHost(store.hosts()[0]!, {
                    ...store.hostSnapshot("host-local")!,
                    status: "online",
                  });
                  modeSig.set("new-workspace");
                  setNewProjectOpen(false);
                  openNewWorkspace();
                }}
              >
                <Text>mode-new-workspace</Text>
              </View>
              <View
                role="button"
                onPress={() => {
                  store.upsertHost(store.hosts()[0]!, {
                    ...store.hostSnapshot("host-local")!,
                    status: "online",
                  });
                  modeSig.set("add-project-online");
                  setNewProjectOpen(true);
                }}
              >
                <Text>mode-add-project-online</Text>
              </View>
              <View
                role="button"
                onPress={() => {
                  store.upsertHost(store.hosts()[0]!, {
                    ...store.hostSnapshot("host-local")!,
                    status: "offline",
                  });
                  modeSig.set("add-project-offline");
                  setNewProjectOpen(true);
                }}
              >
                <Text>mode-add-project-offline</Text>
              </View>
              <Each of={["late", "slow", "refuses"] as const} key={(mode) => mode}>
                {(mode) => (
                  <View role="button" onPress={() => hostMode.set(mode())}>
                    <Text>{`host-${mode()}`}</Text>
                  </View>
                )}
              </Each>
              <View role="button" onPress={() => answer()}>
                <Text>host-replies</Text>
              </View>
              <View
                role="button"
                onPress={() => {
                  const made = store.workspaces().find((w) => w.id === "wks-foundation")!;
                  lateWorkspaces.set([{ ...made, id: "wks-late", title: "Late space" }]);
                }}
              >
                <Text>host-lists-it</Text>
              </View>
              <View role="button" onPress={() => setNewWorkspaceOpen(false)}>
                <Text>leave-page</Text>
              </View>
              <Text accessibilityLabel="active-workspace">{store.activeWorkspaceId() ?? "none"}</Text>
              <Text accessibilityLabel="open-state">{newWorkspaceOpen() ? "nw:open" : "nw:closed"}</Text>
              <Text accessibilityLabel="calls">{callsSig().join("|")}</Text>
            </View>
            <View class="min-h-0 flex-1">
              <If when={newWorkspaceOpen()}>
                <NewWorkspacePage />
              </If>
            </View>
            <SidebarDialogs />
          </View>
        </InteractionContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <StartFlowFixture />);
