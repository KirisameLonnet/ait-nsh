// Single-line text that stays centered when it fits, fades smoothly at overflowing edges when cut,
// and optionally plays one gentle marquee pass to reveal the full title without looping forever.
//
// Surface contract:
// - Apple glass/frosted (`SURFACE_TIER !== "flat-crisp"`): true alpha `maskImage`, never painting
//   a solid backdrop strip over Liquid Glass or frosted materials.
// - Non-Apple / GPUI (`SURFACE_TIER === "flat-crisp"`): linear background-to-transparent gradient
//   matching the owning bubble's surface token (`card` by default) because `maskImage` is not drawn
//   on GPUI.

import type { TextStyle } from "nsh";
import { Animated, createAnimatedValue, effect, reduceMotion, signal, Text, token, View } from "nsh";

import { SUPPORTS_MASK_IMAGE, transparentOf } from "@/theme/surface-gate";

export interface OverflowTextProps {
  readonly text: string;
  readonly class?: string;
  readonly style?: TextStyle;
  /** Plays one gentle scroll pass when text overflows and `reduceMotion()` is false. Default `true`. */
  readonly marquee?: boolean;
  /**
   * When to start the single marquee pass:
   * - `"auto"` (default): starts after `holdMs` when mounted or text changes (floating phone title).
   * - `"hover"`: starts once when hovered or focused (desktop sidebar rows, tabs, headings).
   */
  readonly trigger?: "auto" | "hover";
  /** Alignment when the text fits inside its container. Default `"center"`. */
  readonly align?: "center" | "start";
  /** Use shrink-to-fit sizing (`flex-shrink: 1`) instead of expanding (`flex-1`). */
  readonly shrink?: boolean;
  /** Initial pause before scrolling starts (ms). Default `1500` (`250` for `"hover"`). */
  readonly holdMs?: number;
  /** Pause at the far end before returning to start (ms). Default `1000`. */
  readonly endHoldMs?: number;
  /** Scroll speed in pt/s. Default `36`. */
  readonly speedPxPerSec?: number;
  /** Edge fade width in points. Default `18`. */
  readonly fadeWidth?: number;
  /** Background token name used by the Linux GPUI fallback fade. Default `"card"`. */
  readonly surfaceToken?:
    | "card"
    | "background"
    | "popover"
    | "ait-card-header"
    | "ait-sidebar"
    | "ait-hover"
    | "ait-selected";
}

/** How many points the text extends past the container width (0 when it fits). */
export function overflowDistance(contentWidth: number, containerWidth: number): number {
  if (!Number.isFinite(contentWidth) || !Number.isFinite(containerWidth) || containerWidth <= 0) {
    return 0;
  }
  return Math.max(0, Math.ceil(contentWidth - containerWidth));
}

/** Smooth travel duration for one marquee sweep, clamped to stay calm and readable. */
export function marqueeDurationMs(distance: number, speedPxPerSec = 36): number {
  if (distance <= 0) return 0;
  const speed = Math.max(12, speedPxPerSec);
  return Math.max(900, Math.min(12_000, Math.round((distance / speed) * 1000)));
}

/** Whether to run the single-shot marquee pass. */
export function shouldRunMarquee(
  distance: number,
  enabled: boolean,
  reducedMotion: boolean,
): boolean {
  return enabled && !reducedMotion && distance > 2;
}

/** True alpha mask gradient for Apple platforms (keeps Liquid Glass transparent). */
export function overflowMaskGradient(
  fadeWidth: number,
  fadeLeft: boolean,
  fadeRight: boolean,
  width: number,
): string {
  if (!fadeLeft && !fadeRight) return "none";
  const left = fadeLeft
    ? `transparent 0px, black ${fadeWidth}px`
    : "black 0px";
  const right = fadeRight
    ? `black ${Math.max(0, width - fadeWidth)}px, transparent ${width}px`
    : "black 100%";
  return `linear-gradient(to right, ${left}, ${right})`;
}

/** Flat-crisp linear gradient overlay for one edge (`start` = left, `end` = right). */
export function overflowEdgeGradient(color: string, side: "start" | "end"): string {
  const dir = side === "start" ? "to right" : "to left";
  return `linear-gradient(${dir}, ${color} 0px, ${transparentOf(color)} 100%)`;
}

