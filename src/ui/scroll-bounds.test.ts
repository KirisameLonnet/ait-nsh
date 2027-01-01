import { describe, expect, test } from "nsh/test";

import { computeScrollEdgeState } from "./scroll-bounds";

describe("scroll edge bounds", () => {
  test("reports both edges reached when content fits or dimensions are zero", () => {
    expect(computeScrollEdgeState(0, 0, 0)).toEqual({ canScroll: false, atTop: true, atBottom: true });
    expect(computeScrollEdgeState(0, 400, 320)).toEqual({ canScroll: false, atTop: true, atBottom: true });
    expect(computeScrollEdgeState(0, 400, 401)).toEqual({ canScroll: false, atTop: true, atBottom: true });
  });

  test("tracks top, middle, and bottom positions when content overflows", () => {
    expect(computeScrollEdgeState(0, 400, 1000)).toEqual({ canScroll: true, atTop: true, atBottom: false });
    expect(computeScrollEdgeState(2, 400, 1000)).toEqual({ canScroll: true, atTop: true, atBottom: false });
    expect(computeScrollEdgeState(250, 400, 1000)).toEqual({ canScroll: true, atTop: false, atBottom: false });
    expect(computeScrollEdgeState(599, 400, 1000)).toEqual({ canScroll: true, atTop: false, atBottom: true });
    expect(computeScrollEdgeState(600, 400, 1000)).toEqual({ canScroll: true, atTop: false, atBottom: true });
  });
});
