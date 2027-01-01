// Derived neutral grayscale hierarchy & WCAG contrast auditing across every palette.
// Derives seven `ait-*` surface/divider/placeholder variables by mixing each palette's own
// `background` and `foreground` to hit the contrast ratios in `docs/policy/ui-design-spec.md`,
// without mutating any user-chosen color (`background`, `foreground`, `primary`, etc.).
// Explicit `ait-*` values present in a theme JSON are always preserved verbatim.

import { signal } from "nsh";
import type { AppTheme } from "shadcn-nsh/theme";

import type { StandardShadcnThemeJson, ThemeCssVarValue } from "./theme-bus";

export type ThemeMode = "light" | "dark";

export type AitGrayscaleToken =
  | "ait-sidebar"
  | "ait-card-header"
  | "ait-hover"
  | "ait-selected"
  | "ait-secondary"
  | "ait-divider"
  | "ait-placeholder";

export const AIT_GRAYSCALE_TOKENS: readonly AitGrayscaleToken[] = [
  "ait-sidebar",
  "ait-card-header",
  "ait-hover",
  "ait-selected",
  "ait-secondary",
  "ait-divider",
  "ait-placeholder",
];

/**
 * Target WCAG contrast ratios vs the palette's `background`, aligned with SPEC.md's
 * grayscale hierarchy table (Light and Dark have separate ladders).
 */
export const GRAYSCALE_CONTRAST_TARGETS: Readonly<
  Record<ThemeMode, Readonly<Record<AitGrayscaleToken, number>>>
> = {
  light: {
    "ait-sidebar": 1.04,
    "ait-card-header": 1.11,
    "ait-hover": 1.12,
    "ait-selected": 1.26,
    "ait-secondary": 1.12,
    "ait-divider": 1.18,
    "ait-placeholder": 4.65,
  },
  dark: {
    "ait-sidebar": 1.07,
    "ait-card-header": 1.14,
    "ait-hover": 1.24,
    "ait-selected": 1.6,
    "ait-secondary": 1.58,
    "ait-divider": 1.19,
    "ait-placeholder": 4.65,
  },
};

export const MIN_SECONDARY_TEXT_CONTRAST = 4.5;
export const MIN_PLACEHOLDER_TEXT_CONTRAST = 4.5;
export const MIN_BODY_TEXT_CONTRAST = 13;

/** sRGB channel tuple `[r, g, b, a]` where `r,g,b` ∈ `[0, 255]` and `a` ∈ `[0, 1]`. */
export type RgbaColor = readonly [number, number, number, number];

export interface ThemeContrastWarning {
  readonly mode: ThemeMode;
  readonly token: "muted-foreground" | "ait-placeholder";
  readonly role: string;
  readonly ratio: number;
  readonly minimum: number;
}

const contrastWarningsSig = signal<readonly ThemeContrastWarning[]>([]);

/** Active theme's low-contrast warnings (empty when all text/placeholder tokens pass >= 4.5:1). */
export const themeContrastWarnings = () => contrastWarningsSig();

/** Human-readable low-contrast warning banner text for the active theme, or `null`. */
export const lastThemeContrastWarning = (): string | null =>
  formatContrastWarnings(contrastWarningsSig());

// ============================================================================
// Pure color parsing & WCAG 2.x luminance / contrast maths
// ============================================================================

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function oklchToRgba(l: number, c: number, hDeg: number, alpha = 1): RgbaColor {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1,
    -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1,
    -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1,
  ];
  const srgb = linear.map((v) => {
    const clamped = clamp(v, 0, 1);
    const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return encoded * 255;
  });
  return [srgb[0]!, srgb[1]!, srgb[2]!, clamp(alpha, 0, 1)];
}

