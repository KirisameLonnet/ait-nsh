import { Scroll, Text, token, View, windowSize } from "nsh";

import type { AgentFeature, AgentSelectOption } from "@/contracts";
import { isMobileLayout } from "@/theme";
import { PANE_ROW } from "@/theme/surface-gate";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  createScrollEdgeBounds,
  Icon,
  menuEdgeMask,
  ScrollEdgeFade,
  Switch,
  tooltipBubble,
} from "@/ui";

import { CheckIcon } from "./icons";

/** The list of every feature, for a provider with too many to show under the models. */
export const ALL_FEATURES = "*";
/** Up to this many features sit under the models; more get a page of their own. */
const INLINE_FEATURES = 3;

export interface AgentFeaturesProps {
  readonly features: readonly AgentFeature[];
  readonly valueOf: (feature: AgentFeature) => unknown;
  readonly onPick: (featureId: string, value: unknown) => void;
  /** The open page: a feature's id, `ALL_FEATURES`, or `null` for the models. */
  readonly page: string | null;
  readonly onPage: (page: string | null) => void;
  /** Show every feature in a dedicated options panel. */
  readonly showAll?: boolean;
}

const rowClass = () =>
  isMobileLayout()
    ? `min-h-[44px] flex-row items-center justify-between gap-3 rounded-xl px-3 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
    : `flex-row items-center justify-between gap-3 rounded-md px-2 py-1.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`;

const currentOption = (options: readonly AgentSelectOption[], value: unknown) =>
  options.find((one) => one.id === String(value ?? "")) ?? options[0];

/** A name, what it is set to, and the page it opens. */
function LinkRow(props: { label: string; value?: string; onPress: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={props.value ? `${props.label}: ${props.value}` : props.label}
      onPress={() => props.onPress()}
      class={rowClass()}
    >
      <View class="min-w-0 flex-1 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
        <Text class="min-w-0 shrink text-sm text-foreground">{props.label}</Text>
        <Text class="min-w-0 shrink text-right text-sm text-muted-foreground">{props.value ?? ""}</Text>
      </View>
      <Icon icon={ChevronRightIcon} size={12} tint={token("muted-foreground")} />
    </View>
  );
}

function FeatureRow(props: AgentFeaturesProps & { feature: AgentFeature }) {
  return (
    <If
      when={props.feature.type === "select" ? props.feature : null}
      else={
        <View class={isMobileLayout() ? "px-3 py-2.5" : "px-2 py-1.5"}>
          <Switch
            size="sm"
            testID={`agent-feature-${props.feature.id}`}
            accessibilityLabel={props.feature.label}
            tooltip={props.feature.description ? tooltipBubble(props.feature.description) : undefined}
            checked={props.valueOf(props.feature) === true}
            onCheckedChange={(checked) => props.onPick(props.feature.id, checked)}
          >
            <View class="min-w-0 flex-1 gap-1">
              <Text class="text-sm text-foreground">{props.feature.label}</Text>
            </View>
          </Switch>
        </View>
      }
    >
      {(select) => (
        <LinkRow
          label={select().label}
          value={currentOption(select().options, props.valueOf(select()))?.label}
          onPress={() => props.onPage(select().id)}
        />
      )}
    </If>
  );
}

/** What sits under the models: a few features as rows, or one row that opens them all. */
export function AgentFeatureRows(props: AgentFeaturesProps) {
  return (
    <If
      when={props.showAll || props.features.length <= INLINE_FEATURES}
      else={
        <LinkRow
          label="Provider features"
          value={String(props.features.length)}
          onPress={() => props.onPage(ALL_FEATURES)}
        />
      }
    >
      <Each of={props.features} key={(f) => f.id}>
        {(feature) => <FeatureRow {...props} feature={feature()} />}
      </Each>
    </If>
  );
}

/** The open page, in place of the models: every feature, or one feature's options. */
export function AgentFeaturePage(props: AgentFeaturesProps) {
  const bounds = createScrollEdgeBounds();
  const select = () => {
    const found = props.features.find((one) => one.id === props.page);
    return found?.type === "select" ? found : null;
  };
  const many = () => !props.showAll && props.features.length > INLINE_FEATURES;
  const back = () => props.onPage(select() && many() ? ALL_FEATURES : null);
  const title = () => select()?.label ?? "Provider features";

  return (
    <View class="gap-1" testID="agent-feature-page">
      <View
        role="button"
        accessibilityLabel={`Back from ${title()}`}
        onPress={back}
        class={`flex-row items-center gap-1.5 rounded-md px-1.5 ${isMobileLayout() ? "min-h-[44px]" : "py-1.5"} ${PANE_ROW.hover}`}
      >
        <Icon icon={ChevronLeftIcon} size={14} tint={token("muted-foreground")} />
        <Text class="min-w-0 shrink text-sm font-medium text-foreground">{title()}</Text>
      </View>
      <View class="relative">
        <Scroll testID="agent-feature-options-scroll" style={{ ...menuEdgeMask(bounds), maxHeight: Math.min(360, windowSize().height * 0.6) }} onScroll={bounds.onScroll} onLayout={bounds.onLayout}>
          <View onLayout={bounds.onContentLayout}>
            <If
              when={select()}
              else={
                <Each of={props.features} key={(f) => f.id}>
                  {(feature) => <FeatureRow {...props} feature={feature()} />}
                </Each>
              }
            >
              {(feature) => (
                <Each of={feature().options} key={(o) => o.id}>
                  {(option) => {
                    const chosen = () =>
                      currentOption(feature().options, props.valueOf(feature()))?.id === option().id;
                    return (
                      <View
                        role="radio"
                        accessibilityState={{ checked: chosen() }}
                        onPress={() => {
                          props.onPick(feature().id, option().id);
                          back();
                        }}
                        class={rowClass()}
                      >
                        <Text class="min-w-0 flex-1 text-sm text-foreground">
                          {option().label}
                        </Text>
                        <If when={chosen()}>
                          <Icon icon={CheckIcon} size={12} tint={token("primary")} />
                        </If>
                      </View>
                    );
                  }}
                </Each>
              )}
            </If>
          </View>
        </Scroll>
        <ScrollEdgeFade edge="top" floating surfaceToken="menu" active={!bounds.atTop()} />
        <ScrollEdgeFade edge="bottom" floating surfaceToken="menu" active={!bounds.atBottom()} />
      </View>
    </View>
  );
}
