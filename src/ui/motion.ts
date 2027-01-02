// Single source of truth for Ait UI motion tiers, curves, springs, and native animation helpers.
// Business components import named presets/helpers from here and never hardcode durations or curves.
// All motion runs natively on NSH's UI thread (`LayoutAnimation`, `ViewRef.animateLayout`,
// `sharedTransition`, `Animated`, `transition-*`) and honors `reduceMotion()`.

import type {
  AnimatedValue,
  CompositeAnimation,
  Easing as NshEasing,
  LayoutAnimationAnimation,
  LayoutAnimationConfig,
  ViewRef,
  ViewStyle,
} from "nsh";
import { Animated, Easing, LayoutAnimation, reduceMotion } from "nsh";

export type MotionTier = "quick" | "standard" | "layout";
export type MotionDirection = "enter" | "exit";

export interface SpringSpec {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export interface MotionTimingSpec {
  readonly duration: Readonly<Record<MotionDirection, number>>;
  readonly bezier: readonly [number, number, number, number];
  readonly cssEasing: `cubic-bezier(${string})`;
  readonly easing: NshEasing;
}

export interface LayoutMotionSpec {
  /** Nominal perceived durations in ms (used for progress sampling and docs). */
  readonly duration: Readonly<Record<MotionDirection, number>>;
  /**
   * Settle durations in ms where the critically damped spring is >99.6% complete (<1px delta),
   * used for post-animation cleanup (unmounting/hiding) so there is never an end-snap.
   */
  readonly settleDuration: Readonly<Record<MotionDirection, number>>;
  /**
   * Critically damped springs (ζ = damping / (2 * sqrt(stiffness * mass)) >= 1.0):
   * zero overshoot, exit faster than enter, velocity carried smoothly on mid-flight reversal.
   */
  readonly spring: Readonly<Record<MotionDirection, SpringSpec>>;
  readonly bezier: readonly [number, number, number, number];
  readonly cssEasing: `cubic-bezier(${string})`;
  readonly easing: NshEasing;
}

/**
 * Named motion tiers for the entire application:
 * - `quick` (130ms enter / 100ms exit): hover, press, icon swaps, badges, small tooltips.
 * - `standard` (220ms enter / 170ms exit, ease-out): menus/popovers, collapse/expand, tab add/remove.
 * - `layout` (~300ms enter / ~240ms exit, critically damped spring): sidebar, right/bottom docks,
 *   pane maximize/restore, split add/remove, fullscreen chrome transitions.
 * - `reduced` (100ms opacity fade): fallback when system `reduceMotion()` is enabled.
 */
export const MOTION = Object.freeze({
  quick: Object.freeze({
    duration: Object.freeze({ enter: 130, exit: 100 }),
    bezier: Object.freeze([0.2, 0, 0, 1] as const),
    cssEasing: "cubic-bezier(0.2, 0, 0, 1)" as const,
    easing: Easing.out(Easing.cubic),
  }) satisfies MotionTimingSpec,

  standard: Object.freeze({
    duration: Object.freeze({ enter: 220, exit: 170 }),
    bezier: Object.freeze([0.2, 0, 0, 1] as const),
    cssEasing: "cubic-bezier(0.2, 0, 0, 1)" as const,
    easing: Easing.out(Easing.cubic),
  }) satisfies MotionTimingSpec,

  layout: Object.freeze({
    duration: Object.freeze({ enter: 300, exit: 240 }),
    settleDuration: Object.freeze({ enter: 360, exit: 300 }),
    spring: Object.freeze({
      // ζ = 42 / (2 * sqrt(440)) = 1.001 (critically damped, zero overshoot, ~300ms perceived)
      enter: Object.freeze({ stiffness: 440, damping: 42, mass: 1 }),
      // ζ = 52 / (2 * sqrt(660)) = 1.012 (critically damped, zero overshoot, ~240ms perceived)
      exit: Object.freeze({ stiffness: 660, damping: 52, mass: 1 }),
    }),
    bezier: Object.freeze([0.2, 0, 0, 1] as const),
    cssEasing: "cubic-bezier(0.2, 0, 0, 1)" as const,
    easing: Easing.out(Easing.cubic),
  }) satisfies LayoutMotionSpec,

  reduced: Object.freeze({
    duration: 100,
    easing: Easing.out(Easing.quad),
  }),
});

/** Damping ratio ζ = c / (2 * sqrt(k * m)); >= 1 guarantees zero bounce. */
export function springDampingRatio(spec: SpringSpec): number {
  return spec.damping / (2 * Math.sqrt(spec.stiffness * spec.mass));
}

/** Nominal duration (ms) for a tier and direction, respecting `reduceMotion()`. */
export function motionDuration(
  tier: MotionTier,
  direction: MotionDirection = "enter",
  reduced = reduceMotion(),
): number {
  if (reduced) return MOTION.reduced.duration;
  return MOTION[tier].duration[direction];
}

/** Settle duration (ms) where `layout` spring is >99.6% complete (<1px delta). */
export function layoutSettleDuration(
  direction: MotionDirection = "enter",
  reduced = reduceMotion(),
): number {
  if (reduced) return MOTION.reduced.duration;
  return MOTION.layout.settleDuration[direction];
}

/** Critically damped spring parameters for `layout` transitions. */
export function layoutSpring(direction: MotionDirection = "enter"): SpringSpec {
  return MOTION.layout.spring[direction];
}

/** NSH `LayoutAnimationAnimation` phase for `ViewRef.animateLayout` or `sharedTransition`. */
export function layoutPhase(
  tier: "standard" | "layout",
  direction: MotionDirection = "enter",
): LayoutAnimationAnimation {
  if (tier === "layout") {
    const spring = MOTION.layout.spring[direction];
    return {
      type: "spring",
      stiffness: spring.stiffness,
      damping: spring.damping,
      mass: spring.mass,
    };
  }
  const [x1, y1, x2, y2] = MOTION.standard.bezier;
  return {
    type: "bezier",
    duration: MOTION.standard.duration[direction],
    bezier: [x1, y1, x2, y2],
  };
}

/** Full `LayoutAnimationConfig` for `LayoutAnimation.configureNext`. */
export function layoutAnimationConfig(
  tier: "standard" | "layout",
  direction: MotionDirection = "enter",
  options?: { readonly includeCreateDelete?: boolean },
): LayoutAnimationConfig {
  const duration = MOTION[tier].duration[direction];
  const update = layoutPhase(tier, direction);
  if (!options?.includeCreateDelete) {
    return { duration, update };
  }
  const fade: LayoutAnimationAnimation = {
    type: "easeOut",
    property: "opacity",
    duration: direction === "exit" ? MOTION.quick.duration.exit : MOTION.standard.duration.enter,
  };
  return {
    duration,
    update,
    create: fade,
    delete: { ...fade, duration: MOTION.quick.duration.exit },
  };
}

/** `sharedTransition` prop value for `sharedElement` / `sharedBounds`, or `null` under reduced motion. */
export function sharedLayoutTransition(
  direction: MotionDirection = "enter",
): LayoutAnimationAnimation | null {
  if (reduceMotion()) return null;
  return layoutPhase("layout", direction);
}

/**
 * Triggers a scoped native layout animation on `node` for the current commit.
 * Automatically no-ops when `reduceMotion()` is enabled or `node` is unset.
 */
export function animateViewLayout(
  node: ViewRef | null | undefined,
  tier: "standard" | "layout" = "layout",
  direction: MotionDirection = "enter",
): void {
  if (!node || reduceMotion()) return;
  node.animateLayout(layoutPhase(tier, direction));
}

/**
 * Triggers a commit-wide native `LayoutAnimation.configureNext`.
 * Prefer `animateViewLayout` whenever a specific container ref is available so unrelated commits
 * (such as streaming tokens) are never animated.
 */
export function animateLayoutNext(
  tier: "standard" | "layout" = "layout",
  direction: MotionDirection = "enter",
  options?: { readonly includeCreateDelete?: boolean; readonly onEnd?: () => void },
): void {
  if (reduceMotion()) {
    options?.onEnd?.();
    return;
  }
  LayoutAnimation.configureNext(layoutAnimationConfig(tier, direction, options), options?.onEnd);
}

/**
 * Runs a native critically-damped spring on `value` toward `toValue`.
 * Under `reduceMotion()`, snaps immediately (no displacement/scale motion) and returns `null`.
 */
export function animateSpring(
  value: AnimatedValue,
  toValue: number,
  direction: MotionDirection = "enter",
): CompositeAnimation | null {
  if (reduceMotion()) {
    value.set(toValue);
    return null;
  }
  const anim = Animated.spring(value, {
    ...MOTION.layout.spring[direction],
    toValue,
  });
  void anim.start();
  return anim;
}

/**
 * Runs a native opacity / timing animation on `value` toward `toValue`.
 * Under `reduceMotion()`, uses the short 100ms fade duration (`MOTION.reduced.duration`).
 */
export function animateFade(
  value: AnimatedValue,
  toValue: number,
  tier: MotionTier = "standard",
  direction: MotionDirection = "enter",
): CompositeAnimation {
  const reduced = reduceMotion();
  const anim = Animated.timing(value, {
    toValue,
    duration: reduced ? MOTION.reduced.duration : MOTION[tier].duration[direction],
    easing: reduced ? MOTION.reduced.easing : MOTION[tier].easing,
  });
  void anim.start();
  return anim;
}

/** Native CSS transition style props for `property` (e.g. `"border-radius"`, `"opacity"`, `"colors"`). */
export function transitionStyle(
  property: string,
  tier: MotionTier = "quick",
  direction: MotionDirection = "enter",
): Pick<ViewStyle, "transitionProperty" | "transitionDuration" | "transitionTimingFunction"> {
  if (reduceMotion()) {
    if (property === "opacity") {
      return {
        transitionProperty: "opacity",
        transitionDuration: MOTION.reduced.duration,
        transitionTimingFunction: "ease-out",
      };
    }
    return {
      transitionProperty: "none",
      transitionDuration: 0,
    };
  }
  return {
    transitionProperty: property,
    transitionDuration: MOTION[tier].duration[direction],
    transitionTimingFunction: MOTION[tier].cssEasing,
  };
}

/**
 * Pure critically-damped step response `p(t)` in `[0, 1]` for `t` in ms, matching `layoutSpring`.
 * Useful for deterministic progress assertions and multi-frame capture scrubbing.
 */
export function sampleLayoutProgress(tMs: number, direction: MotionDirection = "enter"): number {
  if (tMs <= 0) return 0;
  const { stiffness, damping, mass } = MOTION.layout.spring[direction];
  const t = tMs / 1000;
  const wn = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta >= 1) {
    const r1 = -wn * (zeta - Math.sqrt(Math.max(0, zeta * zeta - 1)));
    const r2 = -wn * (zeta + Math.sqrt(Math.max(0, zeta * zeta - 1)));
    if (Math.abs(r1 - r2) < 1e-4) {
      return Math.min(1, Math.max(0, 1 - (1 + wn * t) * Math.exp(-wn * t)));
    }
    const c1 = r2 / (r2 - r1);
    const c2 = -r1 / (r2 - r1);
    return Math.min(1, Math.max(0, 1 - (c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t))));
  }
  const wd = wn * Math.sqrt(1 - zeta * zeta);
  return Math.min(
    1,
    Math.max(
      0,
      1 - Math.exp(-zeta * wn * t) * (Math.cos(wd * t) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * t)),
    ),
  );
}
