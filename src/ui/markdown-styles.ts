// Unified app-style Markdown table and frontmatter styles shared by every `<TextView>` and
// `MarkdownPreview` across the app (chat replies, reasoning traces, tool cards, file preview,
// plan/approval cards, notepad, and bot replies).
//
// `nsh-base@0.12.0` exposes seven table parts (`table`, `tableScroll`, `tableGrid`, `tableRow`,
// `tableHead`, `tableCell`, `tableHeaderCell`). It does not expose odd/even zebra-row parts,
// last-row parts, first-column parts, or `fadingEdgeLength` on `tableScroll`. Within those
// engine capabilities, this module removes the default outer box, vertical/horizontal gridlines,
// and solid grey header bar; aligns column 0 flush with body text (`paddingLeft: 0`); distinguishes
// rows via vertical rhythm (plus crisp hairlines in high-contrast mode); keeps tabular numbers;
// and scales table typography with the user's `bodyFontSize` appearance setting.

import type { StyleProp, TextStyle, ViewStyle } from "nsh";
import { colorScheme, token } from "nsh";
import type { TextViewClasses, TextViewStyles } from "nsh/base";

import {
  clampIntegerSetting,
  compensateUiFontScale,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  MAX_BODY_FONT_SIZE,
  MIN_BODY_FONT_SIZE,
} from "@/contracts";
import { designTokens, withAlpha } from "@/theme";

export interface MarkdownTableStyleOptions {
  /** User's configured reading body font size in pt (defaults to 14pt). */
  readonly bodyFontSize?: number;
  /** User's configured UI font size in pt (defaults to 13pt) for scale compensation. */
  readonly uiFontSize?: number;
  /** Explicit dark-mode flag; defaults to active `colorScheme() === "dark"`. */
  readonly dark?: boolean;
  /** Explicit high-contrast flag; defaults to host `highContrast()` when exposed. */
  readonly highContrast?: boolean;
  /** Card corner radius override (defaults to active `designTokens().cardRadius`). */
  readonly cardRadius?: number;
}

/** Reads optional runtime high-contrast accessibility flag when exposed by the host runtime. */
export function prefersHighContrast(): boolean {
  const g = globalThis as Record<string, unknown>;
  return typeof g.highContrast === "function"
    ? Boolean((g.highContrast as () => unknown)())
    : false;
}

export interface MarkdownTableTypography {
  readonly bodyPt: number;
  readonly bodyLineHeight: number;
  readonly headerPt: number;
  readonly headerLineHeight: number;
}

/** Resolves compensated table cell and header typography from `bodyFontSize` & `uiFontSize`. */
export function resolveMarkdownTableTypography(
  options?: Pick<MarkdownTableStyleOptions, "bodyFontSize" | "uiFontSize">,
): MarkdownTableTypography {
  const bodyTarget = clampIntegerSetting(options?.bodyFontSize, {
    min: MIN_BODY_FONT_SIZE,
    max: MAX_BODY_FONT_SIZE,
    fallback: DEFAULT_BODY_FONT_SIZE,
  });
  const headerTarget = Math.max(MIN_BODY_FONT_SIZE, bodyTarget - 2);
  const uiFontSize = options?.uiFontSize ?? DEFAULT_UI_FONT_SIZE;
  const bodyPt = compensateUiFontScale(bodyTarget, uiFontSize);
  const headerPt = compensateUiFontScale(headerTarget, uiFontSize);
  return {
    bodyPt,
    bodyLineHeight: Math.round(bodyPt * 1.45),
    headerPt,
    headerLineHeight: Math.round(headerPt * 1.4),
  };
}

/**
 * Part classes applied to every `TextView` to strip `shadcn-nsh`'s default hairline table grid
 * (`border-t border-l border-line`) and `nsh-base`'s grey header bar.
 */
export function markdownTableClasses(): TextViewClasses {
  return {
    tableGrid: "border-0",
    tableHead: "bg-transparent",
    tableCell: "border-0",
  };
}

/**
 * App-style part styles for Markdown tables inside `TextView`:
 * - Zero outer frame, zero vertical lines, zero gridlines in standard contrast
 * - Transparent header row with secondary muted color, medium weight, one step smaller than body
 * - First column flush with body text left edge (`paddingLeft: 0`, generous right gutter)
 * - Harmonious vertical rhythm between rows vs wrapped lines within a cell
 * - High-contrast fallback restores crisp horizontal row separators
 * - Constrained width (`minWidth: 0`, `maxWidth: "100%"`) so wide tables scroll horizontally inside
 *   `tableScroll` without pushing out narrow (600pt) viewports or cards
 */
