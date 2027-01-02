// Column headers. Where the window hides its title bar, `SplitViewHeader` becomes that title bar: it
// drags the window and keeps clear of the system's window buttons.

import type { JSX, StyleProp, ViewStyle } from "nsh";
import { View } from "nsh";
import { titleBar } from "nsh/desktop";

import { SplitViewHeader } from "@/ui";

import { titleBarArea } from "./title-bar-area";

export function TitleBarChrome(props: {
  leading?: JSX.Element;
  trailing?: JSX.Element;
  class?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const fullScreenFallbackStyle = (): ViewStyle | null => {
    const area = titleBarArea();
    if (area.height > 0 && titleBar().height === 0) {
      return { height: area.height, minHeight: area.height };
    }
    return null;
  };

  return (
    <SplitViewHeader
      // A "content" header wears the system's header material on macOS, which no class or style of
      // ours can undo: it shows as a lighter strip over the window's one backdrop. Every column
      // therefore asks for the sidebar's header, which draws nothing of its own.
      column="sidebar"
      leading={
        // Over the header's own empty title, which would take half of the room.
        <View class="min-w-0 flex-row items-center" style={{ flexGrow: 1000, flexBasis: 0 }}>
          {props.leading}
        </View>
      }
      trailing={props.trailing}
      class={props.class}
      style={[fullScreenFallbackStyle(), props.style]}
    />
  );
}
