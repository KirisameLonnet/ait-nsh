// Interactive test & screenshot fixture exercising the complete Model Preset lifecycle:
// live agent identity selection, same-name cross-source grouping, preset edit live reflection,
// manual model exit & baseline restoration, draft creation with modelPreset reference,
// invalid presets, stale configRevision retry, old host, shared guest, Save as preset,
// and review-0102 #8 fixes (draft preset resurrection & mobile defaultThinkingOptionId).

import { effect, mount, signal, Storage, Text, View } from "nsh";

import {
  type Agent,
  type AgentModelPresetContext,
  type AgentProfile,
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type HostProfile,
  type HostRuntimeSnapshot,
  InteractionContext,
  type InteractionPort,
  type ModelPreset,
  type ModelPresetSelection,
  type ProviderDescriptor,
  type ProviderPresetSaveInput,
} from "@/contracts";
import { NotificationToaster } from "@/notifications";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import { AgentControls } from "./AgentControls";
import { ComposerBar } from "./ComposerBar";
import { fakeComposer, type FakeComposer } from "./fake-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: "claude",
    name: "Claude Code",
    defaultModeId: "acceptEdits",
    modes: [{ id: "acceptEdits", label: "Accept Edits" }, { id: "plan", label: "Plan" }],
    status: "available",
    enabled: true,
    authState: "authenticated",
    features: [
      { type: "toggle", id: "web_search", label: "Web Search", value: true },
      {
        type: "select",
        id: "modelRole.subagent",
        label: "Subagent",
        value: "native",
        options: [
          { id: "native", label: "Native", isDefault: true, metadata: { supportsFallbacks: true } },
          { id: "unset", label: "Unset" },
          { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
        ],
      },
    ],
    models: [
      {
        id: "claude-sonnet-4-6",
        providerId: "claude",
        label: "Sonnet 4.6",
        isDefault: true,
        defaultThinkingOptionId: "medium",
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
      },
      {
        id: "claude-opus-4-6",
        providerId: "claude",
        label: "Opus 4.6",
        defaultThinkingOptionId: "high",
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
          { id: "max", label: "Max" },
        ],
      },
      {
        id: "claude-haiku-4-5",
        providerId: "claude",
        label: "Haiku 4.5",
      },
    ],
  },
  {
    id: "codex",
    name: "Codex",
    defaultModeId: "auto",
    modes: [
      { id: "read-only", label: "Read Only", description: "No edits" },
      { id: "auto", label: "Auto" },
    ],
    status: "available",
    enabled: true,
    authState: "authenticated",
    models: [
      {
        id: "gpt-5.4",
        providerId: "codex",
        label: "GPT-5.4",
        defaultThinkingOptionId: "medium",
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
      },
    ],
  },
];

const INITIAL_PRESETS: readonly ModelPreset[] = [
  {
    id: "claude:global:Work",
    name: "Work",
    providerId: "claude",
    modelId: "claude-opus-4-6",
    thinkingOptionId: "max",
    featureValues: { "modelRole.subagent": "claude-sonnet-4-6" },
    source: "global",
    editable: true,
  },
  {
    id: "claude:project:Work",
    name: "Work",
    providerId: "claude",
    modelId: "claude-sonnet-4-6",
    thinkingOptionId: "high",
    source: "project",
    editable: false,
  },
  {
    id: "claude:global:Broken Model",
    name: "Broken Model",
    providerId: "claude",
    modelId: "retired-model-404",
    source: "global",
    editable: true,
  },
  {
    id: "claude:global:Bad Thinking",
    name: "Bad Thinking",
    providerId: "claude",
    modelId: "claude-sonnet-4-6",
    thinkingOptionId: "ultra-nonexistent",
    source: "global",
    editable: true,
  },
];

const PROFILES: readonly AgentProfile[] = [
  {
    id: "prof-codex",
    name: "Codex Builder",
    icon: "rocket",
    providerId: "codex",
    modelId: "gpt-5.4",
    modeId: "acceptEdits",
    thinkingOptionId: "high",
  },
];

type Scene =
  | "live"
  | "draft"
  | "draft-other"
  | "old-host"
  | "shared-guest"
  | "context-missing"
  | "composer-draft";

