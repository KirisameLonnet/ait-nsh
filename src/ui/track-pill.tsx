// A tracker above the composer: a pill with one mark and count per state, and a panel of rows that
// floats over the conversation from the pill's leading edge. It is as wide as its rows need, not as
// wide as the composer. On a phone the panel is a sheet.

import type { JSX } from "nsh";
import { horizontalSizeClass, Scroll, Text, View } from "nsh";
import { Popover, Sheet, SheetHeader, SheetTitle } from "shadcn-nsh";

import { isMobileLayout } from "@/theme";

import { PopoverContent, PopoverTrigger, SheetContent } from "./controls";
import { StatusRing } from "./status-ring";
import { FloatingChrome } from "./surface-frame";

const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 620;
const PANEL_MAX_HEIGHT = 440;
/** Further than a menu's: the panel is parked over the composer, apart from its pill. */
const PANEL_OFFSET = 12;

export type TrackMark = "needs_input" | "failed" | "running";

export interface TrackSegment {
  /** What leads the text; none for a plain count. */
  readonly mark?: TrackMark;
  readonly text: string;
}

const DOT_CLASS: Record<Exclude<TrackMark, "running">, string> = {
  needs_input: "bg-warning",
  failed: "bg-destructive",
};

function Mark(props: { mark: TrackMark }) {
  const dot = () => (props.mark === "running" ? undefined : DOT_CLASS[props.mark]);
  return (
    <If when={dot()} else={<StatusRing />}>
      <View class={`h-1.5 w-1.5 shrink-0 rounded-full ${dot()}`} />
    </If>
  );
}

export function TrackPill(props: {
  segments: readonly TrackSegment[];
  /** Instead of the segments' marks: an icon before the first one. */
  leading?: JSX.Element;
  /** The sheet's title on a phone; the floating panel shows none. */
  title: string;
  accessibilityLabel?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: JSX.Element;
}) {
  const label = () =>
    props.accessibilityLabel ?? props.segments.map((segment) => segment.text).join(", ");
  const pill = (press?: () => void) => (
    <View
      role="button"
      accessible
      focusable
      accessibilityLabel={label()}
      accessibilityState={{ expanded: props.open }}
      hitSlop={isMobileLayout() ? 4 : undefined}
      onPress={press}
      class="shrink-0 rounded-full"
      style={{ overflow: "hidden" }}
    >
      <FloatingChrome
        chromeRole="dock-pill"
        interactive
        class={`${isMobileLayout() ? "h-9 px-3.5" : "h-7 px-3"} flex-row items-center gap-2.5 rounded-full hover:bg-ait-hover active:bg-ait-hover ${
          props.open ? "bg-ait-selected" : ""
        }`.trim()}
      >
        <Each of={props.segments} key={(segment) => segment.mark ?? "plain"}>
          {(segment, index) => (
            <View class="flex-row items-center gap-2">
              <If when={index() > 0}>
                <Text class="text-xs text-muted-foreground">·</Text>
              </If>
              <If when={index() === 0 && props.leading}>{props.leading}</If>
              <If when={segment().mark}>{(mark) => <Mark mark={mark()} />}</If>
              <Text class="text-xs font-medium whitespace-nowrap text-foreground">
                {segment().text}
              </Text>
            </View>
          )}
        </Each>
      </FloatingChrome>
    </View>
  );

  return (
    <If
      when={horizontalSizeClass() === "compact"}
      else={
        <Popover open={props.open} onOpenChange={(next) => props.onOpenChange(next)}>
          <PopoverTrigger>{pill()}</PopoverTrigger>
          <PopoverContent scrollable={false}
            side="top"
            align="start"
            sideOffset={PANEL_OFFSET}
            style={{ minWidth: PANEL_MIN_WIDTH, maxWidth: PANEL_MAX_WIDTH, padding: 4 }}
          >
            <Scroll style={{ maxHeight: PANEL_MAX_HEIGHT - 8 }} fadingEdgeLength={12}>
              {props.children}
            </Scroll>
          </PopoverContent>
        </Popover>
      }
    >
      {pill(() => props.onOpenChange(!props.open))}
      <Sheet open={props.open} onOpenChange={(next) => props.onOpenChange(next)}>
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>{props.title}</SheetTitle>
          </SheetHeader>
          <Scroll class="pb-2" style={{ maxHeight: PANEL_MAX_HEIGHT }}>
            {props.children}
          </Scroll>
        </SheetContent>
      </Sheet>
    </If>
  );
}
