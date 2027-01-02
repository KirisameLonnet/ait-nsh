import {
  argbFromHex,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  QuantizerCelebi,
  SchemeContent,
  SchemeExpressive,
  SchemeFidelity,
  SchemeFruitSalad,
  SchemeMonochrome,
  SchemeNeutral,
  SchemeRainbow,
  SchemeTonalSpot,
  SchemeVibrant,
  Score,
} from "@/theme/vendor/material-color-utilities/index.js";
import { describe, expect, test } from "nsh/test";

import defaultThemeJson from "./default-theme.json";
import {
  AIT_GRAYSCALE_TOKENS,
  auditCompiledThemeContrast,
  compositeOver,
  contrastRatio,
  GRAYSCALE_CONTRAST_TARGETS,
  parseThemeColor,
} from "./grayscale-hierarchy";
import { decodeImageBytes, encodeUncompressedPng } from "./image-decode";
import {
  buildMaterialThemeJson,
  createMaterialScheme,
  createSampleWallpaperPng,
  DEFAULT_MATERIAL_CONTRAST,
  DEFAULT_MATERIAL_SEED,
  DEFAULT_MATERIAL_VARIANT,
  downsampleRgbaToArgb,
  extractOfficialSchemeTokens,
  extractSeedColorsFromImageBytes,
  extractSeedColorsFromRgba,
  hctToHex,
  hexToHct,
  MATERIAL_CONTRASTS,
  MATERIAL_CUSTOM_THEME_ID,
  MATERIAL_SEED_PRESETS,
  MATERIAL_VARIANTS,
  type MaterialVariant,
  normalizeMaterialConfig,
  materialSwatchColors,
} from "./material";
import { AIT_DEFAULT_PRESET, BUILTIN_THEME_PRESETS, findBuiltinThemePreset } from "./presets";
import {
  activeThemeId,
  applyCustomMaterialSeed,
  applyMaterialSeedPreset,
  applyThemeById,
  compileThemeJson,
  initThemeBus,
  materialContrast,
  materialSeedHex,
  materialVariant,
  setMaterialContrast,
  setMaterialVariant,
  useOpaqueMaterialBase,
  type StandardShadcnThemeJson,
} from "./theme-bus";

const DEFAULT_JSON = defaultThemeJson as StandardShadcnThemeJson;
const MDC = MaterialDynamicColors;

function officialScheme(seedHex: string, variant: MaterialVariant, isDark: boolean, level: number) {
  const hct = Hct.fromInt(argbFromHex(seedHex));
  switch (variant) {
    case "neutral":
      return new SchemeNeutral(hct, isDark, level);
    case "vibrant":
      return new SchemeVibrant(hct, isDark, level);
    case "expressive":
      return new SchemeExpressive(hct, isDark, level);
    case "fidelity":
      return new SchemeFidelity(hct, isDark, level);
    case "content":
      return new SchemeContent(hct, isDark, level);
    case "monochrome":
      return new SchemeMonochrome(hct, isDark, level);
    case "rainbow":
      return new SchemeRainbow(hct, isDark, level);
    case "fruit-salad":
      return new SchemeFruitSalad(hct, isDark, level);
    case "tonal-spot":
      return new SchemeTonalSpot(hct, isDark, level);
  }
}

function hexContrast(fg: string, bg: string): number {
  const a = parseThemeColor(fg)!;
  const b = parseThemeColor(bg)!;
  return contrastRatio(compositeOver(a, b), b);
}

