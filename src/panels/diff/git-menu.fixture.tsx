import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  createMockAitStore,
  createMockDaemonClient,
  type GitActionKind,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { GitActionsMenu } from "./GitActionsMenu";

initThemeBus(BUILTIN_THEME_PRESETS);

function GitMenuFixture() {
  const store = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const baseWs = store.workspaces()[0]!;
  const logSig = signal<string[]>([]);
  const wsWithPr = {
    ...baseWs,
    readOnly: false,
    pr: {
      number: 42,
      title: "Fix things",
      state: "open" as const,
      url: "https://example.invalid/pr/42",
    },
    diffStats: {
      filesChanged: 1,
      additions: 1,
      deletions: 0,
      isDirty: false,
      aheadOfOrigin: 0,
      behindOrigin: 0,
    },
  };

  const wrappedStore = {
    ...store,
    workspaces: () => [wsWithPr],
  };

  const daemon = {
    ...baseDaemon,
    forServer: () => daemon,
    async runGitAction(_wsId: string, action: GitActionKind, params?: Record<string, unknown>) {
      logSig.update((l) => [...l, `${action}:${JSON.stringify(params ?? {})}`]);
    },
  };

  return (
    <AitStoreContext.Provider value={wrappedStore}>
      <DaemonClientContext.Provider value={daemon}>
        <View class="p-4 bg-background gap-3">
          <GitActionsMenu workspaceId={wsWithPr.id} />
          <Text accessibilityLabel="log">{logSig().join("|")}</Text>
        </View>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <GitMenuFixture />);
