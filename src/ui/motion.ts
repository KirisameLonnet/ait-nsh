// Single source of truth for Ait UI motion tiers, springs, and native UI-thread helpers.

import type { AnimatedValue, CompositeAnimation, Easing as NshEasing, LayoutAnimationAnimation, ViewRef } from "nsh";
import { Animated, Easing, reduceMotion } from "nsh";

export type MotionTier = "quick" | "standard" | "layout";
export type MotionDirection = "enter" | "exit";

export interface SpringSpec {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export const MOTION = Object.freeze({
  quick: Object.freeze({
    duration: Object.freeze({ enter: 130, exit: 100 }),
    bezier: Object.freeze([0.2, 0, 0, 1] as const),
    easing: Easing.out(Easing.cubic) as NshEasing,
  }),
  standard: Object.freeze({
    duration: Object.freeze({ enter: 220, exit: 170 }),
    bezier: Object.freeze([0.2, 0, 0, 1] as const),
    easing: Easing.out(Easing.cubic) as NshEasing,
  }),
  layout: Object.freeze({
    duration: Object.freeze({ enter: 300, exit: 240 }),
    settleDuration: Object.freeze({ enter: 360, exit: 300 }),
    spring: Object.freeze({
      enter: Object.freeze({ stiffness: 440, damping: 42, mass: 1 }) satisfies SpringSpec,
      exit: Object.freeze({ stiffness: 660, damping: 52, mass: 1 }) satisfies SpringSpec,
    }),
    easing: Easing.out(Easing.cubic) as NshEasing,
  }),
  reduced: Object.freeze({
    duration: 100,
    easing: Easing.out(Easing.quad) as NshEasing,
  }),
});

export function springDampingRatio(spec: SpringSpec): number {
  return spec.damping / (2 * Math.sqrt(spec.stiffness * spec.mass));
}

export function layoutSettleDuration(direction: MotionDirection = "enter", reduced = reduceMotion()): number {
  return reduced ? MOTION.reduced.duration : MOTION.layout.settleDuration[direction];
}

export function layoutPhase(tier: "standard" | "layout", direction: MotionDirection = "enter"): LayoutAnimationAnimation {
  if (tier === "layout") return { type: "spring", ...MOTION.layout.spring[direction] };
  return { type: "bezier", duration: MOTION.standard.duration[direction], bezier: [...MOTION.standard.bezier] };
}

export function animateViewLayout(
  node: ViewRef | null | undefined,
  tier: "standard" | "layout" = "layout",
  direction: MotionDirection = "enter",
): void {
  if (!node || reduceMotion()) return;
  node.animateLayout(layoutPhase(tier, direction));
}

export function animateSpring(
  value: AnimatedValue,
  toValue: number,
  direction: MotionDirection = "enter",
): CompositeAnimation | null {
  if (reduceMotion()) {
    value.set(toValue);
    return null;
  }
  const anim = Animated.spring(value, { ...MOTION.layout.spring[direction], toValue });
  void anim.start();
  return anim;
}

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