describe("Material You official algorithm parity", () => {
  const knownSeeds = ["#6750a4", "#1447e6", "#008236", "#ca3500"];

  for (const variantMeta of MATERIAL_VARIANTS) {
    test(`matches @material/material-color-utilities verbatim for ${variantMeta.id}`, () => {
      for (const seed of knownSeeds) {
        for (const contrastMeta of MATERIAL_CONTRASTS) {
          const json = buildMaterialThemeJson({
            seedHex: seed,
            variant: variantMeta.id,
            contrast: contrastMeta.id,
          });

          for (const mode of ["light", "dark"] as const) {
            const isDark = mode === "dark";
            const expected = officialScheme(seed, variantMeta.id, isDark, contrastMeta.level);
            const actualScheme = createMaterialScheme(
              seed,
              variantMeta.id,
              isDark,
              contrastMeta.id,
            );
            const tokens = extractOfficialSchemeTokens(actualScheme);
            const vars = json.cssVars[mode];

            // Verify every mapped token matches the official DynamicScheme verbatim.
            expect(tokens.surface).toBe(hexFromArgb(MDC.surface.getArgb(expected)));
            expect(tokens.onSurface).toBe(hexFromArgb(MDC.onSurface.getArgb(expected)));
            expect(tokens.onSurfaceVariant).toBe(
              hexFromArgb(MDC.onSurfaceVariant.getArgb(expected)),
            );
            expect(tokens.primary).toBe(hexFromArgb(MDC.primary.getArgb(expected)));
            expect(tokens.onPrimary).toBe(hexFromArgb(MDC.onPrimary.getArgb(expected)));
            expect(tokens.secondary).toBe(hexFromArgb(MDC.secondary.getArgb(expected)));
            expect(tokens.tertiary).toBe(hexFromArgb(MDC.tertiary.getArgb(expected)));
            expect(tokens.outline).toBe(hexFromArgb(MDC.outline.getArgb(expected)));
            expect(tokens.outlineVariant).toBe(hexFromArgb(MDC.outlineVariant.getArgb(expected)));

            expect(vars.background).toBe(tokens.surface);
            expect(vars.foreground).toBe(tokens.onSurface);
            expect(vars["muted-foreground"]).toBe(tokens.onSurfaceVariant);
            expect(vars.primary).toBe(tokens.primary);
            expect(vars["primary-foreground"]).toBe(tokens.onPrimary);
            expect(vars.card).toBe(
              isDark ? tokens.surfaceContainerLow : tokens.surfaceContainerLowest,
            );
            expect(vars.popover).toBe(
              isDark ? tokens.surfaceContainer : tokens.surfaceContainerLowest,
            );
            expect(vars.muted).toBe(tokens.surfaceContainerLow);
            expect(vars.secondary).toBe(tokens.surfaceContainerHigh);
            expect(vars.border).toBe(tokens.outlineVariant);
            expect(vars.input).toBe(tokens.outline);
            expect(vars["chart-1"]).toBe(tokens.primary);
            expect(vars["chart-2"]).toBe(tokens.secondary);
            expect(vars["chart-3"]).toBe(tokens.tertiary);
          }
        }
      }
    });
  }

  const allSeeds = [...MATERIAL_SEED_PRESETS.map((p) => p.seedHex), "#000000", "#ffffff", "#808080"];

  for (const variantMeta of MATERIAL_VARIANTS) {
    test(`guarantees contrast, grayscale hierarchy, and fixed status colors across all seeds x contrasts x modes for ${variantMeta.id}`, () => {
      for (const seed of allSeeds) {
        for (const contrastMeta of MATERIAL_CONTRASTS) {
          const json = buildMaterialThemeJson({
            seedHex: seed,
            variant: variantMeta.id,
            contrast: contrastMeta.id,
          });
          const compiled = compileThemeJson(
            `mat-${seed}-${variantMeta.id}-${contrastMeta.id}`,
            "Material Test",
            json,
          );
          const cssVars = compiled.theme.cssVars as {
            light: Record<string, string>;
            dark: Record<string, string>;
          };

          expect(auditCompiledThemeContrast(compiled)).toEqual([]);

          for (const mode of ["light", "dark"] as const) {
            const vars = cssVars[mode];
            const base = DEFAULT_JSON.cssVars[mode];

            // Body text >= 7:1, secondary text >= 4.5:1, button text >= 4.5:1.
            expect(hexContrast(vars.foreground!, vars.background!)).toBeGreaterThanOrEqual(7);
            expect(hexContrast(vars["muted-foreground"]!, vars.background!)).toBeGreaterThanOrEqual(
              4.5,
            );
            expect(hexContrast(vars["primary-foreground"]!, vars.primary!)).toBeGreaterThanOrEqual(
              4.5,
            );
            expect(hexContrast(vars["primary-ink"]!, vars.background!)).toBeGreaterThanOrEqual(4.5);

            // Semantic status colors stay strictly recognizable regardless of seed.
            expect(vars.destructive).toBe(base.destructive);
            expect(vars.success).toBe(base.success);
            expect(vars.warning).toBe(base.warning);
            expect(vars.info).toBe(base.info);

            // Derived grayscale hierarchy tokens hit grayscale-hierarchy.ts contrast targets.
            const bg = parseThemeColor(vars.background!)!;
            for (const key of AIT_GRAYSCALE_TOKENS) {
              const target = GRAYSCALE_CONTRAST_TARGETS[mode][key];
              const parsed = parseThemeColor(vars[key]!)!;
              const ratio = contrastRatio(compositeOver(parsed, bg), bg);
              if (key === "ait-placeholder") {
                expect(ratio).toBeGreaterThanOrEqual(4.5);
              } else {
                expect(Math.abs(ratio - target)).toBeLessThanOrEqual(0.06);
              }
            }
          }
        }
      }
    });
  }

  test("an opaque window base stands apart from the panes on it, and text on it reads", () => {
    const allVariants = [
      "tonal-spot",
      "neutral",
      "vibrant",
      "expressive",
      "fidelity",
      "content",
      "monochrome",
      "rainbow",
      "fruit-salad",
    ] as const;
    for (const seedHex of ["#b5483a", "#3b6fd4", "#2f8f4e", "#e0b020"]) {
      for (const variant of allVariants) {
        for (const contrast of ["standard", "medium", "high"] as const) {
          const { cssVars } = buildMaterialThemeJson({ seedHex, variant, contrast, opaqueBase: true });
          const plain = buildMaterialThemeJson({ seedHex, variant, contrast }).cssVars;
          for (const mode of ["light", "dark"] as const) {
            const vars = cssVars[mode] as Record<string, string>;
            const base = vars["ait-sidebar"]!;
            expect(hexContrast(base, vars.background!)).toBeGreaterThanOrEqual(1.2);
            expect(hexContrast(vars.foreground!, base)).toBeGreaterThanOrEqual(7);
            expect(hexContrast(vars["muted-foreground"]!, base)).toBeGreaterThanOrEqual(4.5);
            expect(hexContrast(vars["primary-ink"]!, base)).toBeGreaterThanOrEqual(4.5);
            // Over a system material the base keeps deriving from the page color.
            expect(plain[mode]["ait-sidebar"]).toBe(undefined);
          }
        }
      }
    }
  });

  test("generates a full light + dark scheme fast enough to follow a drag", () => {
    // Measure fresh (uncached) tonal-spot & vibrant scheme generation speed.
    const benchSeeds = [
      "#3366cc", "#cc3366", "#33aa77", "#dd8822", "#8844dd",
      "#2288aa", "#aa4488", "#558833", "#cc5533", "#4455bb",
    ];
    const t0 = performance.now();
    for (const seed of benchSeeds) {
      buildMaterialThemeJson({ seedHex: seed, variant: "tonal-spot", contrast: "standard" });
    }
    const avgMs = (performance.now() - t0) / benchSeeds.length;
    // About 3ms alone; the bound leaves room for a busy machine and still catches a slow algorithm.
    expect(avgMs).toBeLessThan(30);
  });
});

