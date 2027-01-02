import { token } from "nsh";
import { describe, expect, test } from "nsh/test";

import { overlayBackdropSurface } from "@/theme/surface-gate";
import { applyMaterialSeedPreset, applyThemeById, initThemeBus } from "@/theme/theme-bus";

import {
  menuEdgeMask,
  resolveScrollEdgeSurface,
  scrollEdgeInset,
  scrollEdgeMask,
  scrollEdgeRun,
} from "./scroll-edge-fade";

describe("scroll-edge-fade", () => {
  test("the fade past the chrome shrinks with a short view", () => {
    expect(scrollEdgeRun(40, undefined)).toBe(40);
    expect(scrollEdgeRun(40, 900)).toBe(40);
    expect(scrollEdgeRun(40, 400)).toBe(20);
    expect(scrollEdgeRun(40, 120)).toBe(12);
  });

  test("the fade begins at the message box, or above the cards over it", () => {
    expect(scrollEdgeInset(160, 112, false)).toBe(112);
    expect(scrollEdgeInset(160, 112, true)).toBe(160);
    expect(scrollEdgeInset(100, 112, false)).toBe(100);
  });

  test("a menu's list dissolves only on the sides it goes on", () => {
    const at = (top: boolean, bottom: boolean, height = 200) =>
      menuEdgeMask({ atTop: () => top, atBottom: () => bottom, height: () => height }, true);
    expect(at(true, true)).toEqual({});
    expect(at(false, false, 0)).toEqual({});
    expect(at(true, false).maskImage).toBe(
      "linear-gradient(to bottom, black 0px, black 184px, transparent 200px)",
    );
    expect(at(false, true).maskImage).toBe(
      "linear-gradient(to bottom, transparent 0px, black 16px, black 200px)",
    );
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

  test("menu surfaceToken uses overlayBackdropSurface on desktop and popover on mobile, while popover stays solid popover", () => {
    initThemeBus();
    try {
      applyMaterialSeedPreset("material-seed-indigo", false);
      const desktopMenu = resolveScrollEdgeSurface("menu", false);
      const desktopPopover = resolveScrollEdgeSurface("popover", false);
      const mobileMenu = resolveScrollEdgeSurface("menu", true);

      expect(desktopMenu).toBe(String(overlayBackdropSurface().style.backgroundColor));
      expect(desktopPopover).toBe(String(token("popover")));
      expect(mobileMenu).toBe(String(token("popover")));
      expect(desktopMenu).not.toBe(desktopPopover);
    } finally {
      applyThemeById("ait-quiet-default");
    }
  });
});
