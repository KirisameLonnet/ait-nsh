// Compact action bar shown when text is selected inside an assistant message.
// Lets the user Quote the selection into the composer or Copy it to the clipboard.

import { Clipboard, computed, Text, View } from "nsh";

import { Button, toast } from "@/ui";

import { fitsInQuote } from "./selection-quote";

export interface SelectionActionBarProps {
  readonly text: string;
  readonly onQuote: (text: string) => void;
  readonly onClear?: () => void;
}

export function SelectionActionBar(props: SelectionActionBarProps) {
  const quotable = computed(() => props.text.trim().length > 0 && fitsInQuote(props.text));

  return (
    <If when={props.text.trim().length > 0}>
      <View
        testID="selection-action-bar"
        class="flex-row items-center gap-1.5 self-start rounded-lg border border-border bg-popover px-2 py-1"
      >
        <Button
          size="sm"
          variant="ghost"
          disabled={!quotable()}
          accessibilityLabel="Quote selected text"
          onPress={() => {
            if (!quotable()) return;
            props.onQuote(props.text);
            props.onClear?.();
          }}
        >
          Quote
        </Button>
        <Button
          size="sm"
          variant="ghost"
          accessibilityLabel="Copy selected text"
          onPress={() => {
            void Clipboard.writeText(props.text).then(() => {
              toast.success("Copied selection");
            });
            props.onClear?.();
          }}
        >
          Copy
        </Button>
        <If when={!quotable()}>
          <Text class="px-1 text-xs text-muted-foreground">Selection too long to quote</Text>
        </If>
      </View>
    </If>
  );
}
