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
  AgentModelPresetContext,
  AgentProfile,
  ModelPreset,
  ProviderModelOption,
} from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { PANE_ROW } from "@/theme/surface-gate";
import {
  BookmarkIcon,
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
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  toast,
  tooltipBubble,
} from "@/ui";

import { AgentFeaturePage, AgentFeatureRows, type AgentFeaturesProps } from "./AgentFeatures";
import { ChevronDownIcon, LockIcon, modeIcon, ZapIcon } from "./icons";
import { CapsuleChoice } from "./CapsuleChoice";
import { draftModeId, pickThinking, shortModelName } from "./logic";
import {
  buildBrowserProviders,
  filterProfilesForProviders,
  findModelByReference,
  resolveModelSheetOpening,
} from "./model-browser-logic";
import {
  buildPresetFromSelection,
  extractPresetBaselineFeatureValues,
  filterNonPresetFeatures,
  isPresetOwnedFeature,
  isPresetPermissionDenied,
  isStalePresetRevisionError,
  mergeModelPresetFeatureValues,
  modelPresetConfiguration,
  PRESET_CONTROLLED_HINT,
  PRESET_EDIT_IN_SETTINGS,
  PRESET_STALE_REVISION_HINT,
  presetIdentityKey,
  samePresetIdentity,
  toPresetIdentity,
  type ModelPresetIdentity,
} from "./model-presets";
import { createModelBrowserController, ModelBrowser, ProviderGlyph } from "./ModelBrowser";
import { ModelSelector } from "./ModelSelector";
import { SavePresetDialog } from "./SavePresetDialog";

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
  const savePresetOpen = signal(false);
  const draftFeaturesSig = signal<readonly AgentFeature[]>([]);
  const retryingProvider = signal(false);
  const contextNonce = signal(0);
  const livePresetContextSig = signal<{
    readonly key: string;
    readonly data: AgentModelPresetContext | null;
    readonly error: string | null;
  } | null>(null);
  const draftPresetsSig = signal<Readonly<Record<string, readonly ModelPreset[]>>>({});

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
  const host = computed(() => {
    const sid = serverId();
    if (!sid) return null;
    return (store.allHosts?.() ?? store.hosts()).find((h) => h.id === sid) ?? null;
  });
  const hostFeatures = computed(() => store.hostSnapshot(serverId())?.features);
  const presetPermissionDenied = computed(() => isPresetPermissionDenied(host(), serverId()));
  const supportsPresetSelection = computed(() => {
    const features = hostFeatures();
    if (!features) return true;
    return features.agentModelPresetSelection !== false;
  });
  const supportsProviderPresets = computed(() => {
    const features = hostFeatures();
    if (!features) return true;
    return features.providerPresets !== false;
  });
  const supportsConfigApply = computed(() => hostFeatures()?.agentConfigApply === true);
  const cwd = computed(() => {
    const a = agent();
    if (a?.cwd) return a.cwd;
    const wid = props.workspaceId ?? store.activeWorkspaceId() ?? "";
    return wid ? (store.workspaceById(wid, serverId())?.path ?? "") : "";
  });
  const providers = computed(() => store.providers(serverId()));
  const profiles = computed(() => store.agentProfiles(serverId()));
  const isProvidersLoading = computed(
    () => store.resourceState?.("providers", serverId())?.status === "loading",
  );
  const defaultProvider = computed(
    () => providers().find((p) => p.enabled && p.models.length > 0) ?? providers()[0],
  );

  const ownerKey = () => props.agentId ?? props.draftId ?? "";

  const clientForHost = () => {
    const srvId = serverId();
    return srvId && srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;
  };

  // Optimistic: shows the pick at once. The keys are strings so that a status or context-usage
  // update, which replaces the agent object, does not throw the pick away.
  const storedChoice = computed(() => {
    const current = agent();
    const draft = draftConfig();
    const fallbackProv = defaultProvider();
    const providerId = current?.providerId ?? draft?.providerId ?? fallbackProv?.id ?? "";
    const models = providers().find((provider) => provider.id === providerId)?.models;
    const modelId = current?.modelId ?? draft?.modelId ??
      models?.find((item) => item.isDefault)?.id ?? models?.[0]?.id ?? "";
    const thinkingOptionId = current?.thinkingOptionId ?? draft?.thinkingOptionId ?? "";
    return JSON.stringify([ownerKey(), providerId, modelId, thinkingOptionId]);
  });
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
  // Local fallback only for mock live agents whose DaemonClientPort omits `getAgentModelPresetContext`.
  const mockLivePreset = linkedSignal<ModelPresetIdentity | null>(() => {
    ownerKey();
    return null;
  });
  const activeProvider = computed(
    () => providers().find((p) => p.id === choice().providerId) ?? null,
  );
  const modes = computed(() =>
    props.agentId ? store.agentModes(props.agentId) : activeProvider()?.modes ?? [],
  );
  const storedMode = computed(() => {
    const selected = props.agentId
      ? agent()?.modeId
      : draftModeId(activeProvider(), draftConfig()?.modeId);
    return JSON.stringify([ownerKey(), choice().providerId, selected ?? ""]);
  });
  const mode = linkedSignal<AgentModeId>(() => (JSON.parse(storedMode()) as string[])[2]);
  const speed = linkedSignal<string>(() => (JSON.parse(storedSpeed()) as string[])[1] || "normal");

  const locked = () => agent()?.modelLocked === true;

  // ---- Host-authoritative preset context (live agent) & provider preset list (draft) ----

  const hasLivePresetRpc = () => Boolean(clientForHost().getAgentModelPresetContext);
  const useLiveContext = computed(() =>
    Boolean(agent() && supportsPresetSelection() && !presetPermissionDenied() && hasLivePresetRpc()),
  );
  const liveContextKey = computed(() => {
    const a = agent();
    if (!a || !useLiveContext()) return "";
    return `${serverId()}|${a.id}|${a.modelPresetRevision ?? 0}|${contextNonce()}`;
  });

  effect(() => {
    const requestKey = liveContextKey();
    const current = agent();
    if (!requestKey || !current) return;
    const client = clientForHost();
    if (!client.getAgentModelPresetContext) return;
    let cancelled = false;
    void client
      .getAgentModelPresetContext(current.id)
      .then((data) => {
        if (!cancelled) {
          livePresetContextSig.set({ key: requestKey, data, error: data.error });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          livePresetContextSig.set({
            key: requestKey,
            data: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  });

  const liveContext = computed(() => {
    const current = agent();
    const state = livePresetContextSig();
    if (!current || !state) return null;
    return state.key.startsWith(`${serverId()}|${current.id}|`) ? state : null;
  });

  const liveContextValid = computed(() => {
    const ctx = liveContext();
    const current = agent();
    return Boolean(
      ctx?.data && !ctx.error && !ctx.data.error && ctx.data.provider === current?.providerId,
    );
  });

  const presetContextUnavailable = computed(() => {
    if (!useLiveContext()) return false;
    const ctx = liveContext();
    if (!ctx) return false;
    return Boolean(
      ctx.error ||
        ctx.data?.error ||
        (ctx.data && ctx.data.provider !== agent()?.providerId) ||
        ctx.data?.selectedAvailable === false,
    );
  });

  const presetSelectionKnown = computed(() => {
    if (presetPermissionDenied()) return true;
    if (!useLiveContext()) return true;
    return liveContextValid();
  });

  // Load `provider.presets.list.request` per provider+cwd for drafts (and old hosts that only list presets).
  const draftPresetFetchKey = computed(() => {
    if (useLiveContext() || !supportsProviderPresets() || presetPermissionDenied()) return "";
    const sid = serverId();
    if (!sid) return "";
    const providerIds = providers()
      .filter((p) => p.enabled && (p.status !== "not_installed" || p.models.length > 0))
      .map((p) => p.id)
      .sort()
      .join(",");
    if (!providerIds) return "";
    return `${sid}|${cwd()}|${providerIds}|${contextNonce()}`;
  });

  effect(() => {
    const fetchKey = draftPresetFetchKey();
    if (!fetchKey) return;
    const client = clientForHost();
    if (!client.listProviderPresets) return;
    const sid = serverId();
    const dir = cwd();
    const targetProviders = providers().filter(
      (p) => p.enabled && (p.status !== "not_installed" || p.models.length > 0),
    );
    let cancelled = false;
    void Promise.allSettled(
      targetProviders.map(async (p) => {
        const res = await client.listProviderPresets!(sid, p.id, dir || undefined);
        return { providerId: p.id, presets: res.error ? [] : res.presets };
      }),
    ).then((results) => {
      if (cancelled) return;
      const next: Record<string, readonly ModelPreset[]> = {};
      for (const result of results) {
        if (result.status === "fulfilled") {
          next[`${sid}|${dir}|${result.value.providerId}`] = result.value.presets;
        }
      }
      draftPresetsSig.update((prev) => ({ ...prev, ...next }));
    });
    return () => {
      cancelled = true;
    };
  });

  const presets = computed<readonly ModelPreset[]>(() => {
    if (presetPermissionDenied()) return [];
    if (useLiveContext()) {
      return liveContextValid() ? (liveContext()!.data?.presets ?? []) : [];
    }
    const sid = serverId();
    const dir = cwd();
    const fetched = draftPresetsSig();
    const fallback = store.modelPresets(sid);
    if (!clientForHost().listProviderPresets || !supportsProviderPresets()) {
      return fallback;
    }
    const seenProviders = new Set<string>();
    const combined: ModelPreset[] = [];
    for (const p of providers()) {
      const k = `${sid}|${dir}|${p.id}`;
      if (k in fetched) {
        seenProviders.add(p.id);
        combined.push(...fetched[k]!);
      }
    }
    for (const preset of fallback) {
      if (!seenProviders.has(preset.providerId)) combined.push(preset);
    }
    return combined;
  });

  const activePreset = computed<ModelPresetIdentity | null>(() => {
    if (presetPermissionDenied() || !supportsPresetSelection()) return null;
    if (agent()) {
      if (useLiveContext()) {
        if (!liveContextValid() || liveContext()!.data?.selectedAvailable === false) return null;
        return toPresetIdentity(agent()!.providerId, liveContext()!.data?.selectedModelPreset);
      }
      const mock = mockLivePreset();
      return mock && mock.providerId === choice().providerId ? mock : null;
    }
    const draft = draftConfig();
    if (draft?.modelPreset) {
      if (draft.modelPreset.providerId !== choice().providerId) return null;
      if (cwd() && draft.modelPreset.cwd && draft.modelPreset.cwd !== cwd()) return null;
      return {
        providerId: draft.modelPreset.providerId,
        name: draft.modelPreset.name,
        source: draft.modelPreset.source,
      };
    }
    if (draft?.presetId) {
      const found = presets().find(
        (p) =>
          p.providerId === choice().providerId &&
          (p.id === draft.presetId || presetIdentityKey(p.providerId, p.source, p.name) === draft.presetId),
      );
      if (found) {
        return { providerId: found.providerId, name: found.name, source: found.source };
      }
    }
    return null;
  });

  const presetActive = computed(
    () =>
      Boolean(activePreset()) ||
      (presetPermissionDenied() && agent()?.hasSelectedModelPreset === true),
  );

  const presetRestricted = computed(() =>
    presetPermissionDenied()
      ? agent()?.hasSelectedModelPreset === true
      : (useLiveContext() && !liveContextValid()) || Boolean(activePreset()),
  );

  // When a preset is selected, resolve its latest entry so edits show immediately on active sessions.
  const activePresetEntry = computed<ModelPreset | null>(() => {
    const selected = activePreset();
    if (!selected) return null;
    return (
      presets().find((entry) =>
        samePresetIdentity(selected, {
          providerId: entry.providerId,
          name: entry.name,
          source: entry.source,
        }),
      ) ?? null
    );
  });

  const effectiveModelId = computed(() => activePresetEntry()?.modelId || choice().modelId);
  const effectiveThinkingChoice = computed(() => {
    const entry = activePresetEntry();
    if (entry) return entry.thinkingOptionId ?? undefined;
    return choice().thinkingOptionId;
  });

  const model = computed(
    () => findModelByReference(activeProvider()?.models, effectiveModelId()),
  );
  const modelLabel = () => shortModelName(model()?.label ?? (effectiveModelId() || "Model"));
  // The level in effect: the chosen one, else what the model starts at. None for models without.
  const effectiveThinkingId = computed(() => {
    const currentModel = model();
    const options = currentModel?.thinkingOptions;
    if (!currentModel || !options?.length) return undefined;
    const explicit = effectiveThinkingChoice();
    if (explicit && options.some((option) => option.id === explicit)) return explicit;
    return pickThinking(currentModel, undefined);
  });
  const thinkingLabel = () => {
    const options = model()?.thinkingOptions;
    const chosen = effectiveThinkingId();
    if (!options?.length || !chosen) return undefined;
    return options.find((option) => option.id === chosen)?.label;
  };
  const modeLabel = () => modes().find((m) => m.id === mode())?.label ?? (mode() || "Mode");

  const refreshPresets = () => {
    contextNonce.update((n) => n + 1);
  };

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
        modelId: effectiveModelId() || undefined,
        modeId: mode() || undefined,
        thinkingOptionId: effectiveThinkingChoice(),
        featureValues: draftConfig()?.featureValues,
        cwd: cwd() || undefined,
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

  const rawFeatures = computed<readonly AgentFeature[]>(() => {
    const current = agent();
    if (current?.features && current.features.length > 0) return current.features;
    if (isDraft()) {
      const loaded = draftFeaturesSig();
      return loaded.length > 0 ? loaded : (activeProvider()?.features ?? []);
    }
    return activeProvider()?.features ?? [];
  });

  // Model roles & fallback chains belong to preset/model settings, not the regular features menu.
  const features = computed<readonly AgentFeature[]>(() => filterNonPresetFeatures(rawFeatures()));

  const featureOverrides = linkedSignal<Record<string, unknown>>(() => {
    ownerKey();
    return { ...(agent()?.featureValues ?? draftConfig()?.featureValues ?? {}) };
  });

  const featureValueOf = (feature: AgentFeature) => {
    const overrides = featureOverrides();
    if (feature.id in overrides) return overrides[feature.id];
    return feature.value;
  };

  const apply = async (next: ModelChoice, opts?: { readonly exitingPreset?: boolean }) => {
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
      const client = clientForHost();
      if (opts?.exitingPreset) {
        const target = findModelByReference(activeProvider()?.models, next.modelId);
        const resetEffort =
          supportsConfigApply() &&
          Boolean(client.applyAgentConfig) &&
          Boolean(agent()?.thinkingOptionId) &&
          Boolean(target) &&
          !target!.thinkingOptions?.some((option) => option.id === agent()!.thinkingOptionId);
        if (resetEffort && client.applyAgentConfig) {
          const defaultEffort =
            target?.defaultThinkingOptionId &&
            target.thinkingOptions?.some((option) => option.id === target.defaultThinkingOptionId)
              ? target.defaultThinkingOptionId
              : null;
          await client.applyAgentConfig(agentId, {
            modelId: next.modelId,
            thinkingOptionId: defaultEffort,
          });
        } else {
          // Send only the model update so the Host exits the preset and restores baseline thinking.
          await client.setAgentModel(agentId, next.providerId, next.modelId, undefined);
        }
      } else {
        await client.setAgentModel(agentId, next.providerId, next.modelId, next.thinkingOptionId);
      }
      if (supportsPresetSelection() && !presetPermissionDenied()) refreshPresets();
    } catch (error) {
      if (props.agentId === agentId) choice.set(before);
      if (supportsPresetSelection() && !presetPermissionDenied()) refreshPresets();
      props.onError?.(
        isStalePresetRevisionError(error)
          ? PRESET_STALE_REVISION_HINT
          : `Could not switch model: ${String(error)}`,
      );
    }
  };

  const pickModel = (providerId: string, modelId: string, picked?: ProviderModelOption) => {
    const resolved =
      picked ??
      findModelByReference(
        providers().find((p) => p.id === providerId)?.models,
        modelId,
      );
    if (isDraft() && props.draftId) {
      const prevDraft = draftConfig();
      const prevPreset = prevDraft?.modelPreset;
      let nextThinking: string | undefined;
      if (
        prevPreset &&
        prevPreset.providerId === providerId &&
        prevPreset.baseModelId === modelId
      ) {
        const baseline = prevPreset.baseThinkingOptionId ?? undefined;
        nextThinking = resolved ? pickThinking(resolved, baseline) : baseline;
      } else {
        nextThinking = resolved ? pickThinking(resolved, choice().thinkingOptionId) : undefined;
      }
      const restoredFeatures = prevPreset
        ? mergeModelPresetFeatureValues(prevDraft?.featureValues, {
            modelId,
            thinkingOptionId: nextThinking ?? null,
            featureValues: prevPreset.baseFeatureValues,
          })
        : prevDraft?.featureValues;
      const changedProvider = providerId !== choice().providerId;
      choice.set({ providerId, modelId, thinkingOptionId: nextThinking });
      store.updateDraftConfig(props.draftId, {
        providerId,
        modelId,
        thinkingOptionId: nextThinking,
        ...(prevPreset ? { featureValues: restoredFeatures } : {}),
        ...(changedProvider ? { modeId: undefined } : {}),
        presetId: undefined,
        modelPreset: undefined,
      });
      return;
    }

    const wasPreset = Boolean(activePreset()) || agent()?.hasSelectedModelPreset === true;
    mockLivePreset.set(null);
    void apply(
      {
        providerId,
        modelId,
        thinkingOptionId: wasPreset
          ? undefined
          : resolved
            ? pickThinking(resolved, choice().thinkingOptionId)
            : undefined,
      },
      { exitingPreset: wasPreset },
    );
  };

  const pickThinkingOption = (thinkingOptionId: string) => {
    if (presetRestricted()) return;
    void apply({ ...choice(), thinkingOptionId });
  };

  const pickMode = async (next: string) => {
    if (!next || next === mode() || !modes().some((item) => item.id === next)) return;
    const before = mode();
    mode.set(next);
    if (isDraft() && props.draftId) {
      store.updateDraftConfig(props.draftId, { providerId: choice().providerId, modeId: next });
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
    if (presetRestricted() && isPresetOwnedFeature(featureId)) return;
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
      if (isPresetOwnedFeature(featureId) && supportsPresetSelection() && !presetPermissionDenied()) {
        refreshPresets();
      }
    } catch (error) {
      if (props.agentId === agentId) featureOverrides.set(prev);
      props.onError?.(`Could not update feature: ${String(error)}`);
    }
  };

  const applyProfile = async (profile: AgentProfile) => {
    mockLivePreset.set(null);
    const targetProvider = providers().find((p) => p.id === profile.providerId);
    const targetModelId = profile.modelId ?? targetProvider?.models[0]?.id ?? choice().modelId;
    batch(() => {
      if (isDraft() && props.draftId) {
        store.updateDraftConfig(props.draftId, {
          profileId: profile.id,
          providerId: profile.providerId,
          modelId: targetModelId,
          modeId: draftModeId(targetProvider, profile.modeId ??
            (profile.providerId === choice().providerId ? draftConfig()?.modeId : undefined)),
          thinkingOptionId: profile.thinkingOptionId,
          speedOptionId: profile.speedOptionId,
          featureValues: profile.featureValues,
          presetId: undefined,
          modelPreset: undefined,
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
    if (presetPermissionDenied() || !supportsPresetSelection()) return;
    if (isDraft() && props.draftId) {
      const currentDraft = draftConfig();
      const prevPreset = currentDraft?.modelPreset;
      const sameProvider = prevPreset?.providerId === preset.providerId;
      const baseFeatureValues = sameProvider
        ? prevPreset!.baseFeatureValues
        : extractPresetBaselineFeatureValues(
            choice().providerId === preset.providerId ? currentDraft?.featureValues : undefined,
          );
      const baseModelId = sameProvider
        ? prevPreset!.baseModelId
        : choice().providerId === preset.providerId
          ? choice().modelId
          : undefined;
      const baseThinkingOptionId = sameProvider
        ? (prevPreset!.baseThinkingOptionId ?? null)
        : choice().providerId === preset.providerId
          ? (choice().thinkingOptionId ?? null)
          : null;
      const targetProvider = providers().find((p) => p.id === preset.providerId);
      const config = modelPresetConfiguration(
        preset,
        choice().providerId === preset.providerId ? rawFeatures() : [],
        targetProvider?.models ?? [],
      );
      const mergedFeatures = mergeModelPresetFeatureValues(
        choice().providerId === preset.providerId ? currentDraft?.featureValues : undefined,
        config,
      );
      const changedProvider = preset.providerId !== choice().providerId;
      choice.set({
        providerId: preset.providerId,
        modelId: config.modelId,
        thinkingOptionId: config.thinkingOptionId ?? undefined,
      });
      store.updateDraftConfig(props.draftId, {
        providerId: preset.providerId,
        modelId: config.modelId,
        thinkingOptionId: config.thinkingOptionId ?? undefined,
        ...(changedProvider ? { modeId: undefined } : {}),
        featureValues: mergedFeatures,
        presetId: presetIdentityKey(preset.providerId, preset.source, preset.name),
        modelPreset: {
          providerId: preset.providerId,
          cwd: cwd(),
          name: preset.name,
          source: preset.source ?? "ait",
          baseFeatureValues,
          baseModelId,
          baseThinkingOptionId,
        },
      });
      return;
    }

    const agentId = props.agentId;
    if (!agentId) return;
    const client = clientForHost();
    if (client.selectAgentModelPreset) {
      if (!preset.source) {
        props.onError?.("Could not select preset: preset source is unknown.");
        return;
      }
      try {
        await client.selectAgentModelPreset(agentId, {
          name: preset.name,
          source: preset.source,
        });
        refreshPresets();
      } catch (error) {
        refreshPresets();
        props.onError?.(
          isStalePresetRevisionError(error)
            ? PRESET_STALE_REVISION_HINT
            : `Could not select preset: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }

    // Mock fallback when DaemonClientPort does not implement `selectAgentModelPreset`.
    mockLivePreset.set({
      providerId: preset.providerId,
      name: preset.name,
      source: preset.source,
    });
    await apply({
      providerId: preset.providerId,
      modelId: preset.modelId,
      thinkingOptionId: preset.thinkingOptionId,
    });
  };

  const canSavePreset = computed(() =>
    Boolean(
      supportsProviderPresets() &&
        !presetPermissionDenied() &&
        !locked() &&
        choice().providerId &&
        effectiveModelId(),
    ),
  );

  const currentProviderPresets = computed(() =>
    presets().filter((p) => p.providerId === choice().providerId),
  );

  const currentRoleOverrideCount = computed(() => {
    const values =
      activePresetEntry()?.featureValues ??
      agent()?.featureValues ??
      draftConfig()?.featureValues;
    return Object.keys(extractPresetBaselineFeatureValues(values)).length;
  });

  const saveCurrentAsPreset = async (name: string) => {
    const providerId = choice().providerId;
    const modelId = effectiveModelId();
    if (!providerId || !modelId) return;
    const values =
      activePresetEntry()?.featureValues ??
      agent()?.featureValues ??
      draftConfig()?.featureValues;
    const payload = buildPresetFromSelection({
      name,
      modelId,
      thinkingOptionId: effectiveThinkingId(),
      featureValues: values,
    });
    const client = clientForHost();
    if (client.saveProviderPreset) {
      await client.saveProviderPreset(serverId(), providerId, payload, {
        cwd: cwd() || undefined,
      });
    } else {
      store.upsertModelPreset(
        {
          id: presetIdentityKey(providerId, "ait", payload.name),
          name: payload.name,
          providerId,
          modelId: payload.model,
          thinkingOptionId: payload.thinkingOptionId,
          featureValues: payload.featureValues,
          source: "ait",
          editable: true,
        },
        serverId(),
      );
    }
    refreshPresets();
    void store.reloadResource?.("providers", serverId());
    void store.reloadResource?.("config", serverId());
    toast.success(`Saved preset "${payload.name}"`);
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
          <CapsuleChoice
            options={speedOptions()}
            value={speed()}
            accessibilityLabel="Response speed"
            onPick={(id) => id && void pickSpeed(id)}
          />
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
      <If when={props.includeModeInPopover && modes().length > 0}>
        <View class="gap-1.5 pt-1">
          <Text class="px-2 text-xs font-medium text-muted-foreground">Mode</Text>
          <View class="flex-row flex-wrap gap-1 px-1">
            <Each of={modes()} key={(m) => m.id}>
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

  const actualModelSummary = () => [modelLabel(), thinkingLabel()].filter(Boolean).join(" · ");
  const triggerDisplayName = () => activePreset()?.name ?? modelLabel();
  const triggerLabel = () => {
    if (locked()) return `${modelLabel()}. ${MODEL_LOCKED}`;
    const preset = activePreset();
    if (preset) return `${preset.name} (${actualModelSummary()})`;
    return [modelLabel(), thinkingLabel()].filter(Boolean).join(" ").trim();
  };
  const triggerTooltipText = () => {
    const preset = activePreset();
    if (preset) {
      return props.iconOnlyModel ? `${preset.name} · ${actualModelSummary()}` : actualModelSummary();
    }
    return props.iconOnlyModel ? triggerLabel() : null;
  };

  // What the next turn runs on. A long name gives way; narrow tiers collapse to provider icon only.
  const modelSummary = (withChevron: boolean) => (
    <View class="min-w-0 shrink flex-row items-center gap-1.5">
      <If when={locked() && !props.iconOnlyModel}>
        <Icon icon={LockIcon} size={12} tint={token("muted-foreground")} />
      </If>
      <ProviderGlyph providerId={choice().providerId} size={14} tint={token("foreground")} />
      <If when={!props.iconOnlyModel}>
        <OverflowText
          text={triggerDisplayName()}
          align="start"
          shrink
          trigger="hover"
          class="text-[13px] text-foreground"
          fadeWidth={14}
          surfaceToken="card"
        />
      </If>
      <If when={!activePreset() && !props.hideThinkingLabel && thinkingLabel()}>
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
          <Each of={modes()} key={(m) => m.id}>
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

  const openProviderPresetSettings = () => {
    const sid = serverId();
    if (!sid) return;
    open.set(false);
    store.openSettings("providers", sid);
  };

  const modelPopover = () => (
    <ModelSelector
      open={open()}
      onOpenChange={(next) => {
        open.set(next);
        if (next) refreshPresets();
      }}
      providers={providers()}
      selectedProviderId={choice().providerId}
      selectedModelId={effectiveModelId()}
      thinkingOptionId={effectiveThinkingId()}
      canSwitchProvider={canSwitchProvider()}
      isLoading={isProvidersLoading()}
      isRetryingProvider={retryingProvider()}
      locked={locked()}
      lockedMessage={MODEL_LOCKED}
      profiles={profiles()}
      presets={presets()}
      activePreset={activePreset()}
      presetSelectionSupported={supportsPresetSelection()}
      presetSelectionKnown={presetSelectionKnown()}
      presetActive={presetActive()}
      presetContextUnavailable={presetContextUnavailable()}
      requirePresetSource={useLiveContext()}
      presetPermissionDenied={presetPermissionDenied()}
      orchestrationConfig={agent()?.orchestrationConfig ?? null}
      side="top"
      align={section() === "model" ? "end" : "start"}
      width={340}
      onSelectModel={pickModel}
      onSelectThinking={pickThinkingOption}
      onApplyProfile={(profile) => void applyProfile(profile)}
      onEditProfiles={serverId() ? () => store.openSettings("agents", serverId()) : undefined}
      onApplyPreset={(preset) => void applyPreset(preset)}
      onEditPreset={serverId() ? openProviderPresetSettings : undefined}
      canSavePreset={canSavePreset()}
      onSaveAsPreset={() => savePresetOpen.set(true)}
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
          tooltip={triggerTooltipText() ? tooltipBubble(triggerTooltipText()!) : undefined}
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
    refreshPresets();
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
          accessibilityLabel={`Model: ${triggerDisplayName()}`}
          onPress={openMobileModelBrowser}
          class={`min-h-[48px] flex-row items-center justify-between gap-3 rounded-xl px-3 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
        >
          <View class="flex-row items-center gap-2.5">
            <ProviderGlyph providerId={choice().providerId} size={16} tint={token("foreground")} />
            <Text class="text-[15px] font-medium text-foreground">Model</Text>
          </View>
          <View class="min-w-0 shrink flex-row items-center gap-1.5">
            <Text class="min-w-0 shrink truncate text-sm text-muted-foreground">
              {triggerDisplayName()}
            </Text>
            <Icon icon={ChevronRightIcon} size={14} tint={token("muted-foreground")} />
          </View>
        </View>
      </If>

      <If when={model()?.thinkingOptions?.length}>
        <View class="gap-1.5">
          <View class="flex-row items-center justify-between gap-2 px-2">
            <Text class="text-xs font-medium text-muted-foreground">Thinking</Text>
            <If when={presetActive()}>
              <Text testID="mobile-thinking-preset-controlled" class="text-[11px] text-muted-foreground">
                {PRESET_CONTROLLED_HINT}
              </Text>
            </If>
          </View>
          <CapsuleChoice
            options={model()?.thinkingOptions ?? []}
            value={effectiveThinkingId()}
            disabled={presetActive() || !presetSelectionKnown()}
            accessibilityLabel={
              presetActive() ? `Thinking level. ${PRESET_EDIT_IN_SETTINGS}` : "Thinking level"
            }
            optionTestID={(id) => `mobile-thinking-option-${id}`}
            onPick={(id) => id && pickThinkingOption(id)}
          />
        </View>
      </If>

      <If when={canSavePreset()}>
        <View
          role="button"
          testID="mobile-save-preset"
          accessibilityLabel="Save as preset"
          onPress={() => {
            open.set(false);
            savePresetOpen.set(true);
          }}
          class={`min-h-[44px] flex-row items-center gap-2.5 rounded-xl px-3 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
        >
          <Icon icon={BookmarkIcon} size={15} tint={token("muted-foreground")} />
          <Text class="text-sm font-medium text-muted-foreground">Save as preset…</Text>
        </View>
      </If>

      <If when={hasFeaturesOrSpeed()}>{featuresAndSpeedBody()}</If>

      <If when={modes().length > 0}>
        <View class="gap-1.5">
          <Text class="px-2 text-xs font-medium text-muted-foreground">Mode</Text>
          <Each of={modes()} key={(m) => m.id}>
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
      </If>
    </View>
  );

  return (
    <View class="min-w-0 shrink flex-row items-center gap-1.5">
      <If
        when={horizontalSizeClass() === "compact"}
        else={
          <View class="min-w-0 shrink flex-row items-center gap-1.5">
            <If when={showMode() && modes().length > 0}>{modeTrigger()}</If>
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
                          selectedModelId={effectiveModelId()}
                          isLoading={isProvidersLoading()}
                          presets={presets()}
                          activePreset={activePreset()}
                          presetSelectionSupported={supportsPresetSelection()}
                          presetSelectionKnown={presetSelectionKnown()}
                          presetActive={presetActive()}
                          presetContextUnavailable={presetContextUnavailable()}
                          requirePresetSource={useLiveContext()}
                          presetPermissionDenied={presetPermissionDenied()}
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
                          onEditPreset={serverId() ? openProviderPresetSettings : undefined}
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
                      selectedModelId={effectiveModelId()}
                      isLoading={isProvidersLoading()}
                      profiles={mobileProfiles()}
                      presets={presets()}
                      activePreset={activePreset()}
                      presetSelectionSupported={supportsPresetSelection()}
                      presetSelectionKnown={presetSelectionKnown()}
                      presetActive={presetActive()}
                      presetContextUnavailable={presetContextUnavailable()}
                      requirePresetSource={useLiveContext()}
                      presetPermissionDenied={presetPermissionDenied()}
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
                      onEditPreset={serverId() ? openProviderPresetSettings : undefined}
                      onRetryProvider={(pid) => void retryProvider(pid)}
                    />
                  </If>
                </If>
              </View>
            </SheetContent>
          </Sheet>
        </If>
      </If>

      <SavePresetDialog
        open={savePresetOpen()}
        onOpenChange={(next) => savePresetOpen.set(next)}
        providerLabel={activeProvider()?.name ?? choice().providerId}
        modelLabel={modelLabel()}
        thinkingLabel={thinkingLabel()}
        roleOverrideCount={currentRoleOverrideCount()}
        existingPresets={currentProviderPresets()}
        onSave={saveCurrentAsPreset}
      />
    </View>
  );
}