const sceneSig = signal<Scene>("live");
const cleanShotsSig = signal(false);
const logSig = signal<readonly string[]>([]);
const record = (entry: string) => {
  queueMicrotask(() => logSig.update((all) => [...all, entry]));
};
const lastErrorSig = signal<string>("");

const hostPresetsSig = signal<readonly ModelPreset[]>(INITIAL_PRESETS);
const selectedLivePresetSig = signal<ModelPresetSelection | null>(null);
const liveSelectedAvailableSig = signal(true);
const failNextSelectStaleSig = signal(false);
const liveRevisionSig = signal(1);
const liveModelSig = signal("claude-sonnet-4-6");
const liveThinkingSig = signal<string | undefined>("medium");

const baseStore = createMockAitStore();
const baseSnapshot = baseStore.hostSnapshot("host-local")!;

const sharedGuestHost: HostProfile = {
  id: "shared:ws-1",
  name: "Team Box",
  isLocal: false,
  preferredKind: "shared",
  sharePermission: "edit",
  share: {
    resourceKind: "workspace",
    resourceKey: "wks-shared",
    displayName: "Shared Space",
    canSendMessage: true,
    allows: ["agent.message.send.request", "agent.model.set.request"],
  },
  endpoints: [],
};

const oldHost: HostProfile = {
  id: "host-old",
  name: "Legacy Host",
  isLocal: false,
  preferredKind: "directTcp",
  daemonVersion: "0.9.0",
  endpoints: [],
};

const makeLiveAgent = (id: string, serverId: string, hasSelected = false): Agent => ({
  ...baseStore.agentById("agent-foundation")!,
  id,
  serverId,
  workspaceId: "wks-foundation",
  providerId: "claude",
  modelId: liveModelSig(),
  thinkingOptionId: liveThinkingSig(),
  cwd: "/workspace/ait-nsh",
  modelPresetRevision: liveRevisionSig(),
  hasSelectedModelPreset: hasSelected || selectedLivePresetSig() !== null,
  features: PROVIDERS[0]!.features,
  featureValues: { web_search: true, "modelRole.subagent": "unset" },
  modeId: "acceptEdits",
});

const store = {
  ...baseStore,
  hosts: () => [...baseStore.hosts(), oldHost, sharedGuestHost],
  hostSnapshot: (serverId: string): HostRuntimeSnapshot | undefined => {
    if (serverId === "host-old") {
      return {
        ...baseSnapshot,
        serverId: "host-old",
        features: {
          ...baseSnapshot.features,
          providerPresets: true,
          agentModelPresetSelection: false,
          agentConfigApply: false,
        },
      };
    }
    if (serverId === "shared:ws-1") {
      return {
        ...baseSnapshot,
        serverId: "shared:ws-1",
        features: {
          ...baseSnapshot.features,
          providerPresets: true,
          agentModelPresetSelection: true,
        },
      };
    }
    return baseSnapshot;
  },
  providers: () => PROVIDERS,
  agentProfiles: () => PROFILES,
  modelPresets: (_sid?: string, pid?: string) =>
    pid ? hostPresetsSig().filter((p) => p.providerId === pid) : hostPresetsSig(),
  agentById: (id: string) => {
    if (id === "agent-live") return makeLiveAgent("agent-live", "host-local");
    if (id === "agent-old") return makeLiveAgent("agent-old", "host-old");
    if (id === "agent-guest") return makeLiveAgent("agent-guest", "shared:ws-1", true);
    if (id === "agent-missing") return makeLiveAgent("agent-missing", "host-local", true);
    return baseStore.agentById(id);
  },
  openSettings: (section?: string, sid?: string) => record(`openSettings:${section ?? ""}:${sid ?? ""}`),
};

