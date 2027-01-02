// Interactive test & screenshot fixture exercising every state of ModelSelector, ModelBrowser,
// AgentControls (new draft, existing agent, mobile sheet), and ScheduleFormSheet.

import { effect, mount, signal, Storage, Text, View } from "nsh";

import {
  type Agent,
  type AgentProfile,
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type ModelPreset,
  type ProviderDescriptor,
} from "@/contracts";
import { ScheduleFormSheet } from "@/schedules";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import { AgentControls } from "./AgentControls";
import { ModelSelector } from "./ModelSelector";

initThemeBus(BUILTIN_THEME_PRESETS);

const FULL_PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: "claude",
    name: "Claude Code",
    status: "available",
    enabled: true,
    authState: "authenticated",
    shownModels: ["claude-sonnet-4-6", "claude-opus-4-6"],
    features: [
      { type: "toggle", id: "web_search", label: "Web Search", value: true },
      {
        type: "select",
        id: "style",
        label: "Style",
        value: "concise",
        options: [
          { id: "concise", label: "Concise" },
          { id: "detailed", label: "Detailed" },
        ],
      },
    ],
    models: [
      {
        id: "claude-sonnet-4-6",
        providerId: "claude",
        label: "Sonnet 4.6",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
        speedOptions: [
          { id: "normal", label: "Normal" },
          { id: "fast", label: "Fast" },
        ],
      },
      {
        id: "claude-opus-4-6",
        providerId: "claude",
        label: "Opus 4.6",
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
      {
        id: "claude-sonnet-4-0",
        providerId: "claude",
        label: "Sonnet 4.0",
        thinkingOptions: [{ id: "off", label: "Off" }],
      },
    ],
  },
  {
    id: "codex",
    name: "Codex",
    status: "available",
    enabled: true,
    authState: "authenticated",
    models: [
      {
        id: "gpt-5.4",
        providerId: "codex",
        label: "GPT-5.4",
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
      },
      {
        id: "gpt-5.4-mini",
        providerId: "codex",
        label: "GPT-5.4 Mini",
      },
    ],
  },
  {
    id: "opencode",
    name: "OpenCode",
    status: "available",
    enabled: true,
    loading: true,
    authState: "unknown",
    models: [],
  },
  {
    id: "pi",
    name: "Pi",
    status: "error",
    enabled: true,
    authState: "unknown",
    errorMessage: "pi CLI is not installed on example.com",
    models: [],
  },
  {
    id: "copilot",
    name: "Copilot",
    status: "not_installed",
    enabled: true,
    authState: "unknown",
    errorMessage: "Copilot token expired",
    models: [
      {
        id: "copilot-opus",
        providerId: "copilot",
        label: "Opus 4.6",
      },
    ],
  },
  {
    id: "disabled-provider",
    name: "Disabled CLI",
    status: "disabled",
    enabled: false,
    authState: "unknown",
    models: [{ id: "hidden-1", providerId: "disabled-provider", label: "Hidden Model" }],
  },
  {
    id: "missing-provider",
    name: "Missing CLI",
    status: "not_installed",
    enabled: true,
    authState: "unknown",
    models: [],
  },
];

const CONNECTION_PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: "ait-agent",
    name: "AIT Agent",
    status: "available",
    enabled: true,
    authState: "authenticated",
    models: [
      {
        id: "conn-1-shared",
        providerId: "ait-agent",
        label: "Team Primary · shared-model",
        connection: { id: "c1", name: "Team Primary", remoteModelId: "shared-model" },
      },
      {
        id: "conn-2-shared",
        providerId: "ait-agent",
        label: "Lab Sandbox · shared-model",
        connection: { id: "c2", name: "Lab Sandbox", remoteModelId: "shared-model" },
      },
    ],
  },
];

const PROFILES: readonly AgentProfile[] = [
  {
    id: "prof-architect",
    name: "Architect",
    icon: "compass",
    providerId: "claude",
    modelId: "claude-opus-4-6",
    modeId: "plan",
    thinkingOptionId: "high",
  },
  {
    id: "prof-builder",
    name: "Fast Codex",
    icon: "rocket",
    providerId: "codex",
    modelId: "gpt-5.4",
    modeId: "acceptEdits",
    thinkingOptionId: "low",
  },
];

const PRESETS: readonly ModelPreset[] = [
  {
    id: "claude:Deep review",
    name: "Deep review",
    providerId: "claude",
    modelId: "claude-opus-4-6",
    thinkingOptionId: "max",
  },
  {
    id: "claude:Retired preset",
    name: "Retired preset",
    providerId: "claude",
    modelId: "retired-model-id",
  },
  {
    id: "codex:Quick fix",
    name: "Quick fix",
    providerId: "codex",
    modelId: "gpt-5.4-mini",
  },
];

