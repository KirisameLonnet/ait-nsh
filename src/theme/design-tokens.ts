// Dual-form-factor UI sizing, spacing, corner radius, and motion tokens.
// See `docs/policy/ui-design-spec.md` for measurement methodology and constraints:
// - Mobile ("compact"): measured from mobile reference screenshots (402pt baseline) + 44pt touch floor.
// - Desktop ("regular"): estimated for desktop pointer ergonomics (NOT measured from desktop screenshots).
// - Motion: self-defined iOS-standard spring physics; honors `reduceMotion()`.
// Mobile and desktop specs are completely decoupled: changing one never alters the other.

import { horizontalSizeClass, safeArea } from "nsh";
import type { ThemePatch } from "shadcn-nsh/theme";

export type FormFactor = "mobile" | "desktop";
export type ControlStep = "sm" | "md" | "lg";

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

/** Returns the active form factor's token table (reactive when `ff` is omitted). */
export function designTokens(ff?: FormFactor): FormFactorTokens {
  return (ff ?? formFactor()) === "mobile" ? MOBILE_TOKENS : DESKTOP_TOKENS;
}

/** Computes symmetric `hitSlop` padding needed to reach `minTarget` from a visual side length. */
export function hitSlopFor(visualSize: number, minTarget: number): number | undefined {
  if (visualSize >= minTarget) return undefined;
  return Math.ceil((minTarget - visualSize) / 2);
}

/**
 * Tiered `shadcn-nsh` metrics injected via `defineTheme()` in `theme-bus.ts`.
 * `pointer` reflects measured desktop `DESKTOP_TOKENS`; `touch` reflects measured `MOBILE_TOKENS`.
 */
export const AIT_THEME_METRICS: ThemePatch["metrics"] = {
  height: {
    pointer: {
      sm: DESKTOP_TOKENS.buttonHeight.sm,
      md: DESKTOP_TOKENS.buttonHeight.md,
      lg: DESKTOP_TOKENS.buttonHeight.lg,
    },
    touch: {
      sm: MOBILE_TOKENS.buttonHeight.sm,
      md: MOBILE_TOKENS.buttonHeight.md,
      lg: MOBILE_TOKENS.buttonHeight.lg,
    },
  },
  icon: {
    pointer: {
      sm: DESKTOP_TOKENS.iconSize.sm,
      md: DESKTOP_TOKENS.iconSize.md,
      lg: DESKTOP_TOKENS.iconSize.lg,
    },
    touch: {
      sm: MOBILE_TOKENS.iconSize.sm,
      md: MOBILE_TOKENS.iconSize.md,
      lg: MOBILE_TOKENS.iconSize.lg,
    },
  },
  density: {
    pointer: { pad: DESKTOP_TOKENS.edgePaddingX, gap: 12 },
    touch: { pad: MOBILE_TOKENS.edgePaddingX, gap: 16 },
  },
  control: {
    pointer: { padding: DESKTOP_TOKENS.buttonPaddingX.md, gap: DESKTOP_TOKENS.controlGap },
    touch: { padding: MOBILE_TOKENS.buttonPaddingX.md, gap: MOBILE_TOKENS.controlGap },
  },
  item: {
    pointer: { inset: 6, pad: DESKTOP_TOKENS.listRowPaddingX, bleed: 6 },
    touch: { inset: 8, pad: MOBILE_TOKENS.listRowPaddingX, bleed: 8 },
  },
  hit: {
    pointer: 0,
    touch: MOBILE_TOKENS.minHitTarget,
  },
};

/** Tiered control geometry (desktop switch 36x20 / thumb 16; button corners 6/8 desktop, 10/12/14 mobile). */
export const AIT_THEME_CONTROLS: ThemePatch["controls"] = {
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
    size: { pointer: [36, 20] },
    // Visible off-state track on both light and dark cards (>= 1.5:1 vs card surface, distinct from on-state).
    trackOffFace: {
      light: { color: "foreground", alpha: 0.26 },
      dark: { color: "foreground", alpha: 0.28 },
    },
    // The knob is white (the `thumb` token's value; the switch recipe takes no such color name) on
    // and off. The Apple base paints it with `primary-foreground`,
    // which is black on a dark palette's light primary.
    thumb: { size: { pointer: 16 }, face: "#ffffff", checked: { face: "#ffffff" } },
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
  // A dark field (and a picker's trigger) is a faint lift of what is under it, not a black box.
  field: { face: { dark: { color: "foreground", alpha: 0.06 } } },
};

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
