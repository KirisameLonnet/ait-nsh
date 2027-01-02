import { describe, expect, test } from "nsh/test";

import {
  layoutPhase,
  layoutSettleDuration,
  MOTION,
  springDampingRatio,
} from "./motion";

describe("motion single-source presets", () => {
  test("defines quick, standard, layout, and reduced tiers with exit faster than enter", () => {
    expect(MOTION.quick.duration.enter).toBeGreaterThanOrEqual(120);
    expect(MOTION.quick.duration.enter).toBeLessThanOrEqual(140);
    expect(MOTION.quick.duration.exit).toBeLessThan(MOTION.quick.duration.enter);

    expect(MOTION.standard.duration.enter).toBeGreaterThanOrEqual(200);
    expect(MOTION.standard.duration.enter).toBeLessThanOrEqual(240);
    expect(MOTION.standard.duration.exit).toBeLessThan(MOTION.standard.duration.enter);

    expect(MOTION.layout.duration.enter).toBeGreaterThanOrEqual(260);
    expect(MOTION.layout.duration.enter).toBeLessThanOrEqual(320);
    expect(MOTION.layout.duration.exit).toBeLessThan(MOTION.layout.duration.enter);

    expect(MOTION.reduced.duration).toBe(100);
    expect(layoutSettleDuration("exit", true)).toBe(100);
    expect(layoutSettleDuration("exit", false)).toBeGreaterThan(MOTION.layout.duration.exit);
  });

  test("layout springs are critically damped (zeta >= 1.0) with exit faster than enter", () => {
    const enterZeta = springDampingRatio(MOTION.layout.spring.enter);
    const exitZeta = springDampingRatio(MOTION.layout.spring.exit);
    expect(enterZeta).toBeGreaterThanOrEqual(1.0);
    expect(enterZeta).toBeLessThan(1.08);
    expect(exitZeta).toBeGreaterThanOrEqual(1.0);
    expect(exitZeta).toBeLessThan(1.08);
    expect(MOTION.layout.spring.exit.stiffness).toBeGreaterThan(MOTION.layout.spring.enter.stiffness);
  });

  test("builds native layout phases for layout springs and standard bezier curves", () => {
    expect(layoutPhase("layout", "enter")).toEqual({
      type: "spring",
      ...MOTION.layout.spring.enter,
    });
    expect(layoutPhase("standard", "exit")).toEqual({
      type: "bezier",
      duration: MOTION.standard.duration.exit,
      bezier: [...MOTION.standard.bezier],
    });
  });
});
