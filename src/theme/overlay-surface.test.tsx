import { describe, expect, test } from "nsh/test";

import {
  computeBackdropTint,
  computeFloatingChromeSurface,
  computeOverlayBackdropSurface,
  computeThemeSurfacesFor,
  modalSurfaceStyle,
  PANE_TINT,
} from "./surface-gate";

const GHOSTTY_SIDEBAR = "#2d3139";

describe("one base under the window and its menus", () => {
  test("menus take the window base's own tint on every desktop system", () => {
    for (const [os, version] of [
      ["macos", "15.5"],
      ["macos", "26.0"],
      ["windows", "11"],
      ["linux", "6"],
    ] as const) {
      for (const dark of [true, false]) {
        const ctx = { os, version, dark, sidebarColor: GHOSTTY_SIDEBAR };
        const base = computeFloatingChromeSurface(ctx, "window-backdrop").style.backgroundColor;
        expect(base).toBeTruthy();
        expect(computeOverlayBackdropSurface(ctx).style.backgroundColor).toBe(base);
      }
    }
  });

  test("the default theme keeps its approved tint, other palettes tint with their own color", () => {
    expect(computeBackdropTint(true, "#19191b", false)).toBe(PANE_TINT.dark);
    expect(computeBackdropTint(false, "#FAFAFA", false)).toBe(PANE_TINT.light);
    expect(computeBackdropTint(true, GHOSTTY_SIDEBAR, false)).not.toBe(PANE_TINT.dark);
  });

  test("reduced transparency and high contrast make the base solid", () => {
    for (const preference of [{ reducedTransparency: true }, { highContrast: true }]) {
      const ctx = { os: "macos", version: "26.0", dark: true, sidebarColor: GHOSTTY_SIDEBAR, ...preference } as const;
      expect(computeFloatingChromeSurface(ctx, "window-backdrop").style.backgroundColor).toBe(GHOSTTY_SIDEBAR);
      expect(computeOverlayBackdropSurface(ctx).style.backgroundColor).toBe(GHOSTTY_SIDEBAR);
    }
  });

  test("dialogs stay solid", () => {
    expect(modalSurfaceStyle().backgroundColor).toBeTruthy();
    for (const version of ["15.5", "26.0"]) {
      const surfaces = computeThemeSurfacesFor("macos", version);
      expect(surfaces?.modal?.material).toBeNull();
      expect(surfaces?.overlay?.material).toBeTruthy();
    }
  });
});
