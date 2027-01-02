// Pure appearance sizing, font family, and density normalization helpers.
// Kept in `contracts/` so store, runtime, theme, and UI layers share one source of truth
// without circular imports.

export const UI_DENSITIES = ["compact", "default", "comfortable", "large"] as const;

export type UiDensity = (typeof UI_DENSITIES)[number];

export const DEFAULT_UI_DENSITY: UiDensity = "default";

export const UI_DENSITY_OPTIONS: readonly { readonly value: UiDensity; readonly label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "comfortable", label: "Comfortable" },
  { value: "large", label: "Large" },
];

export const DEFAULT_UI_FONT_SIZE = 13;
export const MIN_UI_FONT_SIZE = 10;
export const MAX_UI_FONT_SIZE = 21;

export const DEFAULT_BODY_FONT_SIZE = 14;
export const MIN_BODY_FONT_SIZE = 10;
export const MAX_BODY_FONT_SIZE = 21;

export const DEFAULT_CODE_FONT_SIZE = 13;
export const MIN_CODE_FONT_SIZE = 9;
export const MAX_CODE_FONT_SIZE = 22;

export const DEFAULT_READING_MAX_WIDTH = 820;
export const MIN_READING_MAX_WIDTH = 600;
export const MAX_READING_MAX_WIDTH = 4000;

const MAX_FONT_FAMILY_LENGTH = 200;

const GENERIC_FONT_FAMILIES: ReadonlySet<string> = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "cursive",
  "fantasy",
]);

/** Normalizes a persisted or incoming UI density value; unknown values fall back to `"default"`. */
export function normalizeUiDensity(value: unknown): UiDensity {
  if (
    value === "compact" ||
    value === "default" ||
    value === "comfortable" ||
    value === "large"
  ) {
    return value;
  }
  return DEFAULT_UI_DENSITY;
}

/**
 * Validates and trims a font family string (matching upstream `sanitizeFontFamily`).
 * Returns `""` for explicit empty (system default), or `null` when malformed/unsafe.
 */
export function sanitizeFontFamily(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.length > MAX_FONT_FAMILY_LENGTH) return null;
  if (/[;{}<>]/.test(trimmed)) return null;
  if ([...trimmed].some((ch) => ch.charCodeAt(0) <= 0x1f)) return null;
  return trimmed;
}

/** Normalizes a persisted or incoming font family string, falling back to `""` (default). */
export function normalizeFontFamily(value: unknown): string {
  return sanitizeFontFamily(value) ?? "";
}

/** Clamps a numeric font size or length into `[min, max]`, falling back to `fallback` when invalid. */
export function clampIntegerSetting(
  value: unknown,
  bounds: { readonly min: number; readonly max: number; readonly fallback: number },
): number {
  let num = Number.NaN;
  if (typeof value === "number") {
    num = value;
  } else if (typeof value === "string" && value.trim().length > 0) {
    num = Number(value);
  }
  if (!Number.isFinite(num)) return bounds.fallback;
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(num)));
}

/** Extracts the primary family name from a CSS font stack (e.g. `'JetBrains Mono', monospace` → `JetBrains Mono`). */
export function primaryFontFamilyName(family: string): string {
  const first = family.split(",")[0]?.trim() ?? "";
  if (
    first.length >= 2 &&
    ((first.startsWith('"') && first.endsWith('"')) ||
      (first.startsWith("'") && first.endsWith("'")))
  ) {
    return first.slice(1, -1).trim();
  }
  return first;
}

/**
 * Checks whether a sanitized font family is installed on the machine.
 * Empty string (system default) and CSS generic families always pass.
 * When `installed` is empty (platform cannot enumerate fonts), returns `true`.
 */
export function isFontFamilyInstalled(
  family: string,
  installed: readonly { readonly family: string }[],
): boolean {
  const trimmed = family.trim();
  if (trimmed.length === 0) return true;
  if (installed.length === 0) return true;
  const primary = primaryFontFamilyName(trimmed).toLowerCase();
  if (!primary || GENERIC_FONT_FAMILIES.has(primary)) return true;
  return installed.some((entry) => entry.family.toLowerCase() === primary);
}

/**
 * Maps `uiFontSize` to NSH's `setFontScale` argument.
 * Default `13pt` returns `"system"` so Android/iOS follow system text sizing and desktop stays at 1.0.
 */
