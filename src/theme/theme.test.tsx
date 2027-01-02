import { token } from "nsh";
import { describe, expect, test } from "nsh/test";

import {
  AIT_THEME_METRICS,
  DESKTOP_TOKENS,
  designTokens,
  hitSlopFor,
  MOBILE_TOKENS,
  MOTION_TOKENS,
  resolveFormFactor,
} from "./design-tokens";
import {
  AIT_GRAYSCALE_TOKENS,
  auditCompiledThemeContrast,
  compositeOver,
  contrastRatio,
  GRAYSCALE_CONTRAST_TARGETS,
  lastThemeContrastWarning,
  MIN_BODY_TEXT_CONTRAST,
  MIN_PLACEHOLDER_TEXT_CONTRAST,
  MIN_SECONDARY_TEXT_CONTRAST,
  parseThemeColor,
  themeContrastWarnings,
} from "./grayscale-hierarchy";
import {
  AIT_DEFAULT_PRESET,
  BUILTIN_THEME_PRESETS,
  ELY_THEME_PRESETS,
  findBuiltinThemePreset,
} from "./presets";
import {
  computeFloatingChromeSurface,
  computeScrollEdgeFade,
  computeSolidReadingSurface,
  DESKTOP_EDGE_FADE_BOTTOM,
  DESKTOP_PANE_EDGE_FADE,
  edgeVeilGradient,
  MOBILE_EDGE_BLUR_RADIUS,
  MOBILE_EDGE_FADE_BOTTOM,
  MOBILE_EDGE_FADE_TOP,
  supportsBackdropFilter,
  supportsMaskImage,
  transparentOf,
  withAlpha,
  computeThemeSurfacesFor,
  overlaySurfaceStyle,
  parseMajorOsVersion,
  resolveSurfaceTier,
  supportsInteractiveGlassFor,
} from "./surface-gate";
import {
  activeThemeId,
  allThemePresets,
  appearanceMode,
  applyThemeById,
  applyThemePreset,
  compileThemeJson,
  customThemePresets,
  importCustomThemeJson,
  initThemeBus,
  parseRadiusPoints,
  removeCustomTheme,
  setAppearance,
} from "./theme-bus";

