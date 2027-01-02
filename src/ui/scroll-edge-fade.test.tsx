import { describe, expect, test } from "nsh/test";

import { scrollEdgeMask, scrollEdgeRun } from "./scroll-edge-fade";

describe("scroll-edge-fade", () => {
  test("the fade past the chrome shrinks with a short view", () => {
    expect(scrollEdgeRun(40, undefined)).toBe(40);
    expect(scrollEdgeRun(40, 900)).toBe(40);
    expect(scrollEdgeRun(40, 400)).toBe(20);
    expect(scrollEdgeRun(40, 120)).toBe(12);
  });

  test("scrollEdgeMask dissolves top and bottom bands cleanly", () => {
    expect(scrollEdgeMask(600, 0, 0)).toBeUndefined();
    expect(scrollEdgeMask(0, 44, 48)).toBeUndefined();
    expect(scrollEdgeMask(600, 44, 48)).toBe(
      "linear-gradient(to bottom, transparent 0px, rgba(0, 0, 0, 0.12) 44px, black 76px, black 512px, rgba(0, 0, 0, 0.12) 552px, transparent 600px)",
    );
    expect(scrollEdgeMask(600, 44, 0)).toBe(
      "linear-gradient(to bottom, transparent 0px, rgba(0, 0, 0, 0.12) 44px, black 76px, black 600px)",
    );
    expect(scrollEdgeMask(600, 0, 48)).toBe(
      "linear-gradient(to bottom, black 0px, black 512px, rgba(0, 0, 0, 0.12) 552px, transparent 600px)",
    );
  });
});
