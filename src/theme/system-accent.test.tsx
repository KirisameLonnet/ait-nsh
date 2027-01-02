import { setColorScheme } from "nsh";
import { describe, expect, test } from "nsh/test";
import { control } from "shadcn-nsh/theme";

import {
  moveSidebarNavItem,
  resolveSidebarNavItems,
  setSidebarNavItemVisible,
} from "@/sidebar/nav-order";

import defaultThemeJson from "./default-theme.json";
import {
  AIT_BUILTIN_PRESETS,
  AIT_CLAUDE_PRESET,
  AIT_DEFAULT_PRESET,
  AIT_GHOSTTY_PRESET,
  AIT_MIDNIGHT_PRESET,
  AIT_PURE_BLACK_PRESET,
  BUILTIN_THEME_PRESETS,
} from "./presets";
import {
  DEFAULT_SYNTAX_THEME_ID,
  isSyntaxThemeId,
  resolveSyntaxThemeMap,
  SYNTAX_THEME_OPTIONS,
} from "./syntax-themes";
import {
  buildSystemThemeJson,
  computeThemeApplyKey,
  hexContrastRatio,
  ensureReadableAccentText,
  hexToRgb,
  MIN_TEXT_CONTRAST,
  normalizeAccentHex,
  pickPrimaryForeground,
  resolveEffectivePreset,
  resolveInitialThemeId,
  rgbToHsl,
  SYSTEM_THEME_ID,
} from "./system-accent";
import { needsDarkDefaultSwitchTrackContrast } from "./design-tokens";
import {
  activeThemeId,
  applyThemeById,
  applyThemePreset,
  compileThemeJson,
  initThemeBus,
  setSyntaxTheme,
  syntaxThemeId,
  type StandardShadcnThemeJson,
} from "./theme-bus";

const BASE_JSON = defaultThemeJson as StandardShadcnThemeJson;

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(((a - b) % 360 + 540) % 360 - 180);
  return diff;
}

