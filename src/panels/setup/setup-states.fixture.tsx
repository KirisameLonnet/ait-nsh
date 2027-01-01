import { mount, signal, View } from "nsh";

import { AitStoreContext, createMockAitStore, type PanelRenderContext } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { type SetupSnapshot, type WorkspaceSetupPort, WorkspaceSetupPortContext } from "./port";
import { SetupPanel } from "./SetupPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const state = signal<SetupSnapshot>({
  revision: 1,
  status: "blocked",
  worktreePath: "/tmp/fork-wt",
  branchName: "pr-42",
  log: "",
  commands: [],
  error: null,
  blockedSource: {
    kind: "change_request",
    forge: "github",
    number: 42,
    headRepository: "other/fork",
  },
});

const fixturePort: WorkspaceSetupPort = {
  host: () => ({
    online: true,
    supportsSetupRun: true,
    supportsSetupObservation: true,
  }),
  setupStatus: async () => state(),
  setupSummary: async () => ({
    status: state().status,
    hasCommands: state().commands.length > 0,
    revision: state().revision,
  }),
  setupSubscribe: () => () => {},
  setupRun: async () => {
    state.set({
      revision: 2,
      status: "failed",
      worktreePath: "/tmp/fork-wt",
      branchName: "pr-42",
      log: "",
      error: "build failed",
      commands: [
        {
          index: 1,
          command: "npm run build",
          cwd: "/tmp/fork-wt",
          log: "compiling...\rerror TS1005",
          status: "failed",
          exitCode: 1,
          durationMs: 1200,
        },
      ],
    });
    return { started: true };
  },
  listWorktrees: async () => [],
  createWorktree: async () => ({ workspaceId: null, directory: null }),
  archiveWorktree: async () => {},
  getWorkspacesConfig: async () => ({ autoArchiveAfterMerge: false, gitWorktreeSubcommand: "worktree" }),
  patchWorkspacesConfig: async () => {},
};

function SetupStatesFixture() {
  const store = createMockAitStore();
  const ws = store.workspaces()[0]!;
  const ctx: PanelRenderContext = {
    panelId: "p-setup",
    serverId: ws.serverId,
    workspaceId: ws.id,
    target: { kind: "setup", workspaceId: ws.id },
    openTarget: () => {},
    closeSelf: () => {},
  };

  return (
    <AitStoreContext.Provider value={store}>
      <WorkspaceSetupPortContext.Provider value={fixturePort}>
        <View class="flex-1 bg-background">
          <SetupPanel ctx={ctx} />
        </View>
      </WorkspaceSetupPortContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <SetupStatesFixture />);
