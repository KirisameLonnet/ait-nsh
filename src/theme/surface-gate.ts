import type { BackdropMaterial, MacOsBackdrop, ViewStyle } from "nsh";
import { colorScheme, platform } from "nsh";
import type { ThemePatch } from "shadcn-nsh/theme";

export type SurfaceTier = "apple-liquid-glass" | "apple-frosted" | "flat-crisp";

export type SurfacePlatformOs = "macos" | "ios" | "windows" | "linux" | "android" | "web" | string;

export interface SurfacePlatformContext {
  readonly os: SurfacePlatformOs;
  readonly version: string;
  readonly dark?: boolean;
}

export type FloatingChromeRole =
  | "header"
  | "composer"
  | "sidebar"
  | "dock-pill"
  /** Phone top floating bubbles (menu circle, tab capsule, action capsule): a full border, never `border-b`. */
  | "header-bubble"
  | "popover"
  | "sheet";

export interface GatedSurfaceProps {
  readonly tier: SurfaceTier;
  readonly class: string;
  readonly style: ViewStyle;
  readonly platformProps: {
    readonly macos?: { readonly backdrop: MacOsBackdrop };
    readonly ios?: { readonly backdropMaterial: BackdropMaterial };
  };
  /** Apple platforms let scrollable content pass beneath floating chrome for liquid refraction. */
  readonly enablesScrollRefraction: boolean;
}

export interface SolidSurfaceProps {
  readonly class: string;
  readonly style: ViewStyle;
}

export function parseMajorOsVersion(version: string): number {
  const match = /^(\d+)/.exec(version.trim());
  return match ? Number.parseInt(match[1], 10) : 0;
}

export function isAppleOs(os: SurfacePlatformOs): boolean {
  return os === "macos" || os === "ios";
}

export function resolveSurfaceTier(os: SurfacePlatformOs, version: string): SurfaceTier {
  if (!isAppleOs(os)) return "flat-crisp";
  return parseMajorOsVersion(version) >= 26 ? "apple-liquid-glass" : "apple-frosted";
}

export function supportsInteractiveGlassFor(os: SurfacePlatformOs, version: string): boolean {
  const major = parseMajorOsVersion(version);
  return (os === "ios" && major >= 26) || (os === "macos" && major >= 27);
}

export const IS_APPLE_PLATFORM = isAppleOs(platform.os);
export const OS_MAJOR_VERSION = parseMajorOsVersion(platform.version);

/** Runtime single source of truth for six-platform surface tiering. */
export const SURFACE_TIER: SurfaceTier = resolveSurfaceTier(platform.os, platform.version);

/** Interactive liquid glass is enabled on iOS 26+ and macOS 27+. */
export const SUPPORTS_INTERACTIVE_GLASS = supportsInteractiveGlassFor(
  platform.os,
  platform.version,
);

const MACOS_MATERIAL_BY_ROLE: Record<FloatingChromeRole, MacOsBackdrop> = {
  header: { material: "headerView", blending: "withinWindow", state: "active" },
  composer: { material: "hudWindow", blending: "withinWindow", state: "active" },
  sidebar: { material: "sidebar", blending: "behindWindow", state: "active" },
  "dock-pill": { material: "hudWindow", blending: "withinWindow", state: "active" },
  "header-bubble": { material: "hudWindow", blending: "withinWindow", state: "active" },
  popover: { material: "popover", blending: "behindWindow", state: "active" },
  sheet: { material: "sheet", blending: "withinWindow", state: "active" },
};

const IOS_MATERIAL_BY_ROLE: Record<FloatingChromeRole, BackdropMaterial> = {
  header: "regular",
  composer: "regular",
  sidebar: "regular",
  "dock-pill": "thin",
  "header-bubble": "thin",
  popover: "regular",
  sheet: "thick",
};

/** Laid over a pane's material: near black in the dark, white in the light. */
export const PANE_TINT = {
  dark: "rgba(12, 12, 14, 0.72)",
  light: "rgba(255, 255, 255, 0.66)",
} as const;

/**
 * Row states on a pane: translucent layers of the foreground, so they lift off any material (light
 * on dark, dark on light) instead of painting a theme color that may be darker than what is under it.
 */
export const PANE_ROW = {
  hover: "hover:bg-foreground/6",
  selected: "bg-foreground/12",
  pressed: "active:bg-foreground/16",
} as const;

