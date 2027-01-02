// Dual-form-factor UI sizing, spacing, corner radius, and motion tokens.
// See `docs/policy/ui-design-spec.md` for measurement methodology and constraints:
// - Mobile ("compact"): measured from mobile reference screenshots (402pt baseline) + 44pt touch floor.
// - Desktop ("regular"): estimated for desktop pointer ergonomics (NOT measured from desktop screenshots).
// - Motion: self-defined iOS-standard spring physics; honors `reduceMotion()`.
// Mobile and desktop specs are completely decoupled: changing one never alters the other.

import { horizontalSizeClass, safeArea, signal } from "nsh";
import type { ThemePatch } from "shadcn-nsh/theme";

import {
  AUTO_DISPLAY_MAX_SCALE,
  AUTO_DISPLAY_MIN_SCALE,
  DEFAULT_UI_DENSITY,
  normalizeUiDensity,
  type UiDensity,
} from "@/contracts";

export type FormFactor = "mobile" | "desktop";
export type ControlStep = "sm" | "md" | "lg";

/**
 * Multiplier for manual component size tiers (`default` is exact 1.0 baseline).
 * Manual tiers are absolute (not multiplied by Auto), so picking `Default` always restores 1.0x
 * even on high-PPI Linux screens where `Auto` scales above 1.0x.
 */
export const UI_DENSITY_SCALE: Readonly<Record<Exclude<UiDensity, "auto">, number>> = Object.freeze({
  compact: 0.875,
  default: 1,
  comfortable: 1.125,
  large: 1.25,
});

const uiDensitySig = signal<UiDensity>(DEFAULT_UI_DENSITY);
const autoDisplayScaleSig = signal<number>(1);

/** Current reactive interface size / component density tier. */
export function uiDensity(): UiDensity {
  return uiDensitySig();
}

/** Updates the active interface density tier across all reactive token readers. */
export function setUiDensity(density: unknown): UiDensity {
  const next = normalizeUiDensity(density);
  if (uiDensitySig() !== next) {
    uiDensitySig.set(next);
  }
  return next;
}

/** Current reactive automatic display scale (`1.0` on macOS/Windows/mobile, `[1.0, 1.5]` on Linux). */
export function autoDisplayScale(): number {
  return autoDisplayScaleSig();
}

/** Updates the reactive automatic display scale factor (clamped to `[1.0, 1.5]`). */
export function setAutoDisplayScale(scale: number): number {
  const next =
    typeof scale === "number" && Number.isFinite(scale)
      ? Number(Math.min(AUTO_DISPLAY_MAX_SCALE, Math.max(AUTO_DISPLAY_MIN_SCALE, scale)).toFixed(2))
      : 1;
  if (autoDisplayScaleSig() !== next) {
    autoDisplayScaleSig.set(next);
  }
  return next;
}

/** Resolves the numeric component scale for `density` and an optional `autoScale` override. */
export function resolveUiDensityScale(
  density: UiDensity,
  autoScale: number = autoDisplayScaleSig(),
): number {
  if (density === "auto") {
    return typeof autoScale === "number" && Number.isFinite(autoScale) && autoScale > 0
      ? autoScale
      : 1;
  }
  return UI_DENSITY_SCALE[density];
}

/** Numeric scale factor for the active (or given) interface density tier. */
export function uiDensityScale(density?: UiDensity): number {
  return resolveUiDensityScale(density ?? uiDensitySig(), autoDisplayScaleSig());
}

