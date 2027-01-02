// Column headers. Where the window hides its title bar, `SplitViewHeader` becomes that title bar: it
// drags the window and keeps clear of the system's window buttons.

import type { JSX, StyleProp, ViewStyle } from "nsh";
import { View } from "nsh";

import { SplitViewHeader } from "@/ui";

export function TitleBarChrome(props: {
  column: "sidebar" | "content";
  leading?: JSX.Element;
  trailing?: JSX.Element;
  class?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SplitViewHeader
      column={props.column}
      leading={
        // Over the header's own empty title, which would take half of the room.
        <View class="min-w-0 flex-row items-center" style={{ flexGrow: 1000, flexBasis: 0 }}>
          {props.leading}
        </View>
      }
      trailing={props.trailing}
      class={props.class}
      style={props.style}
    />
  );
}
