import { mount, View } from "nsh";

import { AitStoreContext, createMockAitStore, type PanelRenderContext } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { type WorkspaceSetupPort, WorkspaceSetupPortContext } from "./port";
import { SetupPanel } from "./SetupPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const fixturePort: WorkspaceSetupPort = {
  host: () => ({
    online: true,
    supportsSetupRun: true,
    supportsSetupObservation: true,
  }),
  setupStatus: async () => ({
    revision: 1,
    status: "completed",
    worktreePath: "/tmp/repo-wt",
    branchName: "feat/setup",
    log: "",
    error: null,
    commands: [
      {
        index: 1,
        command: "npm ci",
        cwd: "/tmp/repo-wt",
        log: "progress\radded 120 packages",
        status: "completed",
        exitCode: 0,
        durationMs: 2400,
      },
    ],
  }),
  setupSummary: async () => ({ status: "completed", hasCommands: true, revision: 1 }),
  setupSubscribe: () => () => {},
  setupRun: async () => ({ started: true }),
  listWorktrees: async () => [
    {
      worktreePath: "/tmp/repo-wt",
      createdAt: "2027-01-01T00:00:00.000Z",
      branchName: "feat/setup",
      head: "abcdef1234567890",
    },
  ],
  createWorktree: async () => ({ workspaceId: "w-new", directory: "/tmp/repo-wt-new" }),
  archiveWorktree: async () => {},
  getWorkspacesConfig: async () => ({ autoArchiveAfterMerge: false, gitWorktreeSubcommand: "worktree" }),
  patchWorkspacesConfig: async () => {},
};

function SetupFixture() {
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

mount(() => <SetupFixture />);
