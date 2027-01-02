// Native UI-thread shimmer text strip for running tool rows.
// - Never writes signals per frame: drives a single native AnimatedValue loop on the UI thread.
// - Fades smoothly to rest when the step finishes instead of snapping off.
// - Under reduced motion, replaces the sweep with static accent-colored text.
// - Truncates overflowing single-line summaries with a soft edge fade (OverflowText).

import {
  Animated,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  linkedSignal,
  reduceMotion,
  signal,
  Text,
  View,
} from "nsh";

import { SUPPORTS_MASK_IMAGE } from "@/theme/surface-gate";
import { OverflowText } from "@/ui";

export interface ToolShimmerTextProps {
  readonly displayName: string;
  readonly summary?: string;
  readonly running: boolean;
  readonly hovered?: boolean;
  readonly expanded?: boolean;
  readonly onSummaryOverflowChange?: (overflows: boolean) => void;
  readonly testID?: string;
}

const DEFAULT_TRACK_WIDTH = 260;
const SWEEP_PAUSE_MS = 220;
const FADE_IN_MS = 140;
const FADE_OUT_MS = 240;

// Five contiguous vertical strips approximate a Gaussian feather on platforms without alpha maskImage (Linux GPUI).
const GPUI_FEATHER_OPACITIES = [0.22, 0.58, 1, 0.58, 0.22] as const;
const MASK_GRADIENT =
  "linear-gradient(to right, transparent 0%, rgba(0,0,0,0.45) 24%, black 46%, black 54%, rgba(0,0,0,0.45) 76%, transparent 100%)";

/** Scales sweep duration smoothly with measured width so short and long rows feel equally calm. */
export function shimmerSweepDurationMs(trackWidth: number): number {
  const clamped = Math.max(80, Math.min(900, trackWidth));
  return Math.round(1150 + clamped * 1.15);
}

/** Width of the bright highlight beam relative to the text strip width. */
export function shimmerBeamWidth(trackWidth: number): number {
  return Math.max(56, Math.min(112, Math.round(trackWidth * 0.34)));
}