const daemon = {
  ...createMockDaemonClient(),
  forServer() {
    return daemon;
  },
  async getAgentModelPresetContext(agentId: string): Promise<AgentModelPresetContext> {
    record(`context:${agentId}`);
    if (agentId === "agent-missing") {
      return {
        agentId,
        provider: "claude",
        presets: hostPresetsSig(),
        selectedModelPreset: { name: "DeletedPreset", source: "global" },
        selectedAvailable: false,
        error: null,
      };
    }
    return {
      agentId,
      provider: "claude",
      presets: hostPresetsSig(),
      selectedModelPreset: selectedLivePresetSig(),
      selectedAvailable: liveSelectedAvailableSig(),
      error: null,
    };
  },
  async selectAgentModelPreset(agentId: string, preset: ModelPresetSelection): Promise<void> {
    record(`selectPreset:${agentId}:${preset.source}:${preset.name}`);
    if (failNextSelectStaleSig()) {
      failNextSelectStaleSig.set(false);
      throw new Error("catalog_busy: stale configRevision");
    }
    const found = hostPresetsSig().find(
      (p) => p.providerId === "claude" && p.source === preset.source && p.name === preset.name,
    );
    selectedLivePresetSig.set(preset);
    if (found) {
      liveModelSig.set(found.modelId);
      liveThinkingSig.set(found.thinkingOptionId);
    }
    liveRevisionSig.update((r) => r + 1);
  },
  async setAgentModel(
    agentId: string,
    providerId: string,
    modelId: string,
    thinkingOptionId?: string,
  ): Promise<void> {
    record(`setModel:${agentId}:${providerId}:${modelId}:${thinkingOptionId ?? ""}`);
    selectedLivePresetSig.set(null);
    liveModelSig.set(modelId);
    if (thinkingOptionId !== undefined) liveThinkingSig.set(thinkingOptionId);
    liveRevisionSig.update((r) => r + 1);
  },
  async listProviderPresets(serverId: string, providerId: string, cwd?: string) {
    record(`listPresets:${serverId}:${providerId}:${cwd ?? ""}`);
    return {
      presets: hostPresetsSig().filter((p) => p.providerId === providerId),
      error: null,
    };
  },
  async saveProviderPreset(
    serverId: string,
    providerId: string,
    preset: ProviderPresetSaveInput,
    opts?: { readonly cwd?: string; readonly original?: string },
  ) {
    record(`savePreset:${serverId}:${providerId}:${preset.name}:${preset.model}:${preset.thinkingOptionId ?? ""}:${opts?.cwd ?? ""}`);
    const entry: ModelPreset = {
      id: `${providerId}:global:${preset.name}`,
      name: preset.name,
      providerId,
      modelId: preset.model,
      thinkingOptionId: preset.thinkingOptionId,
      featureValues: preset.featureValues,
      source: "global",
      editable: true,
    };
    hostPresetsSig.update((all) => [
      ...all.filter(
        (p) =>
          !(
            p.providerId === providerId &&
            p.source === "global" &&
            p.name === (opts?.original ?? preset.name)
          ),
      ),
      entry,
    ]);
  },
};

const composers = new Map<string, FakeComposer>();
const getComposer = (id: string) => {
  let found = composers.get(id);
  if (!found) {
    found = fakeComposer(record, () => "queue");
    composers.set(id, found);
  }
  return found;
};
const interaction = {
  composer: getComposer,
  draft: (_server: string, draftId: string) => getComposer(draftId),
  async createFromDraft(
    _server: string,
    _draftId: string,
    workspaceId: string,
    config: { provider: string; model?: string; modelPreset?: unknown; modeId?: string },
  ) {
    record(`create-mode:${config.provider}:${config.modeId ?? ""}`);
    record(
      `createFromDraft:${workspaceId}:${config.provider}:${config.model ?? ""}:${JSON.stringify(config.modelPreset ?? null)}`,
    );
    return "agent-created";
  },
  async attachment() {
    return null;
  },
  session: () => ({ steerQueued: async () => {} }),
} as unknown as InteractionPort;

const btn = (label: string, onPress: () => void) => (
  <View role="button" accessibilityLabel={label} onPress={onPress} class="h-3 w-3" />
);

function resetDraft() {
  store.clearDraftConfig("draft-p1");
  store.updateDraftConfig("draft-p1", {
    providerId: "claude",
    modelId: "claude-sonnet-4-6",
    thinkingOptionId: "low",
    featureValues: {
      web_search: true,
      "modelRole.subagent": "unset",
    },
  });
}

resetDraft();