const denseCatalog: readonly ProviderDescriptor[] = [{
  id: "codex",
  name: "Codex",
  status: "available",
  enabled: true,
  authState: "authenticated",
  models: ["GPT-5.6-Lite", "GPT-6-Mini", "GPT-6.3-Astra"].map((label) => ({
    id: label.toLowerCase(),
    label,
    providerId: "codex",
    description: "A model for coding and long-running tasks across large projects and repositories.",
    thinkingOptions: ["low", "medium", "high", "xhigh", "max", "ultra", "persist"].map((id) => ({ id, label: id })),
  })),
}];

type Scene =
  | "selector-dense"
  | "selector-multi"
  | "selector-profiles"
  | "selector-single"
  | "selector-connections"
  | "selector-empty"
  | "selector-loading-empty"
  | "selector-preset-denied"
  | "controls-draft"
  | "controls-existing"
  | "controls-locked"
  | "schedule-form";

const sceneSig = signal<Scene>("selector-multi");
const cleanShotsSig = signal(false);
const selectedProviderSig = signal("claude");
const selectedModelSig = signal("claude-sonnet-4-6");
const thinkingSig = signal<string | undefined>("high");
const activePresetSig = signal<string | null>(null);
const retryingSig = signal(false);
const scheduleOpenSig = signal(false);
const logSig = signal<readonly string[]>([]);
const record = (entry: string) => logSig.update((all) => [...all, entry]);

