// Material You dynamic color generation powered by Google's official
// `@material/material-color-utilities` (Apache-2.0, see NOTICE).
//
// Pipeline:
//   seed hex -> HCT -> official DynamicScheme (light & dark, variant, contrast)
//            -> StandardShadcnThemeJson -> theme-bus.ts -> grayscale-hierarchy.ts
//
// Surfaces stay lightly tinted via Material's neutral tonal ladder (never flooding large
// panes with saturated primary/secondary containers), grayscale hierarchy tokens (`ait-*`)
// are left for `applyGrayscaleHierarchy()` to derive to exact contrast targets, and semantic
// status colors (`success`, `warning`, `destructive`, `info`) remain fixed and unmistakable.

import {
  argbFromHex,
  argbFromRgb,
  DislikeAnalyzer,
  DynamicScheme,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  QuantizerCelebi,
  Score,
  TemperatureCache,
  TonalPalette,
} from "@/theme/vendor/material-color-utilities/index.js";

import defaultThemeJson from "./default-theme.json";
import { decodeImageBytes, encodeUncompressedPng } from "./image-decode";
import { ensureReadableAccentText, MIN_TEXT_CONTRAST, normalizeAccentHex } from "./system-accent";
import type {
  RegisteredThemePreset,
  StandardShadcnThemeJson,
  ThemeCssVarValue,
} from "./theme-bus";

const DEFAULT_THEME = defaultThemeJson as StandardShadcnThemeJson;
const MDC = MaterialDynamicColors;

// ============================================================================
// Variants, Contrasts, Seed Presets & State Validation
// ============================================================================

export type MaterialVariant =
  | "tonal-spot"
  | "neutral"
  | "vibrant"
  | "expressive"
  | "fidelity"
  | "content"
  | "monochrome"
  | "rainbow"
  | "fruit-salad";

export type MaterialContrast = "standard" | "medium" | "high";

export interface MaterialVariantMeta {
  readonly id: MaterialVariant;
  readonly label: string;
}

export interface MaterialContrastMeta {
  readonly id: MaterialContrast;
  readonly label: string;
  readonly level: number;
}

export interface MaterialSeedPreset {
  readonly id: string;
  readonly label: string;
  readonly seedHex: string;
}

export interface MaterialPaletteConfig {
  readonly seedHex: string;
  readonly variant: MaterialVariant;
  readonly contrast: MaterialContrast;
}

export interface MaterialSwatchColors {
  readonly primary: string;
  readonly secondary: string;
  readonly tertiary: string;
  readonly onPrimary: string;
  readonly surface: string;
}

export const DEFAULT_MATERIAL_SEED = "#1447e6";
export const DEFAULT_MATERIAL_VARIANT: MaterialVariant = "tonal-spot";
export const DEFAULT_MATERIAL_CONTRAST: MaterialContrast = "standard";

export const MATERIAL_CUSTOM_THEME_ID = "material-custom";
export const MATERIAL_SEED_PREFIX = "material-seed-";

export const MATERIAL_VARIANTS: readonly MaterialVariantMeta[] = [
  { id: "tonal-spot", label: "Tonal spot" },
  { id: "neutral", label: "Neutral" },
  { id: "vibrant", label: "Vibrant" },
  { id: "expressive", label: "Expressive" },
  { id: "fidelity", label: "Fidelity" },
  { id: "content", label: "Content" },
  { id: "monochrome", label: "Monochrome" },
  { id: "rainbow", label: "Rainbow" },
  { id: "fruit-salad", label: "Fruit salad" },
];

export const MATERIAL_CONTRASTS: readonly MaterialContrastMeta[] = [
  { id: "standard", label: "Standard", level: 0.0 },
  { id: "medium", label: "Medium", level: 0.5 },
  { id: "high", label: "High", level: 1.0 },
];

/**
 * Curated basic Material You seed colors spanning the full hue wheel of the 24 ELY palettes.
 */