export function markdownTableStyles(options?: MarkdownTableStyleOptions): TextViewStyles {
  const typography = resolveMarkdownTableTypography(options);
  const highContrast = options?.highContrast ?? prefersHighContrast();
  const mutedFg = String(token("muted-foreground"));
  const borderColor = String(token("border"));

  return {
    table: {
      width: "100%",
      minWidth: 0,
      maxWidth: "100%",
      marginVertical: 4,
      fontSize: typography.bodyPt,
      lineHeight: typography.bodyLineHeight,
    },
    tableScroll: {
      width: "100%",
      minWidth: 0,
      maxWidth: "100%",
    },
    tableGrid: {
      borderWidth: 0,
      borderTopWidth: 0,
      borderRightWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
    },
    tableRow: highContrast
      ? {
          backgroundColor: "transparent",
          borderTopWidth: 0,
          borderRightWidth: 0,
          borderLeftWidth: 0,
          borderBottomWidth: 1,
          borderColor,
        }
      : {
          backgroundColor: "transparent",
          borderWidth: 0,
        },
    tableHead: highContrast
      ? {
          backgroundColor: "transparent",
          borderTopWidth: 0,
          borderRightWidth: 0,
          borderLeftWidth: 0,
          borderBottomWidth: 1,
          borderColor: mutedFg,
        }
      : {
          backgroundColor: "transparent",
          borderWidth: 0,
        },
    tableCell: {
      borderWidth: 0,
      borderTopWidth: 0,
      borderRightWidth: 0,
      borderBottomWidth: 0,
      borderLeftWidth: 0,
      paddingLeft: 0,
      paddingRight: 18,
      paddingVertical: 9,
      fontSize: typography.bodyPt,
      lineHeight: typography.bodyLineHeight,
      fontVariant: ["tabular-nums"],
    },
    tableHeaderCell: {
      fontSize: typography.headerPt,
      lineHeight: typography.headerLineHeight,
      fontWeight: "500",
      color: mutedFg,
      paddingTop: 2,
      paddingBottom: 10,
    },
  };
}

export interface FrontMatterTableStyles {
  readonly container: ViewStyle;
  readonly row: (index: number) => ViewStyle;
  readonly keyText: TextStyle;
  readonly valueText: TextStyle;
}

/**
 * Shared borderless rounded surface style for YAML frontmatter tables in `MarkdownPreview`
 * (and Notepad, which uses `FileEditor` -> `MarkdownPreview`). Matches `designTokens().cardRadius`
 * with continuous corners and zero square-corner bleed.
 */
export function frontMatterTableStyles(options?: MarkdownTableStyleOptions): FrontMatterTableStyles {
  const typography = resolveMarkdownTableTypography(options);
  const dark = options?.dark ?? colorScheme() === "dark";
  const highContrast = options?.highContrast ?? prefersHighContrast();
  const radius = options?.cardRadius ?? designTokens().cardRadius;
  const fg = String(token("foreground"));
  const mutedFg = String(token("muted-foreground"));
  const borderColor = String(token("border"));

  const surfaceBg = withAlpha(fg, dark ? 0.04 : 0.03);
  const altRowBg = withAlpha(fg, dark ? 0.035 : 0.025);

  return {
    container: {
      borderRadius: radius,
      borderCurve: "continuous",
      overflow: "hidden",
      backgroundColor: surfaceBg,
      paddingVertical: 6,
      ...(highContrast
        ? { borderWidth: 1, borderColor }
        : { borderWidth: 0 }),
    },
    row: (index: number): ViewStyle => ({
      flexDirection: "row",
      alignItems: "flex-start",
      columnGap: 16,
      paddingHorizontal: 14,
      paddingVertical: 7,
      ...(index % 2 === 1 ? { backgroundColor: altRowBg } : {}),
      ...(highContrast && index > 0
        ? { borderTopWidth: 1, borderColor }
        : { borderTopWidth: 0 }),
    }),
    keyText: {
      width: 132,
      flexShrink: 0,
      fontSize: typography.headerPt,
      lineHeight: typography.headerLineHeight,
      fontWeight: "500",
      color: mutedFg,
    },
    valueText: {
      flex: 1,
      minWidth: 0,
      fontSize: typography.bodyPt,
      lineHeight: typography.bodyLineHeight,
      color: fg,
    },
  };
}

/** Merges two `TextViewClasses` maps by concatenating non-empty class lists per part. */
export function mergeTextViewClasses(
  base: TextViewClasses | undefined,
  override: TextViewClasses | undefined,
): TextViewClasses | undefined {
  if (!base) return override;
  if (!override) return base;
  const merged: Record<string, string | null | undefined> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value == null) continue;
    const prev = merged[key];
    merged[key] = prev ? `${prev} ${value}` : value;
  }
  return merged as TextViewClasses;
}

function isPlainStyleObject(
  value: StyleProp<TextStyle> | null | undefined,
): value is TextStyle {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeStylePart(
  base: StyleProp<TextStyle> | null | undefined,
  override: StyleProp<TextStyle> | null | undefined,
): StyleProp<TextStyle> | null | undefined {
  if (override === undefined) return base;
  if (override === null || base == null) return override;
  if (isPlainStyleObject(base) && isPlainStyleObject(override)) {
    return { ...base, ...override };
  }
  return [base, override];
}

/** Merges two `TextViewStyles` maps per part so caller overrides layer cleanly over defaults. */
export function mergeTextViewStyles(
  base: TextViewStyles | undefined,
  override: TextViewStyles | undefined,
): TextViewStyles | undefined {
  if (!base) return override;
  if (!override) return base;
  const merged: Record<string, StyleProp<TextStyle> | null | undefined> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    merged[key] = mergeStylePart(merged[key], value);
  }
  return merged as TextViewStyles;
}