const baseStore = createMockAitStore();
const existingAgent: Agent = {
  ...baseStore.agentById("agent-foundation")!,
  id: "agent-existing",
  providerId: "claude",
  modelId: "claude-sonnet-4-6",
  thinkingOptionId: "high",
  modeId: "acceptEdits",
  orchestrationConfig: {
    planner: { id: "claude-opus-4-6", label: "Opus 4.6" },
    executor: { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
  },
};
const lockedAgent: Agent = {
  ...existingAgent,
  id: "agent-locked",
  modelLocked: true,
};

const store = {
  ...baseStore,
  providers: () => FULL_PROVIDERS,
  agentProfiles: () => PROFILES,
  modelPresets: (_sid?: string, pid?: string) =>
    pid ? PRESETS.filter((p) => p.providerId === pid) : PRESETS,
  agentById: (id: string) =>
    [existingAgent, lockedAgent].find((a) => a.id === id) ?? baseStore.agentById(id),
  openSettings: (section?: string) => record(`settings:${section ?? ""}`),
  reloadResource: (name: string) => {
    record(`reload:${name}`);
  },
};

const daemon = {
  ...createMockDaemonClient(),
  async setAgentModel(agentId: string, providerId: string, modelId: string, thinking?: string) {
    record(`agentModel:${agentId}:${providerId}:${modelId}:${thinking ?? ""}`);
  },
  async refreshProvider(_serverId: string, providerId: string) {
    record(`refresh:${providerId}`);
  },
};

const sceneBtn = (label: string, onPress: () => void) => (
  <View role="button" accessibilityLabel={label} onPress={onPress} class="h-3 w-3" />
);

const resetSelection = () => {
  selectedProviderSig.set("claude");
  selectedModelSig.set("claude-sonnet-4-6");
  thinkingSig.set("high");
  activePresetSig.set(null);
  retryingSig.set(false);
};

mount(() => {
  effect(() => {
    void Storage.getItem("shots.scene").then((raw) => {
      if (!raw) return;
      cleanShotsSig.set(true);
      resetSelection();
      if (raw === "selector-dense") {
        selectedProviderSig.set("codex");
        selectedModelSig.set("gpt-6.3-astra");
        thinkingSig.set("xhigh");
      }
      if (raw === "controls-draft") {
        store.updateDraftConfig("draft-browser-1", {
          providerId: "claude",
          modelId: "claude-sonnet-4-6",
          thinkingOptionId: "high",
        });
      }
      sceneSig.set(raw as Scene);
    });
  });

  return (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <View class="flex-1 justify-end bg-background p-4">
        <If when={!cleanShotsSig()}>
          <Text testID="log" class="text-xs text-muted-foreground">
            {logSig().join("|")}
          </Text>
          <View class="flex-row flex-wrap gap-1">
            {sceneBtn("Scene multi", () => {
              resetSelection();
              sceneSig.set("selector-multi");
            })}
            {sceneBtn("Scene profiles", () => {
              resetSelection();
              sceneSig.set("selector-profiles");
            })}
            {sceneBtn("Scene single", () => {
              resetSelection();
              sceneSig.set("selector-single");
            })}
            {sceneBtn("Scene connections", () => {
              selectedProviderSig.set("ait-agent");
              selectedModelSig.set("conn-1-shared");
              thinkingSig.set(undefined);
              activePresetSig.set(null);
              sceneSig.set("selector-connections");
            })}
            {sceneBtn("Scene empty", () => {
              selectedProviderSig.set("");
              selectedModelSig.set("");
              sceneSig.set("selector-empty");
            })}
            {sceneBtn("Scene loading empty", () => {
              selectedProviderSig.set("");
              selectedModelSig.set("");
              sceneSig.set("selector-loading-empty");
            })}
            {sceneBtn("Scene preset denied", () => {
              resetSelection();
              sceneSig.set("selector-preset-denied");
            })}
            {sceneBtn("Scene draft", () => {
              store.updateDraftConfig("draft-browser-1", {
                providerId: "claude",
                modelId: "claude-sonnet-4-6",
                thinkingOptionId: "high",
              });
              sceneSig.set("controls-draft");
            })}
            {sceneBtn("Scene existing", () => {
              sceneSig.set("controls-existing");
            })}
            {sceneBtn("Scene locked", () => {
              sceneSig.set("controls-locked");
            })}
            {sceneBtn("Scene schedule", () => {
              sceneSig.set("schedule-form");
              scheduleOpenSig.set(true);
            })}
            {sceneBtn("Toggle retrying", () => {
              retryingSig.update((v) => !v);
            })}
          </View>
        </If>

        <View class="flex-1" />

        <View class="items-start pb-2">
          <If when={sceneSig().startsWith("selector-")}>
            <ModelSelector
              triggerVariant="toolbar"
              side="top"
              align="start"
              providers={
                sceneSig() === "selector-dense"
                  ? denseCatalog
                  : sceneSig() === "selector-single"
                  ? [FULL_PROVIDERS[0]!]
                  : sceneSig() === "selector-connections"
                    ? CONNECTION_PROVIDERS
                    : sceneSig() === "selector-empty" || sceneSig() === "selector-loading-empty"
                      ? []
                      : FULL_PROVIDERS
              }
              isLoading={sceneSig() === "selector-loading-empty"}
              isRetryingProvider={retryingSig()}
              selectedProviderId={selectedProviderSig()}
              selectedModelId={selectedModelSig()}
              thinkingOptionId={thinkingSig()}
              profiles={
                sceneSig() === "selector-profiles" || sceneSig() === "selector-single"
                  ? PROFILES
                  : []
              }
              presets={sceneSig() === "selector-dense" ? [] : PRESETS}
              activePresetId={activePresetSig()}
              presetPermissionDenied={sceneSig() === "selector-preset-denied"}
              orchestrationConfig={sceneSig() === "selector-dense" ? null : existingAgent.orchestrationConfig}
              onSelectModel={(pid, mid, m) => {
                activePresetSig.set(null);
                selectedProviderSig.set(pid);
                selectedModelSig.set(mid);
                const opts = m?.thinkingOptions ?? [];
                thinkingSig.set(
                  opts.some((o) => o.id === thinkingSig()) ? thinkingSig() : opts[0]?.id,
                );
                record(`pick:${pid}:${mid}`);
              }}
              onSelectThinking={(tid) => {
                thinkingSig.set(tid);
                record(`think:${tid}`);
              }}
              onApplyProfile={(profile) => {
                activePresetSig.set(null);
                selectedProviderSig.set(profile.providerId);
                selectedModelSig.set(profile.modelId ?? "");
                thinkingSig.set(profile.thinkingOptionId);
                record(`profile:${profile.id}`);
              }}
              onEditProfiles={() => record("editProfiles")}
              onApplyPreset={(preset) => {
                activePresetSig.set(preset.id);
                selectedProviderSig.set(preset.providerId);
                selectedModelSig.set(preset.modelId);
                thinkingSig.set(preset.thinkingOptionId);
                record(`preset:${preset.id}`);
              }}
              onRetryProvider={(pid) => record(`retry:${pid}`)}
              onOpenProviderSettings={(pid) => record(`providerSettings:${pid}`)}
            />
          </If>

          <If when={sceneSig() === "controls-draft"}>
            <AgentControls
              draftId="draft-browser-1"
              serverId="host-local"
              workspaceId="wks-foundation"
            />
          </If>

          <If when={sceneSig() === "controls-existing"}>
            <AgentControls
              agentId="agent-existing"
              serverId="host-local"
              workspaceId="wks-foundation"
            />
          </If>

          <If when={sceneSig() === "controls-locked"}>
            <AgentControls
              agentId="agent-locked"
              serverId="host-local"
              workspaceId="wks-foundation"
            />
          </If>

          <If when={sceneSig() === "schedule-form"}>
            <ScheduleFormSheet
              open={scheduleOpenSig()}
              onOpenChange={(next) => scheduleOpenSig.set(next)}
              defaultServerId="host-local"
              defaultWorkspaceId="wks-foundation"
            />
          </If>
        </View>
      </View>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
  );
});
