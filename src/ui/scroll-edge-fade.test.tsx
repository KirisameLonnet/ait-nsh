import { describe, expect, test } from "nsh/test";

import { scrollEdgeMask } from "./scroll-edge-fade";

describe("scroll-edge-fade", () => {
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