export const MATERIAL_SEED_PRESETS: readonly MaterialSeedPreset[] = [
  { id: `${MATERIAL_SEED_PREFIX}blue`, label: "Blue", seedHex: "#1447e6" },
  { id: `${MATERIAL_SEED_PREFIX}indigo`, label: "Indigo", seedHex: "#432dd7" },
  { id: `${MATERIAL_SEED_PREFIX}violet`, label: "Violet", seedHex: "#7008e7" },
  { id: `${MATERIAL_SEED_PREFIX}fuchsia`, label: "Fuchsia", seedHex: "#a800b7" },
  { id: `${MATERIAL_SEED_PREFIX}pink`, label: "Pink", seedHex: "#c6005c" },
  { id: `${MATERIAL_SEED_PREFIX}red`, label: "Red", seedHex: "#c10007" },
  { id: `${MATERIAL_SEED_PREFIX}orange`, label: "Orange", seedHex: "#ca3500" },
  { id: `${MATERIAL_SEED_PREFIX}yellow`, label: "Yellow", seedHex: "#fdc700" },
  { id: `${MATERIAL_SEED_PREFIX}lime`, label: "Lime", seedHex: "#7ccf00" },
  { id: `${MATERIAL_SEED_PREFIX}green`, label: "Green", seedHex: "#008236" },
  { id: `${MATERIAL_SEED_PREFIX}teal`, label: "Teal", seedHex: "#00786f" },
  { id: `${MATERIAL_SEED_PREFIX}sky`, label: "Sky", seedHex: "#0069a8" },
];

const VARIANT_ID_SET = new Set<string>(MATERIAL_VARIANTS.map((v) => v.id));
const CONTRAST_ID_SET = new Set<string>(MATERIAL_CONTRASTS.map((c) => c.id));

export function isMaterialVariant(value: unknown): value is MaterialVariant {
  return typeof value === "string" && VARIANT_ID_SET.has(value);
}

export function isMaterialContrast(value: unknown): value is MaterialContrast {
  return typeof value === "string" && CONTRAST_ID_SET.has(value);
}

export function contrastLevelOf(contrast: MaterialContrast): number {
  if (contrast === "high") return 1.0;
  if (contrast === "medium") return 0.5;
  return 0.0;
}

export function findMaterialSeedPreset(id: string): MaterialSeedPreset | undefined {
  return MATERIAL_SEED_PRESETS.find((p) => p.id === id);
}

export function isMaterialThemeId(id: string): boolean {
  return id === MATERIAL_CUSTOM_THEME_ID || findMaterialSeedPreset(id) !== undefined;
}

/** Validates persisted Material palette state; invalid fields fall back cleanly to defaults. */
export function normalizeMaterialConfig(raw: unknown): MaterialPaletteConfig {
  if (typeof raw !== "object" || raw === null) {
    return {
      seedHex: DEFAULT_MATERIAL_SEED,
      variant: DEFAULT_MATERIAL_VARIANT,
      contrast: DEFAULT_MATERIAL_CONTRAST,
    };
  }
  const rec = raw as Record<string, unknown>;
  const seedHex =
    normalizeAccentHex(typeof rec.seedHex === "string" ? rec.seedHex : null) ??
    DEFAULT_MATERIAL_SEED;
  const variant = isMaterialVariant(rec.variant) ? rec.variant : DEFAULT_MATERIAL_VARIANT;
  const contrast = isMaterialContrast(rec.contrast) ? rec.contrast : DEFAULT_MATERIAL_CONTRAST;
  return { seedHex, variant, contrast };
}

// ============================================================================
// Official DynamicScheme Construction & Token Mapping
// ============================================================================

const VIBRANT_HUES = [0.0, 41.0, 61.0, 101.0, 131.0, 181.0, 251.0, 301.0, 360.0];
const VIBRANT_SECONDARY_ROT = [18.0, 15.0, 10.0, 12.0, 15.0, 18.0, 15.0, 12.0, 12.0];
const VIBRANT_TERTIARY_ROT = [35.0, 30.0, 20.0, 25.0, 30.0, 35.0, 30.0, 25.0, 25.0];

const EXPRESSIVE_HUES = [0.0, 21.0, 51.0, 121.0, 151.0, 191.0, 271.0, 321.0, 360.0];
const EXPRESSIVE_SECONDARY_ROT = [45.0, 95.0, 45.0, 20.0, 45.0, 90.0, 45.0, 45.0, 45.0];
const EXPRESSIVE_TERTIARY_ROT = [120.0, 120.0, 20.0, 45.0, 20.0, 15.0, 20.0, 120.0, 120.0];

function sanitizeDegrees(deg: number): number {
  const m = deg % 360.0;
  return m < 0 ? m + 360.0 : m;
}