function refractsScroll(role: FloatingChromeRole): boolean {
  return role === "header" || role === "composer" || role === "dock-pill" || role === "header-bubble";
}

/**
 * Pure platform-parameterized surface computation (also used by cross-platform unit tests).
 */
export function computeFloatingChromeSurface(
  ctx: SurfacePlatformContext,
  role: FloatingChromeRole,
  options?: { readonly interactive?: boolean; readonly clear?: boolean },
): GatedSurfaceProps {
  const tier = resolveSurfaceTier(ctx.os, ctx.version);

  // 1. Non-Apple (windows / linux / android / web): strictly flat 1px crisp borders, zero glass/blur.
  // Prevents Android 13+ AGSL RuntimeShaderEffect overhead and Windows/Web backdrop blur cost.
  if (tier === "flat-crisp") {
    const bgClass =
      role === "popover"
        ? "bg-popover"
        : role === "sidebar"
          ? "bg-ait-sidebar"
          : "bg-card";
    // A pane is told apart by its fill alone: no rule between it and what is beside it.
    const borderClass =
      role === "header"
        ? "border-b border-ait-divider"
        : role === "sidebar"
          ? ""
          : "border border-ait-divider";
    return {
      tier,
      class: `glass-none ${bgClass} ${borderClass}`.trim(),
      style: { glassEffect: "none" },
      platformProps: {},
      enablesScrollRefraction: false,
    };
  }

  const dark = ctx.dark ?? colorScheme() === "dark";

  // A sidebar is one sheet of material from the window's top to its bottom: no edge, and a
  // tint of the theme's own so the wallpaper only leaves a trace of its hue. It stays "active"
  // so an unfocused window does not turn it into a flat light gray.
  if (role === "sidebar") {
    // 26+ draws Liquid Glass; older systems the frosted material behind the window.
    const liquid = tier === "apple-liquid-glass";
    return {
      tier,
      class: liquid ? "glass" : "glass-none",
      style: {
        glassEffect: liquid ? "regular" : "none",
        borderCurve: "continuous",
        backgroundColor: dark ? PANE_TINT.dark : PANE_TINT.light,
      },
      platformProps:
        ctx.os === "ios"
          ? { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } }
          : liquid
            ? {}
            : { macos: { backdrop: MACOS_MATERIAL_BY_ROLE[role] } },
      enablesScrollRefraction: true,
    };
  }

  // 2. Apple 26+ (macOS 26+ / iOS 26+): native Liquid Glass + continuous corners + scroll refraction.
  if (tier === "apple-liquid-glass") {
    const baseGlass = options?.clear ? "clear" : "regular";
    const glassEffect =
      options?.interactive && supportsInteractiveGlassFor(ctx.os, ctx.version)
        ? (`${baseGlass} interactive` as const)
        : baseGlass;

    return {
      tier,
      class: options?.clear ? "glass-clear" : "glass",
      style: {
        glassEffect,
        backdropFilter: "blur(20px)",
        borderCurve: "continuous",
        backgroundColor: dark ? "rgba(24, 24, 27, 0.08)" : "rgba(255, 255, 255, 0.08)",
        borderWidth: 0.5,
        borderColor: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.08)",
      },
      platformProps:
        ctx.os === "ios"
          ? { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } }
          : {},
      enablesScrollRefraction: refractsScroll(role),
    };
  }

  // 3. Apple legacy (macOS 14-25 / iOS 15-25): automatic native frosted fallback + continuous corners.
  return {
    tier,
    class: "glass-none",
    style: {
      glassEffect: "none",
      borderCurve: "continuous",
      ...(ctx.os === "ios"
        ? {
            backdropFilter: "blur(30px)",
            backgroundColor: dark ? "rgba(18, 18, 22, 0.02)" : "rgba(255, 255, 255, 0.02)",
          }
        : {}),
      borderWidth: 0.5,
      borderColor: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.08)",
    },
    platformProps:
      ctx.os === "macos"
        ? { macos: { backdrop: MACOS_MATERIAL_BY_ROLE[role] } }
        : { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } },
    enablesScrollRefraction: refractsScroll(role),
  };
}

/**
 * Dialogs, forms, menus and popovers need a stable reading surface above scrolling content.
 * Preserve the native surface treatment while fully covering the content beneath forms and menus.
 */
