/**
 * System accent color resolution and WCAG contrast helpers.
 *
 * Pure functions stay free of NSH host globals so unit tests can exercise
 * every edge case (null/invalid accents, light/dark switches, extreme colors,
 * default selection on macOS vs other platforms, and upgrade preservation).
 */

import { relativeLuminance } from "./grayscale-hierarchy";
import type { RegisteredThemePreset, StandardShadcnThemeJson, ThemeCssVarValue } from "./theme-bus";

export const SYSTEM_THEME_ID = "system";
export const DEFAULT_THEME_ID = "ait-quiet-default";
export const MIN_TEXT_CONTRAST = 4.5;

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface HslColor {
  readonly h: number; // 0..360
  readonly s: number; // 0..1
  readonly l: number; // 0..1
}

/**
 * Normalizes a `#RGB` or `#RRGGBB` string into lowercase `#rrggbb`.
 * Returns `null` for empty, nullish, or malformed values.
 */
export function normalizeAccentHex(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (short?.[1]) {
    const [r, g, b] = short[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const full = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (full?.[1]) {
    return `#${full[1].toLowerCase()}`;
  }
  return null;
}

export function hexToRgb(hex: string): RgbColor | null {
  const normalized = normalizeAccentHex(hex);
  if (!normalized) return null;
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16),
  };
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(rgb: RgbColor): string {
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

/** Luminance of a hex color; black when it is malformed. */
function hexLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  return rgb ? relativeLuminance([rgb.r, rgb.g, rgb.b, 1]) : 0;
}

/** Contrast of two hex colors. */
export function hexContrastRatio(foregroundHex: string, backgroundHex: string): number {
  const a = hexLuminance(foregroundHex);
  const b = hexLuminance(backgroundHex);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function rgbToHsl(rgb: RgbColor): HslColor {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l };
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  switch (max) {
    case r:
      h = (g - b) / d + (g < b ? 6 : 0);
      break;
    case g:
      h = (b - r) / d + 2;
      break;
    default:
      h = (r - g) / d + 4;
      break;
  }
  return { h: h * 60, s, l };
}

function hueToRgb(p: number, q: number, t: number): number {
  let wrapped = t;
  if (wrapped < 0) wrapped += 1;
  if (wrapped > 1) wrapped -= 1;
  if (wrapped < 1 / 6) return p + (q - p) * 6 * wrapped;
  if (wrapped < 1 / 2) return q;
  if (wrapped < 2 / 3) return p + (q - p) * (2 / 3 - wrapped) * 6;
  return p;
}

export function hslToRgb(hsl: HslColor): RgbColor {
  const h = ((hsl.h % 360) + 360) % 360;
  const s = Math.max(0, Math.min(1, hsl.s));
  const l = Math.max(0, Math.min(1, hsl.l));

  if (s === 0) {
    const v = clampByte(l * 255);
    return { r: v, g: v, b: v };
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hn = h / 360;
  return {
    r: clampByte(hueToRgb(p, q, hn + 1 / 3) * 255),
    g: clampByte(hueToRgb(p, q, hn) * 255),
    b: clampByte(hueToRgb(p, q, hn - 1 / 3) * 255),
  };
}

/** White on an accent is kept from this contrast up (WCAG's bar for UI parts and large text). */
export const MIN_ON_ACCENT_CONTRAST = 3;

/**
 * Picks the ink on a filled accent: white as the platforms draw it while it reaches 3:1, black on
 * light accents (yellow and the like) where white would not read.
 */
export function pickPrimaryForeground(primaryHex: string): "#000000" | "#ffffff" {
  const normalized = normalizeAccentHex(primaryHex);
  if (!normalized) return "#ffffff";
  return hexContrastRatio("#ffffff", normalized) >= MIN_ON_ACCENT_CONTRAST ? "#ffffff" : "#000000";
}

function meetsAllBackgrounds(
  colorHex: string,
  backgrounds: readonly string[],
  minContrast: number,
): boolean {
  return backgrounds.every((bg) => hexContrastRatio(colorHex, bg) >= minContrast);
}

/**
 * Returns `accentHex` unchanged when it already clears `minContrast` against
 * every background surface. Otherwise adjusts only HSL lightness (preserving
 * hue and saturation) to the closest passing value.
 */
export function ensureReadableAccentText(
  accentHex: string,
  backgrounds: readonly string[],
  minContrast: number = MIN_TEXT_CONTRAST,
): string {
  const normalized = normalizeAccentHex(accentHex);
  if (!normalized) return accentHex;

  const validBgs = backgrounds
    .map((bg) => normalizeAccentHex(bg))
    .filter((bg): bg is string => bg !== null);
  if (validBgs.length === 0 || meetsAllBackgrounds(normalized, validBgs, minContrast)) {
    return normalized;
  }

  const rgb = hexToRgb(normalized);
  if (!rgb) return normalized;
  const hsl = rgbToHsl(rgb);

  // Search lightness in 0.002 steps across [0, 1] and pick the closest passing value.
  let bestHex: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  const steps = 500;
  for (let i = 0; i <= steps; i += 1) {
    const l = i / steps;
    const candidate = rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l }));
    if (!meetsAllBackgrounds(candidate, validBgs, minContrast)) continue;
    const dist = Math.abs(l - hsl.l);
    if (dist < bestDist - 1e-9) {
      bestDist = dist;
      bestHex = candidate;
    }
  }

  if (bestHex !== null) return bestHex;

  const avgLum = validBgs.reduce((sum, bg) => sum + hexLuminance(bg), 0) / validBgs.length;
  return avgLum >= 0.5 ? "#000000" : "#ffffff";
}

