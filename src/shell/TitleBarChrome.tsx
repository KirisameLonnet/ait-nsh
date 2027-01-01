// Column headers. Where the window hides its title bar, `SplitViewHeader` becomes that title bar: it
// drags the window and keeps clear of the system's window buttons.

import type { JSX } from "nsh";

import { SplitViewHeader } from "@/ui";

export function TitleBarChrome(props: {
  column: "sidebar" | "content";
  title: string;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  class?: string;
}) {
  return (
    <SplitViewHeader
      column={props.column}
      title={props.title}
      leading={props.leading}
      trailing={props.trailing}
      class={props.class}
    />
  );
}
