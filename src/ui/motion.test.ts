import { describe, expect, test } from "nsh/test";

import {
  layoutAnimationConfig,
  layoutPhase,
  layoutSettleDuration,
  layoutSpring,
  MOTION,
  motionDuration,
  sampleLayoutProgress,
  springDampingRatio,
  transitionStyle,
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
    expect(motionDuration("layout", "enter", true)).toBe(100);
    expect(layoutSettleDuration("exit", false)).toBeGreaterThan(MOTION.layout.duration.exit);
  });

  test("layout springs are critically damped (zeta >= 1.0) with zero overshoot", () => {
    for (const dir of ["enter", "exit"] as const) {
      const spring = layoutSpring(dir);
      const zeta = springDampingRatio(spring);
      expect(zeta).toBeGreaterThanOrEqual(1.0);
      expect(zeta).toBeLessThan(1.08);

      let prev = 0;
      for (let t = 0; t <= 400; t += 16) {
        const p = sampleLayoutProgress(t, dir);
        expect(p).toBeGreaterThanOrEqual(prev - 1e-6);
        expect(p).toBeLessThanOrEqual(1.0);
        prev = p;
      }
      expect(sampleLayoutProgress(0, dir)).toBe(0);
      expect(sampleLayoutProgress(80, dir)).toBeGreaterThan(0.2);
      expect(sampleLayoutProgress(80, dir)).toBeLessThan(0.9);
      expect(sampleLayoutProgress(layoutSettleDuration(dir, false), dir)).toBeGreaterThan(0.99);
    }
    // Exit settles faster than enter at the same mid-flight timestamp.
    expect(sampleLayoutProgress(100, "exit")).toBeGreaterThan(sampleLayoutProgress(100, "enter"));
  });

  test("builds native layout phases, configs, and CSS transition styles", () => {
    expect(layoutPhase("layout", "enter")).toEqual({
      type: "spring",
      ...MOTION.layout.spring.enter,
    });
    expect(layoutPhase("standard", "exit")).toEqual({
      type: "bezier",
      duration: MOTION.standard.duration.exit,
      bezier: [...MOTION.standard.bezier],
    });
    const cfg = layoutAnimationConfig("layout", "enter", { includeCreateDelete: true });
    expect(cfg.duration).toBe(MOTION.layout.duration.enter);
    expect(cfg.create?.property).toBe("opacity");
    expect(cfg.delete?.duration).toBe(MOTION.quick.duration.exit);

    const style = transitionStyle("border-radius", "layout", "enter");
    expect(style.transitionProperty).toBe("border-radius");
    expect(style.transitionDuration).toBe(MOTION.layout.duration.enter);
  });
});
