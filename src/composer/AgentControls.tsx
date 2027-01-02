import {
  batch,
  computed,
  effect,
  horizontalSizeClass,
  linkedSignal,
  Scroll,
  signal,
  Text,
  token,
  View,
} from "nsh";

import type {
  AgentFeature,
  AgentFeatureSelect,
  AgentModeId,
  AgentProfile,
  ModelPreset,
  ProviderModelOption,
} from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  createScrollEdgeBounds,
  hasProviderIcon,
  Icon,
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  OverflowText,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ProviderIcon,
  ScrollEdgeFade,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SparklesIcon,
  Switch,
  tooltipBubble,
} from "@/ui";

import { BookmarkIcon, CheckIcon, ChevronDownIcon, LockIcon, modeIcon, profileIcon, ZapIcon } from "./icons";
import { groupModels, type ModelGroup, pickThinking, shortModelName } from "./logic";

const MODEL_LOCKED = "Start a new CodexCloud agent to choose a different model.";

interface ModelChoice {
  readonly providerId: string;
  readonly modelId: string;
  readonly thinkingOptionId?: string;
}

export interface AgentControlsProps {
  agentId?: string;
  draftId?: string;
  serverId?: string;
  workspaceId?: string;
  /** Which part to render on desktop: mode trigger on the left, model/features trigger on the right, or both. */
  section?: "all" | "mode" | "model";
  /** Collapses the desktop mode button to icon + chevron in narrow panes. */
  compactModeLabel?: boolean;
  /** Collapses the desktop mode button to icon only (no chevron) in tighter panes. */
  hideModeChevron?: boolean;
  /** Collapses the desktop model button to its provider icon only. */
  iconOnlyModel?: boolean;
  /** Hides the thinking level suffix next to the model label. */
  hideThinkingLabel?: boolean;
  /** Hides the chevron on the desktop model button. */
  hideModelChevron?: boolean;
  /** Shows the permission mode picker inside the model popover when the standalone mode trigger is folded. */
  includeModeInPopover?: boolean;
  /** Omit when the transport cannot switch speed; the toggle then stays hidden. */
  onFastModeChange?: (fast: boolean) => void;
  onError?: (message: string) => void;
}

