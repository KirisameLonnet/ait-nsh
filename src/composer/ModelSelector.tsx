// Unified model selector popover shared across Composer (new & existing sessions) and forms
// (such as ScheduleFormSheet). Handles initial navigation level, thinking-level stay-open flow,
// and optional footer sections inside one translucent menu.

import type { JSX } from "nsh";
import { computed, signal, Text, token, View, windowSize } from "nsh";

import type {
  AgentOrchestrationConfiguration,
  AgentProfile,
  ModelPreset,
  ProviderDescriptor,
  ProviderModelOption,
} from "@/contracts";
import { isMobileLayout } from "@/theme";
import { PANE_ROW } from "@/theme/surface-gate";
import {
  BookmarkIcon,
  ChevronDownIcon,
  Icon,
  OverflowText,
  Popover,
  PopoverContent,
  PopoverTrigger,
  tooltipBubble,
} from "@/ui";

import { CapsuleChoice } from "./CapsuleChoice";
import { shortModelName } from "./logic";
import {
  buildBrowserProviders,
  filterProfilesForProviders,
  findModelByReference,
  modelPickAwaitsThinking,
  resolveInitialModelBrowserView,
  resolveSelectedModelLabel,
} from "./model-browser-logic";
import {
  PRESET_CONTROLLED_HINT,
  PRESET_EDIT_IN_SETTINGS,
  type ModelPresetIdentity,
} from "./model-presets";
import { createModelBrowserController, ModelBrowser, ProviderGlyph } from "./ModelBrowser";

export interface ModelSelectorProps {
  readonly providers: readonly ProviderDescriptor[];
  readonly selectedProviderId: string;
  readonly selectedModelId: string;
  readonly thinkingOptionId?: string;
  readonly canSwitchProvider?: boolean;
  readonly isLoading?: boolean;
  readonly isRetryingProvider?: boolean;
  readonly locked?: boolean;
  readonly lockedMessage?: string;
  readonly disabled?: boolean;
  readonly profiles?: readonly AgentProfile[];
  readonly presets?: readonly ModelPreset[];
  readonly activePreset?: ModelPresetIdentity | null;
  readonly activePresetId?: string | null;
  readonly presetSelectionSupported?: boolean;
  readonly presetSelectionKnown?: boolean;
  readonly presetActive?: boolean;
  readonly presetContextUnavailable?: boolean;
  readonly requirePresetSource?: boolean;
  readonly presetPermissionDenied?: boolean;
  readonly orchestrationConfig?: AgentOrchestrationConfiguration | null;
  /** Controlled open state (optional); omit for self-managed open state. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onSelectModel: (providerId: string, modelId: string, model?: ProviderModelOption) => void;
  readonly onSelectThinking?: (thinkingOptionId: string) => void;
  readonly onApplyProfile?: (profile: AgentProfile) => void;
  readonly onEditProfiles?: () => void;
  readonly onApplyPreset?: (preset: ModelPreset) => void;
  readonly onEditPreset?: (preset: ModelPreset) => void;
  readonly canSavePreset?: boolean;
  readonly onSaveAsPreset?: () => void;
  readonly onRetryProvider?: (providerId: string) => void;
  readonly onOpenProviderSettings?: (providerId: string) => void;
  /** Visual style of the built-in trigger when `renderTrigger` is omitted. */
  readonly triggerVariant?: "field" | "toolbar";
  readonly placeholder?: string;
  readonly accessibilityLabel?: string;
  readonly side?: "top" | "bottom";
  readonly align?: "start" | "center" | "end";
  readonly width?: number;
  /** Custom trigger element; replaces the built-in field/toolbar trigger. */
  readonly renderTrigger?: () => JSX.Element;
  /** Optional extra footer content rendered below thinking level inside the same popover. */
  readonly footerExtra?: JSX.Element;
  /** When true, renders `overrideBody` in place of the browser (e.g. pushed AgentFeaturePage). */
  readonly showOverride?: boolean;
  readonly overrideBody?: JSX.Element;
}