describe("surface-gate six-platform hard material split", () => {
  test("classifies Apple 26+, Apple legacy, and non-Apple tiers accurately", () => {
    expect(parseMajorOsVersion("26.0.1")).toBe(26);
    expect(parseMajorOsVersion("15.4")).toBe(15);
    expect(parseMajorOsVersion("")).toBe(0);

    expect(resolveSurfaceTier("macos", "26.0")).toBe("apple-liquid-glass");
    expect(resolveSurfaceTier("ios", "26.1")).toBe("apple-liquid-glass");
    expect(resolveSurfaceTier("macos", "15.5")).toBe("apple-frosted");
    expect(resolveSurfaceTier("ios", "18.2")).toBe("apple-frosted");

    for (const os of ["windows", "linux", "android", "web"]) {
      expect(resolveSurfaceTier(os, "26.0")).toBe("flat-crisp");
      expect(resolveSurfaceTier(os, "14.0")).toBe("flat-crisp");
    }

    expect(supportsInteractiveGlassFor("ios", "26.0")).toBe(true);
    expect(supportsInteractiveGlassFor("macos", "26.0")).toBe(false);
    expect(supportsInteractiveGlassFor("macos", "27.0")).toBe(true);
    expect(supportsInteractiveGlassFor("android", "36.0")).toBe(false);
  });

  test("enables native Liquid Glass + continuous corners + scroll refraction on Apple 26+", () => {
    const macHeader = computeFloatingChromeSurface(
      { os: "macos", version: "26.0", dark: true },
      "header",
    );
    expect(macHeader.tier).toBe("apple-liquid-glass");
    expect(macHeader.class).toBe("glass");
    expect(macHeader.style.glassEffect).toBe("regular");
    expect(macHeader.style.borderCurve).toBe("continuous");
    expect(macHeader.enablesScrollRefraction).toBe(true);

    const iosInteractive = computeFloatingChromeSurface(
      { os: "ios", version: "26.0", dark: false },
      "composer",
      { interactive: true, clear: true },
    );
    expect(iosInteractive.class).toBe("glass-clear");
    expect(iosInteractive.style.glassEffect).toBe("clear interactive");
    expect(iosInteractive.platformProps.ios?.backdropMaterial).toBe("regular");
    expect(iosInteractive.enablesScrollRefraction).toBe(true);
  });

  test("the sidebar is Liquid Glass on 26+ under the same tint, with no edge", () => {
    const sidebar = computeFloatingChromeSurface(
      { os: "macos", version: "26.0", dark: true },
      "sidebar",
    );
    expect(sidebar.style.glassEffect).toBe("regular");
    expect(sidebar.style.borderWidth).toBeUndefined();
    expect(sidebar.platformProps.macos).toBeUndefined();
    const older = computeFloatingChromeSurface(
      { os: "macos", version: "15.7", dark: true },
      "sidebar",
    );
    expect(older.style.backgroundColor).toBe(sidebar.style.backgroundColor);
  });

  test("falls back to native frosted backdrop on legacy Apple (macOS 15 / iOS 18)", () => {
    const macSidebar = computeFloatingChromeSurface(
      { os: "macos", version: "15.3", dark: true },
      "sidebar",
    );
    expect(macSidebar.tier).toBe("apple-frosted");
    expect(macSidebar.class).toBe("glass-none");
    expect(macSidebar.style.glassEffect).toBe("none");
    expect(macSidebar.style.borderCurve).toBe("continuous");
    expect(macSidebar.platformProps.macos?.backdrop.material).toBe("sidebar");
    // One sheet behind the window; the list scrolls under the chrome that floats on it.
    expect(macSidebar.platformProps.macos?.backdrop.blending).toBe("behindWindow");
    expect(macSidebar.style.borderWidth).toBeUndefined();
    expect(macSidebar.enablesScrollRefraction).toBe(true);

    const iosHeader = computeFloatingChromeSurface(
      { os: "ios", version: "18.1", dark: false },
      "header",
    );
    expect(iosHeader.tier).toBe("apple-frosted");
    expect(iosHeader.platformProps.ios?.backdropMaterial).toBe("regular");
    expect(iosHeader.enablesScrollRefraction).toBe(true);
  });

  test("forces flat glass-none + 1px borders and null materials on Android, Windows, Linux, Web", () => {
    for (const os of ["windows", "linux", "android", "web"]) {
      const composer = computeFloatingChromeSurface({ os, version: "14.0", dark: true }, "composer");
      expect(composer.tier).toBe("flat-crisp");
      expect(composer.class).toContain("glass-none");
      expect(composer.class).toContain("border-ait-divider");
      expect(composer.style.glassEffect).toBe("none");
      expect(composer.style.backdropFilter).toBeUndefined();
      expect(composer.platformProps.macos).toBeUndefined();
      expect(composer.platformProps.ios).toBeUndefined();
      expect(composer.enablesScrollRefraction).toBe(false);

      const themeSurfaces = computeThemeSurfacesFor(os, "14.0");
      expect(themeSurfaces?.chrome?.material).toBeNull();
      expect(themeSurfaces?.dock?.material).toBeNull();
      expect(themeSurfaces?.overlay?.material).toBeNull();
      expect(themeSurfaces?.modal?.material).toBeNull();
      expect(themeSurfaces?.hint?.material).toBeNull();
    }
  });

  test("header-bubble uses full border on flat-crisp (never border-b) and refracts on Apple", () => {
    const ios26 = computeFloatingChromeSurface(
      { os: "ios", version: "26.0", dark: true },
      "header-bubble",
      { interactive: true },
    );
    expect(ios26.tier).toBe("apple-liquid-glass");
    expect(ios26.style.glassEffect).toBe("regular interactive");
    expect(ios26.style.borderCurve).toBe("continuous");
    expect(ios26.enablesScrollRefraction).toBe(true);

    const ios18 = computeFloatingChromeSurface(
      { os: "ios", version: "18.2", dark: false },
      "header-bubble",
    );
    expect(ios18.tier).toBe("apple-frosted");
    expect(ios18.platformProps.ios?.backdropMaterial).toBe("thin");
    expect(ios18.enablesScrollRefraction).toBe(true);

    for (const os of ["android", "linux", "windows", "web"]) {
      const flat = computeFloatingChromeSurface({ os, version: "14.0", dark: true }, "header-bubble");
      expect(flat.tier).toBe("flat-crisp");
      expect(flat.class).toContain("glass-none");
      expect(flat.class).toContain("bg-card");
      expect(flat.class).toContain("border border-ait-divider");
      expect(flat.class).not.toContain("border-b");
      expect(flat.style.backdropFilter).toBeUndefined();
      expect(flat.enablesScrollRefraction).toBe(false);
    }
  });

  test("scroll edge fade converges to screen edge by backdropFilter capability", () => {
    for (const os of ["ios", "macos", "android", "web"]) {
      expect(supportsBackdropFilter(os)).toBe(true);
      expect(supportsMaskImage(os)).toBe(true);
      expect(computeScrollEdgeFade({ os, version: "26.0" }, "top", "mobile")).toEqual({
        kind: "progressive-blur",
        extension: MOBILE_EDGE_FADE_TOP,
        blur: MOBILE_EDGE_BLUR_RADIUS,
      });
      expect(computeScrollEdgeFade({ os, version: "18.0" }, "bottom", "mobile")).toEqual({
        kind: "progressive-blur",
        extension: MOBILE_EDGE_FADE_BOTTOM,
        blur: MOBILE_EDGE_BLUR_RADIUS,
      });
    }
    expect(supportsBackdropFilter("linux")).toBe(false);
    expect(supportsMaskImage("linux")).toBe(false);
    expect(computeScrollEdgeFade({ os: "linux", version: "6.0" }, "top", "mobile")).toEqual({
      kind: "linear-fade",
      extension: MOBILE_EDGE_FADE_TOP,
      blur: 0,
    });
    expect(computeScrollEdgeFade({ os: "linux", version: "6.0" }, "bottom", "mobile")).toEqual({
      kind: "linear-fade",
      extension: MOBILE_EDGE_FADE_BOTTOM,
      blur: 0,
    });
    // Desktop: non-floating keeps hairline bottom fade; a floating edge is a pane's
    // short fade unless it asks for native blur; `blur: false` is a long fade (chat top edge).
    for (const os of ["macos", "windows", "linux", "web"]) {
      expect(computeScrollEdgeFade({ os, version: "26.0" }, "top", "desktop")).toEqual({
        kind: "none",
        extension: 0,
        blur: 0,
      });
      expect(computeScrollEdgeFade({ os, version: "26.0" }, "bottom", "desktop")).toEqual({
        kind: "linear-fade",
        extension: DESKTOP_EDGE_FADE_BOTTOM,
        blur: 0,
      });
      expect(
        computeScrollEdgeFade({ os, version: "26.0" }, "top", "desktop", {
          floating: true,
          blur: false,
        }),
      ).toEqual({
        kind: "linear-fade",
        extension: MOBILE_EDGE_FADE_TOP,
        blur: 0,
      });
      expect(
        computeScrollEdgeFade({ os, version: "26.0" }, "bottom", "desktop", { floating: true }),
      ).toEqual({ kind: "linear-fade", extension: DESKTOP_PANE_EDGE_FADE, blur: 0 });
      expect(
        computeScrollEdgeFade({ os, version: "26.0" }, "bottom", "desktop", {
          floating: true,
          blur: true,
        }),
      ).toEqual(
        supportsBackdropFilter(os)
          ? {
              kind: "progressive-blur",
              extension: MOBILE_EDGE_FADE_BOTTOM,
              blur: MOBILE_EDGE_BLUR_RADIUS,
            }
          : {
              kind: "linear-fade",
              extension: MOBILE_EDGE_FADE_BOTTOM,
              blur: 0,
            },
      );
    }
    expect(transparentOf("#18181bff")).toBe("#18181b00");
    expect(transparentOf("#ffffff")).toBe("#ffffff00");
    expect(withAlpha("#18181bff", 0.85)).toBe("#18181bd9");
    expect(edgeVeilGradient("#18181bff", "top")).toBe(
      "linear-gradient(to bottom, #18181bd9 0%, #18181b66 50%, #18181b00 100%)",
    );
    expect(edgeVeilGradient("#18181bff", "bottom")).toBe(
      "linear-gradient(to top, #18181bd9 0%, #18181b66 50%, #18181b00 100%)",
    );
  });

  test("keeps reading canvases 100% opaque across every platform", () => {
    const macCanvas = computeSolidReadingSurface("macos", "canvas");
    expect(macCanvas.class).toContain("glass-none");
    expect(macCanvas.class).toContain("bg-background");
    expect(macCanvas.style.glassEffect).toBe("none");
    expect(macCanvas.style.borderCurve).toBe("continuous");

    const androidElevated = computeSolidReadingSurface("android", "elevated");
    expect(androidElevated.class).toContain("glass-none");
    expect(androidElevated.class).toContain("bg-card");
    expect(androidElevated.style.borderCurve).toBeUndefined();
  });
});