describe("system-accent pure helpers", () => {
  test("normalizes valid hex accents and rejects empty or invalid values", () => {
    expect(normalizeAccentHex("#0A7")).toBe("#00aa77");
    expect(normalizeAccentHex("  #007AFF  ")).toBe("#007aff");
    expect(normalizeAccentHex(null)).toBeNull();
    expect(normalizeAccentHex(undefined)).toBeNull();
    expect(normalizeAccentHex("")).toBeNull();
    expect(normalizeAccentHex("blue")).toBeNull();
    expect(normalizeAccentHex("#12345")).toBeNull();
    expect(normalizeAccentHex("#12345678")).toBeNull();
  });

  test("falls back to default preset when accentColor is empty while keeping system id semantics", () => {
    const fallback = resolveEffectivePreset({
      activeId: SYSTEM_THEME_ID,
      accentHex: null,
      defaultPreset: AIT_DEFAULT_PRESET,
      presets: BUILTIN_THEME_PRESETS,
    });
    expect(fallback?.id).toBe("ait-quiet-default");

    const active = resolveEffectivePreset({
      activeId: SYSTEM_THEME_ID,
      accentHex: "#007aff",
      defaultPreset: AIT_DEFAULT_PRESET,
      presets: BUILTIN_THEME_PRESETS,
    });
    expect(active?.id).toBe(SYSTEM_THEME_ID);
    expect(active?.swatch).toBe("#007aff");
  });

  test("defaults to System only on macOS when never chosen; never overrides existing choices", () => {
    expect(resolveInitialThemeId("macos", null)).toBe(SYSTEM_THEME_ID);
    expect(resolveInitialThemeId("macos", undefined)).toBe(SYSTEM_THEME_ID);
    expect(resolveInitialThemeId("macos", "")).toBe(SYSTEM_THEME_ID);

    expect(resolveInitialThemeId("linux", null)).toBe("ait-quiet-default");
    expect(resolveInitialThemeId("windows", null)).toBe("ait-quiet-default");
    expect(resolveInitialThemeId("android", null)).toBe("ait-quiet-default");
    expect(resolveInitialThemeId("ios", null)).toBe("ait-quiet-default");
    expect(resolveInitialThemeId("web", null)).toBe("ait-quiet-default");

    // Existing selections must survive upgrades on every platform including macOS.
    expect(resolveInitialThemeId("macos", "ait-quiet-default")).toBe("ait-quiet-default");
    expect(resolveInitialThemeId("macos", "ely-blue")).toBe("ely-blue");
    expect(resolveInitialThemeId("macos", "custom-imported-1")).toBe("custom-imported-1");
    expect(resolveInitialThemeId("linux", SYSTEM_THEME_ID)).toBe(SYSTEM_THEME_ID);
  });

  test("computeThemeApplyKey changes on runtime accent, scheme, theme, or syntax change only", () => {
    const base = computeThemeApplyKey({
      mode: "light",
      accentHex: "#007aff",
      activeId: SYSTEM_THEME_ID,
      syntaxThemeId: "one",
    });
    expect(
      computeThemeApplyKey({
        mode: "light",
        accentHex: "#007AFF",
        activeId: SYSTEM_THEME_ID,
        syntaxThemeId: "one",
      }),
    ).toBe(base);
    expect(
      computeThemeApplyKey({
        mode: "light",
        accentHex: "#ff3b30",
        activeId: SYSTEM_THEME_ID,
        syntaxThemeId: "one",
      }),
    ).not.toBe(base);
    expect(
      computeThemeApplyKey({
        mode: "dark",
        accentHex: "#007aff",
        activeId: SYSTEM_THEME_ID,
        syntaxThemeId: "one",
      }),
    ).not.toBe(base);
    expect(
      computeThemeApplyKey({
        mode: "light",
        accentHex: "#007aff",
        activeId: "ait-midnight",
        syntaxThemeId: "one",
      }),
    ).not.toBe(base);
    expect(
      computeThemeApplyKey({
        mode: "light",
        accentHex: "#007aff",
        activeId: SYSTEM_THEME_ID,
        syntaxThemeId: "nord",
      }),
    ).not.toBe(base);
  });

  test("guarantees >= 4.5:1 ink, hue preservation, white fg from 3:1, and untouched status/hover tokens", () => {
    const accents = [
      "#ffff00", // bright yellow
      "#000080", // deep blue
      "#808080", // mid gray
      "#ffffff", // pure white
      "#000000", // pure black
      "#007aff", // macOS blue
      "#20744a", // Ait green
      "#ff3b30", // red
      "#ff2d55", // pink
      "#999999", // light gray
    ];

    for (const accent of accents) {
      const json = buildSystemThemeJson(BASE_JSON, accent);
      const expectedFg = hexContrastRatio("#ffffff", accent) >= 3 ? "#ffffff" : "#000000";
      expect(pickPrimaryForeground(accent)).toBe(expectedFg);

      const baseHsl = rgbToHsl(hexToRgb(accent)!);

      for (const mode of ["light", "dark"] as const) {
        const pal = json.cssVars[mode];
        const orig = BASE_JSON.cssVars[mode];

        expect(pal.primary).toBe(accent);
        expect(pal.ring).toBe(accent);
        expect(pal["primary-foreground"]).toBe(expectedFg);

        // Status colors and hover `accent` remain strictly unchanged.
        expect(pal.success).toBe(orig.success);
        expect(pal.warning).toBe(orig.warning);
        expect(pal.destructive).toBe(orig.destructive);
        expect(pal.info).toBe(orig.info);
        expect(pal.accent).toBe(orig.accent);
        expect(pal["accent-foreground"]).toBe(orig["accent-foreground"]);
        expect(pal.background).toBe(orig.background);
        expect(pal.card).toBe(orig.card);
        expect(pal.muted).toBe(orig.muted);

        const ink = pal["primary-ink"] as string;
        const bgs = [
          orig.background as string,
          orig.card as string,
          orig.popover as string,
          orig.muted as string,
        ];
        for (const bg of bgs) {
          expect(hexContrastRatio(ink, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }

        const inkHsl = rgbToHsl(hexToRgb(ink)!);
        if (baseHsl.s === 0) {
          // Grays stay strictly achromatic (S = 0).
          expect(inkHsl.s).toBe(0);
        } else if (inkHsl.s > 0.05 && inkHsl.l > 0.02 && inkHsl.l < 0.98) {
          // Chromatic accents preserve hue within RGB rounding tolerance.
          expect(hueDistance(baseHsl.h, inkHsl.h)).toBeLessThanOrEqual(3);
        }
      }
    }

    // Already-readable accent must remain unchanged.
    expect(ensureReadableAccentText("#111111", ["#ffffff"])).toBe("#111111");
    expect(ensureReadableAccentText("#ffff00", ["#111113"])).toBe("#ffff00");
  });
});

describe("accent use", () => {
  test("keeps white on system blue and black on light accents", () => {
    expect(pickPrimaryForeground("#3478f6")).toBe("#ffffff");
    expect(pickPrimaryForeground("#007aff")).toBe("#ffffff");
    expect(pickPrimaryForeground("#ffcc00")).toBe("#000000");
    expect(pickPrimaryForeground("#999999")).toBe("#000000");
  });

  test("menu, list and picker rows take a translucent wash in light and dark", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    expect(applyThemeById(SYSTEM_THEME_ID)).toBe(true);
    const json = buildSystemThemeJson(BASE_JSON, "#007aff");
    const accentOf = (mode: "light" | "dark") => json.cssVars[mode].primary as string;
    for (const mode of ["light", "dark"] as const) {
      setColorScheme(mode);
      const list = control("list");
      for (const fill of [list.option.highlight, list.hover, list.selected]) {
        // The mode's foreground at a low alpha, never the accent.
        expect(fill).toMatch(/^color-mix\(in srgb, #[0-9a-f]{8} (6|12)%, transparent\)$/);
        expect(fill).not.toContain(accentOf(mode));
      }
      // No ink of its own: rows keep their text color under the wash.
      expect(list.option.contentInk).toBeNull();
    }
    setColorScheme("light");
  });
});

describe("switch thumb", () => {
  test("is white on and off, light and dark", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    for (const id of [SYSTEM_THEME_ID, AIT_DEFAULT_PRESET.id]) {
      expect(applyThemeById(id)).toBe(true);
      for (const mode of ["light", "dark"] as const) {
        setColorScheme(mode);
        for (const on of [false, true]) {
          expect(control("switch").thumbStyle(on).backgroundColor).toBe("#ffffff");
        }
      }
    }
    setColorScheme("light");
  });

  test("dark default on-track contrasts with the white thumb while system accent and light stay unchanged", () => {
    const darkTrack = AIT_DEFAULT_PRESET.json.cssVars.dark["muted-foreground"] as string;
    expect(needsDarkDefaultSwitchTrackContrast(true, true)).toBe(true);
    expect(hexContrastRatio("#ffffff", darkTrack)).toBeGreaterThanOrEqual(3);
    expect(needsDarkDefaultSwitchTrackContrast(false, true)).toBe(false);
    expect(needsDarkDefaultSwitchTrackContrast(true, false)).toBe(false);
  });

  test("light and dark switch off-tracks use a visible foreground wash against card surfaces", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    expect(applyThemeById(AIT_DEFAULT_PRESET.id)).toBe(true);
    setColorScheme("light");
    const lightOffFace = control("switch").trackOffFace;
    expect(lightOffFace).toContain("color-mix");
    expect(lightOffFace).toContain("26%");

    setColorScheme("dark");
    const darkOffFace = control("switch").trackOffFace;
    expect(darkOffFace).toContain("color-mix");
    expect(darkOffFace).toMatch(/28(?:\.\d+)?%/);

    // Verify dark off-track blended over the dark settings card (`ait-card-header`) achieves >= 1.5:1.
    const cardHex = AIT_DEFAULT_PRESET.json.cssVars.dark["ait-card-header"] as string;
    const fgHex = AIT_DEFAULT_PRESET.json.cssVars.dark.foreground as string;
    const parse = (hex: string) => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ] as const;
    const [cr, cg, cb] = parse(cardHex);
    const [fr, fg, fb] = parse(fgHex);
    const mix = (c: number, f: number) => Math.round(c + (f - c) * 0.28).toString(16).padStart(2, "0");
    const blended = `#${mix(cr, fr)}${mix(cg, fg)}${mix(cb, fb)}`;
    expect(hexContrastRatio(blended, cardHex)).toBeGreaterThanOrEqual(1.5);
    setColorScheme("light");
  });
});