export function computeOverlaySurfaceStyle(ctx: SurfacePlatformContext): ViewStyle {
  const dark = ctx.dark ?? false;
  return {
    backgroundColor: dark ? "rgba(24, 24, 27, 1)" : "rgba(255, 255, 255, 1)",
  };
}

export function overlaySurfaceStyle(): ViewStyle {
  return computeOverlaySurfaceStyle({
    os: platform.os,
    version: platform.version,
    dark: colorScheme() === "dark",
  });
}

/**
 * Controlled floating chrome surface gate.
 * Business views MUST NEVER hardcode `glass`, `glass-clear`, `glassEffect`, or `backdropFilter`.
 */
export function floatingChromeSurface(
  role: FloatingChromeRole,
  options?: { readonly interactive?: boolean; readonly clear?: boolean },
): GatedSurfaceProps {
  return computeFloatingChromeSurface(
    { os: platform.os, version: platform.version, dark: colorScheme() === "dark" },
    role,
    options,
  );
}

/**
 * Opaque reading/coding canvas surface gate (chat stream, TextView, CodeBlock, Editor, DiffView, Terminal).
 * Always 100% opaque with zero glass across all six platforms.
 */
export function computeSolidReadingSurface(
  os: SurfacePlatformOs,
  variant: "canvas" | "elevated" = "canvas",
): SolidSurfaceProps {
  return {
    class:
      variant === "elevated"
        ? "glass-none bg-card border border-ait-divider"
        : "glass-none bg-background",
    style: {
      glassEffect: "none",
      ...(isAppleOs(os) ? { borderCurve: "continuous" } : {}),
    },
  };
}

export function solidReadingSurface(variant: "canvas" | "elevated" = "canvas"): SolidSurfaceProps {
  return computeSolidReadingSurface(platform.os, variant);
}

/**
 * Pure helper to compute `shadcn-nsh` `defineTheme()` surface overrides for a given platform.
 * On non-Apple platforms every material is forced to `null` (disabling Android AGSL & Web/Win blur).
 */
export function computeThemeSurfacesFor(
  os: SurfacePlatformOs,
  version: string,
): ThemePatch["surfaces"] {
  const tier = resolveSurfaceTier(os, version);
  if (tier !== "flat-crisp") {
    return {
      chrome: { material: tier === "apple-liquid-glass" ? "glass-regular" : "acrylic" },
      dock: { material: tier === "apple-liquid-glass" ? "glass-regular" : "acrylic" },
      overlay: { material: "acrylic", intensity: 1 },
      modal: { material: "acrylic", intensity: 1 },
      hint: { material: "acrylic" },
    };
  }
  return {
    chrome: {
      material: null,
      border: "border",
      light: { background: "muted" },
      dark: { background: "card" },
    },
    dock: {
      material: null,
      border: "border",
      light: { background: "muted" },
      dark: { background: "card" },
    },
    overlay: { material: null, border: "border" },
    modal: { material: null, border: "border" },
    hint: { material: null, border: "border" },
  };
}

/**
 * Injected into `shadcn-nsh` `defineTheme()` so Sheet/Popover/Dialog/Tooltip/Dock
 * honor the six-platform material gate.
 */
export function surfaceGateThemeSurfaces(): ThemePatch["surfaces"] {
  return computeThemeSurfacesFor(platform.os, platform.version);
}

// ---------------------------------------------------------------------------------------------
// Scroll edge transition (mobile vs. desktop boundary, see docs/policy/ui-design-spec.md ch. 6)
// ---------------------------------------------------------------------------------------------

export type ScrollEdge = "top" | "bottom";

/**
 * `progressive-blur`: 5-layer masked `ProgressiveBlur` + soft background veil converging at the
 * screen edge; `linear-fade`: veil-only fallback when the renderer lacks `backdropFilter` (Linux
 * GPUI) or on desktop's hairline composer edge.
 */
export type ScrollEdgeFadeKind = "progressive-blur" | "linear-fade" | "none";

export interface ScrollEdgeFadeSpec {
  readonly kind: ScrollEdgeFadeKind;
  /**
   * Extension in points beyond the floating chrome toward the scroll center. The band itself
   * always converges at the screen edge (y=0 or bottom=0), never at the chrome boundary.
   */
  readonly extension: number;
  /** Maximum backdrop blur radius in points (`0` when `kind !== "progressive-blur"`). */
  readonly blur: number;
}