/**
 * Creates a `TonalPalette` with exact `(hue, chroma)` without running `KeyColor.create()`'s
 * 14-step max-chroma binary search (which is only read by `*PaletteKeyColor` tokens we do not
 * emit). `tone(t)` and `getHct(t)` use `this.hue`, `this.chroma`, and `this.cache` identically
 * to `TonalPalette.fromHueAndChroma`.
 */
function fastTonalPalette(hue: number, chroma: number, fallbackKey: Hct): TonalPalette {
  const pal = Object.create(TonalPalette.prototype) as {
    hue: number;
    chroma: number;
    keyColor: Hct;
    cache: Map<number, number>;
  };
  pal.hue = hue;
  pal.chroma = chroma;
  pal.keyColor = fallbackKey;
  pal.cache = new Map();
  return pal as unknown as TonalPalette;
}

// Matches `Variant` enum in `@material/material-color-utilities/dynamiccolor/variant.js`
// (not re-exported from package root in 0.3.0).
const MCU_VARIANT = {
  MONOCHROME: 0,
  NEUTRAL: 1,
  TONAL_SPOT: 2,
  VIBRANT: 3,
  EXPRESSIVE: 4,
  FIDELITY: 5,
  CONTENT: 6,
  RAINBOW: 7,
  FRUIT_SALAD: 8,
} as const;

interface SharedVariantPalettes {
  readonly sourceColorArgb: number;
  readonly variantEnum: number;
  readonly primaryPalette: TonalPalette;
  readonly secondaryPalette: TonalPalette;
  readonly tertiaryPalette: TonalPalette;
  readonly neutralPalette: TonalPalette;
  readonly neutralVariantPalette: TonalPalette;
}

const MAX_PALETTE_CACHE = 96;
const paletteCache = new Map<string, SharedVariantPalettes>();
const tempCacheBySeed = new Map<string, TemperatureCache>();

function getTemperatureCache(seedHex: string, hct: Hct): TemperatureCache {
  let cached = tempCacheBySeed.get(seedHex);
  if (!cached) {
    if (tempCacheBySeed.size >= 32) {
      const oldest = tempCacheBySeed.keys().next().value;
      if (oldest !== undefined) tempCacheBySeed.delete(oldest);
    }
    cached = new TemperatureCache(hct);
    tempCacheBySeed.set(seedHex, cached);
  }
  return cached;
}