describe("overlay surface", () => {
  test("dialogs, menus and popovers take the theme's popover color, never a fixed one", () => {
    expect(overlaySurfaceStyle()).toEqual({ backgroundColor: token("popover") });
  });
});

describe("theme-bus presets, syntax passthrough, and hot switching", () => {
  test("registers Ait Quiet Default, 4 upstream Ait dark presets, plus all 24 ELY palettes", () => {
    expect(AIT_DEFAULT_PRESET.id).toBe("ait-quiet-default");
    expect(ELY_THEME_PRESETS.length).toBe(24);
    expect(BUILTIN_THEME_PRESETS.length).toBe(29);
    expect(findBuiltinThemePreset("ait-midnight")?.label).toBe("Midnight");
    expect(findBuiltinThemePreset("ait-claude")?.label).toBe("Claude");
    expect(findBuiltinThemePreset("ait-ghostty")?.label).toBe("Ghostty");
    expect(findBuiltinThemePreset("ait-pure-black")?.label).toBe("Pure black");
    expect(findBuiltinThemePreset("ely-zinc")?.label).toBe("Zinc");
    expect(findBuiltinThemePreset("ely-emerald")?.label).toBe("Emerald");
  });

  test("parses rem, px, and numeric radius values", () => {
    expect(parseRadiusPoints("0.625rem")).toBe(10);
    expect(parseRadiusPoints("10px")).toBe(10);
    expect(parseRadiusPoints(8)).toBe(8);
    expect(parseRadiusPoints("invalid")).toBeUndefined();
  });

  test("compiles shadcn/ELY JSON while preserving NSH 0.12 syntax highlighting maps", () => {
    const zinc = findBuiltinThemePreset("ely-zinc");
    expect(zinc).toBeDefined();
    const compiled = compileThemeJson(zinc!.id, zinc!.label, zinc!.json);
    const cssVars = compiled.theme.cssVars as {
      light: Record<string, unknown>;
      dark: Record<string, unknown>;
    };
    const lightSyntax = cssVars.light.syntax as Record<string, { color?: string }> | undefined;
    const darkSyntax = cssVars.dark.syntax as Record<string, { color?: string }> | undefined;
    expect(lightSyntax?.keyword?.color).toBe("#c41562");
    expect(darkSyntax?.keyword?.color).toBe("#f75f8f");
  });

  test("hot-switches themes, validates custom JSON imports, and updates appearance", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    expect(activeThemeId()).toBe("ait-quiet-default");

    expect(applyThemeById("ely-blue")).toBe(true);
    expect(activeThemeId()).toBe("ely-blue");

    expect(applyThemeById("nonexistent-theme")).toBe(false);
    expect(activeThemeId()).toBe("ely-blue");

    setAppearance("dark");
    expect(appearanceMode()).toBe("dark");
    setAppearance("system");
    expect(appearanceMode()).toBe("system");

    const customJson = JSON.stringify({
      id: "custom-tweakcn-test",
      label: "TweakCN Test",
      cssVars: {
        theme: { radius: "0.5rem" },
        light: {
          background: "#ffffff",
          foreground: "#111827",
          primary: "#0f766e",
          "primary-foreground": "#ffffff",
          border: "#e5e7eb",
        },
        dark: {
          background: "#0b1120",
          foreground: "#f8fafc",
          primary: "#2dd4bf",
          "primary-foreground": "#042f2e",
          border: "#1e293b",
        },
      },
    });

    const imported = importCustomThemeJson(customJson);
    expect(imported.id).toBe("custom-tweakcn-test");
    expect(activeThemeId()).toBe("custom-tweakcn-test");
    expect(customThemePresets().some((p) => p.id === "custom-tweakcn-test")).toBe(true);
    expect(allThemePresets().some((p) => p.id === "custom-tweakcn-test")).toBe(true);

    // Invalid JSON must throw without corrupting active theme
    expect(() => importCustomThemeJson('{"cssVars":{}}')).toThrow();
    expect(activeThemeId()).toBe("custom-tweakcn-test");

    // Removing active custom theme falls back to default preset
    removeCustomTheme("custom-tweakcn-test");
    expect(customThemePresets().some((p) => p.id === "custom-tweakcn-test")).toBe(false);
    expect(applyThemePreset(AIT_DEFAULT_PRESET)).toBe(true);
    expect(activeThemeId()).toBe("ait-quiet-default");
  });
});

