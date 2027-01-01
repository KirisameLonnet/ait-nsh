// A Mermaid fence drawn by `ait-heavy-render`, as the original client does it: the source shows
// until a drawing exists and whenever a finished diagram cannot be drawn; while the reply streams,
// the last drawing that worked stays.

import { Mermaid, type MermaidOptions, type MermaidSvg } from "ait-heavy-render";
import { cleanup, computed, effect, Image, signal, token, untracked, View } from "nsh";

import { CodeBlockContent } from "@/ui";

import { containsUnsafeMermaidSource } from "./mermaid-source";

/** Drawings shown lately: a streaming block is rebuilt as it grows and starts from the last one. */
const recent: { source: string; colors: string; drawing: MermaidSvg }[] = [];

function remembered(source: string, colors: string, streaming: boolean): MermaidSvg | null {
  const found = recent.find(
    (one) => one.colors === colors && (streaming ? source.startsWith(one.source) : source === one.source),
  );
  return found?.drawing ?? null;
}

function remember(source: string, colors: string, drawing: MermaidSvg) {
  const rest = recent.filter((one) => one.source !== source || one.colors !== colors);
  recent.splice(0, recent.length, { source, colors, drawing }, ...rest.slice(0, 15));
}

export interface MermaidDiagramProps {
  readonly code: string;
  readonly streaming?: boolean;
  /** At its own size, for the full-screen view; else no taller than a preview. */
  readonly expanded?: boolean;
}

export function MermaidDiagram(props: MermaidDiagramProps) {
  const options = computed<MermaidOptions>(() => ({
    colors: {
      background: String(token("background")),
      foreground: String(token("foreground")),
      primary: String(token("primary")),
      border: String(token("border")),
      mutedForeground: String(token("muted-foreground")),
      card: String(token("card")),
    },
  }));
  const colorsKey = () => Object.values(options().colors).join();
  const visible = signal<MermaidSvg | null>(
    untracked(() => remembered(props.code, colorsKey(), props.streaming === true)),
  );

  let drawing: string | undefined;
  let gone = false;
  cleanup(() => {
    gone = true;
    if (drawing !== undefined) Mermaid.cancel(drawing);
  });

  // One layout at a time: what the block grew to meanwhile is drawn next, the steps between never.
  const draw = async () => {
    if (drawing !== undefined) return;
    for (;;) {
      const source = untracked(() => props.code);
      const wanted = untracked(options);
      const colors = untracked(colorsKey);
      drawing = source;
      let result: MermaidSvg | null = null;
      if (!containsUnsafeMermaidSource(source)) {
        try {
          result = await Mermaid.render(source, wanted);
        } catch {
          result = null;
        }
      }
      drawing = undefined;
      if (gone) return;
      const current = untracked(() => props.code);
      const streaming = untracked(() => props.streaming) === true;
      if (result) {
        remember(source, colors, result);
        if (current.startsWith(source)) visible.set(result);
      } else if (current === source && !streaming) {
        visible.set(null);
      }
      if (current === source && untracked(colorsKey) === colors) return;
    }
  };

  effect(() => {
    // Read so that growth, a theme change and the end of the stream draw again.
    void [props.code, props.streaming, options()];
    untracked(() => void draw());
  });

  return (
    <If when={visible()} else={<CodeBlockContent language="mermaid">{props.code}</CodeBlockContent>}>
      {(shown) => (
        <View class="w-full items-center">
          <Image
            accessibilityLabel="Mermaid diagram"
            src={`data:image/svg+xml,${encodeURIComponent(shown().svg)}`}
            class="w-full"
            style={{
              maxWidth: props.expanded
                ? shown().width
                : Math.min(shown().width, (480 * shown().width) / shown().height),
              aspectRatio: shown().width / shown().height,
              objectFit: "contain",
            }}
          />
        </View>
      )}
    </If>
  );
}