function getSharedVariantPalettes(
  normalizedSeed: string,
  variant: MaterialVariant,
): SharedVariantPalettes {
  const key = `${normalizedSeed}|${variant}`;
  const hit = paletteCache.get(key);
  if (hit) return hit;

  const sourceColorArgb = argbFromHex(normalizedSeed);
  const hct = Hct.fromInt(sourceColorArgb);
  let entry: SharedVariantPalettes;

  switch (variant) {
    case "neutral":
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.NEUTRAL,
        primaryPalette: fastTonalPalette(hct.hue, 12.0, hct),
        secondaryPalette: fastTonalPalette(hct.hue, 8.0, hct),
        tertiaryPalette: fastTonalPalette(hct.hue, 16.0, hct),
        neutralPalette: fastTonalPalette(hct.hue, 2.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, 2.0, hct),
      };
      break;
    case "vibrant":
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.VIBRANT,
        primaryPalette: fastTonalPalette(hct.hue, 200.0, hct),
        secondaryPalette: fastTonalPalette(
          DynamicScheme.getRotatedHue(hct, VIBRANT_HUES, VIBRANT_SECONDARY_ROT),
          24.0,
          hct,
        ),
        tertiaryPalette: fastTonalPalette(
          DynamicScheme.getRotatedHue(hct, VIBRANT_HUES, VIBRANT_TERTIARY_ROT),
          32.0,
          hct,
        ),
        neutralPalette: fastTonalPalette(hct.hue, 10.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, 12.0, hct),
      };
      break;
    case "expressive":
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.EXPRESSIVE,
        primaryPalette: fastTonalPalette(sanitizeDegrees(hct.hue + 240.0), 40.0, hct),
        secondaryPalette: fastTonalPalette(
          DynamicScheme.getRotatedHue(hct, EXPRESSIVE_HUES, EXPRESSIVE_SECONDARY_ROT),
          24.0,
          hct,
        ),
        tertiaryPalette: fastTonalPalette(
          DynamicScheme.getRotatedHue(hct, EXPRESSIVE_HUES, EXPRESSIVE_TERTIARY_ROT),
          32.0,
          hct,
        ),
        neutralPalette: fastTonalPalette(hct.hue + 15.0, 8.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue + 15.0, 12.0, hct),
      };
      break;
    case "fidelity": {
      const complement = DislikeAnalyzer.fixIfDisliked(
        getTemperatureCache(normalizedSeed, hct).complement,
      );
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.FIDELITY,
        primaryPalette: fastTonalPalette(hct.hue, hct.chroma, hct),
        secondaryPalette: fastTonalPalette(
          hct.hue,
          Math.max(hct.chroma - 32.0, hct.chroma * 0.5),
          hct,
        ),
        tertiaryPalette: TonalPalette.fromHct(complement),
        neutralPalette: fastTonalPalette(hct.hue, hct.chroma / 8.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, hct.chroma / 8.0 + 4.0, hct),
      };
      break;
    }
    case "content": {
      const tertiaryHct = DislikeAnalyzer.fixIfDisliked(
        getTemperatureCache(normalizedSeed, hct).analogous(3, 6)[2]!,
      );
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.CONTENT,
        primaryPalette: fastTonalPalette(hct.hue, hct.chroma, hct),
        secondaryPalette: fastTonalPalette(
          hct.hue,
          Math.max(hct.chroma - 32.0, hct.chroma * 0.5),
          hct,
        ),
        tertiaryPalette: TonalPalette.fromHct(tertiaryHct),
        neutralPalette: fastTonalPalette(hct.hue, hct.chroma / 8.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, hct.chroma / 8.0 + 4.0, hct),
      };
      break;
    }
    case "monochrome":
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.MONOCHROME,
        primaryPalette: fastTonalPalette(hct.hue, 0.0, hct),
        secondaryPalette: fastTonalPalette(hct.hue, 0.0, hct),
        tertiaryPalette: fastTonalPalette(hct.hue, 0.0, hct),
        neutralPalette: fastTonalPalette(hct.hue, 0.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, 0.0, hct),
      };
      break;
    case "rainbow":
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.RAINBOW,
        primaryPalette: fastTonalPalette(hct.hue, 48.0, hct),
        secondaryPalette: fastTonalPalette(hct.hue, 16.0, hct),
        tertiaryPalette: fastTonalPalette(sanitizeDegrees(hct.hue + 60.0), 24.0, hct),
        neutralPalette: fastTonalPalette(hct.hue, 0.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, 0.0, hct),
      };
      break;
    case "fruit-salad":
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.FRUIT_SALAD,
        primaryPalette: fastTonalPalette(sanitizeDegrees(hct.hue - 50.0), 48.0, hct),
        secondaryPalette: fastTonalPalette(sanitizeDegrees(hct.hue - 50.0), 36.0, hct),
        tertiaryPalette: fastTonalPalette(hct.hue, 36.0, hct),
        neutralPalette: fastTonalPalette(hct.hue, 10.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, 16.0, hct),
      };
      break;
    case "tonal-spot":
    default:
      entry = {
        sourceColorArgb,
        variantEnum: MCU_VARIANT.TONAL_SPOT,
        primaryPalette: fastTonalPalette(hct.hue, 36.0, hct),
        secondaryPalette: fastTonalPalette(hct.hue, 16.0, hct),
        tertiaryPalette: fastTonalPalette(sanitizeDegrees(hct.hue + 60.0), 24.0, hct),
        neutralPalette: fastTonalPalette(hct.hue, 6.0, hct),
        neutralVariantPalette: fastTonalPalette(hct.hue, 8.0, hct),
      };
      break;
  }

  if (paletteCache.size >= MAX_PALETTE_CACHE) {
    const oldest = paletteCache.keys().next().value;
    if (oldest !== undefined) paletteCache.delete(oldest);
  }
  paletteCache.set(key, entry);
  return entry;
}