export interface FormFactorTokens {
  readonly formFactor: FormFactor;
  /** Minimum interactive hit area along any side (pt). */
  readonly minHitTarget: number;
  readonly buttonHeight: Readonly<Record<ControlStep, number>>;
  readonly buttonRadius: Readonly<Record<ControlStep, number>> & { readonly pill: number };
  readonly buttonPaddingX: Readonly<Record<ControlStep, number>>;
  readonly iconButtonSize: Readonly<Record<ControlStep, number>>;
  readonly iconSize: Readonly<Record<ControlStep, number>>;
  /** Circular primary/secondary action button diameter (e.g. composer send / voice). */
  readonly roundActionDiameter: number;
  /** Minimum gap between adjacent interactive controls (pt). */
  readonly controlGap: number;
  /** Standard gap between icon buttons in a toolbar cluster (pt). */
  readonly toolbarGap: number;
  /** Horizontal inset from viewport / header / composer edge (pt). */
  readonly edgePaddingX: number;
  /** Card internal padding (pt). */
  readonly cardPadding: number;
  /** Card / approval / section surface corner radius (pt). */
  readonly cardRadius: number;
  /** Bottom sheet top corner radius (pt). */
  readonly sheetTopRadius: number;
  /** Sheet horizontal content inset (pt). */
  readonly sheetPaddingX: number;
  /** Modal dialog corner radius (pt). */
  readonly dialogRadius: number;
  /** Composer floating container corner radius (pt). */
  readonly composerRadius: number;
  /** From the message box to the sides of its pane (points). */
  readonly composerInset: number;
  /** Composer text field minimum height (pt). */
  readonly composerMinInputHeight: number;
  /** User message bubble geometry (pt). */
  readonly bubbleRadius: number;
  readonly bubblePaddingX: number;
  readonly bubblePaddingY: number;
  /** List row dimensions (pt). */
  readonly listRowMinHeight: number;
  readonly listRowTwoLineMinHeight: number;
  readonly listRowPaddingX: number;
  readonly listRowPaddingY: number;
  readonly listRowRadius: number;
  /** Section header vertical breathing space (pt). */
  readonly sectionHeaderTop: number;
  readonly sectionHeaderBottom: number;
  /** Single-line input / select / segmented control heights and radius (pt). */
  readonly inputHeight: Readonly<Record<ControlStep, number>>;
  readonly inputRadius: number;
  /** Desktop inset gap between floating solid panels and window edges / sibling panels (pt). */
  readonly windowPaneGap: number;
  /** Corner radius of floating solid content panels resting on the window backdrop (pt). */
  readonly windowPaneRadius: number;
}

/**
 * Mobile (touch / compact width < 600pt) tokens.
 * Measured from mobile App Store references normalized to 402pt width, with >= 44pt touch floor.
 */
export const MOBILE_TOKENS: FormFactorTokens = Object.freeze({
  formFactor: "mobile",
  minHitTarget: 44,
  buttonHeight: Object.freeze({ sm: 36, md: 44, lg: 48 }),
  buttonRadius: Object.freeze({ sm: 10, md: 12, lg: 14, pill: 999 }),
  buttonPaddingX: Object.freeze({ sm: 14, md: 18, lg: 20 }),
  iconButtonSize: Object.freeze({ sm: 36, md: 40, lg: 44 }),
  iconSize: Object.freeze({ sm: 16, md: 18, lg: 20 }),
  roundActionDiameter: 38,
  controlGap: 8,
  toolbarGap: 8,
  edgePaddingX: 16,
  cardPadding: 18,
  cardRadius: 20,
  sheetTopRadius: 24,
  sheetPaddingX: 20,
  dialogRadius: 20,
  composerRadius: 24,
  composerInset: 16,
  composerMinInputHeight: 48,
  bubbleRadius: 20,
  bubblePaddingX: 16,
  bubblePaddingY: 12,
  listRowMinHeight: 48,
  listRowTwoLineMinHeight: 64,
  listRowPaddingX: 14,
  listRowPaddingY: 12,
  listRowRadius: 12,
  sectionHeaderTop: 20,
  sectionHeaderBottom: 8,
  inputHeight: Object.freeze({ sm: 40, md: 44, lg: 48 }),
  inputRadius: 12,
  windowPaneGap: 0,
  windowPaneRadius: 0,
});

/**
 * Desktop (pointer / regular width >= 600pt) tokens.
 * Measured from Claude Desktop 20.12914.0 (1200x800, 100% scale; see `docs/policy/ui-design-spec.md`),
 * keeping Ait's existing hit areas at or above baseline (never shrinking larger Ait controls).
 */