/** Parses `#hex` (3/4/6/8 digits), `oklch(...)`, and `rgb(...)`/`rgba(...)` color strings. */
export function parseThemeColor(raw: string): RgbaColor | null {
  const input = raw.trim();
  if (!input) return null;

  if (/^#[0-9a-f]{3,8}$/i.test(input)) {
    let hex = input.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      hex = [...hex].map((ch) => ch + ch).join("");
    }
    if (hex.length !== 6 && hex.length !== 8) return null;
    const byte = (offset: number) => Number.parseInt(hex.slice(offset, offset + 2), 16);
    return [byte(0), byte(2), byte(4), hex.length === 8 ? byte(6) / 255 : 1];
  }

  const oklch = input.match(
    /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+|none)(?:\s*\/\s*([\d.]+)(%?))?\s*\)$/i,
  );
  if (oklch) {
    const l = oklch[2] ? Number(oklch[1]) / 100 : Number(oklch[1]);
    const c = Number(oklch[3]);
    const h = oklch[4]?.toLowerCase() === "none" ? 0 : Number(oklch[4]);
    const a = oklch[5] ? (oklch[6] ? Number(oklch[5]) / 100 : Number(oklch[5])) : 1;
    if ([l, c, h, a].every(Number.isFinite)) return oklchToRgba(l, c, h, a);
    return null;
  }

  const rgb = input.match(
    /^rgba?\(\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i,
  );
  if (rgb) {
    const chan = (val: string, pct: string) =>
      clamp(pct ? (Number(val) / 100) * 255 : Number(val), 0, 255);
    const r = chan(rgb[1]!, rgb[2]!);
    const g = chan(rgb[3]!, rgb[4]!);
    const b = chan(rgb[5]!, rgb[6]!);
    const a = rgb[7] ? clamp(rgb[8] ? Number(rgb[7]) / 100 : Number(rgb[7]), 0, 1) : 1;
    if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
  }

  return null;
}

/** Alpha-composites `fg` over opaque `bg`. */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = clamp(fg[3], 0, 1);
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ];
}