export function createMaterialScheme(
  seedHex: string,
  variant: MaterialVariant,
  isDark: boolean,
  contrast: MaterialContrast,
): DynamicScheme {
  const normalized = normalizeAccentHex(seedHex) ?? DEFAULT_MATERIAL_SEED;
  const shared = getSharedVariantPalettes(normalized, variant);
  return new DynamicScheme({
    sourceColorArgb: shared.sourceColorArgb,
    variant: shared.variantEnum,
    contrastLevel: contrastLevelOf(contrast),
    isDark,
    primaryPalette: shared.primaryPalette,
    secondaryPalette: shared.secondaryPalette,
    tertiaryPalette: shared.tertiaryPalette,
    neutralPalette: shared.neutralPalette,
    neutralVariantPalette: shared.neutralVariantPalette,
  });
}

export interface MaterialOfficialTokens {
  readonly surface: string;
  readonly surfaceContainerLowest: string;
  readonly surfaceContainerLow: string;
  readonly surfaceContainer: string;
  readonly surfaceContainerHigh: string;
  readonly surfaceContainerHighest: string;
  readonly onSurface: string;
  readonly onSurfaceVariant: string;
  readonly primary: string;
  readonly onPrimary: string;
  readonly primaryContainer: string;
  readonly onPrimaryContainer: string;
  readonly secondary: string;
  readonly onSecondary: string;
  readonly secondaryContainer: string;
  readonly onSecondaryContainer: string;
  readonly tertiary: string;
  readonly onTertiary: string;
  readonly tertiaryContainer: string;
  readonly onTertiaryContainer: string;
  readonly outline: string;
  readonly outlineVariant: string;
}

/** Extracts the official Material Design 3 dynamic color tokens from a `DynamicScheme`. */
export function extractOfficialSchemeTokens(scheme: DynamicScheme): MaterialOfficialTokens {
  return {
    surface: hexFromArgb(MDC.surface.getArgb(scheme)),
    surfaceContainerLowest: hexFromArgb(MDC.surfaceContainerLowest.getArgb(scheme)),
    surfaceContainerLow: hexFromArgb(MDC.surfaceContainerLow.getArgb(scheme)),
    surfaceContainer: hexFromArgb(MDC.surfaceContainer.getArgb(scheme)),
    surfaceContainerHigh: hexFromArgb(MDC.surfaceContainerHigh.getArgb(scheme)),
    surfaceContainerHighest: hexFromArgb(MDC.surfaceContainerHighest.getArgb(scheme)),
    onSurface: hexFromArgb(MDC.onSurface.getArgb(scheme)),
    onSurfaceVariant: hexFromArgb(MDC.onSurfaceVariant.getArgb(scheme)),
    primary: hexFromArgb(MDC.primary.getArgb(scheme)),
    onPrimary: hexFromArgb(MDC.onPrimary.getArgb(scheme)),
    primaryContainer: hexFromArgb(MDC.primaryContainer.getArgb(scheme)),
    onPrimaryContainer: hexFromArgb(MDC.onPrimaryContainer.getArgb(scheme)),
    secondary: hexFromArgb(MDC.secondary.getArgb(scheme)),
    onSecondary: hexFromArgb(MDC.onSecondary.getArgb(scheme)),
    secondaryContainer: hexFromArgb(MDC.secondaryContainer.getArgb(scheme)),
    onSecondaryContainer: hexFromArgb(MDC.onSecondaryContainer.getArgb(scheme)),
    tertiary: hexFromArgb(MDC.tertiary.getArgb(scheme)),
    onTertiary: hexFromArgb(MDC.onTertiary.getArgb(scheme)),
    tertiaryContainer: hexFromArgb(MDC.tertiaryContainer.getArgb(scheme)),
    onTertiaryContainer: hexFromArgb(MDC.onTertiaryContainer.getArgb(scheme)),
    outline: hexFromArgb(MDC.outline.getArgb(scheme)),
    outlineVariant: hexFromArgb(MDC.outlineVariant.getArgb(scheme)),
  };
}

/**
 * Tone of the window base (sidebar, tab bars, status bar) where it is opaque, taken from the
 * secondary palette as Chrome does for its frame (`kColorSysHeader` is Secondary90 in light). In
 * dark Chrome puts the frame below the page; Ait keeps its base above it, as far apart.
 */
export const OPAQUE_BASE_TONE = { light: 90, dark: 18 } as const;

