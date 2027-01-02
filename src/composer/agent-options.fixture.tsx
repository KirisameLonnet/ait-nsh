import { mount, signal, Storage, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  InteractionContext,
  type InteractionPort,
  type ProviderDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { ComposerBar } from "./ComposerBar";
import { fakeComposer } from "./fake-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const THINKING = ["low", "medium", "high", "xhigh", "max", "ultra", "persist"];
const PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: "codex", name: "Codex", status: "available", enabled: true, authState: "authenticated",
    models: [{
      id: "gpt-6.3-astra", label: "GPT-6.3-Astra", providerId: "codex",
      thinkingOptions: THINKING.map((id) => ({ id, label: id })),
      speedOptions: [{ id: "normal", label: "Normal" }, { id: "fast", label: "Fast" }],
    }, {
      id: "gpt-6.3-astra-extended-coding-2027-01-01-preview-0127",
      label: "GPT-6.3-Astra Extended Coding",
      providerId: "codex",
      thinkingOptions: THINKING.map((id) => ({ id, label: id })),
    }],
    modes: [
      { id: "auto", label: "Auto", description: "Review actions automatically while keeping the workspace approval policy." },
      { id: "read-only", label: "Read Only", description: "Inspect the workspace without allowing file changes." },
      { id: "full-access", label: "Full Access", description: "Allow actions without approval. Commands can change files and access the network." },
    ],
    features: [
      { type: "toggle", id: "plan_mode", label: "Plan", value: false, description: "Switch Codex into planning-only collaboration mode." },
      ...Array.from({ length: 6 }, (_, i) => ({
        type: "toggle" as const, id: `feature-${i + 1}`, label: `Provider capability ${i + 1}`, value: false,
      })),
      { type: "select", id: "response-profile", label: "Response profile", value: "model-0", options:
        Array.from({ length: 24 }, (_, i) => ({ id: `model-${i}`, label: `Extended response format 2027-01-01 profile ${i}` })),
      },
    ],
  },
  {
    id: "claude", name: "Claude Code", status: "available", enabled: true, authState: "authenticated",
    models: [{ id: "claude-sonnet-4-6", label: "Sonnet 4.6", providerId: "claude" }],
    modes: [
      { id: "acceptEdits", label: "Accept Edits", description: "Accept file edits and ask before other commands." },
      { id: "plan", label: "Plan", description: "Propose a plan before making changes." },
      { id: "bypassPermissions", label: "Bypass" },
    ],
  },
];

const base = createMockAitStore();
const store = { ...base, providers: () => PROVIDERS, agentProfiles: () => [], modelPresets: () => [] };
const clean = signal(false);
void Storage.getItem("shots.clean").then((value) => clean.set(value === "1"));
const composer = fakeComposer(() => {}, () => "queue");
const interaction: InteractionPort = {
  composer: () => composer,
  draft: () => composer,
  async createFromDraft() { return "fixture-agent"; },
  async attachment() { return null; },
  follow() { throw new Error("Fixture has no timeline"); },
  session() { throw new Error("Fixture has no session"); },
};
store.updateDraftConfig("draft-options", {
  providerId: "codex", modelId: "gpt-6.3-astra", thinkingOptionId: "xhigh", modeId: "auto",
});

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={createMockDaemonClient()}>
      <InteractionContext.Provider value={interaction}>
      <View class="min-w-0 flex-1 justify-between bg-background p-4">
        <If when={!clean()}><View class="gap-2">
          <Button size="sm" onPress={() => store.updateDraftConfig("draft-options", {
            providerId: "claude", modelId: "claude-sonnet-4-6", modeId: "acceptEdits", featureValues: {},
          })}>Use Claude</Button>
          <Text testID="draft-json" class="line-clamp-1 text-xs text-muted-foreground">
            {JSON.stringify(store.draftConfig("draft-options"))}
          </Text>
        </View></If>
        <View class="flex-1" />
        <ComposerBar draftId="draft-options" serverId="host-local" workspaceId="wks-foundation" />
      </View>
      </InteractionContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