export const DESKTOP_TOKENS: FormFactorTokens = Object.freeze({
  formFactor: "desktop",
  minHitTarget: 24,
  buttonHeight: Object.freeze({ sm: 24, md: 28, lg: 36 }),
  buttonRadius: Object.freeze({ sm: 6, md: 8, lg: 8, pill: 999 }),
  buttonPaddingX: Object.freeze({ sm: 8, md: 10, lg: 14 }),
  iconButtonSize: Object.freeze({ sm: 24, md: 28, lg: 32 }),
  iconSize: Object.freeze({ sm: 13, md: 16, lg: 18 }),
  roundActionDiameter: 28,
  controlGap: 6,
  toolbarGap: 4,
  edgePaddingX: 12,
  cardPadding: 16,
  cardRadius: 12,
  sheetTopRadius: 16,
  sheetPaddingX: 16,
  dialogRadius: 16,
  // The message box floats in its pane, as far from the sides as from the bottom. Far enough in that
  // its corners need not share centers with the pane's: with continuous corners they could not.
  composerRadius: 16,
  composerInset: 16,
  composerMinInputHeight: 44,
  bubbleRadius: 12,
  bubblePaddingX: 16,
  bubblePaddingY: 12,
  listRowMinHeight: 32,
  listRowTwoLineMinHeight: 46,
  listRowPaddingX: 10,
  listRowPaddingY: 6,
  listRowRadius: 8,
  sectionHeaderTop: 14,
  sectionHeaderBottom: 4,
  inputHeight: Object.freeze({ sm: 28, md: 28, lg: 36 }),
  inputRadius: 8,
  windowPaneGap: 8,
  windowPaneRadius: 12,
});