describe("Material You image extraction, HCT helpers, defaults, and storage fallback", () => {
  test("decodes built-in sample PNG locally and matches official QuantizerCelebi + Score", async () => {
    const png = createSampleWallpaperPng();
    const decoded = await decodeImageBytes(png);
    expect(decoded.width).toBe(32);
    expect(decoded.height).toBe(32);

    const extracted = await extractSeedColorsFromImageBytes(png, 4);
    expect(extracted.length).toBeGreaterThanOrEqual(3);
    expect(extracted.length).toBeLessThanOrEqual(4);

    // Must match running official QuantizerCelebi + Score directly on the same ARGB pixels.
    const argb = downsampleRgbaToArgb(decoded.width, decoded.height, decoded.rgba, 128);
    const official = Score.score(QuantizerCelebi.quantize(argb, 128), {
      desired: 4,
      fallbackColorARGB: argbFromHex(DEFAULT_MATERIAL_SEED),
    }).map((c) => hexFromArgb(c).toLowerCase());
    expect(extracted).toEqual(official);
  });

  test("downsamples large RGBA images to <= 128px before quantization", () => {
    const w = 512;
    const h = 256;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 28;
      rgba[i * 4 + 1] = 120;
      rgba[i * 4 + 2] = 212;
      rgba[i * 4 + 3] = 255;
    }
    const pixels = downsampleRgbaToArgb(w, h, rgba, 128);
    expect(pixels.length).toBeLessThanOrEqual(128 * 128);
    expect(pixels.length).toBe(128 * 64);

    const seeds = extractSeedColorsFromRgba(w, h, rgba, 4);
    expect(seeds.length).toBeGreaterThanOrEqual(1);
    expect(seeds[0]).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("round-trips HCT hue/chroma helpers cleanly", () => {
    const hex = hctToHex(210, 48, 50);
    expect(hex).toMatch(/^#[0-9a-f]{6}$/);
    const parsed = hexToHct(hex);
    expect(Math.abs(parsed.hue - 210)).toBeLessThanOrEqual(4);
    expect(parsed.chroma).toBeGreaterThan(35);
  });

  test("normalizes invalid persisted Material state back to safe defaults", () => {
    const fallback = {
      seedHex: DEFAULT_MATERIAL_SEED,
      variant: DEFAULT_MATERIAL_VARIANT,
      contrast: DEFAULT_MATERIAL_CONTRAST,
    };
    expect(normalizeMaterialConfig(null)).toEqual(fallback);
    expect(normalizeMaterialConfig("corrupt")).toEqual(fallback);
    expect(
      normalizeMaterialConfig({ seedHex: "not-hex", variant: "bogus", contrast: "mega" }),
    ).toEqual(fallback);
    expect(
      normalizeMaterialConfig({ seedHex: "#ABC", variant: "vibrant", contrast: "high" }),
    ).toEqual({
      seedHex: "#aabbcc",
      variant: "vibrant",
      contrast: "high",
    });
  });

  test("preserves legacy ely-* presets and keeps Ait Quiet Default colors byte-for-byte intact", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);

    // Ait Quiet Default colors must remain completely unchanged.
    expect(AIT_DEFAULT_PRESET.json.cssVars.light).toEqual(DEFAULT_JSON.cssVars.light);
    expect(AIT_DEFAULT_PRESET.json.cssVars.dark).toEqual(DEFAULT_JSON.cssVars.dark);
    expect(AIT_DEFAULT_PRESET.json.cssVars.light.background).toBe("#ffffff");
    expect(AIT_DEFAULT_PRESET.json.cssVars.light["ait-sidebar"]).toBe("#fafafa");
    expect(AIT_DEFAULT_PRESET.json.cssVars.dark.background).toBe("#111113");
    expect(AIT_DEFAULT_PRESET.json.cssVars.dark["ait-sidebar"]).toBe("#19191b");

    // Legacy ely-* selection still loads exact original colors.
    const elyEmerald = findBuiltinThemePreset("ely-emerald")!;
    expect(applyThemeById("ely-emerald")).toBe(true);
    expect(activeThemeId()).toBe("ely-emerald");
    expect(elyEmerald.json.cssVars.light.primary).toBe("#007a55");

    // Switching Material seeds, custom hex, variant, and contrast updates bus state cleanly.
    expect(applyMaterialSeedPreset("material-seed-teal", false)).toBe(true);
    expect(activeThemeId()).toBe("material-seed-teal");
    expect(materialSeedHex()).toBe("#00786f");

    expect(setMaterialVariant("expressive", { persist: false })).toBe(true);
    expect(materialVariant()).toBe("expressive");

    const swatch = materialSwatchColors("#0d9488", "tonal-spot", false);
    expect(setMaterialContrast("high", { persist: false })).toBe(true);
    // A swatch tells hues apart: it does not darken with the theme's contrast.
    expect(materialSwatchColors("#0d9488", "tonal-spot", false)).toEqual(swatch);
    expect(hexToHct(swatch.primary).tone).toBeGreaterThanOrEqual(39);
    expect(materialContrast()).toBe("high");

    expect(applyCustomMaterialSeed("#d97757", { persist: false })).toBe(true);
    expect(activeThemeId()).toBe(MATERIAL_CUSTOM_THEME_ID);
    expect(materialSeedHex()).toBe("#d97757");

    // Invalid custom hex is rejected without mutating active state.
    expect(applyCustomMaterialSeed("invalid-color", { persist: false })).toBe(false);
    expect(materialSeedHex()).toBe("#d97757");

    // Apple platforms with reduced transparency or high contrast use the opaque Material base.
    expect(useOpaqueMaterialBase("macos", { reducedTransparency: false, highContrast: false })).toBe(false);
    expect(useOpaqueMaterialBase("macos", { reducedTransparency: true, highContrast: false })).toBe(true);
    expect(useOpaqueMaterialBase("macos", { reducedTransparency: false, highContrast: true })).toBe(true);
    expect(useOpaqueMaterialBase("ios", { reducedTransparency: true, highContrast: false })).toBe(true);
    expect(useOpaqueMaterialBase("linux", { reducedTransparency: false, highContrast: false })).toBe(true);

    // Restore default state cleanly.
    expect(applyThemeById("ait-quiet-default")).toBe(true);
  });
});

