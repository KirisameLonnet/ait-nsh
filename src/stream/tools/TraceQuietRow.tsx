// Shared quiet step row for thoughts, context compaction, and collapsed work-group summaries.
// Guarantees pixel-exact icon-column alignment (16px slot + 8px gap => text starts at x=24)
// matching ToolCallRow, with in-place hover/open chevron swap and optional native shimmer.

import type { JSX } from "nsh";
import { computed, reduceMotion, signal, Text, token, View } from "nsh";
import { Collapsible as BaseCollapsible } from "nsh/base";

import { ChevronRightIcon, Icon, type IconNode, OverflowText, TriangleAlertIcon } from "@/ui";

import {
  createDisclosureMotion,
  type DisclosureMotionState,
} from "../stream-disclosure-motion";
import { ToolShimmerText } from "./ToolShimmerText";

export interface TraceQuietRowProps {
  /** Leading quiet icon (14px inside a fixed 16x16 slot). */
  readonly icon?: IconNode;
  /** Always show a leading disclosure chevron instead of swapping on hover (e.g. collapsed group summary). */
  readonly alwaysChevron?: boolean;
  /** Primary row label. */
  readonly title: string;
  /** Optional quieter preview or secondary detail after the title. */
  readonly detail?: string | null;
  /** Optional trailing metadata (count, duration). */
  readonly meta?: string | null;
  /** When true, runs native shimmer over the title/detail (static accent under reduced motion). */
  readonly running?: boolean;
  /** When true, renders destructive warning icon while keeping text neutral. */
  readonly error?: boolean;
  /** Whether the row expands to reveal `children`. */
  readonly expandable?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly reveal?: boolean;
  /** Optional display-mode key: changes snap without collapse delay. */
  readonly modeKey?: string | number;
  /** Hold open if keyboard focus is inside when an automatic collapse occurs (default `true`). */
  readonly protectFocus?: boolean;
  /** Hide trigger row while keeping collapsible content mounted in place (e.g. Detailed flat -> collapsed). */
  readonly hideTrigger?: boolean;
  /** Optional content wrapper class (defaults to `"pl-6 pt-1.5 pb-1"`). */
  readonly contentClass?: string;
  /** Optional test probe exposing the live two-phase disclosure motion state. */
  readonly onMotionProbe?: (state: DisclosureMotionState) => void;
  readonly testID?: string;
  readonly children?: JSX.Element;
}

