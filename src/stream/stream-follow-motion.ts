// Native UI-thread smooth follow motion for message streams.
//
// Core follow policy (`interaction.follow`) remains the sole owner of *whether* the
// timeline follows its end. This controller only governs *how* visible rows move when:
//   1. Content grows while following (streaming replies, new tool/step rows).
//   2. The reader triggers "Scroll to bottom" (smooth glide with bounded fly-scroll).
//   3. The reader scrolls away mid-flight (immediate cancellation, zero scroll-fighting).
//   4. System reduce-motion is enabled (direct settle, zero visual lag).
//
// Why native `Animated.spring` + `Animated.subtract` instead of `List.scrollTo({ animated })`:
//   - NSH 0.12's `maintainVisibleContentPosition={{ animated: true }}` hardcodes
//     `ANIMATED_FOLLOW_STEP = 0.25` (25% viewport), so streaming line wraps and small rows
//     still jump instantly via `ScrollBy`.
//   - NSH 0.12's `Command::ScrollTo { animated: true }` runs a fixed 300ms cubic ease-out
//     that resets velocity on retarget (`interrupt()` -> fresh `animate_to`) and ignores
//     `reduce_motion`.
//   - NSH's `Animated.spring` runs natively on the UI thread, preserves exact position,
//     velocity, and `last_step` on every retarget (`nsh-core/src/animation/graph.rs`), and
//     fans one shared node out only to the virtualized `<List>` cells currently mounted.

import type { AnimatedNode, CompositeAnimation, ListRef } from "nsh";
import { Animated, createAnimatedValue, reduceMotion } from "nsh";

import { MOTION, type SpringSpec } from "@/ui";

/**
 * Maximum visual catch-up offset (in points), kept strictly below NSH's `MIN_OVERSCAN`
 * (200pt in `nsh-core/src/core/list.rs`) so top-edge overscan rows always cover the
 * viewport with zero blank gap, and long-distance "Scroll to bottom" skips intermediate
 * screens instead of fly-scrolling across hundreds of rows.
 */
export const MAX_STREAM_FOLLOW_LAG = 180;
const MIN_STREAM_FOLLOW_LAG = 80;
const VIEWPORT_LAG_RATIO = 0.45;
const EPSILON = 0.5;

export interface SpringState {
  readonly pos: number;
  readonly vel: number;
}

/**
 * Closed-form evaluation of a damped spring at `dtMs` after starting from `from`
 * with velocity `initialVel` (units/sec) toward `to`. Evaluated on demand only when
 * interrupting or clamping lag (never per-frame).
 */
export function evaluateSpringState(
  from: number,
  to: number,
  initialVel: number,
  spec: SpringSpec,
  dtMs: number,
): SpringState {
  if (dtMs <= 0) return { pos: from, vel: initialVel };
  const t = dtMs / 1000;
  if (t >= 5) return { pos: to, vel: 0 };

  const x0 = from - to;
  const v0 = initialVel;
  if (Math.abs(x0) < 1e-4 && Math.abs(v0) < 1e-3) return { pos: to, vel: 0 };

  const omega0 = Math.sqrt(spec.stiffness / spec.mass);
  const zeta = spec.damping / (2 * Math.sqrt(spec.stiffness * spec.mass));

  let x: number;
  let v: number;
  if (zeta > 1 + 1e-4) {
    const r = omega0 * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * omega0 + r;
    const r2 = -zeta * omega0 - r;
    const c1 = (v0 - r2 * x0) / (r1 - r2);
    const c2 = x0 - c1;
    const e1 = Math.exp(r1 * t);
    const e2 = Math.exp(r2 * t);
    x = c1 * e1 + c2 * e2;
    v = c1 * r1 * e1 + c2 * r2 * e2;
  } else if (zeta >= 1 - 1e-4) {
    const decay = Math.exp(-omega0 * t);
    const b = v0 + omega0 * x0;
    x = (x0 + b * t) * decay;
    v = (v0 - omega0 * b * t) * decay;
  } else {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega0 * t);
    const sin = Math.sin(omegaD * t);
    const cos = Math.cos(omegaD * t);
    const b = (v0 + zeta * omega0 * x0) / omegaD;
    x = decay * (x0 * cos + b * sin);
    v = decay * ((b * omegaD - x0 * zeta * omega0) * cos - (x0 * omegaD + b * zeta * omega0) * sin);
  }

  return { pos: to + x, vel: v };
}