export function resolveUiFontScale(uiFontSize: unknown): number | "system" {
  const size = clampIntegerSetting(uiFontSize, {
    min: MIN_UI_FONT_SIZE,
    max: MAX_UI_FONT_SIZE,
    fallback: DEFAULT_UI_FONT_SIZE,
  });
  if (size === DEFAULT_UI_FONT_SIZE) return "system";
  return size / DEFAULT_UI_FONT_SIZE;
}

/** Effective numeric scale applied by `uiFontSize` (`1` at default `13pt`). */
export function uiFontScaleFactor(uiFontSize: unknown): number {
  const resolved = resolveUiFontScale(uiFontSize);
  return resolved === "system" ? 1 : resolved;
}

/**
 * Unscales a target point size against the app's `uiFontSize` factor so components whose size is
 * controlled independently (conversation body, reasoning, code) never compound with `setFontScale`.
 */
export function compensateUiFontScale(targetPt: number, uiFontSize: unknown): number {
  const scale = uiFontScaleFactor(uiFontSize);
  return scale === 1 ? targetPt : Number((targetPt / scale).toFixed(2));
}

/** Computes the user message bubble font size (15pt at default bodyFontSize 14pt). */
export function userMessageTargetFontSize(bodyFontSize: unknown): number {
  const body = clampIntegerSetting(bodyFontSize, {
    min: MIN_BODY_FONT_SIZE,
    max: MAX_BODY_FONT_SIZE,
    fallback: DEFAULT_BODY_FONT_SIZE,
  });
  return body + 1;
}

/** Computes the reasoning trace font size (12pt at default bodyFontSize 14pt). */
export function reasoningTargetFontSize(bodyFontSize: unknown): number {
  const body = clampIntegerSetting(bodyFontSize, {
    min: MIN_BODY_FONT_SIZE,
    max: MAX_BODY_FONT_SIZE,
    fallback: DEFAULT_BODY_FONT_SIZE,
  });
  return Math.max(MIN_BODY_FONT_SIZE, body - 2);
}

export interface NormalizedAppearanceFields {
  readonly uiFontFamily: string;
  readonly monoFontFamily: string;
  readonly uiFontSize: number;
  readonly bodyFontSize: number;
  readonly codeFontSize: number;
  readonly uiDensity: UiDensity;
  readonly readingMaxWidth: number;
}

/**
 * Normalizes appearance typography & sizing fields from persisted storage or live patches,
 * handling legacy upstream keys (`uiBaseFontSize`, `contentFontSize`, `contentMaxWidth`) and
 * clamping out-of-range / NaN / invalid values to safe defaults.
 */
export function normalizeAppearanceFields(
  raw: Readonly<Record<string, unknown>>,
): NormalizedAppearanceFields {
  const rawUiSize = raw.uiFontSize !== undefined ? raw.uiFontSize : raw.uiBaseFontSize;
  const rawBodySize = raw.bodyFontSize !== undefined ? raw.bodyFontSize : raw.contentFontSize;
  const rawWidth = raw.readingMaxWidth !== undefined ? raw.readingMaxWidth : raw.contentMaxWidth;

  return {
    uiFontFamily: normalizeFontFamily(raw.uiFontFamily),
    monoFontFamily: normalizeFontFamily(raw.monoFontFamily),
    uiFontSize: clampIntegerSetting(rawUiSize, {
      min: MIN_UI_FONT_SIZE,
      max: MAX_UI_FONT_SIZE,
      fallback: DEFAULT_UI_FONT_SIZE,
    }),
    bodyFontSize: clampIntegerSetting(rawBodySize, {
      min: MIN_BODY_FONT_SIZE,
      max: MAX_BODY_FONT_SIZE,
      fallback: DEFAULT_BODY_FONT_SIZE,
    }),
    codeFontSize: clampIntegerSetting(raw.codeFontSize, {
      min: MIN_CODE_FONT_SIZE,
      max: MAX_CODE_FONT_SIZE,
      fallback: DEFAULT_CODE_FONT_SIZE,
    }),
    uiDensity: normalizeUiDensity(raw.uiDensity),
    readingMaxWidth: clampIntegerSetting(rawWidth, {
      min: MIN_READING_MAX_WIDTH,
      max: MAX_READING_MAX_WIDTH,
      fallback: DEFAULT_READING_MAX_WIDTH,
    }),
  };
}