export function ToolShimmerText(props: ToolShimmerTextProps) {
  const trackWidth = signal(0);
  const progress = createAnimatedValue(0);
  const beamOpacity = createAnimatedValue(props.running && !reduceMotion() ? 1 : 0);

  // Track running->done transitions without synchronous signal writes inside `effect`.
  let wasRunning = props.running && !reduceMotion();
  const overlayMounted = linkedSignal(() => {
    if (reduceMotion()) {
      wasRunning = false;
      return false;
    }
    if (props.running) {
      wasRunning = true;
      return true;
    }
    return wasRunning;
  });

  let loopAnim: ReturnType<typeof Animated.loop> | null = null;
  let fadeAnim: ReturnType<typeof Animated.timing> | null = null;
  let generation = 0;

  const stopLoop = () => {
    loopAnim?.stop();
    loopAnim = null;
  };

  const stopFade = () => {
    fadeAnim?.stop();
    fadeAnim = null;
  };

  cleanup(() => {
    generation++;
    stopLoop();
    stopFade();
  });

  effect(() => {
    const isRunning = props.running;
    const reduced = reduceMotion();
    const measuredW = trackWidth();
    const effectiveW = measuredW > 0 ? measuredW : DEFAULT_TRACK_WIDTH;

    if (reduced) {
      generation++;
      stopLoop();
      stopFade();
      beamOpacity.set(0);
      progress.set(0);
      return;
    }

    if (isRunning) {
      generation++;
      stopFade();
      stopLoop();
      progress.set(0);
      const duration = shimmerSweepDurationMs(effectiveW);
      loopAnim = Animated.loop(
        Animated.sequence([
          Animated.timing(progress, { toValue: 1, duration, easing: "linear" }),
          Animated.delay(SWEEP_PAUSE_MS),
        ]),
        { resetBeforeIteration: true },
      );
      void loopAnim.start();
      fadeAnim = Animated.timing(beamOpacity, { toValue: 1, duration: FADE_IN_MS, easing: "easeOut" });
      void fadeAnim.start();
      return;
    }

    if (wasRunning) {
      const mine = ++generation;
      stopFade();
      fadeAnim = Animated.timing(beamOpacity, { toValue: 0, duration: FADE_OUT_MS, easing: "easeOut" });
      void fadeAnim.start((res) => {
        if (mine !== generation) return;
        stopLoop();
        progress.set(0);
        wasRunning = false;
        if (res.finished) {
          overlayMounted.set(false);
        }
      });
    }
  });

  const effectiveWidth = computed(() => (trackWidth() > 0 ? trackWidth() : DEFAULT_TRACK_WIDTH));
  const beamW = computed(() => shimmerBeamWidth(effectiveWidth()));

  const beamTranslateX = computed(() =>
    progress.interpolate({
      inputRange: [0, 1],
      outputRange: [-beamW(), effectiveWidth()],
    }),
  );

  const negBeamTranslateX = computed(() =>
    progress.interpolate({
      inputRange: [0, 1],
      outputRange: [beamW(), -effectiveWidth()],
    }),
  );

  const reducedRunning = computed(() => props.running && reduceMotion());

  const nameClass = computed(() => {
    if (reducedRunning()) return "text-sm font-medium text-primary";
    if (props.hovered || props.expanded) return "text-sm font-medium text-foreground";
    return "text-sm font-medium text-muted-foreground";
  });

  const summaryClass = computed(() => {
    if (reducedRunning()) return "text-sm text-primary/85";
    if (props.hovered) return "text-sm text-foreground/85";
    return "text-sm text-muted-foreground/80";
  });

  const renderHighlightRow = () => (
    <View
      style={{
        width: effectiveWidth(),
        height: 20,
        flexDirection: "row",
        alignItems: "center",
        columnGap: 6,
      }}
    >
      <Text
        class="text-sm font-medium text-foreground"
        style={{ fontSize: 14, lineHeight: 20, flexShrink: 0, numberOfLines: 1, textOverflow: "clip" }}
      >
        {props.displayName}
      </Text>
      <If when={Boolean(props.summary)}>
        <Text
          class="text-sm text-foreground"
          style={{
            fontSize: 14,
            lineHeight: 20,
            flexShrink: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "clip",
          }}
        >
          {props.summary ?? ""}
        </Text>
      </If>
    </View>
  );

  return (
    <View
      testID={props.testID}
      class="relative min-w-0 flex-1 flex-row items-center overflow-hidden"
      style={{ columnGap: 6, height: 20 }}
      onLayout={(e) => {
        const w = Math.round(e.bounds.size.width);
        if (w > 0 && Math.abs(w - trackWidth()) > 1) {
          trackWidth.set(w);
        }
      }}
    >
      {/* Base text layer: tool name (never truncated) + single-line summary with soft right fade. */}
      <Text
        class={nameClass()}
        style={{ fontSize: 14, lineHeight: 20, flexShrink: 0, numberOfLines: 1 }}
      >
        {props.displayName}
      </Text>
      <If when={Boolean(props.summary)}>
        <OverflowText
          text={props.summary ?? ""}
          align="start"
          shrink
          marquee={!props.running}
          trigger="hover"
          class={summaryClass()}
          style={{ fontSize: 14, lineHeight: 20 }}
          fadeWidth={24}
          surfaceToken="background"
          onOverflowChange={props.onSummaryOverflowChange}
        />
      </If>

      {/* Native counter-translated shimmer sweep over glyphs only (zero background tinting). */}
      <If when={overlayMounted()}>
        <View
          testID={props.testID ? `${props.testID}-shimmer` : undefined}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            overflow: "hidden",
            opacity: beamOpacity,
            pointerEvents: "none",
          }}
        >
          <If
            when={SUPPORTS_MASK_IMAGE}
            else={
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: 0,
                  width: beamW(),
                  transform: [{ translateX: beamTranslateX() }],
                }}
              >
                {GPUI_FEATHER_OPACITIES.map((stripOpacity, idx) => {
                  const count = GPUI_FEATHER_OPACITIES.length;
                  const stripW = () => Math.ceil(beamW() / count);
                  const stripLeft = () => Math.floor((beamW() * idx) / count);
                  const stripCounterX = () =>
                    progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [beamW() - stripLeft(), -effectiveWidth() - stripLeft()],
                    });
                  return (
                    <View
                      style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: stripLeft(),
                        width: stripW(),
                        overflow: "hidden",
                        opacity: stripOpacity,
                      }}
                    >
                      <View style={{ transform: [{ translateX: stripCounterX() }] }}>
                        {renderHighlightRow()}
                      </View>
                    </View>
                  );
                })}
              </View>
            }
          >
            <View
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: beamW(),
                overflow: "hidden",
                maskImage: MASK_GRADIENT,
                transform: [{ translateX: beamTranslateX() }],
              }}
            >
              <View style={{ transform: [{ translateX: negBeamTranslateX() }] }}>
                {renderHighlightRow()}
              </View>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