export interface SpringPhysics {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

/**
 * Self-defined iOS-standard spring & timing presets (not measured from static screenshots).
 */
export const MOTION_TOKENS = Object.freeze({
  springPress: Object.freeze({ stiffness: 460, damping: 34, mass: 1 }) satisfies SpringPhysics,
  springSnappy: Object.freeze({ stiffness: 380, damping: 30, mass: 0.9 }) satisfies SpringPhysics,
  springSmooth: Object.freeze({ stiffness: 340, damping: 32, mass: 1 }) satisfies SpringPhysics,
  springGentle: Object.freeze({ stiffness: 260, damping: 26, mass: 1 }) satisfies SpringPhysics,
  springBouncy: Object.freeze({ stiffness: 380, damping: 26, mass: 1 }) satisfies SpringPhysics,
  pressScale: 0.97,
  pressCompactScale: 0.93,
  revealDistance: Object.freeze({ subtle: 6, standard: 8 }),
  chevronRotateMs: 60,
  hoverDurationMs: 120,
  panelDurationMs: 180,
  dialogDurationMs: 200,
});

/** Pure mapping from NSH horizontal size class to form factor. */
export function resolveFormFactor(sizeClass: "compact" | "regular"): FormFactor {
  return sizeClass === "compact" ? "mobile" : "desktop";
}

/** Reactive current form factor (`"mobile"` under 600pt, `"desktop"` at 600pt+). */
export function formFactor(): FormFactor {
  return resolveFormFactor(horizontalSizeClass());
}

/** Reactive shorthand for mobile / compact layout checks. */
export function isMobileLayout(): boolean {
  return horizontalSizeClass() === "compact";
}

function scalePt(base: number, factor: number, min = 1): number {
  return Math.max(min, Math.round(base * factor));
}

function buildScaledTokens(base: FormFactorTokens, factor: number): FormFactorTokens {
  if (Math.abs(factor - 1) < 1e-4) return base;
  const s = factor;
  const mobile = base.formFactor === "mobile";
  const minControlGap = mobile ? 8 : 4;
  const minRowHeight = mobile ? base.minHitTarget : 26;
  return Object.freeze({
    ...base,
    // Hit target floor never shrinks below platform minimum.
    minHitTarget: base.minHitTarget,
    buttonHeight: Object.freeze({
      sm: scalePt(base.buttonHeight.sm, s, mobile ? 32 : 20),
      md: scalePt(base.buttonHeight.md, s, mobile ? 38 : 24),
      lg: scalePt(base.buttonHeight.lg, s, mobile ? 42 : 30),
    }),
    buttonPaddingX: Object.freeze({
      sm: scalePt(base.buttonPaddingX.sm, s, 6),
      md: scalePt(base.buttonPaddingX.md, s, 8),
      lg: scalePt(base.buttonPaddingX.lg, s, 10),
    }),
    iconButtonSize: Object.freeze({
      sm: scalePt(base.iconButtonSize.sm, s, mobile ? 32 : 20),
      md: scalePt(base.iconButtonSize.md, s, mobile ? 36 : 24),
      lg: scalePt(base.iconButtonSize.lg, s, mobile ? 40 : 28),
    }),
    iconSize: Object.freeze({
      sm: scalePt(base.iconSize.sm, s, 11),
      md: scalePt(base.iconSize.md, s, 14),
      lg: scalePt(base.iconSize.lg, s, 16),
    }),
    roundActionDiameter: scalePt(base.roundActionDiameter, s, mobile ? 34 : 24),
    controlGap: scalePt(base.controlGap, s, minControlGap),
    toolbarGap: scalePt(base.toolbarGap, s, mobile ? 6 : 3),
    edgePaddingX: scalePt(base.edgePaddingX, s, 8),
    cardPadding: scalePt(base.cardPadding, s, 12),
    sheetPaddingX: scalePt(base.sheetPaddingX, s, 12),
    composerMinInputHeight: scalePt(base.composerMinInputHeight, s, mobile ? 42 : 36),
    bubblePaddingX: scalePt(base.bubblePaddingX, s, 12),
    bubblePaddingY: scalePt(base.bubblePaddingY, s, 8),
    listRowMinHeight: scalePt(base.listRowMinHeight, s, minRowHeight),
    listRowTwoLineMinHeight: scalePt(base.listRowTwoLineMinHeight, s, mobile ? 56 : 40),
    listRowPaddingX: scalePt(base.listRowPaddingX, s, 8),
    listRowPaddingY: scalePt(base.listRowPaddingY, s, 4),
    sectionHeaderTop: scalePt(base.sectionHeaderTop, s, 10),
    sectionHeaderBottom: scalePt(base.sectionHeaderBottom, s, 3),
    inputHeight: Object.freeze({
      sm: scalePt(base.inputHeight.sm, s, mobile ? 36 : 24),
      md: scalePt(base.inputHeight.md, s, mobile ? 38 : 24),
      lg: scalePt(base.inputHeight.lg, s, mobile ? 42 : 30),
    }),
  });
}

const mobileTokenCache = new Map<number, FormFactorTokens>();
const desktopTokenCache = new Map<number, FormFactorTokens>();

function tokensForScale(ff: FormFactor, factor: number): FormFactorTokens {
  const base = ff === "mobile" ? MOBILE_TOKENS : DESKTOP_TOKENS;
  if (!Number.isFinite(factor) || Math.abs(factor - 1) < 1e-4) return base;
  const key = Math.round(factor * 1000);
  const cache = ff === "mobile" ? mobileTokenCache : desktopTokenCache;
  let cached = cache.get(key);
  if (!cached) {
    cached = buildScaledTokens(base, key / 1000);
    cache.set(key, cached);
  }
  return cached;
}

/** Returns the frozen token table for a form factor and density (`1.0x` returns the exact baseline table). */
export function tokensForDensity(
  ff: FormFactor,
  density: UiDensity,
  autoScale: number = autoDisplayScaleSig(),
): FormFactorTokens {
  return tokensForScale(ff, resolveUiDensityScale(density, autoScale));
}

/** Returns the active form factor's token table (reactive to viewport size, density, and Auto display scale). */
export function designTokens(ff?: FormFactor): FormFactorTokens {
  return tokensForDensity(ff ?? formFactor(), uiDensitySig(), autoDisplayScaleSig());
}

/** Computes symmetric `hitSlop` padding needed to reach `minTarget` from a visual side length. */
export function hitSlopFor(visualSize: number, minTarget: number): number | undefined {
  if (visualSize >= minTarget) return undefined;
  return Math.ceil((minTarget - visualSize) / 2);
}

/**
 * Builds tiered `shadcn-nsh` metrics for a given interface density tier and Auto display scale.
 * At `1.0x`, produces the exact baseline pointer/touch measurements.
 */
export function buildThemeMetrics(
  density: UiDensity = DEFAULT_UI_DENSITY,
  autoScale = 1,
): ThemePatch["metrics"] {
  const desk = tokensForDensity("desktop", density, autoScale);
  const mob = tokensForDensity("mobile", density, autoScale);
  const s = resolveUiDensityScale(density, autoScale);
  return {
    height: {
      pointer: {
        sm: desk.buttonHeight.sm,
        md: desk.buttonHeight.md,
        lg: desk.buttonHeight.lg,
      },
      touch: {
        sm: mob.buttonHeight.sm,
        md: mob.buttonHeight.md,
        lg: mob.buttonHeight.lg,
      },
    },
    icon: {
      pointer: {
        sm: desk.iconSize.sm,
        md: desk.iconSize.md,
        lg: desk.iconSize.lg,
      },
      touch: {
        sm: mob.iconSize.sm,
        md: mob.iconSize.md,
        lg: mob.iconSize.lg,
      },
    },
    density: {
      pointer: { pad: desk.edgePaddingX, gap: scalePt(12, s, 8) },
      touch: { pad: mob.edgePaddingX, gap: scalePt(16, s, 12) },
    },
    control: {
      pointer: { padding: desk.buttonPaddingX.md, gap: desk.controlGap },
      touch: { padding: mob.buttonPaddingX.md, gap: mob.controlGap },
    },
    item: {
      pointer: {
        inset: scalePt(6, s, 4),
        pad: desk.listRowPaddingX,
        bleed: scalePt(6, s, 4),
      },
      touch: {
        inset: scalePt(8, s, 6),
        pad: mob.listRowPaddingX,
        bleed: scalePt(8, s, 6),
      },
    },
    hit: {
      pointer: desk.minHitTarget,
      touch: mob.minHitTarget,
    },
  };
}

/**
 * Tiered `shadcn-nsh` metrics injected via `defineTheme()` in `theme-bus.ts` (default density).
 * `pointer` reflects measured desktop `DESKTOP_TOKENS`; `touch` reflects measured `MOBILE_TOKENS`.
 */
export const AIT_THEME_METRICS: ThemePatch["metrics"] = buildThemeMetrics("default");

/** Builds tiered control geometry scaled cleanly for `density` and `autoScale`. */
export function buildThemeControls(
  density: UiDensity = DEFAULT_UI_DENSITY,
  autoScale = 1,
): ThemePatch["controls"] {
  const s = resolveUiDensityScale(density, autoScale);
  const isBaseline = Math.abs(s - 1) < 1e-4;
  const switchW = isBaseline ? 36 : scalePt(36, s, 32);
  const switchH = isBaseline ? 20 : scalePt(20, s, 18);
  const thumbSize = isBaseline ? 16 : scalePt(16, s, 14);
  return {
    button: {
      corner: {
        sm: { pointer: DESKTOP_TOKENS.buttonRadius.sm, touch: MOBILE_TOKENS.buttonRadius.sm },
        md: { pointer: DESKTOP_TOKENS.buttonRadius.md, touch: MOBILE_TOKENS.buttonRadius.md },
        lg: { pointer: DESKTOP_TOKENS.buttonRadius.lg, touch: MOBILE_TOKENS.buttonRadius.lg },
      },
    },
    choice: {
      // Visible unchecked checkbox/radio outline (>= 3:1 contrast) in both dark and light themes.
      edge: { color: "muted-foreground", width: 1.5, disabled: "border" },
    },
    switch: {
      size: { pointer: [switchW, switchH] },
      // Visible off-state track on both light and dark cards (>= 1.5:1 vs card surface, distinct from on-state).
      trackOffFace: {
        light: { color: "foreground", alpha: 0.26 },
        dark: { color: "foreground", alpha: 0.28 },
      },
      // The knob is white (the `thumb` token's value; the switch recipe takes no such color name) on
      // and off. The Apple base paints it with `primary-foreground`,
      // which is black on a dark palette's light primary.
      thumb: { size: { pointer: thumbSize }, face: "#ffffff", checked: { face: "#ffffff" } },
    },
    // The system accent colors primary actions, on switches, focus rings and marks only. Rows in
    // menus, lists and pickers take a translucent wash (white in dark, black in light) and keep
    // their own text color.
    list: {
      item: {
        highlight: { color: "foreground", alpha: 0.06 },
        hover: { color: "foreground", alpha: 0.06 },
        selected: { color: "foreground", alpha: 0.12 },
        selectedHover: { color: "foreground", alpha: 0.16 },
        // AppKit's selection material is tinted with the accent; `null` keeps the wash.
        selectedMaterial: null as unknown as undefined,
      },
      option: {
        highlight: { color: "foreground", alpha: 0.06 },
        selected: { color: "foreground", alpha: 0.12 },
      },
    },
    // Segmented controls and tab tracks draw no border/outline on track or selected plate: fill only.
    tabs: {
      track: { edge: { color: "none", width: 0 }, shade: "none" },
      indicator: {
        border: "transparent",
        shadow: null,
        light: { border: "transparent", shadow: null },
        dark: { border: "transparent", shadow: null },
      },
    },
    // A dark field (and a picker's trigger) is a faint lift of what is under it, not a black box.
    field: { face: { dark: { color: "foreground", alpha: 0.06 } } },
  };
}

/** Tiered control geometry (desktop switch 36x20 / thumb 16; button corners 6/8 desktop, 10/12/14 mobile). */
export const AIT_THEME_CONTROLS: ThemePatch["controls"] = buildThemeControls("default");

/** Only the default dark palette needs a darker checked switch track beneath its white thumb. */
export function needsDarkDefaultSwitchTrackContrast(isDefaultTheme: boolean, dark: boolean): boolean {
  return isDefaultTheme && dark;
}

/** Interactive press feedback injected via `defineTheme()` across all platforms. */
export const AIT_THEME_FEEDBACK: ThemePatch["feedback"] = {
  press: {
    scale: MOTION_TOKENS.pressScale,
    compactScale: MOTION_TOKENS.pressCompactScale,
  },
};

/**
 * Motion presets injected via `defineTheme()`:
 * - Dialog enter/exit: measured 200ms, scale 0.98 -> 1 (`SPEC.md`).
 * - Hover / subtle controls: measured 120ms (`instant`).
 * - Popover / menus: crisp 120ms with no sluggish slide (`SPEC.md`).
 * - Springs: self-defined for reveal / press / indicator glide; all disabled under `reduceMotion()`.
 */
export const AIT_THEME_MOTION: ThemePatch["motion"] = {
  instant: { duration: 120, easing: "out-cubic" },
  fast: { duration: 140, easing: "out-cubic" },
  base: { duration: 200, easing: "out-cubic" },
  spring: { stiffness: 360, damping: 32, mass: 1 },
  springs: {
    snappy: {
      stiffness: MOTION_TOKENS.springPress.stiffness,
      damping: MOTION_TOKENS.springPress.damping,
      mass: MOTION_TOKENS.springPress.mass,
    },
    smooth: {
      stiffness: MOTION_TOKENS.springSmooth.stiffness,
      damping: MOTION_TOKENS.springSmooth.damping,
      mass: MOTION_TOKENS.springSmooth.mass,
    },
    bouncy: {
      stiffness: MOTION_TOKENS.springBouncy.stiffness,
      damping: MOTION_TOKENS.springBouncy.damping,
      mass: MOTION_TOKENS.springBouncy.mass,
    },
  },
  presets: {
    popoverEnter: { fromScale: 0.99, fromY: 0, timing: "fast" },
    dialogEnter: { fromScale: 0.98, fromY: 0, timing: "base" },
    indicatorGlide: { timing: "fast", spring: "snappy" },
    reveal: { spring: "smooth" },
    press: { spring: "snappy" },
  },
};

/** Phone top bubble row: each bubble is 44pt, 16pt from the edge, 8pt apart, 8pt below the safe area. */
export const COMPACT_BUBBLE = Object.freeze({
  size: 44,
  edge: 16,
  gap: 8,
  top: 8,
});

/**
 * Height the phone's floating bubble row covers from the screen top (safe area + 8 + 44 + 8).
 * Scrolling content reserves it as top padding so its first row starts below the bubbles.
 */
export function compactHeaderInset(): number {
  return safeArea().top + COMPACT_BUBBLE.top + COMPACT_BUBBLE.size + 8;
}

/**
 * A hairline class that only exists on desktop: the phone keeps single columns free of 1px lines
 * and separates by spacing and tone (`docs/policy/ui-design-spec.md`, chapter 6).
 */
export function desktopLine(classes: string): string {
  return isMobileLayout() ? "" : classes;
}