function mapSchemeToModeVars(
  scheme: DynamicScheme,
  mode: "light" | "dark",
  opaqueBase: boolean,
): Record<string, ThemeCssVarValue> {
  const isDark = mode === "dark";
  const tokens = extractOfficialSchemeTokens(scheme);
  const baseMode = DEFAULT_THEME.cssVars[mode];

  const background = tokens.surface;
  const foreground = tokens.onSurface;
  const base = opaqueBase
    ? hexFromArgb(scheme.secondaryPalette.tone(OPAQUE_BASE_TONE[mode]))
    : undefined;
  // Without a material behind the window only color tells the levels apart: one step further each.
  const card = isDark
    ? opaqueBase
      ? tokens.surfaceContainer
      : tokens.surfaceContainerLow
    : tokens.surfaceContainerLowest;
  const popover = isDark
    ? opaqueBase
      ? tokens.surfaceContainerHigh
      : tokens.surfaceContainer
    : tokens.surfaceContainerLowest;
  const muted = opaqueBase ? tokens.surfaceContainer : tokens.surfaceContainerLow;
  const secondary = opaqueBase ? tokens.surfaceContainerHighest : tokens.surfaceContainerHigh;
  const accent = secondary;
  const primary = tokens.primary;
  const primaryForeground = tokens.onPrimary;
  const primaryInk = ensureReadableAccentText(
    primary,
    [background, card, popover, muted, ...(base ? [base] : [])],
    MIN_TEXT_CONTRAST,
  );

  // The other `ait-*` keys stay unset so `applyGrayscaleHierarchy()` derives them to its contrast
  // targets; over a material the base does too.
  return {
    ...(base ? { "ait-sidebar": base } : {}),
    background,
    foreground,
    card,
    "card-foreground": foreground,
    popover,
    "popover-foreground": foreground,
    primary,
    "primary-foreground": primaryForeground,
    "primary-ink": primaryInk,
    secondary,
    "secondary-foreground": foreground,
    muted,
    "muted-foreground": tokens.onSurfaceVariant,
    accent,
    "accent-foreground": foreground,
    // Keep semantic status colors fixed and recognizable regardless of seed hue.
    destructive: baseMode.destructive!,
    "destructive-fill": baseMode["destructive-fill"]!,
    "destructive-foreground": baseMode["destructive-foreground"]!,
    success: baseMode.success!,
    warning: baseMode.warning!,
    info: baseMode.info!,
    border: tokens.outlineVariant,
    input: tokens.outline,
    field: baseMode.field!,
    ring: primary,
    overlay: baseMode.overlay!,
    stage: baseMode.stage!,
    "stage-foreground": baseMode["stage-foreground"]!,
    thumb: baseMode.thumb!,
    "chart-1": tokens.primary,
    "chart-2": tokens.secondary,
    "chart-3": tokens.tertiary,
    "chart-4": tokens.primaryContainer,
    "chart-5": tokens.tertiaryContainer,
    syntax: baseMode.syntax!,
  };
}

/**
 * Generates a full light + dark `StandardShadcnThemeJson` from a Material You seed color,
 * variant, and contrast level.
 */
export function buildMaterialThemeJson(input: {
  readonly seedHex: string;
  readonly variant?: MaterialVariant;
  readonly contrast?: MaterialContrast;
  readonly id?: string;
  readonly label?: string;
  /** The window's base is a plain color, not a material of the system. */
  readonly opaqueBase?: boolean;
}): StandardShadcnThemeJson {
  const normalized = normalizeAccentHex(input.seedHex) ?? DEFAULT_MATERIAL_SEED;
  const variant = input.variant ?? DEFAULT_MATERIAL_VARIANT;
  const contrast = input.contrast ?? DEFAULT_MATERIAL_CONTRAST;

  const lightScheme = createMaterialScheme(normalized, variant, false, contrast);
  const darkScheme = createMaterialScheme(normalized, variant, true, contrast);

  return {
    ...(input.id ? { id: input.id, name: input.id } : { name: MATERIAL_CUSTOM_THEME_ID }),
    label: input.label ?? `Material (${normalized})`,
    cssVars: {
      theme: { ...(DEFAULT_THEME.cssVars.theme ?? {}) },
      light: mapSchemeToModeVars(lightScheme, "light", input.opaqueBase === true),
      dark: mapSchemeToModeVars(darkScheme, "dark", input.opaqueBase === true),
    },
  };
}