function surfaceBackgrounds(palette: Record<string, ThemeCssVarValue>): string[] {
  const keys = ["background", "card", "popover", "muted"] as const;
  const out: string[] = [];
  for (const key of keys) {
    const v = palette[key];
    if (typeof v === "string" && normalizeAccentHex(v)) {
      out.push(v);
    }
  }
  return out;
}

function applyAccentToMode(
  palette: Record<string, ThemeCssVarValue>,
  accentHex: string,
): Record<string, ThemeCssVarValue> {
  const backgrounds = surfaceBackgrounds(palette);
  const primaryInk = ensureReadableAccentText(accentHex, backgrounds, MIN_TEXT_CONTRAST);
  const primaryForeground = pickPrimaryForeground(accentHex);
  return {
    ...palette,
    primary: accentHex,
    "primary-foreground": primaryForeground,
    "primary-ink": primaryInk,
    ring: accentHex,
  };
}

/**
 * Builds the System palette JSON from the default theme JSON:
 * - All grays, status colors (`success`, `warning`, `destructive`, `info`),
 *   and hover `accent` / `accent-foreground` stay identical to `baseJson`.
 * - Only `primary`, `ring`, `primary-foreground`, and `primary-ink` follow
 *   the platform accent color.
 */
export function buildSystemThemeJson(
  baseJson: StandardShadcnThemeJson,
  accentHex: string,
): StandardShadcnThemeJson {
  const normalized = normalizeAccentHex(accentHex);
  if (!normalized) return baseJson;
  return {
    ...baseJson,
    name: SYSTEM_THEME_ID,
    label: "System",
    cssVars: {
      ...(baseJson.cssVars.theme ? { theme: { ...baseJson.cssVars.theme } } : {}),
      light: applyAccentToMode(baseJson.cssVars.light, normalized),
      dark: applyAccentToMode(baseJson.cssVars.dark, normalized),
    },
  };
}

export function buildSystemThemePreset(
  basePreset: RegisteredThemePreset,
  accentHex: string,
): RegisteredThemePreset | null {
  const normalized = normalizeAccentHex(accentHex);
  if (!normalized) return null;
  return {
    id: SYSTEM_THEME_ID,
    label: "System",
    source: "builtin",
    swatch: normalized,
    json: buildSystemThemeJson(basePreset.json, normalized),
  };
}

/**
 * Resolves the active theme ID at startup:
 * - Any persisted user selection (builtin, System, or custom) is strictly kept.
 * - Only when no theme has ever been saved: macOS defaults to `"system"`,
 *   all other platforms default to `"ait-quiet-default"`.
 */
export function resolveInitialThemeId(os: string, savedThemeId: string | null | undefined): string {
  if (typeof savedThemeId === "string" && savedThemeId.trim().length > 0) {
    return savedThemeId.trim();
  }
  return os === "macos" ? SYSTEM_THEME_ID : DEFAULT_THEME_ID;
}

/**
 * Resolves which preset should actually render for a given stored `activeId`
 * and current system `accentHex`. When `activeId === "system"` and the system
 * reports no accent color, falls back to `defaultPreset` for rendering while
 * callers keep `activeId === "system"` persisted for recovery.
 */
export function resolveEffectivePreset(input: {
  readonly activeId: string;
  readonly accentHex: string | null | undefined;
  readonly defaultPreset: RegisteredThemePreset | undefined;
  readonly presets: readonly RegisteredThemePreset[];
}): RegisteredThemePreset | undefined {
  const { activeId, accentHex, defaultPreset, presets } = input;
  if (activeId === SYSTEM_THEME_ID) {
    if (defaultPreset) {
      const systemPreset = buildSystemThemePreset(defaultPreset, accentHex ?? "");
      if (systemPreset) return systemPreset;
    }
    return defaultPreset;
  }
  return presets.find((p) => p.id === activeId) ?? defaultPreset;
}

/**
 * Stable deduplication key for reactive theme re-application so accent/scheme
 * updates take effect immediately without redundant re-compiles or loops.
 */
export function computeThemeApplyKey(input: {
  readonly mode: string;
  readonly accentHex: string | null | undefined;
  readonly activeId: string;
  readonly syntaxThemeId: string | null;
}): string {
  const normalized = normalizeAccentHex(input.accentHex) ?? "none";
  return `${input.mode}|${normalized}|${input.activeId}|${input.syntaxThemeId ?? "preset"}`;
}
