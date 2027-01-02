// Single-line text that stays centered when it fits, fades smoothly at overflowing edges when cut,
// and optionally plays one gentle marquee pass on hover/focus to reveal the full title before
// returning to the start. It takes no press of its own: it sits in rows and tabs, and on the real
// Linux host a press handler here keeps the click from them. A parent replays it with `triggerCount`.
//
// Surface contract:
// - Platforms with alpha `maskImage` (Apple, Android, Web): true alpha `maskImage` using pure
//   percentage stops (never `calc()`, which NSH's gradient parser drops), keeping glass/translucent
//   surfaces untouched.
// - Linux GPUI (`!SUPPORTS_MASK_IMAGE`): linear background-to-transparent gradient matching the
//   owning surface token (`card` by default).

import type { TextStyle } from "nsh";
import { Animated, createAnimatedValue, effect, reduceMotion, signal, Text, token, View } from "nsh";

import { SUPPORTS_MASK_IMAGE, transparentOf } from "@/theme/surface-gate";

export interface OverflowTextProps {
  readonly text: string;
  readonly testID?: string;
  /** Called whenever the measured natural single-line width of `text` changes. */
  readonly onNaturalWidth?: (width: number) => void;
  /** Called whenever the text's overflow (truncated) state changes. */
  readonly onOverflowChange?: (overflows: boolean) => void;
  readonly class?: string;
  readonly style?: TextStyle;
  /** Plays one gentle scroll pass when text overflows and `reduceMotion()` is false. Default `true`. */
  readonly marquee?: boolean;
  /**
   * When to start the single marquee pass:
   * - `"hover"` (default): rests at the start and plays once on hover or focus before returning to the start.
   * - `"auto"`: starts after `holdMs` when mounted or text changes.
   */
  readonly trigger?: "auto" | "hover";
  /** Optional external counter bumped by a parent control (e.g. a capsule press) to replay one pass. */
  readonly triggerCount?: number;
  /** Alignment when the text fits inside its container. Default `"center"`. */
  readonly align?: "center" | "start";
  /** Use shrink-to-fit sizing (`flex-shrink: 1`) instead of expanding (`flex-1`). */
  readonly shrink?: boolean;
  /** Initial pause before scrolling starts (ms). Default `250` (`1500` for `"auto"`). */
  readonly holdMs?: number;
  /** Pause at the far end before returning to start (ms). Default `900`. */
  readonly endHoldMs?: number;
  /** Scroll speed in pt/s. Default `36`. */
  readonly speedPxPerSec?: number;
  /** Edge fade width in points. Default `18`. */
  readonly fadeWidth?: number;
  /** Always fade by alpha mask and never paint a solid overlay (required over translucent/gradient window bases). */
  readonly bare?: boolean;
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

/**
 * True alpha mask gradient using pure percentage stops (compatible with NSH's Web/iOS/macOS/Android
 * gradient parser, which drops `calc()`).
 */
export function overflowMaskGradient(
  fadeWidth: number,
  fadeLeft: boolean,
  fadeRight: boolean,
  containerWidth?: number,
): string {
  if (!fadeLeft && !fadeRight) return "none";
  const pct =
    containerWidth != null && Number.isFinite(containerWidth) && containerWidth > 0
      ? Math.min(45, Math.max(2, Math.round((fadeWidth / containerWidth) * 1000) / 10))
      : 12;
  const rightStop = Math.round((100 - pct) * 10) / 10;
  const left = fadeLeft ? `transparent 0%, black ${pct}%` : "black 0%";
  const right = fadeRight ? `black ${rightStop}%, transparent 100%` : "black 100%";
  return `linear-gradient(to right, ${left}, ${right})`;
}

/** Flat-crisp linear gradient overlay for one edge (`start` = left, `end` = right). */
export function overflowEdgeGradient(color: string, side: "start" | "end"): string {
  const dir = side === "start" ? "to right" : "to left";
  return `linear-gradient(${dir}, ${color} 0%, ${transparentOf(color)} 100%)`;
}

export function OverflowText(props: OverflowTextProps) {
  const containerWidth = signal(0);
  const contentWidth = signal(0);
  const scrolledLeft = signal(false);
  const atFarEnd = signal(false);
  const playing = signal(false);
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
  let lastNotifiedOverflow: boolean | null = null;
  const notifyOverflow = (cw: number, boxW: number) => {
    const next = overflowDistance(cw, boxW) > 1;
    if (next !== lastNotifiedOverflow) {
      lastNotifiedOverflow = next;
      props.onOverflowChange?.(next);
    }
  };
  const useMask = () => props.bare === true || SUPPORTS_MASK_IMAGE;
  const fadeBg = () => String(token(props.surfaceToken ?? "card"));
  const triggerMode = () => props.trigger ?? "hover";
  const align = () => props.align ?? "center";

  let lastKey = "";
  effect(() => {
    const text = props.text;
    const dist = distance();
    const enabled = props.marquee !== false;
    const reduced = reduceMotion();
    const mode = triggerMode();
    const hovered = engaged();
    const external = props.triggerCount ?? 0;
    const activeTrigger = mode === "auto" ? true : hovered || external > 0;
    const key = `${text}::${dist}::${mode === "hover" ? `${hovered ? "h" : "i"}:${external}` : "a"}`;

    if (dist <= 1 || !activeTrigger) {
      lastKey = key;
      translateX.set(0);
      queueMicrotask(() => {
        if (lastKey === key) {
          playing.set(false);
          scrolledLeft.set(false);
          atFarEnd.set(false);
        }
      });
      return;
    }

    if (key === lastKey) return;
    lastKey = key;
    translateX.set(0);

    if (!shouldRunMarquee(dist, enabled, reduced)) return;

    const holdMs = props.holdMs ?? (mode === "hover" ? 180 : 1500);
    const endHoldMs = props.endHoldMs ?? 900;
    const travelMs = marqueeDurationMs(dist, props.speedPxPerSec);
    const returnMs = Math.max(500, Math.round(travelMs * 0.65));

    let cancelled = false;
    let currentAnim: ReturnType<typeof Animated.timing> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    queueMicrotask(() => {
      if (!cancelled && lastKey === key) playing.set(true);
    });

    const startForward = () => {
      if (cancelled) return;
      scrolledLeft.set(true);
      atFarEnd.set(false);
      currentAnim = Animated.timing(translateX, { toValue: -dist, duration: travelMs });
      currentAnim.start((res) => {
        if (cancelled || !res.finished) return;
        atFarEnd.set(true);
        timer = setTimeout(() => {
          if (cancelled) return;
          atFarEnd.set(false);
          currentAnim = Animated.timing(translateX, { toValue: 0, duration: returnMs });
          currentAnim.start((backRes) => {
            if (cancelled || !backRes.finished) return;
            scrolledLeft.set(false);
            atFarEnd.set(false);
            playing.set(false);
          });
        }, endHoldMs);
      });
    };

    if (holdMs > 0) {
      timer = setTimeout(startForward, holdMs);
    } else {
      startForward();
    }

    return () => {
      cancelled = true;
      if (timer != null) clearTimeout(timer);
      currentAnim?.stop();
      translateX.set(0);
      queueMicrotask(() => {
        if (lastKey !== key) {
          playing.set(false);
          scrolledLeft.set(false);
          atFarEnd.set(false);
        }
      });
    };
  });

  const fadeLeft = () => overflows() && scrolledLeft();
  const fadeRight = () => overflows() && !atFarEnd();

  return (
    <View
      testID={props.testID}
      class={props.shrink ? "relative min-w-0 shrink overflow-hidden" : "relative min-w-0 flex-1 overflow-hidden"}
      style={{
        flexShrink: 1,
        minWidth: 0,
        justifyContent: "center",
        ...(useMask() && overflows()
          ? {
              maskImage: overflowMaskGradient(
                fadeWidth(),
                fadeLeft(),
                fadeRight(),
                containerWidth(),
              ),
            }
          : {}),
      }}
      onMouseEnter={triggerMode() === "hover" ? () => engaged.set(true) : undefined}
      onMouseLeave={triggerMode() === "hover" ? () => engaged.set(false) : undefined}
      onFocus={triggerMode() === "hover" ? () => engaged.set(true) : undefined}
      onBlur={triggerMode() === "hover" ? () => engaged.set(false) : undefined}
      onLayout={(e) => {
        const w = Math.round(e.bounds.size.width);
        if (w > 0 && w !== containerWidth()) {
          containerWidth.set(w);
          notifyOverflow(contentWidth(), w);
        }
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
            if (w > 0 && w !== contentWidth()) {
              contentWidth.set(w);
              props.onNaturalWidth?.(w);
              notifyOverflow(w, containerWidth());
            }
          }}
        >
          {props.text}
        </Text>
      </View>

      {/* Linux GPUI fallback edge fades (skipped where maskImage is supported). */}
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
      <If when={!useMask() && fadeRight()}>
        <View
          testID={props.testID ? `${props.testID}-fade-end` : undefined}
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