/** Upper bound on visual catch-up distance for a viewport of height `viewportHeight`. */
export function maxFollowLagForViewport(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return MAX_STREAM_FOLLOW_LAG;
  const scaled = Math.max(MIN_STREAM_FOLLOW_LAG, viewportHeight * VIEWPORT_LAG_RATIO);
  return Math.min(scaled, MAX_STREAM_FOLLOW_LAG);
}

/** Bounded glide distance for a "Scroll to bottom" jump from `distance` points away. */
export function computeBoundedGlideDistance(distance: number, viewportHeight: number): number {
  if (!Number.isFinite(distance) || distance <= EPSILON) return 0;
  return Math.min(distance, maxFollowLagForViewport(viewportHeight));
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export interface StreamFollowMotion {
  /** Shared UI-thread `translateY` node bound only on mounted virtualized rows. */
  readonly shiftY: AnimatedNode;
  /** Smoothly follow tail growth of `delta` points to `nextEnd` while `following` is active. */
  followGrowth(delta: number, nextEnd: number, viewportHeight: number, list: ListRef | undefined): void;
  /**
   * Synchronize tail shrink (e.g. a disclosure collapsing above the reading row) on the
   * exact `MOTION.layout.spring.exit` clock used by `BaseCollapsible`, so the reading row
   * below the collapsing box stays stationary while rows above glide smoothly down.
   */
  followShrink(delta: number, nextEnd: number, viewportHeight: number, list: ListRef | undefined): void;
  /** Smoothly glide into the bottom on "Scroll to bottom", capping long fly-scrolls. */
  jumpToBottom(fromOffset: number, toEnd: number, viewportHeight: number, list: ListRef | undefined): void;
  /** Land directly with zero visual shift (initial entry, resize, shrink, reduce-motion). */
  snap(): void;
  /** Record a programmatic scroll target (`offset`, or `"end"` when jumping to virtualized bottom). */
  noteProgrammatic(target: number | "end"): void;
  /** True while a `jumpToBottom` `scrollToEnd` is still measuring bottom rows. */
  isSettlingJumpToEnd(): boolean;
  /** Returns true when an `onScroll` matches the pending programmatic scroll echo. */
  consumeProgrammatic(offset: number, prevOffset: number, distanceFromEnd: number): boolean;
  /** User scrolled (wheel/trackpad/drag/key): immediately cancel any follow spring without fighting. */
  onUserScroll(upDelta: number): void;
  /** User began dragging: stop any active follow spring immediately. */
  onDragStart(): void;
  /** Scroll gesture settled: clear any tiny frozen shift left by a sub-threshold scroll. */
  onScrollEnd(): void;
  /** Core released follow (e.g. find match or outline jump): stop any in-flight spring cleanly. */
  onDetach(): void;
  /** Read the live UI-thread visual shift (`targetVal - currentVal`) from the native animation graph. */
  readShiftY(): Promise<number>;
  /** Dispose active native animations on unmount. */
  dispose(): void;
}

export function createStreamFollowMotion(): StreamFollowMotion {
  const enterSpring = MOTION.layout.spring.enter;
  const exitSpring = MOTION.layout.spring.exit;
  // Relative coordinates (`targetVal` accumulates applied deltas, `currentVal` springs
  // toward `targetVal`) so `shiftY = targetVal - currentVal` is invariant to virtualized
  // `<List>` estimated-vs-measured content height shifts and resets to 0 at rest.
  const targetVal = createAnimatedValue(0);
  const currentVal = createAnimatedValue(0);
  const shiftY = Animated.subtract(targetVal, currentVal);

  let activeAnim: CompositeAnimation | null = null;
  let activeSpec: SpringSpec = enterSpring;
  let generation = 0;
  let animating = false;
  let target = 0;
  let startPos = 0;
  let startVel = 0;
  let startTime = 0;
  let frozenShift = 0;
  let pendingProgrammatic: number | "end" | null = null;
  let settlingJumpToEnd = false;

  function sampleCurrent(): SpringState {
    if (!animating) return { pos: target - frozenShift, vel: 0 };
    return evaluateSpringState(startPos, target, startVel, activeSpec, nowMs() - startTime);
  }

  function currentShift(): number {
    if (!animating) return frozenShift;
    const { pos } = sampleCurrent();
    return target - pos;
  }

  function resetToZero(): void {
    target = 0;
    startPos = 0;
    startVel = 0;
    frozenShift = 0;
    targetVal.set(0);
    currentVal.set(0);
  }

  function launchSpring(
    toValue: number,
    fromPos: number,
    fromVel: number,
    spec: SpringSpec = enterSpring,
    explicitVelocity?: number,
  ): void {
    const gen = ++generation;
    animating = true;
    activeSpec = spec;
    target = toValue;
    startPos = fromPos;
    startVel = fromVel;
    startTime = nowMs();
    frozenShift = 0;

    const anim = Animated.spring(currentVal, {
      ...spec,
      toValue,
      ...(explicitVelocity === undefined ? {} : { velocity: explicitVelocity }),
    });
    activeAnim = anim;
    void anim.start(({ finished }) => {
      if (gen !== generation) return;
      activeAnim = null;
      animating = false;
      settlingJumpToEnd = false;
      if (finished) {
        // Re-zero at rest to prevent f32 precision drift across long streaming sessions.
        resetToZero();
      }
    });
  }

  function snap(): void {
    generation += 1;
    if (activeAnim) {
      activeAnim.stop();
      activeAnim = null;
    }
    animating = false;
    settlingJumpToEnd = false;
    resetToZero();
  }

  function noteProgrammatic(nextTarget: number | "end"): void {
    pendingProgrammatic = nextTarget;
  }

  function isSettlingJumpToEnd(): boolean {
    return settlingJumpToEnd;
  }

  function consumeProgrammatic(offset: number, prevOffset: number, distanceFromEnd: number): boolean {
    // Any upward movement away from the tail is always user input and cancels follow immediately.
    if (offset < prevOffset - EPSILON) {
      pendingProgrammatic = null;
      settlingJumpToEnd = false;
      return false;
    }
    if (pendingProgrammatic === "end" || settlingJumpToEnd) {
      // `scrollToEnd` on a long virtualized list can emit intermediate forward offsets while
      // newly bound tail rows finish measuring and `follow_pin` advances to the real end.
      if (distanceFromEnd <= 2) {
        pendingProgrammatic = null;
      }
      return true;
    }
    if (pendingProgrammatic !== null) {
      const matched = Math.abs(offset - pendingProgrammatic) <= 1.5;
      pendingProgrammatic = null;
      return matched;
    }
    return false;
  }

  function followGrowth(delta: number, nextEnd: number, viewportHeight: number, list: ListRef | undefined): void {
    const end = Math.max(0, nextEnd);
    noteProgrammatic(end);
    list?.scrollToOffset({ offset: end, animated: false });

    if (reduceMotion() || delta <= EPSILON) {
      snap();
      return;
    }

    const maxLag = maxFollowLagForViewport(viewportHeight);
    const prev = sampleCurrent();
    const nextTarget = target + delta;
    const lag = nextTarget - prev.pos;

    if (lag <= EPSILON) {
      snap();
      return;
    }

    // Advance `targetVal` atomically in the same mount batch as `scrollToOffset` so
    // `(-delta) + (+delta) = 0` visual jump on this frame.
    targetVal.set(nextTarget);

    if (!animating && lag > maxLag) {
      const clampedStart = nextTarget - maxLag;
      currentVal.set(clampedStart);
      launchSpring(nextTarget, clampedStart, 0, enterSpring, 0);
      return;
    }

    if (animating && lag > maxLag) {
      const clampedStart = nextTarget - maxLag;
      currentVal.set(clampedStart);
      launchSpring(nextTarget, clampedStart, prev.vel, enterSpring, prev.vel);
      return;
    }

    if (!animating && frozenShift > EPSILON) {
      const fromPos = target - frozenShift;
      currentVal.set(fromPos);
      launchSpring(nextTarget, fromPos, 0, enterSpring, 0);
      return;
    }

    // Retargeting without passing `velocity` lets NSH's native animation graph keep
    // exact UI-thread position, velocity, and `last_step` timestamp continuously.
    launchSpring(nextTarget, prev.pos, prev.vel, enterSpring);
  }

  function followShrink(delta: number, nextEnd: number, viewportHeight: number, list: ListRef | undefined): void {
    const end = Math.max(0, nextEnd);
    noteProgrammatic(end);
    list?.scrollToOffset({ offset: end, animated: false });

    if (reduceMotion() || delta <= EPSILON) {
      snap();
      return;
    }

    // Bound negative visual shift strictly under `MIN_OVERSCAN` so bottom rows stay mounted.
    const maxLag = maxFollowLagForViewport(viewportHeight);
    const bounded = Math.min(delta, maxLag);
    const prev = sampleCurrent();
    const nextTarget = target - bounded;

    targetVal.set(nextTarget);
    if (!animating) {
      currentVal.set(target);
      launchSpring(nextTarget, target, 0, exitSpring, 0);
      return;
    }
    launchSpring(nextTarget, prev.pos, prev.vel, exitSpring);
  }

  function jumpToBottom(
    fromOffset: number,
    toEnd: number,
    viewportHeight: number,
    list: ListRef | undefined,
  ): void {
    const end = Math.max(0, toEnd);
    const distance = end - Math.max(0, fromOffset);
    noteProgrammatic("end");
    list?.scrollToEnd({ animated: false });

    if (reduceMotion() || distance <= EPSILON) {
      snap();
      return;
    }

    const glide = computeBoundedGlideDistance(distance, viewportHeight);
    if (glide <= EPSILON) {
      snap();
      return;
    }

    settlingJumpToEnd = true;
    targetVal.set(glide);
    currentVal.set(0);
    launchSpring(glide, 0, 0, enterSpring, 0);
  }

  function onUserScroll(upDelta: number): void {
    pendingProgrammatic = null;
    settlingJumpToEnd = false;
    const rem = currentShift();
    if (!animating && Math.abs(rem) <= EPSILON) {
      return;
    }

    generation += 1;
    if (activeAnim) {
      activeAnim.stop();
      activeAnim = null;
    }
    animating = false;

    // Absorb any remaining downward visual lag into the user's upward scroll so the
    // visible rows never lurch backwards and user wheel/drag momentum is never interrupted.
    const remNext = upDelta > 0 && rem > 0 ? Math.max(0, rem - upDelta) : 0;
    if (remNext <= EPSILON) {
      resetToZero();
      return;
    }
    target = remNext;
    startPos = 0;
    startVel = 0;
    frozenShift = remNext;
    targetVal.set(remNext);
    currentVal.set(0);
  }

  function onDragStart(): void {
    pendingProgrammatic = null;
    settlingJumpToEnd = false;
    const rem = currentShift();
    if (!animating && Math.abs(rem) <= EPSILON) return;
    generation += 1;
    if (activeAnim) {
      activeAnim.stop();
      activeAnim = null;
    }
    animating = false;
    if (rem <= EPSILON) {
      resetToZero();
      return;
    }
    target = rem;
    startPos = 0;
    startVel = 0;
    frozenShift = rem;
    targetVal.set(rem);
    currentVal.set(0);
  }

  function onScrollEnd(): void {
    if (!animating && Math.abs(frozenShift) > EPSILON) {
      snap();
    }
  }

  function onDetach(): void {
    pendingProgrammatic = null;
    settlingJumpToEnd = false;
    if (animating || Math.abs(frozenShift) > EPSILON) {
      snap();
    }
  }

  async function readShiftY(): Promise<number> {
    const [t, c] = await Promise.all([targetVal.getValue(), currentVal.getValue()]);
    return t - c;
  }

  function dispose(): void {
    generation += 1;
    if (activeAnim) {
      activeAnim.stop();
      activeAnim = null;
    }
    animating = false;
    settlingJumpToEnd = false;
    pendingProgrammatic = null;
  }

  return {
    shiftY,
    followGrowth,
    followShrink,
    jumpToBottom,
    snap,
    noteProgrammatic,
    isSettlingJumpToEnd,
    consumeProgrammatic,
    onUserScroll,
    onDragStart,
    onScrollEnd,
    onDetach,
    readShiftY,
    dispose,
  };
}
