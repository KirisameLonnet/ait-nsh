import {
  batch,
  computed,
  effect,
  horizontalSizeClass,
  linkedSignal,
  signal,
  Text,
  token,
  View,
} from "nsh";

import type {
  AgentFeature,
  AgentModeId,
  AgentProfile,
  ModelPreset,
  ProviderModelOption,
} from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { PANE_ROW } from "@/theme/surface-gate";
import {
  Button,
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  OverflowText,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  tooltipBubble,
} from "@/ui";

import { AgentFeaturePage, AgentFeatureRows, type AgentFeaturesProps } from "./AgentFeatures";
import { ChevronDownIcon, LockIcon, modeIcon, ZapIcon } from "./icons";
import { pickThinking, shortModelName } from "./logic";
import {
  buildBrowserProviders,
  filterProfilesForProviders,
  findModelByReference,
  resolveModelSheetOpening,
} from "./model-browser-logic";
import { createModelBrowserController, ModelBrowser, ProviderGlyph } from "./ModelBrowser";
import { ModelSelector } from "./ModelSelector";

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
  const retryingProvider = signal(false);

  // Mobile sheet navigation: settings root vs pushed model browser sub-page.
  const mobilePage = linkedSignal<"root" | "models">(() => {
    open();
    return "root";
  });
  const mobileRootController = createModelBrowserController();
  const mobileBrowserController = createModelBrowserController();

  const isDraft = () => !props.agentId && !!props.draftId;
  const canSwitchProvider = () => !props.agentId;
  const agent = computed(() =>
    props.agentId ? (store.agentById(props.agentId, props.serverId) ?? null) : null,
  );
  const draftConfig = computed(() => (props.draftId ? store.draftConfig(props.draftId) : null));
  const serverId = () => agent()?.serverId ?? props.serverId ?? store.activeServerId() ?? "";
  const providers = computed(() => store.providers(serverId()));
  const profiles = computed(() => store.agentProfiles(serverId()));
  const presets = computed(() => store.modelPresets(serverId()));
  const isProvidersLoading = computed(
    () => store.resourceState?.("providers", serverId())?.status === "loading",
  );
  const defaultProvider = computed(
    () => providers().find((p) => p.enabled && p.models.length > 0) ?? providers()[0],
  );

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
  const activePresetId = linkedSignal<string | null>(() => {
    ownerKey();
    return draftConfig()?.presetId ?? null;
  });
  const mode = linkedSignal<AgentModeId>(() => (JSON.parse(storedMode()) as string[])[1]);
  const speed = linkedSignal<string>(() => (JSON.parse(storedSpeed()) as string[])[1] || "normal");

  const locked = () => agent()?.modelLocked === true;

  const activeProvider = computed(
    () => providers().find((p) => p.id === choice().providerId) ?? null,
  );
  const model = computed(
    () => findModelByReference(activeProvider()?.models, choice().modelId),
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

  const pickModel = (providerId: string, modelId: string, picked?: ProviderModelOption) => {
    activePresetId.set(null);
    const resolved =
      picked ??
      findModelByReference(
        providers().find((p) => p.id === providerId)?.models,
        modelId,
      );
    void apply({
      providerId,
      modelId,
      thinkingOptionId: resolved ? pickThinking(resolved, choice().thinkingOptionId) : undefined,
    });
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
    activePresetId.set(null);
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
  };

  const applyPreset = async (preset: ModelPreset) => {
    activePresetId.set(preset.id);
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
  };

  const retryProvider = async (providerId: string) => {
    const sid = serverId();
    if (!sid || retryingProvider()) return;
    retryingProvider.set(true);
    try {
      await clientForHost().refreshProvider?.(sid, providerId).catch(() => undefined);
      await store.reloadResource?.("providers", sid);
    } finally {
      retryingProvider.set(false);
    }
  };

  /** The feature page shown in place of the models; each opening starts at the models. */
  const featurePage = linkedSignal<string | null>(() => {
    open();
    return null;
  });
  const featureProps = (): AgentFeaturesProps => ({
    features: features(),
    valueOf: featureValueOf,
    onPick: (id, value) => void pickFeature(id, value),
    page: featurePage(),
    onPage: (page) => featurePage.set(page),
  });

  const hasFeaturesOrSpeed = () => speedOptions().length > 1 || features().length > 0;

  const featuresAndSpeedBody = () => (
    <View class="gap-3">
      <If when={speedOptions().length > 1}>
        <View class="gap-1.5">
          <View class="flex-row items-center gap-1.5 px-1">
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
        <View>
          <AgentFeatureRows {...featureProps()} />
        </View>
      </If>
    </View>
  );

  const extraFooter = () => (
    <View class="gap-2">
      <If when={hasFeaturesOrSpeed()}>
        <View class="pt-1">{featuresAndSpeedBody()}</View>
      </If>
      <If when={props.includeModeInPopover}>
        <View class="gap-1.5 pt-1">
          <Text class="px-2 text-xs font-medium text-muted-foreground">Mode</Text>
          <View class="flex-row flex-wrap gap-1 px-1">
            <Each of={store.agentModes()} key={(m) => m.id}>
              {(item) => (
                <View
                  role="radio"
                  accessibilityState={{ checked: mode() === item().id }}
                  onPress={() => void pickMode(item().id)}
                  class={`flex-row items-center gap-1 rounded-md px-2 py-1 ${mode() === item().id ? PANE_ROW.selected : PANE_ROW.hover}`}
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
      <ProviderGlyph providerId={choice().providerId} size={14} tint={token("foreground")} />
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
    <ModelSelector
      open={open()}
      onOpenChange={(next) => open.set(next)}
      providers={providers()}
      selectedProviderId={choice().providerId}
      selectedModelId={choice().modelId}
      thinkingOptionId={choice().thinkingOptionId}
      canSwitchProvider={canSwitchProvider()}
      isLoading={isProvidersLoading()}
      isRetryingProvider={retryingProvider()}
      locked={locked()}
      lockedMessage={MODEL_LOCKED}
      profiles={profiles()}
      presets={presets()}
      activePresetId={activePresetId()}
      orchestrationConfig={agent()?.orchestrationConfig ?? null}
      side="top"
      align={section() === "model" ? "end" : "start"}
      width={340}
      onSelectModel={pickModel}
      onSelectThinking={(id) => void apply({ ...choice(), thinkingOptionId: id })}
      onApplyProfile={(profile) => void applyProfile(profile)}
      onEditProfiles={serverId() ? () => store.openSettings("agents", serverId()) : undefined}
      onApplyPreset={(preset) => void applyPreset(preset)}
      onRetryProvider={(providerId) => void retryProvider(providerId)}
      onOpenProviderSettings={
        serverId() ? () => store.openSettings("providers", serverId()) : undefined
      }
      renderTrigger={() => (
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
      )}
      showOverride={featurePage() != null}
      overrideBody={<AgentFeaturePage {...featureProps()} />}
      footerExtra={hasFeaturesOrSpeed() || props.includeModeInPopover ? extraFooter() : undefined}
    />
  );

  // Mobile sheet helpers (mirrors upstream CompactModelSheet)
  const mobileProviders = computed(() =>
    buildBrowserProviders(providers(), {
      canSwitchProvider: canSwitchProvider(),
      selectedProviderId: choice().providerId,
    }),
  );
  const mobileProfiles = computed(() =>
    filterProfilesForProviders(profiles(), mobileProviders()),
  );

  const openMobileSheet = () => {
    mobileRootController.showAll();
    mobilePage.set("root");
    open.set(true);
  };

  const openMobileModelBrowser = () => {
    mobileBrowserController.prepareToOpen(
      resolveModelSheetOpening({
        canSwitchProvider: canSwitchProvider(),
        providers: mobileProviders(),
        selectedProviderId: choice().providerId,
      }),
    );
    mobilePage.set("models");
  };

  const mobileSettingsRoot = () => (
    <View class="gap-4 pt-2" testID="agent-controls-settings-list">
      <If when={!locked()} else={<Text class="px-2 text-xs text-muted-foreground">{MODEL_LOCKED}</Text>}>
        <View
          role="button"
          testID="agent-controls-model"
          accessibilityLabel={`Model: ${modelLabel()}`}
          onPress={openMobileModelBrowser}
          class={`min-h-[48px] flex-row items-center justify-between gap-3 rounded-xl px-3 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
        >
          <View class="flex-row items-center gap-2.5">
            <ProviderGlyph providerId={choice().providerId} size={16} tint={token("foreground")} />
            <Text class="text-[15px] font-medium text-foreground">Model</Text>
          </View>
          <View class="min-w-0 shrink flex-row items-center gap-1.5">
            <Text class="min-w-0 shrink truncate text-sm text-muted-foreground">{modelLabel()}</Text>
            <Icon icon={ChevronRightIcon} size={14} tint={token("muted-foreground")} />
          </View>
        </View>
      </If>

      <If when={model()?.thinkingOptions?.length}>
        <View class="gap-1.5">
          <Text class="px-2 text-xs font-medium text-muted-foreground">Thinking</Text>
          <SegmentedControl
            size="sm"
            fill
            class="w-full"
            disabled={Boolean(activePresetId())}
            accessibilityLabel="Thinking level"
            value={choice().thinkingOptionId ?? model()?.thinkingOptions?.[0]?.id ?? null}
            onValueChange={(value) => void apply({ ...choice(), thinkingOptionId: value })}
          >
            <Each of={model()?.thinkingOptions ?? []} key={(o) => o.id}>
              {(option) => (
                <SegmentedControlItem value={option().id} class="grow px-1.5">
                  {option().label}
                </SegmentedControlItem>
              )}
            </Each>
          </SegmentedControl>
        </View>
      </If>

      <If when={hasFeaturesOrSpeed()}>{featuresAndSpeedBody()}</If>

      <View class="gap-1.5">
        <Text class="px-2 text-xs font-medium text-muted-foreground">Mode</Text>
        <Each of={store.agentModes()} key={(m) => m.id}>
          {(item) => (
            <View
              role="radio"
              accessibilityState={{ checked: mode() === item().id }}
              onPress={() => void pickMode(item().id)}
              class={`min-h-[48px] justify-center gap-1 rounded-xl px-3.5 py-3 ${mode() === item().id ? PANE_ROW.selected : PANE_ROW.hover} ${PANE_ROW.pressed}`}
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
            onPress={openMobileSheet}
          >
            {modelSummary(false)}
          </Button>
          <Sheet
            open={open()}
            onOpenChange={(next) => {
              open.set(next);
              if (!next) {
                mobileRootController.resetSearch();
                mobileBrowserController.resetSearch();
              }
            }}
          >
            <SheetContent side="bottom" detents={[{ fraction: 0.85 }]} autoFocus={false}>
              <SheetHeader>
                <SheetTitle>Agent settings</SheetTitle>
              </SheetHeader>
              <View class="gap-3 px-4 pb-6">
                <If when={featurePage() == null} else={<AgentFeaturePage {...featureProps()} />}>
                  <If
                    when={mobilePage() === "root"}
                    else={
                      <View class="gap-2" testID="agent-controls-model-browser-sheet">
                        <View
                          role="button"
                          accessibilityLabel="Back to agent settings"
                          onPress={() => {
                            mobileBrowserController.resetSearch();
                            mobilePage.set("root");
                          }}
                          class={`min-h-[40px] flex-row items-center gap-1.5 rounded-xl px-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                        >
                          <Icon icon={ChevronLeftIcon} size={15} tint={token("muted-foreground")} />
                          <Text class="text-sm font-medium text-foreground">Select model</Text>
                        </View>
                        <ModelBrowser
                          controller={mobileBrowserController}
                          providers={mobileProviders()}
                          selectedProviderId={choice().providerId}
                          selectedModelId={choice().modelId}
                          isLoading={isProvidersLoading()}
                          presets={presets()}
                          activePresetId={activePresetId()}
                          orchestrationConfig={agent()?.orchestrationConfig ?? null}
                          canSwitchProvider={canSwitchProvider()}
                          showProfilesSection={false}
                          searchAllOnFocus
                          isRetryingProvider={retryingProvider()}
                          maxListHeight={420}
                          onSelectModel={(pid, mid, m) => {
                            pickModel(pid, mid, m);
                            mobileBrowserController.resetSearch();
                            mobilePage.set("root");
                          }}
                          onApplyPreset={(preset) => {
                            void applyPreset(preset);
                            open.set(false);
                          }}
                          onRetryProvider={(pid) => void retryProvider(pid)}
                          onOpenProviderSettings={
                            serverId()
                              ? () => {
                                  open.set(false);
                                  store.openSettings("providers", serverId());
                                }
                              : undefined
                          }
                        />
                      </View>
                    }
                  >
                    <ModelBrowser
                      controller={mobileRootController}
                      providers={mobileProviders()}
                      selectedProviderId={choice().providerId}
                      selectedModelId={choice().modelId}
                      isLoading={isProvidersLoading()}
                      profiles={mobileProfiles()}
                      presets={presets()}
                      activePresetId={activePresetId()}
                      canSwitchProvider={canSwitchProvider()}
                      locked={locked()}
                      lockedMessage={MODEL_LOCKED}
                      searchAllOnFocus
                      maxListHeight={600}
                      rootBrowseContent={mobileSettingsRoot()}
                      onSelectModel={(pid, mid, m) => {
                        pickModel(pid, mid, m);
                        mobileRootController.showAll();
                      }}
                      onApplyProfile={(profile) => {
                        void applyProfile(profile);
                        open.set(false);
                      }}
                      onEditProfiles={
                        serverId()
                          ? () => {
                              open.set(false);
                              store.openSettings("agents", serverId());
                            }
                          : undefined
                      }
                      onApplyPreset={(preset) => {
                        void applyPreset(preset);
                        open.set(false);
                      }}
                      onRetryProvider={(pid) => void retryProvider(pid)}
                    />
                  </If>
                </If>
              </View>
            </SheetContent>
          </Sheet>
        </If>
      </If>
    </View>
  );
}
