import { cleanup, Scroll, signal, Text, View } from "nsh";

import {
  createScrollEdgeBounds,
  OverflowText,
  ScrollEdgeFade,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/ui";

import type { ActivePromptSource, ChatOutlinePrompt } from "./model";

export interface ChatOutlineSheetProps {
  readonly open: () => boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly prompts: () => readonly ChatOutlinePrompt[];
  readonly activePrompt: ActivePromptSource;
  readonly onJumpToPrompt: (seq: number) => void;
}

/** Mobile / compact bottom sheet showing the same complete prompt index as the desktop rail. */
export function ChatOutlineSheet(props: ChatOutlineSheetProps) {
  const bounds = createScrollEdgeBounds();
  const activeSeqSig = signal<number | null>(props.activePrompt.getActiveSeq());

  cleanup(
    props.activePrompt.subscribe(() => {
      activeSeqSig.set(props.activePrompt.getActiveSeq());
    }),
  );

  return (
    <Sheet open={props.open()} onOpenChange={props.onOpenChange}>
      <SheetContent side="bottom">
        <SheetHeader>
          <SheetTitle>Turns</SheetTitle>
        </SheetHeader>
        <View class="relative pb-2">
          <Scroll
            style={{ maxHeight: 360 }}
            contentStyle={{ gap: 4, paddingVertical: 4 }}
            onScroll={bounds.onScroll}
            onLayout={bounds.onLayout}
          >
            <If
              when={props.prompts().length > 0}
              else={<Text class="py-4 text-sm text-muted-foreground">No turns yet</Text>}
            >
              <Each of={props.prompts()} key={(p) => p.seq}>
                {(prompt, index) => {
                  const active = () => activeSeqSig() === prompt().seq;
                  return (
                    <View
                      role="button"
                      testID={`chat-outline-sheet-item-${prompt().seq}`}
                      onPress={() => {
                        props.onJumpToPrompt(prompt().seq);
                        props.onOpenChange(false);
                      }}
                      class={`min-h-[44px] justify-center rounded-xl px-3.5 py-2.5 active:bg-ait-hover ${
                        active() ? "bg-ait-selected" : ""
                      }`}
                    >
                      <OverflowText
                        text={`${index() + 1}. ${prompt().preview}`}
                        align="start"
                        trigger="hover"
                        class="text-sm text-foreground"
                        fadeWidth={16}
                        surfaceToken={active() ? "ait-selected" : "popover"}
                      />
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>
          <ScrollEdgeFade
            edge="top"
            floating
            surfaceToken="popover"
            active={!bounds.atTop()}
          />
          <ScrollEdgeFade
            edge="bottom"
            floating
            surfaceToken="popover"
            active={!bounds.atBottom()}
          />
        </View>
      </SheetContent>
    </Sheet>
  );
}
