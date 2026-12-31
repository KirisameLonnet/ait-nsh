import { describe, expect, test } from "nsh/test";

import {
  AIT_DEFAULT_PRESET,
  BUILTIN_THEME_PRESETS,
  ELY_THEME_PRESETS,
  findBuiltinThemePreset,
} from "./presets";
import {
  computeFloatingChromeSurface,
  computeSolidReadingSurface,
  computeThemeSurfacesFor,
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
    expect(macSidebar.enablesScrollRefraction).toBe(false);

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
      expect(composer.class).toContain("border-border");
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

describe("theme-bus presets, syntax passthrough, and hot switching", () => {
  test("registers Ait Quiet Default plus all 24 ELY palettes", () => {
    expect(AIT_DEFAULT_PRESET.id).toBe("ait-quiet-default");
    expect(ELY_THEME_PRESETS.length).toBe(24);
    expect(BUILTIN_THEME_PRESETS.length).toBe(25);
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
