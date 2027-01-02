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
  readonly bounds?: Bounds;
  /** Optional root-view selection box from an outer `selectable` view (`onSelectionChange.pageBounds`). */
  readonly pageBounds?: Bounds;
  /** Optional view ref anchor when the platform omits selection bounds. */
  readonly anchorRef?: ViewRef;
  /** Side of the selection to float on; defaults to `"top"` for legacy per-message callers. */
  readonly placement?: "top" | "bottom";
  /** Alignment along the selection; defaults to `"start"` for legacy per-message callers. */
  readonly align?: "start" | "center" | "end";
  readonly onQuote: (text: string) => void;
  readonly onCopy?: (text: string) => void;
  readonly onClear?: () => void;
  /** Called on outside pointer press so callers can hide the bar without clearing Shift+click anchors. */
  readonly onDismiss?: () => void;
}

export function SelectionActionBar(props: SelectionActionBarProps) {
  const quotable = computed(() => props.text.trim().length > 0 && fitsInQuote(props.text));

  const surface = computed(() => overlayBackdropSurface());
  const anchor = signal<ViewRef | null>(null);
  const resolvedAnchor = computed(() => props.pageBounds ?? props.anchorRef ?? anchor());
  const placement = computed(() => props.placement ?? "top");
  const align = computed(() => props.align ?? "start");

  return (
    <If when={props.text.trim().length > 0}>
      <If when={props.pageBounds == null && props.anchorRef == null && props.bounds != null}>
        <View
          ref={(node) => anchor.set(node)}
          style={{
            position: "absolute",
            left: props.bounds!.origin.x,
            top: props.bounds!.origin.y,
            width: props.bounds!.size.width,
            height: props.bounds!.size.height,
            pointerEvents: "none",
          }}
        />
      </If>
      <If when={resolvedAnchor()}>
        <Overlay
          anchor={resolvedAnchor()}
          placement={placement()}
          align={align()}
          offset={6}
          margin={8}
          macos={surface().popupMacos}
          testID="selection-action-bar"
          class="flex-row items-center rounded-xl p-1 shadow-lg"
          style={surface().style}
          onPressOutside={() => (props.onDismiss ?? props.onClear)?.()}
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
              if (props.onCopy) {
                props.onCopy(props.text);
              } else {
                void Clipboard.writeText(props.text).then(() => {
                  toast.success("Copied selection");
                });
              }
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
