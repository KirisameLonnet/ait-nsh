import { computed, linkedSignal, signal, Text, token, View } from "nsh";

import type { AgentFeature, AgentModeOption, AgentSelectOption } from "@/contracts";
import { isMobileLayout } from "@/theme";
import { PANE_ROW } from "@/theme/surface-gate";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
  ListTodoIcon,
  modeIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SlidersIcon,
  tooltipBubble,
} from "@/ui";

import { AgentFeaturePage, AgentFeatureRows } from "./AgentFeatures";
import { CapsuleChoice } from "./CapsuleChoice";

const optionRowSize = () => isMobileLayout()
  ? "min-h-[44px] rounded-xl px-3 py-2.5"
  : "min-h-[34px] rounded-md px-2.5 py-1.5";

export interface AgentOptionsProps {
  readonly providerId: string;
  readonly modes: readonly AgentModeOption[];
  readonly mode: string;
  readonly features: readonly AgentFeature[];
  readonly valueOf: (feature: AgentFeature) => unknown;
  readonly speedOptions: readonly AgentSelectOption[];
  readonly speed?: string;
  readonly compactLabel?: boolean;
  readonly hideChevron?: boolean;
  readonly onPickMode: (id: string) => void;
  readonly onPickFeature: (id: string, value: unknown) => void;
  readonly onPickSpeed: (id: string) => void;
}