/** Extension below the lowest top floating bubble before fading/blurring to y=0. */
export const MOBILE_EDGE_FADE_TOP = 32;
/** Extension above the floating bottom composer/capsules before fading/blurring to bottom=0. */
export const MOBILE_EDGE_FADE_BOTTOM = 40;
/** Peak progressive blur radius (pt) at the screen edge on mobile. */
export const MOBILE_EDGE_BLUR_RADIUS = 12;
/** The only desktop edge: a narrow linear fade directly above the composer, never blur. */
export const DESKTOP_EDGE_FADE_BOTTOM = 12;

/** Whether the platform renderer supports CSS/native `backdropFilter` (excludes Linux GPUI). */
export function supportsBackdropFilter(os: SurfacePlatformOs): boolean {
  return os === "ios" || os === "macos" || os === "android" || os === "web";
}

/** Whether the platform renderer supports alpha `maskImage` (excludes Linux GPUI). */
export function supportsMaskImage(os: SurfacePlatformOs): boolean {
  return os === "ios" || os === "macos" || os === "android" || os === "web";
}

export const SUPPORTS_BACKDROP_FILTER = supportsBackdropFilter(platform.os);
export const SUPPORTS_MASK_IMAGE = supportsMaskImage(platform.os);

/**
 * Edge transition of a scrolling column.
 *
 * - Mobile (single column): always converges at the screen edge (y=0 / bottom=0) with zero opaque
 *   solid band. Uses `progressive-blur` wherever `supportsBackdropFilter` is true (iOS, macOS
 *   narrow, Android, Web) and falls back to a smooth veil (`linear-fade`) on Linux GPUI.
 * - Desktop (multi-pane workbench): never blur, never a top fade; only a narrow linear fade
 *   directly above the composer.
 */
export function computeScrollEdgeFade(
  ctx: SurfacePlatformContext,
  edge: ScrollEdge,
  formFactor: "mobile" | "desktop",
): ScrollEdgeFadeSpec {
  if (formFactor === "desktop") {
    if (edge === "top") return { kind: "none", extension: 0, blur: 0 };
    return { kind: "linear-fade", extension: DESKTOP_EDGE_FADE_BOTTOM, blur: 0 };
  }
  const extension = edge === "top" ? MOBILE_EDGE_FADE_TOP : MOBILE_EDGE_FADE_BOTTOM;
  if (supportsBackdropFilter(ctx.os)) {
    return { kind: "progressive-blur", extension, blur: MOBILE_EDGE_BLUR_RADIUS };
  }
  return { kind: "linear-fade", extension, blur: 0 };
}

export function scrollEdgeFade(
  edge: ScrollEdge,
  formFactor: "mobile" | "desktop",
): ScrollEdgeFadeSpec {
  return computeScrollEdgeFade({ os: platform.os, version: platform.version }, edge, formFactor);
}

/** `#rrggbb[aa]` with its alpha channel set to `alpha` in `[0, 1]`, preserving exact hue. */
export function withAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const byte = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, "0");
  const hex = color.trim();
  if (/^#[0-9a-fA-F]{8}$/.test(hex)) return `${hex.slice(0, 7)}${byte}`;
  if (/^#[0-9a-fA-F]{6}$/.test(hex)) return `${hex}${byte}`;
  return clamped <= 0 ? "transparent" : color;
}

/** `#rrggbb[aa]` with the alpha forced to 0, so a gradient fades to the same hue, not to gray. */
export function transparentOf(color: string): string {
  return withAlpha(color, 0);
}

/**
 * Continuous translucent veil converging at the screen edge: 0% at the inner edge, ~40% around
 * floating chrome midline, and ~85% at the screen edge (never a solid 100% opaque plateau).
 */
export function edgeVeilGradient(
  color: string,
  edge: ScrollEdge,
  options?: {
    readonly peakAlpha?: number;
    readonly midAlpha?: number;
    readonly midStop?: number;
  },
): string {
  const direction = edge === "top" ? "to bottom" : "to top";
  const peak = options?.peakAlpha ?? 0.85;
  const mid = options?.midAlpha ?? 0.4;
  const midStop = options?.midStop ?? 50;
  return `linear-gradient(${direction}, ${withAlpha(color, peak)} 0%, ${withAlpha(color, mid)} ${midStop}%, ${withAlpha(color, 0)} 100%)`;
}