export function ModelSelector(props: ModelSelectorProps) {
  const internalOpen = signal(false);
  const awaitingThinking = signal(false);
  const controller = createModelBrowserController();

  const isOpen = () => (props.open !== undefined ? props.open : internalOpen());
  const setOpen = (next: boolean) => {
    if (props.open === undefined) internalOpen.set(next);
    props.onOpenChange?.(next);
  };

  const browserProviders = computed(() =>
    buildBrowserProviders(props.providers, {
      canSwitchProvider: props.canSwitchProvider ?? true,
      selectedProviderId: props.selectedProviderId,
    }),
  );

  const scopedProfiles = computed(() =>
    filterProfilesForProviders(props.profiles ?? [], browserProviders()),
  );

  const currentProvider = computed(
    () => browserProviders().find((p) => p.id === props.selectedProviderId) ?? null,
  );
  const currentModel = computed(() =>
    findModelByReference(currentProvider()?.models, props.selectedModelId),
  );
  const thinkingOptions = computed(() => currentModel()?.thinkingOptions ?? []);
  const effectiveThinkingId = computed(() => {
    const opts = thinkingOptions();
    if (opts.length === 0) return null;
    if (props.thinkingOptionId && opts.some((o) => o.id === props.thinkingOptionId)) {
      return props.thinkingOptionId;
    }
    const def = currentModel()?.defaultThinkingOptionId;
    if (def && opts.some((o) => o.id === def)) return def;
    return opts[0]!.id;
  });
  const effectiveThinkingLabel = computed(() => {
    const id = effectiveThinkingId();
    if (!id) return undefined;
    return thinkingOptions().find((o) => o.id === id)?.label;
  });

  const displayLabel = computed(() => {
    if (!props.selectedProviderId && !props.selectedModelId) {
      return props.placeholder ?? "Select model";
    }
    const raw = resolveSelectedModelLabel({
      providers: browserProviders(),
      selectedProviderId: props.selectedProviderId,
      selectedModelId: props.selectedModelId,
    });
    return shortModelName(raw);
  });

  const handleOpenChange = (next: boolean) => {
    awaitingThinking.set(false);
    if (next) {
      controller.prepareToOpen(
        resolveInitialModelBrowserView({
          providers: browserProviders(),
          selectedProviderId: props.selectedProviderId,
          selectedModelId: props.selectedModelId,
          hasProfiles: scopedProfiles().length > 0,
        }),
      );
    } else {
      controller.resetSearch();
    }
    setOpen(next);
  };

  const close = () => handleOpenChange(false);

  const presetInForce = () =>
    Boolean(props.activePreset && props.activePreset.providerId === props.selectedProviderId) ||
    Boolean(props.activePresetId) ||
    props.presetActive === true;

  const handleSelectModel = (providerId: string, modelId: string, model?: ProviderModelOption) => {
    const staysOpen =
      Boolean(props.onSelectThinking) &&
      props.presetSelectionKnown !== false &&
      modelPickAwaitsThinking({
        providers: browserProviders(),
        selected:
          presetInForce() || !props.selectedModelId
            ? null
            : { providerId: props.selectedProviderId, modelId: props.selectedModelId },
        next: { providerId, modelId },
      });
    props.onSelectModel(providerId, modelId, model);
    if (staysOpen) {
      awaitingThinking.set(true);
      return;
    }
    close();
  };

  const handleSelectThinking = (id: string) => {
    props.onSelectThinking?.(id);
    if (awaitingThinking()) close();
  };

  const handleApplyProfile = (profile: AgentProfile) => {
    props.onApplyProfile?.(profile);
    close();
  };

  const handleApplyPreset = (preset: ModelPreset) => {
    props.onApplyPreset?.(preset);
    close();
  };

  const handleEditPreset = (preset: ModelPreset) => {
    close();
    props.onEditPreset?.(preset);
  };

  const handleSaveAsPreset = () => {
    close();
    props.onSaveAsPreset?.();
  };

  const handleEditProfiles = () => {
    close();
    props.onEditProfiles?.();
  };

  const handleOpenProviderSettings = (providerId: string) => {
    close();
    props.onOpenProviderSettings?.(providerId);
  };

  const thinkingDisabled = () => presetInForce() || props.presetSelectionKnown === false;

  const builtInTrigger = () => {
    const isField = (props.triggerVariant ?? "field") === "field";
    const activePresetName = () =>
      props.activePreset && props.activePreset.providerId === props.selectedProviderId
        ? props.activePreset.name
        : null;
    const triggerTitle = () => activePresetName() ?? displayLabel();
    const actualSummary = () =>
      [displayLabel(), effectiveThinkingLabel()].filter(Boolean).join(" · ");
    const summary = () =>
      activePresetName()
        ? `${activePresetName()} (${actualSummary()})`
        : actualSummary();

    return (
      <View
        role="button"
        accessible
        focusable
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel ?? `Model: ${summary()}`}
        tooltip={activePresetName() ? tooltipBubble(actualSummary()) : undefined}
        class={
          isField
            ? `${isMobileLayout() ? "min-h-[40px] rounded-xl" : "h-8 rounded-md"} flex-row items-center justify-between gap-2 bg-ait-secondary px-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
            : `h-7 min-w-0 shrink flex-row items-center gap-1.5 rounded-full px-2 ${PANE_ROW.hover}`
        }
      >
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
          <If when={props.selectedProviderId}>
            <ProviderGlyph
              providerId={props.selectedProviderId}
              size={14}
              tint={token("foreground")}
            />
          </If>
          <OverflowText
            text={triggerTitle()}
            align="start"
            shrink
            trigger="hover"
            class="text-[13px] text-foreground"
            fadeWidth={14}
            surfaceToken={isField ? "popover" : "card"}
          />
          <If when={!activePresetName() && effectiveThinkingLabel()}>
            {(label) => <Text class="shrink-0 text-[13px] text-muted-foreground">{label()}</Text>}
          </If>
        </View>
        <Icon icon={ChevronDownIcon} size={12} tint={token("muted-foreground")} />
      </View>
    );
  };

  return (
    <Popover open={isOpen()} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        variant="ghost"
        size="sm"
        disabled={props.disabled}
        class={(props.triggerVariant ?? "field") === "field" && !props.renderTrigger ? "w-full" : "min-w-0 shrink"}
      >
        {props.renderTrigger ? props.renderTrigger() : builtInTrigger()}
      </PopoverTrigger>
      <PopoverContent
        side={props.side ?? "bottom"}
        align={props.align ?? "start"}
        width={Math.min(props.width ?? 400, Math.max(1, windowSize().width - 24))}
      >
        <If
          when={!props.showOverride}
          else={props.overrideBody}
        >
          <View class="gap-2">
            <ModelBrowser
              controller={controller}
              maxListHeight={Math.min(336, Math.max(120, windowSize().height * 0.42))}
              providers={browserProviders()}
              selectedProviderId={props.selectedProviderId}
              selectedModelId={props.selectedModelId}
              isLoading={props.isLoading}
              profiles={scopedProfiles()}
              presets={props.presets}
              activePreset={props.activePreset}
              activePresetId={props.activePresetId}
              presetSelectionSupported={props.presetSelectionSupported}
              presetSelectionKnown={props.presetSelectionKnown}
              presetActive={props.presetActive}
              presetContextUnavailable={props.presetContextUnavailable}
              requirePresetSource={props.requirePresetSource}
              presetPermissionDenied={props.presetPermissionDenied}
              orchestrationConfig={props.orchestrationConfig}
              canSwitchProvider={props.canSwitchProvider}
              locked={props.locked}
              lockedMessage={props.lockedMessage}
              isRetryingProvider={props.isRetryingProvider}
              onSelectModel={handleSelectModel}
              onApplyProfile={props.onApplyProfile ? handleApplyProfile : undefined}
              onEditProfiles={props.onEditProfiles ? handleEditProfiles : undefined}
              onApplyPreset={props.onApplyPreset ? handleApplyPreset : undefined}
              onEditPreset={props.onEditPreset ? handleEditPreset : undefined}
              onRetryProvider={props.onRetryProvider}
              onOpenProviderSettings={
                props.onOpenProviderSettings ? handleOpenProviderSettings : undefined
              }
            />

            <If when={props.onSelectThinking && thinkingOptions().length > 0}>
              <View class="gap-1.5 pt-1" testID="agent-thinking-selector">
                <View class="flex-row items-center justify-between gap-2 px-2">
                  <Text class="text-xs font-medium text-muted-foreground">Thinking</Text>
                  <If when={presetInForce()}>
                    <Text
                      testID="thinking-preset-controlled"
                      class="text-[11px] text-muted-foreground"
                    >
                      {PRESET_CONTROLLED_HINT}
                    </Text>
                  </If>
                </View>
                <CapsuleChoice
                  options={thinkingOptions()}
                  value={effectiveThinkingId() ?? undefined}
                  disabled={thinkingDisabled()}
                  accessibilityLabel={
                    presetInForce()
                      ? `Thinking level. ${PRESET_EDIT_IN_SETTINGS}`
                      : "Thinking level"
                  }
                  optionTestID={(id) => `agent-thinking-option-${id}`}
                  onPick={(id) => {
                    if (id) handleSelectThinking(id);
                    else if (awaitingThinking()) close();
                  }}
                />
              </View>
            </If>

            <If when={props.canSavePreset && props.onSaveAsPreset}>
              <View
                role="button"
                testID="model-selector-save-preset"
                accessibilityLabel="Save as preset"
                onPress={handleSaveAsPreset}
                class={`min-h-[32px] flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
              >
                <Icon icon={BookmarkIcon} size={13} tint={token("muted-foreground")} />
                <Text class="text-xs font-medium text-muted-foreground">Save as preset…</Text>
              </View>
            </If>

            {props.footerExtra}
          </View>
        </If>
      </PopoverContent>
    </Popover>
  );
}
