// Borderless rounded expanded card primitives for tool steps:
// - One soft background surface, zero borders, zero divider lines (glass-rules.md).
// - Sections separated by spacing & typography weight.
// - UI-font Markdown for prose, aligned left-label / right-value pairs (mono only for code/paths/commands).
// - Overflowing blocks cap height with a soft bottom fade + "Show more" toggle (never hard-clipped).
// - On-demand "Raw" toggle for full JSON inspection.

import type { JSX } from "nsh";
import { computed, signal, Text, token, View } from "nsh";

import { SUPPORTS_MASK_IMAGE, transparentOf } from "@/theme/surface-gate";
import { TextView } from "@/ui";

import type { CardCodeBlock, CardFieldRow, CardProseBlock } from "./card-model";

const FADE_HEIGHT = 36;

/** Soft borderless rounded container for an expanded tool step. */
export function ToolCardShell(props: { readonly testID?: string; readonly children: JSX.Element }) {
  return (
    <View
      testID={props.testID}
      class="bg-ait-card-header"
      style={{
        borderRadius: 12,
        borderCurve: "continuous",
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 14,
        minWidth: 0,
        width: "100%",
      }}
    >
      {props.children}
    </View>
  );
}

/** Section container with quiet medium-weight heading and spacing (zero divider rules). */
export function ToolCardSection(props: {
  readonly title: string;
  readonly children: JSX.Element;
}) {
  return (
    <View class="gap-1.5" style={{ minWidth: 0 }}>
      <Text
        class="text-xs font-semibold text-foreground/85"
        style={{ fontSize: 12, lineHeight: 16 }}
      >
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

/**
 * Limits long content to `maxHeight` with a soft bottom fade and a quiet "Show more" / "Show less"
 * toggle — never hard-clips text.
 */
export function CollapsibleOverflowBox(props: {
  readonly maxHeight?: number;
  /** Optional hint when content is known to be long before first layout measurement. */
  readonly estimateOverflow?: boolean;
  readonly testID?: string;
  readonly children: JSX.Element;
}) {
  const expanded = signal(false);
  const measuredHeight = signal(0);
  const cap = () => props.maxHeight ?? 180;

  const isOverflowing = computed(() => {
    const h = measuredHeight();
    if (h > 0) return h > cap() + 8;
    return Boolean(props.estimateOverflow);
  });

  const isClipped = computed(() => !expanded() && isOverflowing());
  const fadeColor = () => String(token("ait-card-header"));

  return (
    <View testID={props.testID} class="gap-1" style={{ minWidth: 0 }}>
      <View
        style={{
          position: "relative",
          minWidth: 0,
          ...(isClipped() ? { maxHeight: cap(), overflow: "hidden" as const } : {}),
          ...(isClipped() && SUPPORTS_MASK_IMAGE
            ? {
                maskImage: "linear-gradient(to bottom, black 0%, black 72%, transparent 100%)",
              }
            : {}),
        }}
      >
        <View
          onLayout={(e) => {
            const h = Math.ceil(e.bounds.size.height);
            if (h > 0 && Math.abs(h - measuredHeight()) > 1) {
              measuredHeight.set(h);
            }
          }}
        >
          {props.children}
        </View>

        <If when={isClipped() && !SUPPORTS_MASK_IMAGE}>
          <View
            testID={props.testID ? `${props.testID}-fade` : undefined}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: FADE_HEIGHT,
              pointerEvents: "none",
              backgroundImage: `linear-gradient(to bottom, ${transparentOf(fadeColor())} 0%, ${fadeColor()} 100%)`,
            }}
          />
        </If>
      </View>

      <If when={isOverflowing()}>
        <View
          testID={props.testID ? `${props.testID}-toggle` : undefined}
          accessible
          role="button"
          class="self-start rounded py-0.5 active:opacity-75"
          style={{ cursor: "pointer" }}
          onPress={() => expanded.update((v) => !v)}
        >
          <Text class="text-xs font-medium text-muted-foreground hover:text-foreground">
            {expanded() ? "Show less" : "Show more"}
          </Text>
        </View>
      </If>
    </View>
  );
}