describe("dual-form-factor design tokens", () => {
  test("keeps mobile and desktop specifications strictly separated and within bounds", () => {
    expect(resolveFormFactor("compact")).toBe("mobile");
    expect(resolveFormFactor("regular")).toBe("desktop");
    expect(designTokens("mobile")).toBe(MOBILE_TOKENS);
    expect(designTokens("desktop")).toBe(DESKTOP_TOKENS);

    // Mobile touch minimums (>= 44pt hit target, >= 8pt control gap).
    expect(MOBILE_TOKENS.minHitTarget).toBeGreaterThanOrEqual(44);
    expect(MOBILE_TOKENS.buttonHeight.md).toBeGreaterThanOrEqual(44);
    expect(MOBILE_TOKENS.listRowMinHeight).toBeGreaterThanOrEqual(48);
    expect(MOBILE_TOKENS.controlGap).toBeGreaterThanOrEqual(8);

    // Desktop measured values (Claude Desktop 20.12914.0 SPEC.md), decoupled from mobile.
    expect(DESKTOP_TOKENS.iconButtonSize.md).toBe(28);
    expect(DESKTOP_TOKENS.iconButtonSize.sm).toBe(24);
    expect(DESKTOP_TOKENS.buttonHeight.md).toBe(28);
    expect(DESKTOP_TOKENS.listRowMinHeight).toBe(32);
    expect(DESKTOP_TOKENS.toolbarGap).toBe(4);
    expect(DESKTOP_TOKENS.composerRadius).toBe(16);
    // Close to the pane's edge its corners would have to be concentric with the pane's.
    expect(DESKTOP_TOKENS.composerInset).toBeGreaterThanOrEqual(DESKTOP_TOKENS.windowPaneRadius);
    expect(DESKTOP_TOKENS.dialogRadius).toBe(16);

    // Hit-slop padding reaches minimum target for compact visual controls.
    expect(hitSlopFor(36, 44)).toBe(4);
    expect(hitSlopFor(38, 44)).toBe(3);
    expect(hitSlopFor(44, 44)).toBeUndefined();
    expect(hitSlopFor(28, 24)).toBeUndefined();

    // Pointer and touch theme metrics remain cleanly separated.
    expect(AIT_THEME_METRICS?.height?.pointer?.md).toBe(DESKTOP_TOKENS.buttonHeight.md);
    expect(AIT_THEME_METRICS?.height?.touch?.md).toBe(MOBILE_TOKENS.buttonHeight.md);
    expect(MOTION_TOKENS.springPress.stiffness).toBeGreaterThan(0);
    expect(MOTION_TOKENS.pressScale).toBeLessThan(1);
  });
});

