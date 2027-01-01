import type { JSX } from "nsh";
import { Text, View } from "nsh";

import { isMobileLayout } from "@/theme";

import { FloatingChrome, SpringPress } from "./surface-frame";

/** The pill above the composer: one look for subagents, queued messages and tasks. */
export function Capsule(props: {
  label: string;
  leading: JSX.Element;
  expanded: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <SpringPress
      compact
      hitSlop={isMobileLayout() ? 4 : undefined}
      accessibilityState={{ expanded: props.expanded }}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={props.onPress}
      class="rounded-full"
      style={{ overflow: "hidden" }}
    >
      <FloatingChrome
        chromeRole="dock-pill"
        interactive
        class={`${isMobileLayout() ? "h-9 px-3.5" : "h-7 px-3"} flex-row items-center gap-2 rounded-full hover:bg-ait-hover active:bg-ait-hover ${
          props.expanded ? "bg-ait-selected" : ""
        }`.trim()}
      >
        {props.leading}
        <Text class="text-xs font-medium whitespace-nowrap text-foreground">{props.label}</Text>
      </FloatingChrome>
    </SpringPress>
  );
}

/** The dot a capsule leads with. */
export function CapsuleDot(props: { class: string }) {
  return <View class={`h-1.5 w-1.5 rounded-full ${props.class}`} />;
}