/** Model, thinking level, speed, provider features, profiles/presets and permission mode. */
export function AgentControls(props: AgentControlsProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const open = signal(false);
  const draftFeaturesSig = signal<readonly AgentFeature[]>([]);

  const isDraft = () => !props.agentId && !!props.draftId;
  const agent = computed(() =>
    props.agentId ? (store.agentById(props.agentId, props.serverId) ?? null) : null,
  );
  const draftConfig = computed(() => (props.draftId ? store.draftConfig(props.draftId) : null));
  const serverId = () => agent()?.serverId ?? props.serverId ?? store.activeServerId() ?? "";
  const providers = computed(() => store.providers(serverId()));
  const profiles = computed(() => store.agentProfiles(serverId()));
  const presets = computed(() => store.modelPresets(serverId()));
  const defaultProvider = computed(() => providers().find((p) => p.enabled && p.models.length > 0) ?? providers()[0]);

  const ownerKey = () => props.agentId ?? props.draftId ?? "";

  // Optimistic: shows the pick at once. The keys are strings so that a status or context-usage
  // update, which replaces the agent object, does not throw the pick away.
  const storedChoice = computed(() => {
    const current = agent();
    const draft = draftConfig();
    const fallbackProv = defaultProvider();
    const providerId = current?.providerId ?? draft?.providerId ?? fallbackProv?.id ?? "";
    const modelId = current?.modelId ?? draft?.modelId ?? fallbackProv?.models[0]?.id ?? "";
    const thinkingOptionId = current?.thinkingOptionId ?? draft?.thinkingOptionId ?? "";
    return JSON.stringify([ownerKey(), providerId, modelId, thinkingOptionId]);
  });
  const storedMode = computed(() =>
    JSON.stringify([ownerKey(), agent()?.modeId ?? draftConfig()?.modeId ?? "acceptEdits"]),
  );
  const storedSpeed = computed(() => {
    const current = agent();
    const draft = draftConfig();
    return JSON.stringify([
      ownerKey(),
      current?.speedOptionId ?? (current?.fastMode ? "fast" : undefined) ?? draft?.speedOptionId ?? "normal",
    ]);
  });

  const choice = linkedSignal<ModelChoice>(() => {
    const [, providerId, modelId, thinkingOptionId] = JSON.parse(storedChoice()) as string[];
    return { providerId, modelId, thinkingOptionId: thinkingOptionId || undefined };
  });
  const mode = linkedSignal<AgentModeId>(() => (JSON.parse(storedMode()) as string[])[1]);
  const speed = linkedSignal<string>(() => (JSON.parse(storedSpeed()) as string[])[1] || "normal");

  const locked = () => agent()?.modelLocked === true;

  const activeProvider = computed(
    () => providers().find((p) => p.id === choice().providerId) ?? null,
  );
  const model = computed(
    () => activeProvider()?.models.find((m) => m.id === choice().modelId) ?? null,
  );
  const modelLabel = () => shortModelName(model()?.label ?? (choice().modelId || "Model"));
  // The level in effect: the chosen one, else what the model starts at. None for models without.
  const thinkingLabel = () => {
    const options = model()?.thinkingOptions;
    if (!options?.length) return undefined;
    const chosen = choice().thinkingOptionId ?? pickThinking(model()!, undefined);
    return options.find((option) => option.id === chosen)?.label;
  };
  const modeLabel = () => store.agentModes().find((m) => m.id === mode())?.label ?? (mode() || "Mode");

  const speedOptions = computed(() => {
    const opts = model()?.speedOptions;
    if (opts && opts.length > 1) return opts;
    if (model()?.supportsSpeedToggle && props.onFastModeChange) {
      return [
        { id: "normal", label: "Normal" },
        { id: "fast", label: "Fast" },
      ] as const;
    }
    return [];
  });

  // Load draft-time provider features dynamically when configuring a draft tab.
  effect(() => {
    if (!isDraft() || !choice().providerId) return;
    let cancelled = false;
    const srvId = serverId();
    const client = srvId && srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;
    void client
      .listProviderFeatures({
        providerId: choice().providerId,
        modelId: choice().modelId || undefined,
        modeId: mode(),
        thinkingOptionId: choice().thinkingOptionId,
        featureValues: draftConfig()?.featureValues,
      })
      .then((list) => {
        if (!cancelled) draftFeaturesSig.set(list);
      })
      .catch(() => {
        if (!cancelled) draftFeaturesSig.set(activeProvider()?.features ?? []);
      });
    return () => {
      cancelled = true;
    };
  });

  const features = computed<readonly AgentFeature[]>(() => {
    const current = agent();
    if (current?.features && current.features.length > 0) return current.features;
    if (isDraft()) {
      const loaded = draftFeaturesSig();
      return loaded.length > 0 ? loaded : (activeProvider()?.features ?? []);
    }
    return activeProvider()?.features ?? [];
  });

  const featureOverrides = linkedSignal<Record<string, unknown>>(() => {
    ownerKey();
    return { ...(agent()?.featureValues ?? draftConfig()?.featureValues ?? {}) };
  });

  const featureValueOf = (feature: AgentFeature) => {
    const overrides = featureOverrides();
    if (feature.id in overrides) return overrides[feature.id];
    return feature.value;
  };

  const clientForHost = () => {
    const srvId = serverId();
    return srvId && srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;
  };

  const apply = async (next: ModelChoice) => {
    const before = choice();
    choice.set(next);
    if (isDraft() && props.draftId) {
      store.updateDraftConfig(props.draftId, {
        providerId: next.providerId,
        modelId: next.modelId,
        thinkingOptionId: next.thinkingOptionId,
      });
      return;
    }
    const agentId = props.agentId;
    if (!agentId) return;
    try {
      await clientForHost().setAgentModel(agentId, next.providerId, next.modelId, next.thinkingOptionId);
    } catch (error) {
      if (props.agentId === agentId) choice.set(before);
      props.onError?.(`Could not switch model: ${String(error)}`);
    }
  };

  const pickModel = (next: ProviderModelOption) => {
    void apply({
      providerId: next.providerId,
      modelId: next.id,
      thinkingOptionId: pickThinking(next, choice().thinkingOptionId),
    });
    // A model with thinking levels keeps the picker open so one can be chosen.
    if (!next.thinkingOptions?.length) open.set(false);
  };

  const pickMode = async (next: string) => {
    if (!next || next === mode()) return;
    const before = mode();
    mode.set(next);
    if (isDraft() && props.draftId) {
      store.updateDraftConfig(props.draftId, { modeId: next });
      return;
    }
    const agentId = props.agentId;
    if (!agentId) return;
    try {
      await clientForHost().setAgentMode(agentId, next);
    } catch (error) {
      if (props.agentId === agentId) mode.set(before);
      props.onError?.(`Could not switch mode: ${String(error)}`);
    }
  };

  const pickSpeed = async (nextId: string) => {
    if (!nextId || nextId === speed()) return;
    const before = speed();
    speed.set(nextId);
    props.onFastModeChange?.(nextId === "fast");
    if (isDraft() && props.draftId) {
      store.updateDraftConfig(props.draftId, { speedOptionId: nextId });
      return;
    }
    const agentId = props.agentId;
    if (!agentId) return;
    try {
      await clientForHost().setAgentSpeed(agentId, nextId);
    } catch (error) {
      if (props.agentId === agentId) speed.set(before);
      props.onError?.(`Could not switch speed: ${String(error)}`);
    }
  };

  const pickFeature = async (featureId: string, value: unknown) => {
    const prev = featureOverrides();
    featureOverrides.set({ ...prev, [featureId]: value });
    if (isDraft() && props.draftId) {
      store.updateDraftConfig(props.draftId, {
        featureValues: { ...(draftConfig()?.featureValues ?? {}), [featureId]: value },
      });
      return;
    }
    const agentId = props.agentId;
    if (!agentId) return;
    try {
      await clientForHost().setAgentFeature(agentId, featureId, value);
    } catch (error) {
      if (props.agentId === agentId) featureOverrides.set(prev);
      props.onError?.(`Could not update feature: ${String(error)}`);
    }
  };

  const applyProfile = async (profile: AgentProfile) => {
    const targetProvider = providers().find((p) => p.id === profile.providerId);
    const targetModelId = profile.modelId ?? targetProvider?.models[0]?.id ?? choice().modelId;
    batch(() => {
      if (isDraft() && props.draftId) {
        store.updateDraftConfig(props.draftId, {
          profileId: profile.id,
          providerId: profile.providerId,
          modelId: targetModelId,
          modeId: profile.modeId ?? mode(),
          thinkingOptionId: profile.thinkingOptionId,
          speedOptionId: profile.speedOptionId,
          featureValues: profile.featureValues,
        });
      }
    });
    await apply({
      providerId: profile.providerId,
      modelId: targetModelId,
      thinkingOptionId: profile.thinkingOptionId,
    });
    if (profile.modeId) await pickMode(profile.modeId);
    if (profile.speedOptionId) await pickSpeed(profile.speedOptionId);
    if (profile.featureValues) {
      for (const [k, v] of Object.entries(profile.featureValues)) {
        await pickFeature(k, v);
      }
    }
    open.set(false);
  };

  const applyPreset = async (preset: ModelPreset) => {
    if (isDraft() && props.draftId) {
      store.updateDraftConfig(props.draftId, {
        presetId: preset.id,
        providerId: preset.providerId,
        modelId: preset.modelId,
        thinkingOptionId: preset.thinkingOptionId,
        speedOptionId: preset.speedOptionId,
        featureValues: preset.featureValues,
      });
    }
    await apply({
      providerId: preset.providerId,
      modelId: preset.modelId,
      thinkingOptionId: preset.thinkingOptionId,
    });
    if (preset.speedOptionId) await pickSpeed(preset.speedOptionId);
    if (preset.featureValues) {
      for (const [k, v] of Object.entries(preset.featureValues)) {
        await pickFeature(k, v);
      }
    }
    open.set(false);
  };

  const asSelectFeature = (feat: AgentFeature): AgentFeatureSelect | null =>
    feat.type === "select" ? feat : null;

  const featuresAndSpeedBody = () => (
    <View class="gap-3">
      <If when={speedOptions().length > 1}>
        <View class="gap-1.5">
          <View class="flex-row items-center gap-1.5">
            <Icon icon={ZapIcon} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs font-medium text-muted-foreground">Speed</Text>
          </View>
          <SegmentedControl
            size="sm"
            fill
            accessibilityLabel="Response speed"
            value={speed()}
            onValueChange={(value) => void pickSpeed(value)}
          >
            <Each of={speedOptions()} key={(opt) => opt.id}>
              {(opt) => <SegmentedControlItem value={opt().id}>{opt().label}</SegmentedControlItem>}
            </Each>
          </SegmentedControl>
        </View>
      </If>

      <If when={features().length > 0}>
        <View class="gap-2">
          <Text class="text-xs font-medium text-muted-foreground">Provider features</Text>
          <Each of={features()} key={(f) => f.id}>
            {(feat) => (
              <If
                when={feat().type === "toggle"}
                else={
                  <View class="gap-1">
                    <Text class="text-xs text-foreground">{feat().label}</Text>
                    <If when={asSelectFeature(feat())}>
                      {(sel) => (
                        <SegmentedControl
                          size="sm"
                          fill
                          accessibilityLabel={sel().label}
                          value={String(featureValueOf(sel()) ?? sel().options[0]?.id ?? "")}
                          onValueChange={(value) => void pickFeature(sel().id, value)}
                        >
                          <Each of={sel().options} key={(o) => o.id}>
                            {(opt) => (
                              <SegmentedControlItem value={opt().id}>
                                {opt().label}
                              </SegmentedControlItem>
                            )}
                          </Each>
                        </SegmentedControl>
                      )}
                    </If>
                  </View>
                }
              >
                <Switch
                  size="sm"
                  checked={featureValueOf(feat()) === true}
                  onCheckedChange={(checked) => void pickFeature(feat().id, checked)}
                >
                  {feat().label}
                </Switch>
              </If>
            )}
          </Each>
        </View>
      </If>
    </View>
  );

  const hasFeaturesOrSpeed = () => speedOptions().length > 1 || features().length > 0;

  const browser = () => (
    <View class="gap-2">
      <ModelBrowser
        providers={providers()}
        profiles={profiles()}
        presets={presets()}
        choice={choice()}
        model={model()}
        activeProfileId={agent()?.profileId ?? draftConfig()?.profileId}
        locked={locked()}
        onPickModel={pickModel}
        onPickThinking={(id) => void apply({ ...choice(), thinkingOptionId: id })}
        onPickProfile={(profile) => void applyProfile(profile)}
        onPickPreset={(preset) => void applyPreset(preset)}
      />
      <If when={hasFeaturesOrSpeed()}>
        <View class="border-t border-border pt-2">{featuresAndSpeedBody()}</View>
      </If>
      <If when={props.includeModeInPopover}>
        <View class="gap-1.5 border-t border-border pt-2">
          <Text class="px-1 text-xs font-medium text-muted-foreground">Mode</Text>
          <View class="flex-row flex-wrap gap-1">
            <Each of={store.agentModes()} key={(m) => m.id}>
              {(item) => (
                <View
                  role="radio"
                  accessibilityState={{ checked: mode() === item().id }}
                  onPress={() => void pickMode(item().id)}
                  class={`flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-ait-hover ${mode() === item().id ? "bg-ait-selected" : ""}`}
                >
                  <Text class="text-xs text-foreground">{item().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
    </View>
  );

  const triggerLabel = () =>
    locked() ? `${modelLabel()}. ${MODEL_LOCKED}` : [modelLabel(), thinkingLabel()].join(" ").trim();

  // What the next turn runs on. A long name gives way; narrow tiers collapse to provider icon only.
  const modelSummary = (withChevron: boolean) => (
    <View class="min-w-0 shrink flex-row items-center gap-1.5">
      <If when={locked() && !props.iconOnlyModel}>
        <Icon icon={LockIcon} size={12} tint={token("muted-foreground")} />
      </If>
      <If
        when={hasProviderIcon(choice().providerId)}
        else={<Icon icon={SparklesIcon} size={14} tint={token("foreground")} />}
      >
        <ProviderIcon providerId={choice().providerId} size={14} tint={token("foreground")} />
      </If>
      <If when={!props.iconOnlyModel}>
        <OverflowText
          text={modelLabel()}
          align="start"
          shrink
          trigger="hover"
          class="text-[13px] text-foreground"
          fadeWidth={14}
          surfaceToken="card"
        />
      </If>
      <If when={!props.hideThinkingLabel && thinkingLabel()}>
        {(label) => <Text class="shrink-0 text-[13px] text-muted-foreground">{label()}</Text>}
      </If>
      <If when={!props.iconOnlyModel && speed() === "fast"}>
        <View accessibilityLabel="Fast mode">
          <Icon icon={ZapIcon} size={12} tint={token("warning")} />
        </View>
      </If>
      <If when={withChevron && !props.hideModelChevron}>
        <Icon icon={ChevronDownIcon} size={12} tint={token("muted-foreground")} />
      </If>
    </View>
  );

  const section = () => props.section ?? "all";
  const showMode = () => section() === "all" || section() === "mode";
  const showModel = () => section() === "all" || section() === "model";

  const modeTrigger = () => (
    <Menu>
      <MenuTrigger variant="ghost" size="sm">
        <View
          role="button"
          accessible
          focusable
          accessibilityLabel={`Mode: ${modeLabel()}`}
          tooltip={tooltipBubble(`Mode: ${modeLabel()}`)}
          class={
            props.hideModeChevron
              ? "h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-ait-hover"
              : "h-7 shrink-0 flex-row items-center gap-1.5 rounded-full px-2 hover:bg-ait-hover"
          }
        >
          <Icon icon={modeIcon(mode(), choice().providerId)} size={14} tint={token("muted-foreground")} />
          <If when={!props.compactModeLabel}>
            <Text class="text-[13px] text-muted-foreground">{modeLabel()}</Text>
          </If>
          <If when={!props.hideModeChevron}>
            <Icon icon={ChevronDownIcon} size={12} tint={token("muted-foreground")} />
          </If>
        </View>
      </MenuTrigger>
      <MenuContent side="top" align="start">
        <MenuRadioGroup value={mode()} onValueChange={(next) => void pickMode(next)}>
          <Each of={store.agentModes()} key={(m) => m.id}>
            {(item) => (
              <MenuRadioItem value={item().id} description={item().description}>
                {item().label}
              </MenuRadioItem>
            )}
          </Each>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );

  const modelPopover = () => (
    <Popover open={open()} onOpenChange={(next) => open.set(next)}>
      <PopoverTrigger variant="ghost" size="sm" class="min-w-0 shrink">
        {/* An element child is the trigger itself: its name goes on it. */}
        <View
          role="button"
          accessible
          focusable
          accessibilityLabel={triggerLabel()}
          tooltip={props.iconOnlyModel ? tooltipBubble(triggerLabel()) : undefined}
          class={
            props.iconOnlyModel
              ? "h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-ait-hover"
              : "h-7 min-w-0 shrink flex-row items-center rounded-full px-2 hover:bg-ait-hover"
          }
        >
          {modelSummary(true)}
        </View>
      </PopoverTrigger>
      <PopoverContent side="top" align={section() === "model" ? "end" : "start"} width={340}>
        {browser()}
      </PopoverContent>
    </Popover>
  );

  return (
    <View class="min-w-0 shrink flex-row items-center gap-1.5">
      <If
        when={horizontalSizeClass() === "compact"}
        else={
          <View class="min-w-0 shrink flex-row items-center gap-1.5">
            <If when={showMode()}>{modeTrigger()}</If>
            <If when={showModel()}>{modelPopover()}</If>
          </View>
        }
      >
        <If when={showModel()}>
          <Button
            size="sm"
            pill
            variant="ghost"
            class="min-w-0 shrink px-1"
            accessibilityLabel={triggerLabel()}
            onPress={() => open.set(true)}
          >
            {modelSummary(false)}
          </Button>
          <Sheet open={open()} onOpenChange={(next) => open.set(next)}>
            <SheetContent side="bottom" detents={[{ fraction: 0.85 }]} autoFocus={false}>
              <SheetHeader>
                <SheetTitle>Agent settings</SheetTitle>
              </SheetHeader>
              <View class="gap-5 px-5 pb-6">
                {browser()}
                <View class="gap-1.5">
                  <Text class="px-1 text-xs font-medium text-muted-foreground">Mode</Text>
                  <Each of={store.agentModes()} key={(m) => m.id}>
                    {(item) => (
                      <View
                        role="radio"
                        accessibilityState={{ checked: mode() === item().id }}
                        onPress={() => void pickMode(item().id)}
                        class={`min-h-[48px] justify-center gap-1 rounded-xl px-3.5 py-3 hover:bg-ait-hover active:bg-ait-hover ${mode() === item().id ? "bg-ait-selected" : ""}`}
                      >
                        <Text class="text-[15px] font-medium text-foreground">{item().label}</Text>
                        <If when={item().description}>
                          <Text class="text-xs text-muted-foreground">{item().description ?? ""}</Text>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </SheetContent>
          </Sheet>
        </If>
      </If>
    </View>
  );
}

/** Searchable models grouped by provider, with profiles/presets and thinking level. */
function ModelBrowser(props: {
  providers: Parameters<typeof groupModels>[0];
  profiles: readonly AgentProfile[];
  presets: readonly ModelPreset[];
  choice: ModelChoice;
  model: ProviderModelOption | null;
  activeProfileId?: string;
  /** Only the thinking level can still change; profiles and presets would change the model. */
  locked: boolean;
  onPickModel: (model: ProviderModelOption) => void;
  onPickThinking: (id: string) => void;
  onPickProfile: (profile: AgentProfile) => void;
  onPickPreset: (preset: ModelPreset) => void;
}) {
  const query = signal("");
  const scrollBounds = createScrollEdgeBounds();
  const needle = () => query().trim().toLowerCase();
  const groups = computed<readonly ModelGroup[]>(() => groupModels(props.providers, query()));
  const matchedProfiles = computed(() =>
    props.profiles.filter(
      (p) => !needle() || `${p.name} ${p.description ?? ""} ${p.modelId ?? ""}`.toLowerCase().includes(needle()),
    ),
  );
  const matchedPresets = computed(() =>
    props.presets.filter(
      (p) => !needle() || `${p.name} ${p.modelId} ${p.providerId}`.toLowerCase().includes(needle()),
    ),
  );
  const usable = (group: ModelGroup) =>
    group.provider.status === "available" && group.provider.authState !== "unauthenticated";

  return (
    <View class="gap-2">
      <If
        when={!props.locked}
        else={<Text class="px-2 py-1 text-xs text-muted-foreground">{MODEL_LOCKED}</Text>}
      >
      <SearchInput
        size="sm"
        placeholder="Search models"
        accessibilityLabel="Search models"
        value={query()}
        onValueChange={(value) => query.set(value)}
      />
      <View class="relative overflow-hidden">
      <Scroll
        class="max-h-72"
        onScroll={scrollBounds.onScroll}
        onLayout={scrollBounds.onLayout}
      >
        <If when={matchedProfiles().length > 0}>
          <View class="gap-0.5 pb-2">
            <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">Profiles</Text>
            <Each of={matchedProfiles()} key={(p) => p.id}>
              {(item) => (
                <View
                  role="button"
                  accessibilityState={{ selected: item().id === props.activeProfileId }}
                  onPress={() => props.onPickProfile(item())}
                  class={`${
                    isMobileLayout()
                      ? "min-h-[44px] flex-row items-center justify-between gap-2 rounded-xl px-3 py-2.5 hover:bg-ait-hover"
                      : "flex-row items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-ait-hover"
                  } ${item().id === props.activeProfileId ? "bg-ait-selected" : ""}`}
                >
                  <View class="min-w-0 flex-1 flex-row items-center gap-2">
                    <Icon icon={profileIcon(item().icon)} size={13} tint={token("muted-foreground")} />
                    <Text class="min-w-0 shrink truncate text-sm text-foreground">{item().name}</Text>
                  </View>
                  <If when={item().id === props.activeProfileId}>
                    <Icon icon={CheckIcon} size={12} tint={token("muted-foreground")} />
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={matchedPresets().length > 0}>
          <View class="gap-0.5 pb-2">
            <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">Presets</Text>
            <Each of={matchedPresets()} key={(p) => p.id}>
              {(item) => (
                <View
                  role="button"
                  onPress={() => props.onPickPreset(item())}
                  class={
                    isMobileLayout()
                      ? "min-h-[44px] flex-row items-center justify-between gap-2 rounded-xl px-3 py-2.5 hover:bg-ait-hover"
                      : "flex-row items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-ait-hover"
                  }
                >
                  <View class="min-w-0 flex-1 flex-row items-center gap-2">
                    <Icon icon={BookmarkIcon} size={13} tint={token("muted-foreground")} />
                    <Text class="min-w-0 shrink truncate text-sm text-foreground">{item().name}</Text>
                  </View>
                  <Text class="text-xs text-muted-foreground">{shortModelName(item().modelId)}</Text>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If
          when={groups().length > 0 || matchedProfiles().length > 0 || matchedPresets().length > 0}
          else={<Text class="px-2 py-3 text-sm text-muted-foreground">No matching models</Text>}
        >
          <Each of={groups()} key={(g) => g.provider.id}>
            {(group) => (
              <View class="gap-0.5 pb-2">
                <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">
                  {usable(group()) ? group().provider.name : `${group().provider.name} · unavailable`}
                </Text>
                <Each of={group().models} key={(m) => m.id}>
                  {(item) => (
                    <View
                      role="button"
                      disabled={!usable(group())}
                      accessibilityState={{ selected: item().id === props.choice.modelId }}
                      onPress={() => {
                        if (usable(group())) props.onPickModel(item());
                      }}
                      class={`${
                        isMobileLayout()
                          ? "min-h-[44px] flex-row items-center justify-between rounded-xl px-3 py-2.5 hover:bg-ait-hover disabled:opacity-50"
                          : "flex-row items-center justify-between rounded-md px-2 py-1.5 hover:bg-ait-hover disabled:opacity-50"
                      } ${item().id === props.choice.modelId && group().provider.id === props.choice.providerId ? "bg-ait-selected" : ""}`}
                    >
                      <Text class="min-w-0 shrink truncate text-sm text-foreground">
                        {item().label}
                      </Text>
                      <If when={item().id === props.choice.modelId && group().provider.id === props.choice.providerId}>
                        <Icon icon={CheckIcon} size={12} tint={token("muted-foreground")} />
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </If>
      </Scroll>
      <ScrollEdgeFade edge="top" floating surfaceToken="popover" active={!scrollBounds.atTop()} />
      <ScrollEdgeFade edge="bottom" floating surfaceToken="popover" active={!scrollBounds.atBottom()} />
      </View>
      </If>
      <If when={props.model?.thinkingOptions?.length}>
        <View class="gap-1 border-t border-border pt-2">
          <Text class="text-xs font-medium text-muted-foreground">Thinking</Text>
          <SegmentedControl
            size="sm"
            fill
            accessibilityLabel="Thinking level"
            value={props.choice.thinkingOptionId ?? null}
            onValueChange={(value) => props.onPickThinking(value)}
          >
            <Each of={props.model?.thinkingOptions ?? []} key={(o) => o.id}>
              {(option) => <SegmentedControlItem value={option().id}>{option().label}</SegmentedControlItem>}
            </Each>
          </SegmentedControl>
        </View>
      </If>
    </View>
  );
}
