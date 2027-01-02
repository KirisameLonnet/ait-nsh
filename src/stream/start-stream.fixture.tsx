import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
} from "@/contracts";
import { importSessionTarget } from "@/sidebar/state";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AgentStreamView, DraftStreamView, NewTabView } from "./AgentStreamView";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
store.upsertAgent({
  id: "agent-archived",
  serverId: "host-local",
  workspaceId: "wks-foundation",
  title: "Archived session",
  status: "archived",
  providerId: "google",
  modelId: "gemini-2.5-pro",
  modeId: "acceptEdits",
  unread: false,
  subagents: [],
  createdAt: Date.now() - 10_000,
  updatedAt: Date.now() - 5_000,
});

const eventsSig = signal<string[]>([]);
const record = (entry: string) => eventsSig.update((all) => [...all, entry]);
const baseDaemon = createMockDaemonClient();
const daemon = {
  ...baseDaemon,
  forServer() {
    return daemon;
  },
  async reloadAgent(agentId: string) {
    record(`reloadAgent:${agentId}`);
  },
};

const modeSig = signal<"archived" | "draft" | "new-tab">("archived");

function StartStreamFixture() {
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <View class="flex-1 bg-background">
          <View class="flex-row gap-2 p-2">
            <View role="button" onPress={() => modeSig.set("archived")}>
              <Text>tab-archived</Text>
            </View>
            <View role="button" onPress={() => modeSig.set("draft")}>
              <Text>tab-draft</Text>
            </View>
            <View role="button" onPress={() => modeSig.set("new-tab")}>
              <Text>tab-new-tab</Text>
            </View>
            <Text accessibilityLabel="events">{eventsSig().join("|")}</Text>
            <Text accessibilityLabel="import-open">
              {importSessionTarget() ? `import:${importSessionTarget()!.workspaceId ?? ""}` : "import:none"}
            </Text>
          </View>

          <View class="min-h-0 flex-1">
            <If when={modeSig() === "archived"}>
              <AgentStreamView
                agentId="agent-archived"
                serverId="host-local"
                workspaceId="wks-foundation"
                renderComposer={() => <Text>COMPOSER_SENTINEL</Text>}
              />
            </If>
            <If when={modeSig() === "draft"}>
              <DraftStreamView
                draftId="d1"
                serverId="host-local"
                workspaceId="wks-foundation"
                openTarget={(t) => record(`open:${t.kind}`)}
                renderComposer={() => <Text>DRAFT_COMPOSER</Text>}
              />
            </If>
            <If when={modeSig() === "new-tab"}>
              <NewTabView
                serverId="host-local"
                workspaceId="wks-foundation"
                openTarget={(t) => record(`open:${t.kind}`)}
              />
            </If>
          </View>
        </View>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <StartStreamFixture />);
