// The floating bar over text selected inside an assistant message: Quote it into the composer, or
// Copy it. It is a menu, not part of the message: it takes no room in the layout.

import { Clipboard, computed, Overlay, signal, Text, View } from "nsh";
import type { Bounds, ViewRef } from "nsh";

import { overlayBackdropSurface } from "@/theme";
import { Button, toast } from "@/ui";

import { fitsInQuote } from "./selection-quote";

export interface SelectionActionBarProps {
  readonly text: string;
  /** The selection's box in the parent view, which the bar follows as the page scrolls. */
  readonly bounds: Bounds;
  readonly onQuote: (text: string) => void;
  readonly onClear?: () => void;
}

export function SelectionActionBar(props: SelectionActionBarProps) {
  const quotable = computed(() => props.text.trim().length > 0 && fitsInQuote(props.text));

  const surface = computed(() => overlayBackdropSurface());
  const anchor = signal<ViewRef | null>(null);

  return (
    <If when={props.text.trim().length > 0}>
      <View
        ref={(node) => anchor.set(node)}
        style={{
          position: "absolute",
          left: props.bounds.origin.x,
          top: props.bounds.origin.y,
          width: props.bounds.size.width,
          height: props.bounds.size.height,
          pointerEvents: "none",
        }}
      />
      <If when={anchor()}>
        <Overlay
          anchor={anchor()}
          placement="top"
          align="start"
          offset={6}
          margin={8}
          macos={surface().popupMacos}
          testID="selection-action-bar"
          class="flex-row items-center rounded-xl p-1 shadow-lg"
          style={surface().style}
          onPressOutside={() => props.onClear?.()}
          onCancel={() => props.onClear?.()}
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
            <Text class="px-2 text-xs text-muted-foreground">Selection too long to quote</Text>
          </If>
        </Overlay>
      </If>
    </If>
  );
}