describe("files that lie about their size", () => {
  const fails = async (bytes: Uint8Array) => {
    try {
      await decodeImageBytes(bytes);
      return false;
    } catch {
      return true;
    }
  };

  test("a tiny JPEG of 65535 x 65535 is refused at once", async () => {
    const counts = [1, ...new Array<number>(15).fill(0)];
    const jpeg = Uint8Array.from([
      0xff, 0xd8,
      0xff, 0xc4, 0, 20, 0x00, ...counts, 0,
      0xff, 0xc4, 0, 20, 0x10, ...counts, 0,
      0xff, 0xc0, 0, 11, 8, 0xff, 0xff, 0xff, 0xff, 1, 1, 0x11, 0,
      0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0,
    ]);
    const start = Date.now();
    expect(await fails(jpeg)).toBe(true);
    expect(Date.now() - start).toBeLessThan(500);
  });

  test("a BMP without its pixels is refused", async () => {
    const bmp = new Uint8Array(54);
    const view = new DataView(bmp.buffer);
    bmp.set([0x42, 0x4d]);
    view.setUint32(10, 54, true);
    view.setInt32(18, 4000, true);
    view.setInt32(22, 4000, true);
    view.setUint16(28, 24, true);
    expect(await fails(bmp)).toBe(true);
  });

  test("a PNG with more data than its dimensions is refused", async () => {
    const png = encodeUncompressedPng(64, 64, new Uint8Array(64 * 64 * 4));
    expect(await fails(png)).toBe(false);
    // The header now says 1 x 1.
    png[19] = 1;
    png[23] = 1;
    expect(await fails(png)).toBe(true);
  });
});