/** WCAG 2.x relative luminance for an sRGB color. */
export function relativeLuminance(color: RgbaColor): number {
  const toLinear = (channel: number) => {
    const v = clamp(channel / 255, 0, 1);
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(color[0]) + 0.7152 * toLinear(color[1]) + 0.0722 * toLinear(color[2]);
}

/** WCAG 2.x contrast ratio between two opaque colors (always >= 1). */
export function contrastRatio(a: RgbaColor, b: RgbaColor): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rgbToHex(color: RgbaColor): string {
  const hexByte = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${hexByte(color[0])}${hexByte(color[1])}${hexByte(color[2])}`;
}

/**
 * Mixes `bg` toward `fg` by ratio `t ∈ [0, 1]` so the resulting color matches `targetRatio`
 * against `bg`. Never invents colors outside the `[bg, fg]` segment: if `contrast(fg, bg)` is
 * already below `targetRatio`, clamps at `fg`.
 */
export function mixToContrast(
  bg: RgbaColor,
  fg: RgbaColor,
  targetRatio: number,
  minFloor?: number,
): string {
  const opaqueFg = compositeOver(fg, bg);
  const maxContrast = contrastRatio(opaqueFg, bg);
  if (maxContrast <= targetRatio) {
    return rgbToHex(opaqueFg);
  }

  const mix = (t: number): RgbaColor => [
    bg[0] + (opaqueFg[0] - bg[0]) * t,
    bg[1] + (opaqueFg[1] - bg[1]) * t,
    bg[2] + (opaqueFg[2] - bg[2]) * t,
    1,
  ];

  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(mix(mid), bg) < targetRatio) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  let result = rgbToHex(mix(hi));
  if (minFloor != null && maxContrast >= minFloor) {
    const parsed = parseThemeColor(result);
    if (parsed && contrastRatio(parsed, bg) < minFloor) {
      for (let t = hi; t <= 1; t += 0.002) {
        const candidate = rgbToHex(mix(t));
        const candidateColor = parseThemeColor(candidate);
        if (candidateColor && contrastRatio(candidateColor, bg) >= minFloor) {
          result = candidate;
          break;
        }
      }
    }
  }
  return result;
}

// ============================================================================
// Derivation & contrast audit
// ============================================================================

function readStringVar(
  vars: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = vars?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveColorVar(
  key: string,
  primary: Record<string, unknown>,
  fallback?: Record<string, unknown>,
  depth = 0,
): RgbaColor | null {
  if (depth > 4) return null;
  const raw = readStringVar(primary, key) ?? readStringVar(fallback, key);
  if (!raw) return null;
  const varMatch = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(raw);
  if (varMatch?.[1]) {
    return resolveColorVar(varMatch[1], primary, fallback, depth + 1);
  }
  return parseThemeColor(raw);
}

/**
 * Derives all seven `ait-*` variables for one mode (`light` or `dark`).
 * Explicit `ait-*` definitions in `rawVars` win verbatim; missing ones are mixed from
 * `background` and `foreground` to match `GRAYSCALE_CONTRAST_TARGETS[mode]`.
 */
export function deriveModeGrayscaleVars(
  rawVars: Record<string, ThemeCssVarValue> | undefined,
  compiledVars: Record<string, unknown>,
  mode: ThemeMode,
): Record<AitGrayscaleToken, string> {
  const rawRecord = (rawVars ?? {}) as Record<string, unknown>;
  const bg =
    resolveColorVar("background", rawRecord, compiledVars) ??
    (mode === "dark" ? ([17, 17, 19, 1] as const) : ([255, 255, 255, 1] as const));
  const fg =
    resolveColorVar("foreground", rawRecord, compiledVars) ??
    (mode === "dark" ? ([236, 236, 239, 1] as const) : ([20, 20, 22, 1] as const));

  const targets = GRAYSCALE_CONTRAST_TARGETS[mode];
  const out = {} as Record<AitGrayscaleToken, string>;
  for (const key of AIT_GRAYSCALE_TOKENS) {
    const explicit = readStringVar(rawRecord, key);
    if (explicit) {
      out[key] = explicit;
    } else {
      const floor = key === "ait-placeholder" ? MIN_PLACEHOLDER_TEXT_CONTRAST : undefined;
      out[key] = mixToContrast(bg, fg, targets[key], floor);
    }
  }
  return out;
}

/** Audits compiled theme `cssVars` for secondary text and placeholder contrast < 4.5:1. */
export function auditCompiledThemeContrast(
  compiled: AppTheme,
): readonly ThemeContrastWarning[] {
  const cssVars = (
    compiled.theme as unknown as {
      cssVars: { light: Record<string, unknown>; dark: Record<string, unknown> };
    }
  ).cssVars;

  const warnings: ThemeContrastWarning[] = [];
  for (const mode of ["light", "dark"] as const) {
    const vars = cssVars[mode];
    const bg = resolveColorVar("background", vars);
    if (!bg) continue;

    const checks: readonly {
      token: "muted-foreground" | "ait-placeholder";
      role: string;
      minimum: number;
    }[] = [
      {
        token: "muted-foreground",
        role: "secondary text",
        minimum: MIN_SECONDARY_TEXT_CONTRAST,
      },
      {
        token: "ait-placeholder",
        role: "placeholder text",
        minimum: MIN_PLACEHOLDER_TEXT_CONTRAST,
      },
    ];

    for (const check of checks) {
      const color = resolveColorVar(check.token, vars);
      if (!color) continue;
      const ratio = contrastRatio(compositeOver(color, bg), bg);
      if (ratio < check.minimum) {
        warnings.push({
          mode,
          token: check.token,
          role: check.role,
          ratio: Number(ratio.toFixed(2)),
          minimum: check.minimum,
        });
      }
    }
  }
  return warnings;
}

export function formatContrastWarnings(warnings: readonly ThemeContrastWarning[]): string | null {
  if (warnings.length === 0) return null;
  const details = warnings
    .map((w) => `${w.mode} ${w.role} (${w.ratio.toFixed(2)}:1 < ${w.minimum}:1)`)
    .join(", ");
  return `Low contrast detected: ${details}. Theme colors were kept as defined.`;
}

/**
 * Single integration hook for `theme-bus.ts`: attaches derived `ait-*` grayscale variables to
 * `compiled.theme.cssVars` (honoring any explicit `ait-*` overrides in `json`, never mutating
 * user-chosen colors) and optionally updates the reactive low-contrast warning signal.
 */
export function applyGrayscaleHierarchy(
  compiled: AppTheme,
  json: StandardShadcnThemeJson,
  options?: { readonly publishWarnings?: boolean },
): readonly ThemeContrastWarning[] {
  const nshTheme = compiled.theme as unknown as {
    cssVars: { light: Record<string, unknown>; dark: Record<string, unknown> };
  };

  const lightDerived = deriveModeGrayscaleVars(json.cssVars.light, nshTheme.cssVars.light, "light");
  const darkDerived = deriveModeGrayscaleVars(json.cssVars.dark, nshTheme.cssVars.dark, "dark");

  nshTheme.cssVars.light = { ...nshTheme.cssVars.light, ...lightDerived };
  nshTheme.cssVars.dark = { ...nshTheme.cssVars.dark, ...darkDerived };

  const warnings = auditCompiledThemeContrast(compiled);
  if (options?.publishWarnings) {
    contrastWarningsSig.set(warnings);
  }
  return warnings;
}

/** Publishes contrast warnings for the active compiled theme (warn only, never mutates colors). */
export function publishThemeContrastWarnings(compiled: AppTheme): readonly ThemeContrastWarning[] {
  const warnings = auditCompiledThemeContrast(compiled);
  contrastWarningsSig.set(warnings);
  return warnings;
}