export function OverflowText(props: OverflowTextProps) {
  const containerWidth = signal(0);
  const contentWidth = signal(0);
  const marqueeActive = signal(false);
  const engaged = signal(false);
  const translateX = createAnimatedValue(0);
  const leftFadeOpacity = translateX.interpolate({
    inputRange: [-12, 0],
    outputRange: [1, 0],
    extrapolate: "clamp",
  });

  const fadeWidth = () => props.fadeWidth ?? 18;
  const distance = () => overflowDistance(contentWidth(), containerWidth());
  const overflows = () => distance() > 1;
  const useMask = () => SUPPORTS_MASK_IMAGE;
  const fadeBg = () => String(token(props.surfaceToken ?? "card"));
  const triggerMode = () => props.trigger ?? "auto";
  const align = () => props.align ?? "center";

  let lastKey = "";
  effect(() => {
    const text = props.text;
    const dist = distance();
    const enabled = props.marquee !== false;
    const reduced = reduceMotion();
    const mode = triggerMode();
    const activeTrigger = mode === "auto" ? true : engaged();
    const key = `${text}::${dist}::${mode === "hover" ? (activeTrigger ? "1" : "0") : "a"}`;

    if (dist <= 1 || !activeTrigger) {
      lastKey = key;
      translateX.set(0);
      queueMicrotask(() => {
        if (lastKey === key) marqueeActive.set(false);
      });
      return;
    }

    if (key === lastKey) return;
    lastKey = key;
    translateX.set(0);

    if (!shouldRunMarquee(dist, enabled, reduced)) return;

    const holdMs = props.holdMs ?? (mode === "hover" ? 250 : 1500);
    const endHoldMs = props.endHoldMs ?? 1000;
    const travelMs = marqueeDurationMs(dist, props.speedPxPerSec);
    const returnMs = Math.max(500, Math.round(travelMs * 0.65));

    queueMicrotask(() => {
      if (lastKey === key) marqueeActive.set(true);
    });
    const anim = Animated.sequence([
      Animated.delay(holdMs),
      Animated.timing(translateX, { toValue: -dist, duration: travelMs }),
      Animated.delay(endHoldMs),
      Animated.timing(translateX, { toValue: 0, duration: returnMs }),
    ]);
    anim.start((result) => {
      if (result.finished) marqueeActive.set(false);
    });

    return () => {
      anim.stop();
      queueMicrotask(() => {
        if (lastKey !== key) marqueeActive.set(false);
      });
    };
  });

  return (
    <View
      class={props.shrink ? "relative min-w-0 shrink overflow-hidden" : "relative min-w-0 flex-1 overflow-hidden"}
      style={{
        flexShrink: 1,
        minWidth: 0,
        justifyContent: "center",
        ...(useMask() && overflows()
          ? { maskImage: overflowMaskGradient(
                fadeWidth(),
                marqueeActive() && overflows(),
                true,
                containerWidth(),
              ) }
          : {}),
      }}
      onMouseEnter={triggerMode() === "hover" ? () => engaged.set(true) : undefined}
      onMouseLeave={triggerMode() === "hover" ? () => engaged.set(false) : undefined}
      onFocus={triggerMode() === "hover" ? () => engaged.set(true) : undefined}
      onBlur={triggerMode() === "hover" ? () => engaged.set(false) : undefined}
      onLayout={(e) => {
        const w = Math.round(e.bounds.size.width);
        if (w > 0 && w !== containerWidth()) containerWidth.set(w);
      }}
    >
      <View
        style={{
          flexDirection: "row",
          flexWrap: "nowrap",
          alignItems: "center",
          justifyContent: overflows() || align() === "start" ? "flex-start" : "center",
          transform: [{ translateX }],
        }}
      >
        <Text
          class={`whitespace-nowrap ${props.class ?? ""}`.trim()}
          style={[
            {
              flexShrink: 0,
              numberOfLines: 1,
              textOverflow: "clip",
            },
            props.style ?? null,
          ]}
          onLayout={(e) => {
            const w = Math.ceil(e.bounds.size.width);
            if (w > 0 && w !== contentWidth()) contentWidth.set(w);
          }}
        >
          {props.text}
        </Text>
      </View>

      {/* Non-Apple / GPUI fallback edge fades (skipped on Apple where maskImage is used). */}
      <If when={!useMask() && overflows()}>
        <View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: fadeWidth(),
            opacity: leftFadeOpacity,
            pointerEvents: "none",
            backgroundImage: overflowEdgeGradient(fadeBg(), "start"),
          }}
        />
      </If>
      <If when={!useMask() && overflows()}>
        <View
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            bottom: 0,
            width: fadeWidth(),
            pointerEvents: "none",
            backgroundImage: overflowEdgeGradient(fadeBg(), "end"),
          }}
        />
      </If>
    </View>
  );
}