/** Workflow and permissions keep their provider-owned values, separate from model configuration. */
export function AgentOptions(props: AgentOptionsProps) {
  const open = signal(false);
  const page = linkedSignal<string | null>(() => {
    open();
    return null;
  });
  // Codex exposes planning collaboration as a feature independent of its approval policy.
  const workflow = computed(() => props.features.filter((feature) => feature.id === "plan_mode"));
  const providerOptions = computed(() => props.features.filter((feature) => feature.id !== "plan_mode"));
  const modeLabel = () => props.modes.find((mode) => mode.id === props.mode)?.label ?? "Options";
  const activeWorkflow = () => workflow().find((feature) => props.valueOf(feature) === true)?.label;
  const summary = () => [activeWorkflow(), modeLabel()].filter(Boolean).join(" · ");
  const features = () => ({
    features: props.features,
    valueOf: props.valueOf,
    onPick: props.onPickFeature,
    page: page(),
    onPage: (next: string | null) => page.set(next),
    showAll: true,
  });

  return (
    <Popover open={open()} onOpenChange={(next) => open.set(next)}>
      <PopoverTrigger variant="ghost" size="sm">
        <View
          role="button"
          accessible
          focusable
          testID="agent-options-trigger"
          accessibilityLabel={`Mode: ${summary()}`}
          tooltip={tooltipBubble(`Mode and options: ${summary()}`)}
          class={props.hideChevron
            ? "h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-ait-hover"
            : "h-7 shrink-0 flex-row items-center gap-1.5 rounded-full px-2 hover:bg-ait-hover"}
        >
          <Icon
            icon={activeWorkflow() ? ListTodoIcon : props.modes.length > 0 ? modeIcon(props.mode, props.providerId) : SlidersIcon}
            size={14}
            tint={token("muted-foreground")}
          />
          <If when={!props.compactLabel}>
            <Text class="text-[13px] text-muted-foreground">{summary()}</Text>
          </If>
          <If when={!props.hideChevron}>
            <Icon icon={ChevronDownIcon} size={12} tint={token("muted-foreground")} />
          </If>
        </View>
      </PopoverTrigger>
      <PopoverContent testID="agent-options-panel" side="top" align="start" width={300}>
        <If
          when={page() == null || page() === "options"}
          else={
            <AgentFeaturePage
              {...features()}
              onPage={(next) => page.set(next ?? "options")}
            />
          }
        >
          <If
            when={page() == null}
            else={
              <View class="min-w-0 gap-2">
                <View
                  role="button"
                  accessibilityLabel="Back from provider options"
                  onPress={() => page.set(null)}
                  class={`${optionRowSize()} flex-row items-center gap-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                >
                  <Icon icon={ChevronLeftIcon} size={13} tint={token("muted-foreground")} />
                  <Text class="text-sm text-foreground">Options</Text>
                </View>
                <If when={props.speedOptions.length > 1}>
                  <View class="gap-1.5 px-2.5 pb-2">
                    <Text class="text-xs text-muted-foreground">Speed</Text>
                    <CapsuleChoice
                      options={props.speedOptions}
                      value={props.speed}
                      accessibilityLabel="Response speed"
                      onPick={(id) => id && props.onPickSpeed(id)}
                    />
                  </View>
                </If>
                <AgentFeatureRows {...features()} features={providerOptions()} />
              </View>
            }
          >
            <View class="min-w-0 gap-3">
              <If when={workflow().length > 0}>
                <View>
                  <Each of={workflow()} key={(feature) => feature.id}>
                    {(feature) => (
                      <If
                        when={feature().type === "toggle"}
                        else={<AgentFeatureRows {...features()} features={[feature()]} />}
                      >
                        <View
                          role="checkbox"
                          testID={`agent-feature-${feature().id}`}
                          accessibilityLabel={feature().label}
                          accessibilityState={{ checked: props.valueOf(feature()) === true }}
                          tooltip={feature().description ? tooltipBubble(feature().description!) : undefined}
                          onPress={() => props.onPickFeature(feature().id, props.valueOf(feature()) !== true)}
                          class={`${optionRowSize()} min-w-0 flex-row items-center gap-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                        >
                          <Icon icon={ListTodoIcon} size={14} tint={token("muted-foreground")} />
                          <Text class="min-w-0 flex-1 text-sm text-foreground">{feature().label}</Text>
                          <If when={props.valueOf(feature()) === true}>
                            <Icon icon={CheckIcon} size={13} tint={token("primary")} />
                          </If>
                        </View>
                      </If>
                    )}
                  </Each>
                </View>
              </If>
              <If when={props.modes.length > 0}>
                <View class="gap-0.5" testID="agent-permission-options">
                  <If when={workflow().length > 0}>
                    <Text class="px-2.5 pb-1 text-xs text-muted-foreground">Permissions</Text>
                  </If>
                  <Each of={props.modes} key={(mode) => mode.id}>
                    {(mode) => {
                      const warning = () => {
                        const option = mode();
                        const dangerous = /yolo|bypass|full[-_]?access|allow[-_]?all|^full$/i.test(option.id) ||
                          /bypass|without (asking|approval)|destructive|danger|risk|unrestricted/i.test(option.description ?? "");
                        return dangerous ? option.description || "Actions can run without approval." : null;
                      };
                      return (
                        <View
                          role="radio"
                          testID={`agent-mode-option-${mode().id}`}
                          accessibilityLabel={mode().label}
                          accessibilityDescription={warning() ?? mode().description}
                          accessibilityState={{ checked: props.mode === mode().id }}
                          tooltip={!warning() && mode().description ? tooltipBubble(mode().description!) : undefined}
                          onPress={() => {
                            props.onPickMode(mode().id);
                            open.set(false);
                          }}
                          class={`${optionRowSize()} min-w-0 gap-1 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                        >
                          <View class="min-w-0 flex-row items-center gap-2">
                            <Icon icon={modeIcon(mode().id, props.providerId)} size={14} tint={token("muted-foreground")} />
                            <Text class="min-w-0 flex-1 text-sm text-foreground">{mode().label}</Text>
                            <If when={props.mode === mode().id}>
                              <Icon icon={CheckIcon} size={13} tint={token("primary")} />
                            </If>
                          </View>
                          <If when={warning()}>
                            {(description) => <Text class="pl-[22px] text-[11px] text-warning">{description()}</Text>}
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
              <If when={providerOptions().length > 0 || props.speedOptions.length > 1}>
                <View
                  role="button"
                  testID="agent-provider-options"
                  accessibilityLabel="Provider options"
                  onPress={() => page.set("options")}
                  class={`${optionRowSize()} min-w-0 flex-row items-center gap-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                >
                  <Icon icon={SlidersIcon} size={14} tint={token("muted-foreground")} />
                  <Text class="min-w-0 flex-1 text-sm text-foreground">Options</Text>
                  <Icon icon={ChevronRightIcon} size={13} tint={token("muted-foreground")} />
                </View>
              </If>
            </View>
          </If>
        </If>
      </PopoverContent>
    </Popover>
  );
}
