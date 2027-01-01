// Compact/mobile on-screen key bar for sending special keys and escape sequences to the PTY.
import { Scroll, View } from "nsh";

import { desktopLine } from "@/theme";
import { Button } from "@/ui";

import { resolveTerminalKeyCommand, TERMINAL_KEY_BAR_ITEMS } from "./logic";

export interface KeyBarProps {
  readonly ctrl: boolean;
  readonly onToggleCtrl: () => void;
  readonly onSendKey: (key: string) => void;
}

export function KeyBar(props: KeyBarProps) {
  return (
    <View
      testID="terminal-key-bar"
      class={`${desktopLine("border-t border-border")} bg-background pb-[env(keyboard-inset-height)]`}
    >
      <Scroll
        horizontal
        scrollbar={false}
        fadingEdgeLength={{ start: 10, end: 18 }}
        contentClass="flex-row items-center gap-1 px-2 py-1.5"
      >
        <Button
          size="sm"
          variant={props.ctrl ? "default" : "ghost"}
          accessibilityLabel="Control modifier"
          accessibilityState={{ checked: props.ctrl }}
          onPress={props.onToggleCtrl}
        >
          Ctrl
        </Button>
        <Each of={TERMINAL_KEY_BAR_ITEMS} key={(item) => item.id}>
          {(item) => (
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={item().label}
              onPress={() => {
                props.onSendKey(resolveTerminalKeyCommand(item().key, props.ctrl));
              }}
            >
              {item().text}
            </Button>
          )}
        </Each>
      </Scroll>
    </View>
  );
}