describe("derived grayscale hierarchy and palette contrast audit", () => {
  test("every built-in palette (light & dark) meets text, placeholder, and surface hierarchy rules", () => {
    expect(BUILTIN_THEME_PRESETS.length).toBeGreaterThanOrEqual(25);

    for (const preset of BUILTIN_THEME_PRESETS) {
      const compiled = compileThemeJson(preset.id, preset.label, preset.json);
      const cssVars = compiled.theme.cssVars as {
        light: Record<string, string>;
        dark: Record<string, string>;
      };

      expect(auditCompiledThemeContrast(compiled)).toEqual([]);

      for (const mode of ["light", "dark"] as const) {
        const rawVars = preset.json.cssVars[mode] as Record<string, string>;
        const outVars = cssVars[mode];
        const bg = parseThemeColor(outVars.background);
        const fg = parseThemeColor(outVars.foreground);
        const mutedFg = parseThemeColor(outVars["muted-foreground"]);
        expect(bg).not.toBeNull();
        expect(fg).not.toBeNull();
        expect(mutedFg).not.toBeNull();

        // User-selected base palette entries are never mutated.
        expect(outVars.background).toBe(rawVars.background);
        expect(outVars.foreground).toBe(rawVars.foreground);
        expect(outVars.primary).toBe(rawVars.primary);
        expect(outVars["muted-foreground"]).toBe(rawVars["muted-foreground"]);

        const ratioOf = (key: string) => {
          const parsed = parseThemeColor(outVars[key]!);
          expect(parsed).not.toBeNull();
          return contrastRatio(compositeOver(parsed!, bg!), bg!);
        };

        // Text contrast: body >= 13, secondary >= 4.5 (default >= 5.5), placeholder >= 4.5.
        expect(ratioOf("foreground")).toBeGreaterThanOrEqual(MIN_BODY_TEXT_CONTRAST);
        expect(ratioOf("muted-foreground")).toBeGreaterThanOrEqual(MIN_SECONDARY_TEXT_CONTRAST);
        if (preset.id === "ait-quiet-default") {
          expect(ratioOf("muted-foreground")).toBeGreaterThanOrEqual(5);
        }
        expect(ratioOf("ait-placeholder")).toBeGreaterThanOrEqual(MIN_PLACEHOLDER_TEXT_CONTRAST);

        // Derived neutral surface tokens exist and hit their mode targets.
        for (const key of AIT_GRAYSCALE_TOKENS) {
          expect(typeof outVars[key]).toBe("string");
          const target = GRAYSCALE_CONTRAST_TARGETS[mode][key];
          if (key !== "ait-placeholder") {
            expect(Math.abs(ratioOf(key) - target)).toBeLessThanOrEqual(0.06);
          }
        }

        // Selected row must be clearly stronger than hover row in both light and dark.
        const hoverRatio = ratioOf("ait-hover");
        const selectedRatio = ratioOf("ait-selected");
        expect(selectedRatio).toBeGreaterThan(hoverRatio);
        expect(selectedRatio - hoverRatio).toBeGreaterThanOrEqual(mode === "dark" ? 0.25 : 0.1);
      }
    }
  });

  test("preserves explicit ait-* overrides from a theme JSON verbatim", () => {
    const custom = {
      id: "custom-explicit-ait",
      label: "Explicit AIT Tokens",
      cssVars: {
        light: {
          background: "#ffffff",
          foreground: "#141416",
          primary: "#2563eb",
          "primary-foreground": "#ffffff",
          "muted-foreground": "#555560",
          border: "#e4e4e7",
          "ait-hover": "#edf2ff",
          "ait-selected": "#dbe4ff",
        },
        dark: {
          background: "#111113",
          foreground: "#ececef",
          primary: "#60a5fa",
          "primary-foreground": "#111113",
          "muted-foreground": "#9898a6",
          border: "#ffffff14",
          "ait-hover": "#1d2230",
          "ait-selected": "#2a3348",
        },
      },
    };
    const compiled = compileThemeJson(custom.id, custom.label, custom);
    const cssVars = compiled.theme.cssVars as {
      light: Record<string, string>;
      dark: Record<string, string>;
    };
    expect(cssVars.light["ait-hover"]).toBe("#edf2ff");
    expect(cssVars.light["ait-selected"]).toBe("#dbe4ff");
    expect(cssVars.dark["ait-hover"]).toBe("#1d2230");
    expect(cssVars.dark["ait-selected"]).toBe("#2a3348");
    // Unspecified ait-* variables are still derived.
    expect(cssVars.light["ait-sidebar"]).toBeTruthy();
    expect(cssVars.light["ait-placeholder"]).toBeTruthy();
  });

  test("warns on a deliberately low-contrast custom theme without mutating its colors", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    expect(themeContrastWarnings()).toEqual([]);
    expect(lastThemeContrastWarning()).toBeNull();

    const lowContrastJson = JSON.stringify({
      id: "custom-low-contrast",
      label: "Deliberately Low Contrast",
      cssVars: {
        light: {
          background: "#ffffff",
          foreground: "#141416",
          primary: "#18181b",
          "primary-foreground": "#ffffff",
          "muted-foreground": "#b8b8c0",
          "ait-placeholder": "#c8c8d0",
          border: "#e4e4e7",
        },
        dark: {
          background: "#111113",
          foreground: "#ececef",
          primary: "#e8e8ec",
          "primary-foreground": "#111113",
          "muted-foreground": "#45454c",
          "ait-placeholder": "#3a3a42",
          border: "#ffffff14",
        },
      },
    });

    const imported = importCustomThemeJson(lowContrastJson);
    const compiled = compileThemeJson(imported.id, imported.label, imported.json);
    const cssVars = compiled.theme.cssVars as {
      light: Record<string, string>;
      dark: Record<string, string>;
    };

    // Colors MUST remain untouched (warn only, never auto-rewrite user palette).
    expect(cssVars.light["muted-foreground"]).toBe("#b8b8c0");
    expect(cssVars.light["ait-placeholder"]).toBe("#c8c8d0");
    expect(cssVars.dark["muted-foreground"]).toBe("#45454c");
    expect(cssVars.dark["ait-placeholder"]).toBe("#3a3a42");

    // Low-contrast warnings are published for both secondary text and placeholder.
    const warnings = themeContrastWarnings();
    expect(warnings.some((w) => w.mode === "light" && w.token === "muted-foreground")).toBe(true);
    expect(warnings.some((w) => w.mode === "light" && w.token === "ait-placeholder")).toBe(true);
    expect(warnings.some((w) => w.mode === "dark" && w.token === "muted-foreground")).toBe(true);
    expect(warnings.some((w) => w.mode === "dark" && w.token === "ait-placeholder")).toBe(true);
    expect(lastThemeContrastWarning()).toContain("Low contrast detected");

    // Restoring a compliant built-in palette clears the warning.
    removeCustomTheme("custom-low-contrast");
    expect(applyThemePreset(AIT_DEFAULT_PRESET)).toBe(true);
    expect(themeContrastWarnings()).toEqual([]);
    expect(lastThemeContrastWarning()).toBeNull();
  });
});
