import { mount, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type PanelRenderContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { PullRequestPanel, pullRequestPanelRegistration } from "./PullRequestPanel";
import { type PullRequestPort, PullRequestPortContext } from "./pr-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const fixturePrPort: PullRequestPort = {
  host: () => ({
    online: true,
    supportsPrUpdate: true,
    supportsForgeAutoMerge: false,
    supportsGithubAutoMerge: true,
    supportsCheckDetails: true,
  }),
  getPrStatus: async () => ({
    forge: "github",
    error: null,
    status: {
      forge: "github",
      number: 42,
      url: "https://github.com/example/repo/pull/42",
      title: "Add PR panel timeline",
      state: "open",
      baseRefName: "main",
      headRefName: "feat/pr-panel",
      isMerged: false,
      isDraft: true,
      mergeable: "MERGEABLE",
      checksStatus: "failing",
      reviewDecision: "changes_requested",
      repoOwner: "example",
      repoName: "repo",
      autoMergeEnabled: false,
      checks: [
        {
          name: "CI / build",
          status: "failure",
          url: "https://github.com/example/repo/actions/runs/1",
          workflow: "CI",
          duration: "1m 12s",
          checkRunId: 501,
        },
        {
          name: "CI / lint",
          status: "success",
          url: "https://github.com/example/repo/actions/runs/2",
          workflow: "CI",
          duration: "24s",
          checkRunId: 502,
        },
      ],
    },
  }),
  getPrTimeline: async () => ({
    prNumber: 42,
    truncated: false,
    error: null,
    items: [
      {
        id: "rev-1",
        kind: "review",
        author: "alice",
        body: "Please handle empty state.",
        createdAt: Date.now() - 120_000,
        url: "https://github.com/example/repo/pull/42#pullrequestreview-1",
        reviewState: "changes_requested",
      },
      {
        id: "c-1",
        kind: "comment",
        author: "bob",
        body: "Looks clean otherwise.",
        createdAt: Date.now() - 60_000,
        url: "https://github.com/example/repo/pull/42#discussion_r1",
        location: { path: "src/panels/diff/PullRequestPanel.tsx", line: 10 },
      },
    ],
  }),
  getCheckDetails: async () => ({
    name: "CI / build",
    status: "completed",
    conclusion: "failure",
    url: "https://github.com/example/repo/actions/runs/1",
    outputTitle: "Type check failed",
    outputSummary: "Found 1 error",
    outputText: "src/a.ts:10: error TS2322",
    annotations: [{ path: "src/a.ts", startLine: 10, annotationLevel: "failure", message: "Type mismatch" }],
    truncated: false,
  }),
  updatePr: async () => {},
  setAutoMerge: async () => {},
};

function PrFixture() {
  const baseStore = createMockAitStore();
  const ws = baseStore.workspaces()[0]!;
  const store = {
    ...baseStore,
    workspaces: () => [{ ...ws, readOnly: false }],
  };
  const daemon = createMockDaemonClient();
  const ctx: PanelRenderContext = {
    panelId: "p1",
    serverId: ws.serverId,
    workspaceId: ws.id,
    target: { kind: "pull_request" },
    openTarget: () => {},
    closeSelf: () => {},
  };

  const attachments = () => store.composerAttachments("agent-foundation", ws.serverId);

  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <PullRequestPortContext.Provider value={fixturePrPort}>
          <View class="flex-1 bg-background">
            <Text accessibilityLabel="pr-tab-title">{`tab:${pullRequestPanelRegistration.title(ctx)}`}</Text>
            <Text accessibilityLabel="pr-attached">
              {`attached:${attachments()
                .map((a) => (a.kind === "quote" ? a.sourceLabel : a.kind))
                .join("|")}`}
            </Text>
            <PullRequestPanel ctx={ctx} />
          </View>
        </PullRequestPortContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <PrFixture />);