describe("upstream Ait presets, syntax themes, and sidebar nav model", () => {
  test("includes Midnight, Claude, Ghostty, and Pure black with upstream colors", () => {
    expect(AIT_BUILTIN_PRESETS.length).toBe(5);
    expect(AIT_MIDNIGHT_PRESET.json.cssVars.dark.background).toBe("#161820");
    expect(AIT_CLAUDE_PRESET.json.cssVars.dark.background).toBe("#1f1f1e");
    expect(AIT_GHOSTTY_PRESET.json.cssVars.dark.background).toBe("#282c34");
    expect(AIT_PURE_BLACK_PRESET.json.cssVars.dark.background).toBe("#000000");

    for (const preset of AIT_BUILTIN_PRESETS) {
      expect(() => compileThemeJson(preset.id, preset.label, preset.json)).not.toThrow();
    }
  });

  test("registers all 8 @ait/highlight syntax themes defaulting to one", () => {
    expect(DEFAULT_SYNTAX_THEME_ID).toBe("one");
    expect(SYNTAX_THEME_OPTIONS.length).toBe(8);
    for (const opt of SYNTAX_THEME_OPTIONS) {
      expect(isSyntaxThemeId(opt.id)).toBe(true);
      const lightMap = resolveSyntaxThemeMap(opt.id, "light");
      const darkMap = resolveSyntaxThemeMap(opt.id, "dark");
      expect(lightMap.keyword?.color).toBeTruthy();
      expect(darkMap.keyword?.color).toBeTruthy();
    }

    const compiled = compileThemeJson(
      AIT_DEFAULT_PRESET.id,
      AIT_DEFAULT_PRESET.label,
      AIT_DEFAULT_PRESET.json,
      "dracula",
    );
    const vars = compiled.theme.cssVars as { dark: Record<string, unknown> };
    const syntax = vars.dark.syntax as Record<string, { color?: string }>;
    expect(syntax.keyword?.color).toBe("#ff79c6");
  });

  test("switches syntax theme cleanly and keeps preset fallback safe", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    expect(setSyntaxTheme("nord", false)).toBe(true);
    expect(syntaxThemeId()).toBe("nord");
    expect(applyThemeById(SYSTEM_THEME_ID)).toBe(true);
    expect(activeThemeId()).toBe(SYSTEM_THEME_ID);
    expect(applyThemePreset(AIT_DEFAULT_PRESET)).toBe(true);
    expect(activeThemeId()).toBe("ait-quiet-default");
  });

  test("reorders and toggles sidebar items while preserving hidden experimental preferences", () => {
    const initial = resolveSidebarNavItems({ preferences: [], experimentalFeatures: true });
    expect(initial.map((i) => i.id)).toContain("bots");

    const moved = moveSidebarNavItem({
      items: initial,
      key: "history",
      direction: "up",
      previous: [],
    });
    expect(moved[1]?.key).toBe("history");

    const hiddenBots = setSidebarNavItemVisible({
      items: resolveSidebarNavItems({ preferences: moved, experimentalFeatures: true }),
      key: "bots",
      visible: false,
      previous: moved,
    });
    // Hide experimental feature: bots is excluded from view, but its saved entry stays stored.
    const withoutExp = resolveSidebarNavItems({
      preferences: hiddenBots,
      experimentalFeatures: false,
    });
    expect(withoutExp.some((i) => i.id === "bots")).toBe(false);

    const toggled = setSidebarNavItemVisible({
      items: withoutExp,
      key: "search",
      visible: false,
      previous: hiddenBots,
    });
    expect(toggled.find((p) => p.key === "bots")?.visible).toBe(false);
    expect(toggled.find((p) => p.key === "search")?.visible).toBe(false);
  });
});
