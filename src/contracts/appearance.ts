// Pure appearance sizing, font family, Auto display scaling, and density normalization helpers.
// Kept in `contracts/` so store, runtime, theme, and UI layers share one source of truth
// without circular imports.

export const UI_DENSITIES = ["auto", "compact", "default", "comfortable", "large"] as const;

export type UiDensity = (typeof UI_DENSITIES)[number];

export const DEFAULT_UI_DENSITY: UiDensity = "auto";

export const UI_DENSITY_OPTIONS: readonly { readonly value: UiDensity; readonly label: string }[] = [
  { value: "auto", label: "Auto" },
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

/** Horizontal logical PPI treated as 1.0x under Linux Auto interface sizing (27" 2K ≈ 109 PPI). */
export const AUTO_DISPLAY_BASE_PPI = 112;
export const AUTO_DISPLAY_MIN_SCALE = 1.0;
export const AUTO_DISPLAY_MAX_SCALE = 1.5;
export const AUTO_DISPLAY_STEP = 0.05;
const AUTO_DISPLAY_MAX_ASPECT_DIFF = 0.15;
const AUTO_DISPLAY_MIN_WIDTH_MM = 150;
const AUTO_DISPLAY_MAX_WIDTH_MM = 1200;
const AUTO_DISPLAY_MIN_HEIGHT_MM = 100;
const AUTO_DISPLAY_MAX_HEIGHT_MM = 700;
const AUTO_DISPLAY_MIN_PPI = 40;
const AUTO_DISPLAY_MAX_PPI = 400;
const SYSTEM_SCALE_EPSILON = 0.01;
const MM_PER_INCH = 25.4;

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

/** Normalizes a persisted or incoming UI density value; unknown values fall back to `"auto"`. */
export function normalizeUiDensity(value: unknown): UiDensity {
  if (
    value === "auto" ||
    value === "compact" ||
    value === "default" ||
    value === "comfortable" ||
    value === "large"
  ) {
    return value;
  }
  return DEFAULT_UI_DENSITY;
}

export interface AutoDisplayScaleInput {
  readonly platformOs: string;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly widthMm: number | null | undefined;
  readonly heightMm: number | null | undefined;
  /** OS/compositor display scale factor (e.g. 1, 1.5, 2). */
  readonly scaleFactor?: number | null;
  /** OS text scale (e.g. gtk-xft-dpi / 96 on Linux). */
  readonly systemFontScale?: number | null;
}

export type AutoDisplayScaleReason =
  | "platform_managed"
  | "system_scaled"
  | "untrusted_edid"
  | "below_baseline"
  | "scaled";

export interface AutoDisplayScaleEvaluation {
  readonly scale: number;
  readonly horizontalPpi: number | null;
  readonly verticalPpi: number | null;
  readonly reason: AutoDisplayScaleReason;
}

/**
 * Evaluates the automatic display scale factor for a monitor.
 *
 * - macOS manages Retina/logical scaling itself → always `1.0`.
 * - Windows follows OS display scaling → always `1.0`.
 * - Mobile / web → always `1.0`.
 * - Linux: when the OS has NOT already applied display scaling (`scaleFactor ≈ 1`) or text
 *   scaling (`systemFontScale ≈ 1`), computes horizontal logical PPI (`logicalWidth / (widthMm / 25.4)`),
 *   rejects missing/unreasonable EDID sizes or >15% X/Y PPI mismatch, scales proportionally above
 *   `112` PPI in `0.05` steps, and clamps to `[1.0, 1.5]` (never shrinks below `1.0`).
 */
export function evaluateAutoDisplayScale(input: AutoDisplayScaleInput): AutoDisplayScaleEvaluation {
  const validLogical =
    Number.isFinite(input.logicalWidth) &&
    input.logicalWidth > 0 &&
    Number.isFinite(input.logicalHeight) &&
    input.logicalHeight > 0;
  const validMm =
    typeof input.widthMm === "number" &&
    Number.isFinite(input.widthMm) &&
    input.widthMm > 0 &&
    typeof input.heightMm === "number" &&
    Number.isFinite(input.heightMm) &&
    input.heightMm > 0;

  const horizontalPpi =
    validLogical && validMm ? input.logicalWidth / (input.widthMm! / MM_PER_INCH) : null;
  const verticalPpi =
    validLogical && validMm ? input.logicalHeight / (input.heightMm! / MM_PER_INCH) : null;

  if (input.platformOs !== "linux") {
    return { scale: 1, horizontalPpi, verticalPpi, reason: "platform_managed" };
  }

  const osScale = input.scaleFactor;
  if (typeof osScale === "number" && Number.isFinite(osScale) && Math.abs(osScale - 1) > SYSTEM_SCALE_EPSILON) {
    return { scale: 1, horizontalPpi, verticalPpi, reason: "system_scaled" };
  }

  const osFontScale = input.systemFontScale;
  if (
    typeof osFontScale === "number" &&
    Number.isFinite(osFontScale) &&
    Math.abs(osFontScale - 1) > SYSTEM_SCALE_EPSILON
  ) {
    return { scale: 1, horizontalPpi, verticalPpi, reason: "system_scaled" };
  }

  if (
    !validLogical ||
    !validMm ||
    input.widthMm! < AUTO_DISPLAY_MIN_WIDTH_MM ||
    input.widthMm! > AUTO_DISPLAY_MAX_WIDTH_MM ||
    input.heightMm! < AUTO_DISPLAY_MIN_HEIGHT_MM ||
    input.heightMm! > AUTO_DISPLAY_MAX_HEIGHT_MM ||
    horizontalPpi == null ||
    verticalPpi == null
  ) {
    return { scale: 1, horizontalPpi, verticalPpi, reason: "untrusted_edid" };
  }

  const aspectDiff = Math.abs(horizontalPpi - verticalPpi) / Math.max(horizontalPpi, verticalPpi);
  if (
    aspectDiff > AUTO_DISPLAY_MAX_ASPECT_DIFF ||
    horizontalPpi < AUTO_DISPLAY_MIN_PPI ||
    horizontalPpi > AUTO_DISPLAY_MAX_PPI
  ) {
    return { scale: 1, horizontalPpi, verticalPpi, reason: "untrusted_edid" };
  }

  const raw = horizontalPpi / AUTO_DISPLAY_BASE_PPI;
  if (raw <= 1) {
    return { scale: 1, horizontalPpi, verticalPpi, reason: "below_baseline" };
  }

  const steps = Math.round(raw / AUTO_DISPLAY_STEP);
  const clamped = Number(
    Math.min(AUTO_DISPLAY_MAX_SCALE, Math.max(AUTO_DISPLAY_MIN_SCALE, steps * AUTO_DISPLAY_STEP)).toFixed(2),
  );
  return {
    scale: clamped,
    horizontalPpi,
    verticalPpi,
    reason: clamped > 1 ? "scaled" : "below_baseline",
  };
}

/** Shorthand returning only the resolved Auto display scale factor in `[1.0, 1.5]`. */
export function computeAutoDisplayScale(input: AutoDisplayScaleInput): number {
  return evaluateAutoDisplayScale(input).scale;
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
 * Maps `uiFontSize` to its standalone user ratio (`"system"` at default `13pt`).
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

/** Effective user text-size ratio applied by `uiFontSize` (`1` at default `13pt`). */
export function uiFontScaleFactor(uiFontSize: unknown): number {
  const resolved = resolveUiFontScale(uiFontSize);
  return resolved === "system" ? 1 : resolved;
}

export interface SystemMultipliedFontScaleInput {
  readonly uiFontSize: unknown;
  readonly uiDensity?: unknown;
  readonly autoDisplayScale?: number;
  readonly systemFontScale?: number;
}

/**
 * Resolves the `setFontScale(...)` argument by multiplying OS text scaling (`systemFontScale`),
 * Auto display scaling (when `uiDensity === "auto"`), and the user's `uiFontSize` ratio:
 *
 *   `effectiveScale = systemFontScale × autoTextScale × (uiFontSize / DEFAULT_UI_FONT_SIZE)`
 *
 * Returns `"system"` whenever `autoTextScale × userRatio === 1.0` so NSH follows OS text scaling
 * natively without overriding it.
 */
export function resolveSystemMultipliedFontScale(
  input: SystemMultipliedFontScaleInput,
): number | "system" {
  const userRatio = uiFontScaleFactor(input.uiFontSize);
  const density = normalizeUiDensity(input.uiDensity);
  const autoScale =
    density === "auto" &&
    typeof input.autoDisplayScale === "number" &&
    Number.isFinite(input.autoDisplayScale) &&
    input.autoDisplayScale > 0
      ? input.autoDisplayScale
      : 1;
  const appMultiplier = userRatio * autoScale;
  if (Math.abs(appMultiplier - 1) < 1e-4) {
    return "system";
  }
  const systemScale =
    typeof input.systemFontScale === "number" &&
    Number.isFinite(input.systemFontScale) &&
    input.systemFontScale > 0
      ? input.systemFontScale
      : 1;
  return Number((systemScale * appMultiplier).toFixed(4));
}

/**
 * Unscales a target point size against the user's `uiFontSize` ratio so independently sized text
 * (conversation body, reasoning, user bubbles) never compounds with the `Text size` slider while
 * still scaling cleanly with `systemFontScale × autoDisplayScale`.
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
