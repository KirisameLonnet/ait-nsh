import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type DiffResult,
  type PanelRenderContext,
  type ReviewCompareContext,
  reviewCompareKey,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { WorkingDiffPanel } from "./DiffPanel";
import { clearReviewEditorDrafts, setReviewEditorDraft } from "./state";

initThemeBus(BUILTIN_THEME_PRESETS);

const SAMPLE_PATCH = [
  "diff --git a/src/demo.ts b/src/demo.ts",
  "--- a/src/demo.ts",
  "+++ b/src/demo.ts",
  "@@ -1,2 +1,3 @@",
  " export const a = 1;",
  "-export const b = 2;",
  "+export const b = 3;",
  "+export const c = 4;",
].join("\n");

const SAMPLE_DIFF: DiffResult = {
  files: [{ path: "src/demo.ts", status: "modified", additions: 2, deletions: 1 }],
  patch: SAMPLE_PATCH,
};

clearReviewEditorDrafts();
const baseStore = createMockAitStore();
const SERVER_ID = "host-local";
const WORKSPACE_ID = "wks-foundation";

const agents = [
  {
    id: "agent-alpha",
    serverId: SERVER_ID,
    workspaceId: WORKSPACE_ID,
    title: "Alpha Agent",
    providerId: "claude",
    modelId: "claude-sonnet",
    modeId: "default",
    status: "idle" as const,
    unread: false,
    subagents: [],
    updatedAt: 200,
    createdAt: 100,
  },
  {
    id: "agent-beta",
    serverId: SERVER_ID,
    workspaceId: WORKSPACE_ID,
    title: "Beta Agent",
    providerId: "codex",
    modelId: "gpt-5",
    modeId: "default",
    status: "idle" as const,
    unread: false,
    subagents: [],
    updatedAt: 300,
    createdAt: 150,
  },
];

const openPanels = [
  {
    panelId: "p-alpha",
    serverId: SERVER_ID,
    workspaceId: WORKSPACE_ID,
    zone: "center" as const,
    target: { kind: "agent" as const, agentId: "agent-alpha" },
    title: "Alpha Agent",
  },
  {
    panelId: "p-beta",
    serverId: SERVER_ID,
    workspaceId: WORKSPACE_ID,
    zone: "center" as const,
    target: { kind: "agent" as const, agentId: "agent-beta" },
    title: "Beta Agent",
  },
];

const store = {
  ...baseStore,
  agentsForWorkspace: () => agents,
  openPanels: () => openPanels,
};

const COMPARE: ReviewCompareContext = {
  mode: "working",
  headRef: "ait-nsh",
  ignoreWhitespace: false,
};

store.addReviewCommentDraft(
  WORKSPACE_ID,
  {
    id: "rc-1",
    serverId: SERVER_ID,
    path: "src/demo.ts",
    line: 2,
    side: "new",
    body: "Original note",
    contextLines: ["export const b = 3;"],
    compare: COMPARE,
    createdAt: 1000,
  },
  SERVER_ID,
);

const daemon = {
  ...createMockDaemonClient(),
  getDiff: async () => SAMPLE_DIFF,
};

const activeTab = signal<"diff" | "other">("diff");
const openedTarget = signal("");

const ctx: PanelRenderContext = {
  panelId: "panel-diff-1",
  serverId: SERVER_ID,
  workspaceId: WORKSPACE_ID,
  target: { kind: "working_diff" },
  openTarget: (target) => {
    openedTarget.set(target.kind === "agent" ? target.agentId : target.kind);
  },
  closeSelf: () => {},
};

function ReviewFixture() {
  const betaAttachments = () => store.composerAttachments("agent-beta", SERVER_ID);
  const alphaAttachments = () => store.composerAttachments("agent-alpha", SERVER_ID);
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <View class="flex-1 flex-col bg-background">
          <View class="flex-row items-center gap-2 p-2">
            <Button size="sm" onPress={() => activeTab.set(activeTab() === "diff" ? "other" : "diff")}>
              Switch tab
            </Button>
            <Button
              size="sm"
              onPress={() =>
                setReviewEditorDraft(`${SERVER_ID}\0${WORKSPACE_ID}\0${reviewCompareKey(COMPARE)}`, {
                  commentId: null,
                  anchor: { path: "src/demo.ts", side: "new", number: 3 },
                  body: "",
                })
              }
            >
              Compose line 3
            </Button>
            <Text accessibilityLabel="active-tab">{`tab:${activeTab()}`}</Text>
            <Text accessibilityLabel="opened-target">{`opened:${openedTarget()}`}</Text>
            <Text accessibilityLabel="alpha-sent">{`alpha:${alphaAttachments().length}`}</Text>
            <Text accessibilityLabel="beta-sent">
              {`beta:${betaAttachments()
                .flatMap((a) => (a.kind === "review" ? a.comments.map((c) => c.body) : []))
                .join("|")}`}
            </Text>
          </View>
          <If when={activeTab() === "diff"} else={<Text>Other tab</Text>}>
            <WorkingDiffPanel ctx={ctx} />
          </If>
        </View>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <ReviewFixture />);
