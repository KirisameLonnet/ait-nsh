// What `@` and `/` offer, above the field, as the core ranks it: the best entry is last, nearest
// the field, and selected. The rows lie on the composer itself, in no box of their own.
import type { Suggestion, SuggestionList } from "ait-client-core";
import { effect, Scroll, type ScrollRef, Text, View } from "nsh";

import { AIT_SPRING_SNAPPY, createScrollEdgeBounds, menuEdgeMask, ScrollEdgeFade, SpringReveal } from "@/ui";

import type { Field } from "./field";

const ROW_HEIGHT = 30;
const ROWS = 7;

const label = (item: Suggestion) => (item.kind === "command" ? `/${item.name}` : item.path);

export function Suggestions(props: { list: SuggestionList; field: Field }) {
  let scroll: ScrollRef | undefined;
  const bounds = createScrollEdgeBounds();
  effect(() => {
    const y = Math.max(0, (props.list.index - ROWS + 1) * ROW_HEIGHT);
    setTimeout(() => scroll?.scrollTo({ y, animated: false }), 0);
  });

  return (
    <SpringReveal
      from="up"
      distance={6}
      spring={AIT_SPRING_SNAPPY}
      accessibilityLabel="Suggestions"
    >
      <If
        when={props.list.items.length > 0}
        else={
          <Text class="px-2.5 py-1.5 text-xs text-muted-foreground">
            {props.list.error?.message ?? (props.list.loading ? "Searching…" : "No matches")}
          </Text>
        }
      >
        <View class="relative overflow-hidden">
          <Scroll
            ref={(node) => (scroll = node)}
            style={{ ...menuEdgeMask(bounds), maxHeight: ROWS * ROW_HEIGHT }}
            onScroll={bounds.onScroll}
            onLayout={bounds.onLayout}
          >
            <Each of={props.list.items} key={(item) => item.id}>
              {(item, index) => (
                <View
                  role="button"
                  accessibilityLabel={`Suggestion ${label(item())}`}
                  accessibilityState={{ selected: index() === props.list.index }}
                  onPress={() => props.field.accept(index())}
                  onMouseEnter={() => props.field.highlight(index())}
                  class={`min-w-0 flex-row items-center gap-2 rounded-lg px-2.5 ${index() === props.list.index ? "bg-ait-selected" : "hover:bg-ait-hover"}`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <Text class="shrink truncate text-sm text-foreground">{label(item())}</Text>
                  <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {(() => {
                      const current = item();
                      if (current.kind === "command") return current.description ?? "";
                      return current.kind === "directory" ? "folder" : "";
                    })()}
                  </Text>
                </View>
              )}
            </Each>
          </Scroll>
          <ScrollEdgeFade edge="top" floating surfaceToken="card" active={!bounds.atTop()} />
          <ScrollEdgeFade edge="bottom" floating surfaceToken="card" active={!bounds.atBottom()} />
        </View>
      </If>
    </SpringReveal>
  );
}
