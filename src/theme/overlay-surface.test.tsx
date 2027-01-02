import { describe, expect, test } from "nsh/test";

import {
  computeBackdropTint,
  computeOverlayTint,
  computeFloatingChromeSurface,
  computeOverlayBackdropSurface,
  computeThemeSurfacesFor,
  modalSurfaceStyle,
  PANE_TINT,
} from "./surface-gate";

const GHOSTTY_SIDEBAR = "#2d3139";

describe("one base under the window and its menus", () => {
  test("where nothing blurs, menus are the window base's own color", () => {
    for (const [os, version] of [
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

  test("a menu and a card in the window are frosted: a thin tint over their own material", () => {
    for (const version of ["15.5", "26.0"]) {
      const ctx = { os: "macos", version, dark: true, sidebarColor: GHOSTTY_SIDEBAR } as const;
      const menu = computeOverlayBackdropSurface(ctx);
      const card = computeFloatingChromeSurface(ctx, "popover");
      expect(menu.style.backgroundColor).toBe(computeOverlayTint(true, GHOSTTY_SIDEBAR, false));
      expect(card.style.backgroundColor).toBe(menu.style.backgroundColor);
      expect(menu.style.backgroundColor).not.toBe(computeBackdropTint(true, GHOSTTY_SIDEBAR, false));
    }
    // A card in the window must not blur what is behind the window: it would look through it.
    const card = computeFloatingChromeSurface({ os: "macos", version: "15.5", dark: true }, "popover");
    expect(card.platformProps.macos?.backdrop.blending).toBe("withinWindow");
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

  test("dialogs stay solid and flat Linux overlays draw no border unless high contrast is enabled", () => {
    expect(modalSurfaceStyle().backgroundColor).toBeTruthy();
    for (const version of ["15.5", "26.0"]) {
      const surfaces = computeThemeSurfacesFor("macos", version);
      expect(surfaces?.modal?.material).toBeNull();
      expect(surfaces?.overlay?.material).toBeTruthy();
    }
    const linuxSurfaces = computeThemeSurfacesFor("linux", "6");
    expect(linuxSurfaces?.overlay?.border).toBe("transparent");
    expect(linuxSurfaces?.overlay?.light?.border).toBe("transparent");
    expect(linuxSurfaces?.overlay?.dark?.border).toBe("transparent");
    expect(computeOverlayBackdropSurface({ os: "linux", version: "6", dark: true }).style.borderWidth).toBe(0);

    const linuxHighContrast = computeThemeSurfacesFor("linux", "6", { highContrast: true });
    expect(linuxHighContrast?.overlay?.border).toBe("border");
  });
});