mount(() => {
  effect(() => {
    void Storage.getItem("shots.scene").then((raw) => {
      if (!raw) return;
      cleanShotsSig.set(true);
      if (raw === "live-selected") {
        selectedLivePresetSig.set({ name: "Work", source: "global" });
        liveModelSig.set("claude-opus-4-6");
        liveThinkingSig.set("max");
        sceneSig.set("live");
      } else {
        sceneSig.set(raw as Scene);
      }
    });
  });

  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <InteractionContext.Provider value={interaction}>
          <View class="flex-1 justify-end bg-background p-4">
            <NotificationToaster />
            <If when={!cleanShotsSig()}>
              <Text testID="log" class="text-xs text-muted-foreground">
                {logSig().join("|")}
              </Text>
              <Text testID="last-error" class="text-xs text-destructive">
                {lastErrorSig()}
              </Text>
              <Text testID="draft-json" class="text-xs text-muted-foreground">
                {JSON.stringify(store.draftConfig("draft-p1"))}
              </Text>
              <View class="flex-row flex-wrap gap-1">
                {btn("Scene live", () => {
                  lastErrorSig.set("");
                  sceneSig.set("live");
                })}
                {btn("Scene draft", () => {
                  lastErrorSig.set("");
                  sceneSig.set("draft");
                })}
                {btn("Scene draft other", () => {
                  sceneSig.set("draft-other");
                })}
                {btn("Scene composer draft", () => {
                  lastErrorSig.set("");
                  sceneSig.set("composer-draft");
                })}
                {btn("Scene old host", () => {
                  lastErrorSig.set("");
                  sceneSig.set("old-host");
                })}
                {btn("Scene shared guest", () => {
                  lastErrorSig.set("");
                  sceneSig.set("shared-guest");
                })}
                {btn("Scene context missing", () => {
                  lastErrorSig.set("");
                  sceneSig.set("context-missing");
                })}
                {btn("Simulate edit Work preset", () => {
                  hostPresetsSig.update((all) =>
                    all.map((p) =>
                      p.name === "Work" && p.source === "global"
                        ? { ...p, modelId: "claude-sonnet-4-6", thinkingOptionId: "low" }
                        : p,
                    ),
                  );
                  liveRevisionSig.update((r) => r + 1);
                })}
                {btn("Fail next select stale", () => {
                  failNextSelectStaleSig.set(true);
                })}
                {btn("Reset draft default thinking", () => {
                  store.clearDraftConfig("draft-p1");
                  store.updateDraftConfig("draft-p1", {
                    providerId: "claude",
                    modelId: "claude-sonnet-4-6",
                  });
                  sceneSig.set("draft");
                })}
              </View>
            </If>

            <View class="flex-1" />

            <View class="items-start pb-2">
              <If when={sceneSig() === "live"}>
                <AgentControls
                  agentId="agent-live"
                  serverId="host-local"
                  workspaceId="wks-foundation"
                  onError={(msg) => lastErrorSig.set(msg)}
                />
              </If>

              <If when={sceneSig() === "draft"}>
                <AgentControls
                  draftId="draft-p1"
                  serverId="host-local"
                  workspaceId="wks-foundation"
                  onError={(msg) => lastErrorSig.set(msg)}
                />
              </If>

              <If when={sceneSig() === "draft-other"}>
                <AgentControls
                  draftId="draft-p2"
                  serverId="host-local"
                  workspaceId="wks-foundation"
                />
              </If>

              <If when={sceneSig() === "composer-draft"}>
                <View class="w-full">
                  <ComposerBar
                    draftId="draft-p1"
                    serverId="host-local"
                    workspaceId="wks-foundation"
                  />
                </View>
              </If>

              <If when={sceneSig() === "old-host"}>
                <AgentControls
                  agentId="agent-old"
                  serverId="host-old"
                  workspaceId="wks-foundation"
                  onError={(msg) => lastErrorSig.set(msg)}
                />
              </If>

              <If when={sceneSig() === "shared-guest"}>
                <AgentControls
                  agentId="agent-guest"
                  serverId="shared:ws-1"
                  workspaceId="wks-foundation"
                  onError={(msg) => lastErrorSig.set(msg)}
                />
              </If>

              <If when={sceneSig() === "context-missing"}>
                <AgentControls
                  agentId="agent-missing"
                  serverId="host-local"
                  workspaceId="wks-foundation"
                  onError={(msg) => lastErrorSig.set(msg)}
                />
              </If>
            </View>
          </View>
        </InteractionContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
});