export function buildMaterialThemePreset(input: {
  readonly id: string;
  readonly label: string;
  readonly seedHex: string;
  readonly variant?: MaterialVariant;
  readonly contrast?: MaterialContrast;
  readonly opaqueBase?: boolean;
}): RegisteredThemePreset {
  const normalized = normalizeAccentHex(input.seedHex) ?? DEFAULT_MATERIAL_SEED;
  const variant = input.variant ?? DEFAULT_MATERIAL_VARIANT;
  const contrast = input.contrast ?? DEFAULT_MATERIAL_CONTRAST;
  return {
    id: input.id,
    label: input.label,
    source: "builtin",
    swatch: normalized,
    json: buildMaterialThemeJson({
      id: input.id,
      label: input.label,
      seedHex: normalized,
      variant,
      contrast,
      opaqueBase: input.opaqueBase,
    }),
  };
}

// ============================================================================
// 3-Wedge Material You Swatch Preview Colors
// ============================================================================

/**
 * Returns the three Material You swatch wedge colors for a seed and a variant:
 * top half = primary, bottom-left = secondaryContainer, bottom-right = tertiary.
 * Always at standard contrast: a swatch is there to tell hues apart, and a higher contrast darkens
 * (or lightens) every one of them towards the same color.
 */
export function materialSwatchColors(
  seedHex: string,
  variant: MaterialVariant,
  isDark: boolean,
): MaterialSwatchColors {
  const scheme = createMaterialScheme(seedHex, variant, isDark, "standard");
  return {
    primary: hexFromArgb(MDC.primary.getArgb(scheme)),
    secondary: hexFromArgb(MDC.secondaryContainer.getArgb(scheme)),
    tertiary: hexFromArgb(MDC.tertiary.getArgb(scheme)),
    onPrimary: hexFromArgb(MDC.onPrimary.getArgb(scheme)),
    surface: hexFromArgb(MDC.surface.getArgb(scheme)),
  };
}

/**
 * Returns 3-wedge swatch preview colors for static presets (Ait built-ins & legacy ELY)
 * so every palette option shares the same Material You circular swatch visual language.
 */
export function presetSwatchColors(
  preset: RegisteredThemePreset,
  isDark: boolean,
): MaterialSwatchColors {
  const vars = preset.json.cssVars[isDark ? "dark" : "light"];
  const str = (key: string, fallback: string): string => {
    const v = vars[key];
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback;
  };

  if (preset.id === "ait-quiet-default") {
    return isDark
      ? {
          primary: "#d4d4d8",
          secondary: "#37373a",
          tertiary: "#71717a",
          onPrimary: "#111113",
          surface: "#111113",
        }
      : {
          primary: "#18181b",
          secondary: "#e5e5e5",
          tertiary: "#71717a",
          onPrimary: "#fafafa",
          surface: "#ffffff",
        };
  }
  if (preset.id === "ait-pure-black") {
    return isDark
      ? {
          primary: "#000000",
          secondary: "#262626",
          tertiary: "#d4d4d8",
          onPrimary: "#ffffff",
          surface: "#000000",
        }
      : {
          primary: "#09090b",
          secondary: "#d4d4d8",
          tertiary: "#52525b",
          onPrimary: "#ffffff",
          surface: "#ffffff",
        };
  }

  const primary = str("primary", preset.swatch ?? DEFAULT_MATERIAL_SEED);
  const secondary = str("secondary", isDark ? "#27272a" : "#e4e4e7");
  const tertiary = str("muted-foreground", isDark ? "#71717a" : "#52525b");
  const onPrimary = str("primary-foreground", isDark ? "#111113" : "#ffffff");
  const surface = str("background", isDark ? "#111113" : "#ffffff");
  return { primary, secondary, tertiary, onPrimary, surface };
}

// ============================================================================
// HCT Sliders & Gradient Helpers (Custom Color Picker)
// ============================================================================

export interface HctComponents {
  readonly hue: number;
  readonly chroma: number;
  readonly tone: number;
}

export function hexToHct(hex: string): HctComponents {
  const normalized = normalizeAccentHex(hex) ?? DEFAULT_MATERIAL_SEED;
  const hct = Hct.fromInt(argbFromHex(normalized));
  return {
    hue: Math.round(hct.hue) % 360,
    chroma: Math.round(hct.chroma),
    tone: Math.round(hct.tone),
  };
}

