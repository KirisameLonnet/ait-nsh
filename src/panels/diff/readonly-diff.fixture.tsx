import { mount, signal, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type DiffResult,
  type PanelRenderContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { CommitDiffPanel, TurnFileDiffPanel } from "./DiffPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const SAMPLE_DIFF: DiffResult = {
  files: [{ path: "src/app.ts", status: "modified", additions: 1, deletions: 1 }],
  patch: [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,1 +1,1 @@",
    "-export const version = 1;",
    "+export const version = 2;",
  ].join("\n"),
};

const store = createMockAitStore();
store.addReviewCommentDraft(
  "wks-foundation",
  {
    id: "rc-readonly-check",
    serverId: "host-local",
    path: "src/app.ts",
    line: 1,
    side: "new",
    body: "Should not appear on read-only diff",
    contextLines: ["export const version = 2;"],
    compare: { mode: "commit", baseRef: "abcdef1234567", ignoreWhitespace: false },
    createdAt: 1000,
  },
  "host-local",
);

const daemon = {
  ...createMockDaemonClient(),
  getCommitDiff: async () => SAMPLE_DIFF,
  getTurnDiff: async () => SAMPLE_DIFF,
};

const mode = signal<"commit" | "turn">("commit");

const commitCtx: PanelRenderContext = {
  panelId: "panel-commit",
  serverId: "host-local",
  workspaceId: "wks-foundation",
  target: { kind: "commit_diff", sha: "abcdef1234567" },
  openTarget: () => {},
  closeSelf: () => {},
};

const turnCtx: PanelRenderContext = {
  panelId: "panel-turn",
  serverId: "host-local",
  workspaceId: "wks-foundation",
  target: { kind: "turn_file_diff", turnId: "turn-1", path: "src/app.ts", agentId: "agent-foundation" },
  openTarget: () => {},
  closeSelf: () => {},
};

function ReadOnlyDiffFixture() {
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <View class="flex-1 flex-col bg-background">
          <View class="flex-row gap-2 p-2">
            <Button size="sm" onPress={() => mode.set("commit")}>
              Show commit
            </Button>
            <Button size="sm" onPress={() => mode.set("turn")}>
              Show turn
            </Button>
          </View>
          <If when={mode() === "commit"} else={<TurnFileDiffPanel ctx={turnCtx} />}>
            <CommitDiffPanel ctx={commitCtx} />
          </If>
        </View>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <ReadOnlyDiffFixture />);
