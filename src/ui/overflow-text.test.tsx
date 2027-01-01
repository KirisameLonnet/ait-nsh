import { describe, expect, test } from "nsh/test";

import {
  marqueeDurationMs,
  overflowDistance,
  overflowEdgeGradient,
  overflowMaskGradient,
  shouldRunMarquee,
} from "./overflow-text";

describe("overflow-text helpers", () => {
  test("computes overflow distance only when content exceeds container", () => {
    expect(overflowDistance(120, 180)).toBe(0);
    expect(overflowDistance(180, 180)).toBe(0);
    expect(overflowDistance(205.2, 180)).toBe(26);
    expect(overflowDistance(200, 0)).toBe(0);
  });

  test("clamps marquee duration and respects reduceMotion / toggle", () => {
    expect(marqueeDurationMs(0)).toBe(0);
    expect(marqueeDurationMs(10, 36)).toBe(900);
    expect(marqueeDurationMs(1000, 36)).toBe(12_000);
    expect(marqueeDurationMs(72, 36)).toBe(2000);

    expect(shouldRunMarquee(18, true, false)).toBe(true);
    expect(shouldRunMarquee(2, true, false)).toBe(false);
    expect(shouldRunMarquee(18, false, false)).toBe(false);
    expect(shouldRunMarquee(18, true, true)).toBe(false);
  });

  test("builds alpha mask and flat edge fade gradients", () => {
    expect(overflowMaskGradient(18, false, false)).toBe("none");
    expect(overflowMaskGradient(18, false, true)).toBe(
      "linear-gradient(to right, black 0px, black calc(100% - 18px), transparent 100%)",
    );
    expect(overflowMaskGradient(18, true, true)).toBe(
      "linear-gradient(to right, transparent 0px, black 18px, black calc(100% - 18px), transparent 100%)",
    );
    expect(overflowEdgeGradient("#18181bff", "end")).toBe(
      "linear-gradient(to left, #18181bff 0px, #18181b00 100%)",
    );
    expect(overflowEdgeGradient("#ffffff", "start")).toBe(
      "linear-gradient(to right, #ffffff 0px, #ffffff00 100%)",
    );
  });
});