export function hctToHex(hue: number, chroma: number, tone = 50): string {
  const h = ((hue % 360) + 360) % 360;
  const c = Math.max(0, Math.min(120, chroma));
  const t = Math.max(10, Math.min(90, tone));
  return hexFromArgb(Hct.from(h, c, t).toInt()).toLowerCase();
}

export function hctHueGradientStops(steps = 12): readonly string[] {
  const stops: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const hue = (i / steps) * 360;
    stops.push(hctToHex(hue, 72, 55));
  }
  return stops;
}

export function hctChromaGradientStops(hue: number, steps = 6): readonly string[] {
  const stops: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const chroma = (i / steps) * 100;
    stops.push(hctToHex(hue, chroma, 52));
  }
  return stops;
}

// ============================================================================
// Local Image Color Extraction (Official QuantizerCelebi + Score)
// ============================================================================

const IMAGE_EXTRACT_MAX_DIM = 128;

/**
 * Downsamples an RGBA buffer to fit within `maxDim × maxDim` and converts opaque pixels
 * to ARGB integers ready for `QuantizerCelebi.quantize`.
 */
export function downsampleRgbaToArgb(
  width: number,
  height: number,
  rgba: Uint8Array,
  maxDim = IMAGE_EXTRACT_MAX_DIM,
): number[] {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return [];
  }
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));
  const pixels: number[] = [];

  for (let y = 0; y < targetH; y += 1) {
    const srcY = Math.min(height - 1, Math.floor(((y + 0.5) * height) / targetH));
    for (let x = 0; x < targetW; x += 1) {
      const srcX = Math.min(width - 1, Math.floor(((x + 0.5) * width) / targetW));
      const idx = (srcY * width + srcX) * 4;
      const a = rgba[idx + 3]!;
      if (a < 128) continue;
      pixels.push(argbFromRgb(rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!));
    }
  }
  return pixels;
}

/**
 * Runs Google's official `QuantizerCelebi` + `Score` on a downsampled RGBA image to return
 * up to `desired` (default 4) ranked Material You candidate seed hex colors.
 */
export function extractSeedColorsFromRgba(
  width: number,
  height: number,
  rgba: Uint8Array,
  desired = 4,
): readonly string[] {
  const pixels = downsampleRgbaToArgb(width, height, rgba, IMAGE_EXTRACT_MAX_DIM);
  if (pixels.length === 0) return [DEFAULT_MATERIAL_SEED];

  const quantized = QuantizerCelebi.quantize(pixels, 128);
  const scored = Score.score(quantized, {
    desired,
    fallbackColorARGB: argbFromHex(DEFAULT_MATERIAL_SEED),
  });

  const unique: string[] = [];
  for (const argb of scored) {
    const hex = hexFromArgb(argb).toLowerCase();
    if (!unique.includes(hex)) unique.push(hex);
    if (unique.length >= desired) break;
  }
  return unique.length > 0 ? unique : [DEFAULT_MATERIAL_SEED];
}

/**
 * Decodes local image bytes (PNG, JPEG, BMP) with zero network upload, downsamples large
 * images to <=128px, and extracts up to `desired` (default 4) Material You seed candidates.
 */
export async function extractSeedColorsFromImageBytes(
  bytes: Uint8Array,
  desired = 4,
): Promise<readonly string[]> {
  const decoded = await decodeImageBytes(bytes, IMAGE_EXTRACT_MAX_DIM);
  return extractSeedColorsFromRgba(decoded.width, decoded.height, decoded.rgba, desired);
}

/**
 * Generates a small deterministic 4-quadrant wallpaper PNG (ocean teal, sunset coral,
 * lavender indigo, and warm gold) for local testing and built-in sample extraction.
 */
export function createSampleWallpaperPng(): Uint8Array {
  const w = 32;
  const h = 32;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      let r: number;
      let g: number;
      let b: number;
      if (y < h / 2 && x < w / 2) {
        // Deep ocean teal
        r = 18;
        g = 148;
        b = 144;
      } else if (y < h / 2) {
        // Warm sunset coral
        r = 224;
        g = 86;
        b = 62;
      } else if (x < w / 2) {
        // Royal indigo-violet
        r = 104;
        g = 72;
        b = 208;
      } else {
        // Golden amber
        r = 228;
        g = 168;
        b = 32;
      }
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return encodeUncompressedPng(w, h, rgba);
}