export function TraceQuietRow(props: TraceQuietRowProps) {
  const hovered = signal(false);

  const motion = createDisclosureMotion({
    open: () => Boolean(props.open),
    reveal: () => props.reveal !== false,
    modeKey: props.modeKey !== undefined ? () => props.modeKey : undefined,
    protectFocus: () => props.protectFocus !== false,
    onOpenChange: (next) => props.onOpenChange?.(next),
  });
  props.onMotionProbe?.(motion);

  const isExpandable = computed(() => Boolean(props.expandable && props.onOpenChange));
  const isOpen = computed(() => motion.effectiveOpen());
  const isRunning = computed(() => Boolean(props.running));
  const isError = computed(() => Boolean(props.error));
  const showChevron = computed(
    () => isExpandable() && (Boolean(props.alwaysChevron) || hovered() || isOpen()),
  );

  const renderLeadingSlot = () => (
    <View
      testID={props.testID ? `${props.testID}-icon` : undefined}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 16,
        height: 16,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <If
        when={showChevron()}
        else={
          <If
            when={isError()}
            else={
              <If when={props.icon != null}>
                <Icon
                  icon={props.icon!}
                  size={14}
                  tint={
                    isRunning() && reduceMotion()
                      ? token("primary")
                      : isRunning()
                        ? token("foreground")
                        : token("muted-foreground")
                  }
                />
              </If>
            }
          >
            <Icon icon={TriangleAlertIcon} size={14} tint={token("destructive")} />
          </If>
        }
      >
        <View
          testID={props.testID ? `${props.testID}-chevron` : undefined}
          style={{
            width: 16,
            height: 16,
            alignItems: "center",
            justifyContent: "center",
            transform: [{ rotate: isOpen() ? "90deg" : "0deg" }],
            transitionProperty: reduceMotion() ? "none" : "transform",
            transitionDuration: reduceMotion() ? 0 : 120,
          }}
        >
          <Icon
            icon={ChevronRightIcon}
            size={14}
            tint={
              isError()
                ? token("destructive")
                : hovered() || isOpen()
                  ? token("foreground")
                  : token("muted-foreground")
            }
          />
        </View>
      </If>
    </View>
  );

  const renderBody = () => (
    <If
      when={isRunning()}
      else={
        <View
          class="min-w-0 flex-1 flex-row items-center overflow-hidden"
          style={{ columnGap: 8, height: 20 }}
        >
          <If
            when={Boolean(props.detail)}
            else={
              <OverflowText
                text={props.title}
                align="start"
                shrink
                trigger="hover"
                class={
                  hovered() || isOpen()
                    ? "text-sm text-foreground"
                    : "text-sm text-muted-foreground"
                }
                style={{ fontSize: 14, lineHeight: 20 }}
                fadeWidth={20}
                surfaceToken="background"
              />
            }
          >
            <Text
              class={
                hovered() || isOpen()
                  ? "shrink-0 text-sm text-foreground"
                  : "shrink-0 text-sm text-muted-foreground"
              }
              style={{ fontSize: 14, lineHeight: 20, numberOfLines: 1 }}
            >
              {props.title}
            </Text>
            <OverflowText
              text={props.detail ?? ""}
              align="start"
              shrink
              trigger="hover"
              class={
                hovered()
                  ? "text-sm text-foreground/80"
                  : "text-sm text-muted-foreground/80"
              }
              style={{ fontSize: 13, lineHeight: 20 }}
              fadeWidth={20}
              surfaceToken="background"
            />
          </If>
        </View>
      }
    >
      <ToolShimmerText
        testID={props.testID ? `${props.testID}-text` : undefined}
        displayName={props.title}
        summary={props.detail ?? undefined}
        running={isRunning()}
        hovered={hovered()}
        expanded={isOpen()}
      />
    </If>
  );

  const renderRowLine = (pressable: boolean) => (
    <View
      testID={props.testID}
      accessible={pressable}
      role={pressable ? "button" : undefined}
      accessibilityState={
        pressable
          ? {
              expanded: isOpen(),
              ...(isRunning() ? { busy: true } : {}),
              ...(isError() ? { invalid: true } : {}),
            }
          : undefined
      }
      class="group min-w-0 flex-1 flex-row items-center rounded-md"
      style={{
        minHeight: 28,
        paddingVertical: 4,
        columnGap: 8,
        width: "100%",
        ...(pressable ? { cursor: "pointer" as const } : {}),
      }}
      onPress={pressable ? () => motion.handleTriggerChange() : undefined}
      onMouseEnter={pressable ? () => hovered.set(true) : undefined}
      onMouseLeave={pressable ? () => hovered.set(false) : undefined}
    >
      {renderLeadingSlot()}
      {renderBody()}
      <If when={Boolean(props.meta)}>
        <Text
          class="shrink-0 text-muted-foreground/75"
          style={{ fontSize: 13, lineHeight: 20, fontVariant: ["tabular-nums"] }}
        >
          {props.meta ?? ""}
        </Text>
      </If>
    </View>
  );

  return (
    <If when={isExpandable()} else={renderRowLine(false)}>
      <BaseCollapsible
        open={motion.boxOpen()}
        reveal={motion.revealEnabled()}
        revealSpring={motion.revealSpring()}
        style={{ alignItems: "stretch", minWidth: 0, width: "100%" }}
        content={
          <View
            class={props.contentClass ?? "pl-6 pt-1.5 pb-1"}
            onFocusIn={motion.handleFocusIn}
            onFocusOut={motion.handleFocusOut}
            style={{ opacity: motion.contentOpacity }}
          >
            {props.children}
          </View>
        }
      >
        <If when={!props.hideTrigger} else={<View />}>
          {renderRowLine(true)}
        </If>
      </BaseCollapsible>
    </If>
  );
}