/** UI-font Markdown prose block with automatic overflow fade + "Show more". */
export function ToolProseBlock(props: {
  readonly block: CardProseBlock;
  readonly maxHeight?: number;
  readonly testID?: string;
}) {
  const estimateLong = computed(() => {
    const t = props.block.text;
    return t.length > 360 || t.split("\n").length > 7;
  });

  return (
    <View class="gap-1" style={{ minWidth: 0 }}>
      <If when={Boolean(props.block.label)}>
        <Text class="text-xs text-muted-foreground">{props.block.label ?? ""}</Text>
      </If>
      <CollapsibleOverflowBox
        maxHeight={props.maxHeight ?? 180}
        estimateOverflow={estimateLong()}
        testID={props.testID}
      >
        <TextView
          markdown={props.block.text}
          selectable
          class="text-sm text-foreground"
        />
      </CollapsibleOverflowBox>
    </View>
  );
}

/** Aligned two-column key-value list: left column quiet label, right column readable value. */
export function ToolKeyValueList(props: {
  readonly fields: readonly CardFieldRow[];
  readonly maxHeight?: number;
}) {
  const estimateLong = computed(() => props.fields.length > 9);

  return (
    <If when={props.fields.length > 0}>
      <CollapsibleOverflowBox maxHeight={props.maxHeight ?? 220} estimateOverflow={estimateLong()}>
        <View class="gap-1.5" style={{ minWidth: 0 }}>
          <Each of={props.fields} key={(f) => f.key}>
            {(field) => (
              <View class="flex-row items-start" style={{ columnGap: 12, minWidth: 0 }}>
                <Text
                  class="shrink-0 text-xs text-muted-foreground"
                  style={{ width: 112, fontSize: 12, lineHeight: 18 }}
                >
                  {field().label}
                </Text>
                <Text
                  class={
                    field().mono
                      ? "min-w-0 flex-1 font-mono text-xs text-foreground"
                      : "min-w-0 flex-1 text-xs text-foreground"
                  }
                  style={{ fontSize: 12, lineHeight: 18, userSelect: "text" }}
                >
                  {field().value}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </CollapsibleOverflowBox>
    </If>
  );
}

/** Monospace code/output block inside a card, capped with soft bottom fade + "Show more". */
export function ToolMonoBlock(props: {
  readonly block: CardCodeBlock;
  readonly maxHeight?: number;
  readonly testID?: string;
}) {
  const estimateLong = computed(() => {
    const t = props.block.text;
    return t.length > 400 || t.split("\n").length > 8;
  });

  return (
    <View class="gap-1" style={{ minWidth: 0 }}>
      <If when={Boolean(props.block.label)}>
        <Text class="text-xs text-muted-foreground">{props.block.label ?? ""}</Text>
      </If>
      <CollapsibleOverflowBox
        maxHeight={props.maxHeight ?? 200}
        estimateOverflow={estimateLong()}
        testID={props.testID}
      >
        <Text
          class="font-mono text-xs text-foreground/90"
          style={{ fontSize: 12, lineHeight: 18, userSelect: "text" }}
        >
          {props.block.text}
        </Text>
      </CollapsibleOverflowBox>
    </View>
  );
}

/** Quiet on-demand "Raw" disclosure for full JSON payloads (never expanded by default). */
export function ToolRawDisclosure(props: {
  readonly rawJson: string | null;
  readonly testID?: string;
}) {
  const open = signal(false);

  return (
    <If when={props.rawJson != null && props.rawJson.length > 0}>
      <View class="gap-1.5" style={{ minWidth: 0 }}>
        <View
          testID={props.testID ? `${props.testID}-raw-toggle` : undefined}
          accessible
          role="button"
          class="self-start rounded py-0.5 active:opacity-75"
          style={{ cursor: "pointer" }}
          onPress={() => open.update((v) => !v)}
        >
          <Text class="text-xs text-muted-foreground/75 hover:text-foreground">
            {open() ? "Hide raw" : "Raw"}
          </Text>
        </View>
        <If when={open()}>
          <CollapsibleOverflowBox maxHeight={220} estimateOverflow={(props.rawJson?.length ?? 0) > 400}>
            <Text
              testID={props.testID ? `${props.testID}-raw-body` : undefined}
              class="font-mono text-xs text-muted-foreground"
              style={{ fontSize: 11, lineHeight: 16, userSelect: "text" }}
            >
              {props.rawJson ?? ""}
            </Text>
          </CollapsibleOverflowBox>
        </If>
      </View>
    </If>
  );
}
