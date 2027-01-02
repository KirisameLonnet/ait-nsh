import type { BackdropMaterial, MacOsBackdrop, ViewStyle } from "nsh";
import { colorScheme, platform, token } from "nsh";
import type { ThemePatch } from "shadcn-nsh/theme";

export type SurfaceTier = "apple-liquid-glass" | "apple-frosted" | "flat-crisp";

export type SurfacePlatformOs = "macos" | "ios" | "windows" | "linux" | "android" | "web" | string;

export interface SurfacePlatformContext {
  readonly os: SurfacePlatformOs;
  readonly version: string;
  readonly dark?: boolean;
  /** System "Reduce transparency" preference: falls back to opaque sidebar surface. */
  readonly reducedTransparency?: boolean;
  /** System "Increase contrast" preference: falls back to opaque sidebar surface. */
  readonly highContrast?: boolean;
  /** Sidebar surface hex color override (defaults to active theme's `ait-sidebar` token). */
  readonly sidebarColor?: string;
}

export type FloatingChromeRole =
  | "window-backdrop"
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

const MACOS_MATERIAL_BY_ROLE: Record<Exclude<FloatingChromeRole, "window-backdrop" | "sidebar">, MacOsBackdrop> = {
  header: { material: "headerView", blending: "withinWindow", state: "active" },
  composer: { material: "hudWindow", blending: "withinWindow", state: "active" },
  "dock-pill": { material: "hudWindow", blending: "withinWindow", state: "active" },
  "header-bubble": { material: "hudWindow", blending: "withinWindow", state: "active" },
  // A card inside the window blurs the window's own content, not what is behind the window.
  popover: { material: "hudWindow", blending: "withinWindow", state: "active" },
  sheet: { material: "sheet", blending: "withinWindow", state: "active" },
};

/**
 * A menu is a window of its own over ours, so what it blurs is this app. The system's `menu`
 * material is close to solid; the HUD one lets the conversation under a card show.
 */
const MACOS_MENU_MATERIAL: MacOsBackdrop = { material: "hudWindow", blending: "behindWindow", state: "active" };

const IOS_MATERIAL_BY_ROLE: Record<FloatingChromeRole, BackdropMaterial> = {
  "window-backdrop": "regular",
  header: "regular",
  composer: "regular",
  sidebar: "regular",
  "dock-pill": "thin",
  "header-bubble": "thin",
  popover: "regular",
  sheet: "thick",
};

/**
 * The window base's material. The light `sidebar` material is close to solid, so the desktop never
 * showed through; the HUD one does. In the dark it is the other way round: HUD is too clear to read on.
 */
function macosBaseBackdrop(dark: boolean): MacOsBackdrop {
  return { material: dark ? "sidebar" : "hudWindow", blending: "behindWindow", state: "active" };
}

/**
 * Tint over the window base's material, measured on a Mac over a rainbow: thin enough for the
 * desktop's colors to show, thick enough for secondary text to keep 3:1 at the worst spot.
 */
export const BACKDROP_TINT_ALPHA = {
  dark: 0.35,
  light: 0.35,
} as const;

/** Over a menu's or card's material: thin, or its blur would not show over this app's own panes. */
export const OVERLAY_TINT_ALPHA = {
  dark: 0.18,
  light: 0.26,
} as const;

/** Laid over a pane's material: near black in the dark, white in the light. */
export const PANE_TINT = {
  dark: "rgba(12, 12, 14, 0.35)",
  light: "rgba(255, 255, 255, 0.35)",
} as const;

/** Ait's own sidebar colors, as `ait-sidebar` resolves in the default theme. */
const DEFAULT_SIDEBAR = { dark: "#19191b", light: "#fafafa" } as const;

/** Reads optional runtime accessibility flags when exposed by the host runtime. */
export function prefersOpaqueSurface(ctx?: Pick<SurfacePlatformContext, "reducedTransparency" | "highContrast">): boolean {
  if (ctx?.reducedTransparency || ctx?.highContrast) return true;
  const g = globalThis as Record<string, unknown>;
  const rt = typeof g.reduceTransparency === "function" ? Boolean((g.reduceTransparency as () => unknown)()) : false;
  const hc = typeof g.highContrast === "function" ? Boolean((g.highContrast as () => unknown)()) : false;
  return rt || hc;
}

/**
 * Computes the tint laid over the shared backdrop material from the active theme's `ait-sidebar`
 * token, keeping the approved dark/light alphas and falling back to 100% opaque when transparency
 * is disabled or on non-Apple platforms.
 */
export function computeBackdropTint(
  dark: boolean,
  sidebarColor: string,
  opaque: boolean,
): string {
  const fallback = dark ? DEFAULT_SIDEBAR.dark : DEFAULT_SIDEBAR.light;
  const base = sidebarColor && /^#[0-9a-fA-F]{6,8}$/.test(sidebarColor.trim())
    ? sidebarColor.trim()
    : fallback;
  if (opaque) return base.length === 9 ? base.slice(0, 7) : base;
  // Ait's own theme keeps the tint approved on real Mac windows; other palettes tint with their own.
  if (base.toLowerCase() === fallback) return dark ? PANE_TINT.dark : PANE_TINT.light;
  return withAlpha(base, dark ? BACKDROP_TINT_ALPHA.dark : BACKDROP_TINT_ALPHA.light);
}

/** The tint of a menu or a floating card: the pane's color, thin enough for the blur to show. */
export function computeOverlayTint(dark: boolean, sidebarColor: string, opaque: boolean): string {
  if (opaque) return computeBackdropTint(dark, sidebarColor, true);
  const solid = computeBackdropTint(dark, sidebarColor, true);
  return withAlpha(solid, dark ? OVERLAY_TINT_ALPHA.dark : OVERLAY_TINT_ALPHA.light);
}

function activeSidebarColor(override?: string): string {
  if (override) return override;
  const raw = String(token("ait-sidebar") ?? "");
  return raw;
}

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
  const opaque = tier === "flat-crisp" || prefersOpaqueSurface(ctx);
  const dark = ctx.dark ?? colorScheme() === "dark";
  const sidebarBase = activeSidebarColor(ctx.sidebarColor);

  // 1. Non-Apple (windows / linux / android / web) or reduced transparency / increased contrast:
  // strictly flat solid surface with zero glass/blur.
  if (opaque) {
    const isBackdrop = role === "window-backdrop" || role === "sidebar";
    const bgClass =
      role === "popover"
        ? "bg-ait-sidebar"
        : isBackdrop
          ? "bg-ait-sidebar"
          : "bg-card";
    // A pane is told apart by its fill alone: no rule between it and what is beside it.
    const borderClass =
      role === "header"
        ? "border-b border-ait-divider"
        : isBackdrop
          ? ""
          : "border border-ait-divider";
    return {
      tier,
      class: `glass-none ${bgClass} ${borderClass}`.trim(),
      style: {
        glassEffect: "none",
        ...(isBackdrop || role === "popover"
          ? { backgroundColor: computeBackdropTint(dark, sidebarBase, true) }
          : {}),
      },
      platformProps: {},
      enablesScrollRefraction: false,
    };
  }

  // Unified window backdrop (mounted once at the desktop window root, and also used by standalone
  // sidebar sheets): one sheet of material tinted by the active theme's `ait-sidebar` token so the
  // entire window frame and all gaps share one continuous surface.
  if (role === "window-backdrop" || role === "sidebar") {
    // 26+ draws Liquid Glass; older systems the frosted material behind the window.
    const liquid = tier === "apple-liquid-glass";
    return {
      tier,
      class: liquid ? "glass" : "glass-none",
      style: {
        glassEffect: liquid ? "regular" : "none",
        borderCurve: "continuous",
        backgroundColor: computeBackdropTint(dark, sidebarBase, false),
      },
      platformProps:
        ctx.os === "ios"
          ? { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } }
          : liquid
            ? {}
            : { macos: { backdrop: macosBaseBackdrop(dark) } },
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
        backgroundColor:
          role === "popover"
            ? computeOverlayTint(dark, sidebarBase, false)
            : dark
              ? "rgba(24, 24, 27, 0.08)"
              : "rgba(255, 255, 255, 0.08)",
        // Liquid Glass draws its own rim.
        ...(role === "dock-pill" || role === "popover"
          ? { borderWidth: 0 }
          : { borderWidth: 0.5, borderColor: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.08)" }),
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
      ...(role === "popover"
        ? { backgroundColor: computeOverlayTint(dark, sidebarBase, false) }
        : {}),
      ...(role === "dock-pill"
        ? { borderWidth: 0 }
        : { borderWidth: 0.5, borderColor: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.08)" }),
    },
    platformProps:
      ctx.os === "macos"
        ? { macos: { backdrop: MACOS_MATERIAL_BY_ROLE[role] } }
        : { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE[role] } },
    enablesScrollRefraction: refractsScroll(role),
  };
}

export interface OverlayBackdropSurface {
  readonly style: ViewStyle;
  readonly popupMacos?: { readonly backdrop: MacOsBackdrop };
  readonly ios?: { readonly backdropMaterial: BackdropMaterial };
}

/**
 * Menus, context menus, submenus, select dropdowns, popovers, and hover cards share one frosted
 * material tinted in the window backdrop's `ait-sidebar` color, with a hairline border.
 * Falls back to opaque `ait-sidebar` on non-Apple platforms or reduced transparency / high contrast.
 */
export function computeOverlayBackdropSurface(ctx: SurfacePlatformContext): OverlayBackdropSurface {
  const tier = resolveSurfaceTier(ctx.os, ctx.version);
  const opaque = tier === "flat-crisp" || prefersOpaqueSurface(ctx);
  const dark = ctx.dark ?? colorScheme() === "dark";
  const sidebarBase = activeSidebarColor(ctx.sidebarColor);
  const backgroundColor = computeOverlayTint(dark, sidebarBase, opaque);

  if (opaque) {
    return {
      style: {
        glassEffect: "none",
        backgroundColor,
        ...(ctx.highContrast
          ? { borderColor: token("border") }
          : { borderWidth: 0, borderColor: "transparent" }),
      },
    };
  }

  const liquid = tier === "apple-liquid-glass";
  return {
    style: {
      glassEffect: liquid ? "regular" : "none",
      borderCurve: "continuous",
      backgroundColor,
      borderColor: token("border"),
    },
    ...(ctx.os === "macos" && !liquid
      ? { popupMacos: { backdrop: MACOS_MENU_MATERIAL } }
      : {}),
    ...(ctx.os === "ios" ? { ios: { backdropMaterial: IOS_MATERIAL_BY_ROLE.popover } } : {}),
  };
}

/** Reactive overlay backdrop surface for menus, context menus, submenus, selects, and popovers. */
export function overlayBackdropSurface(): OverlayBackdropSurface {
  return computeOverlayBackdropSurface({
    os: platform.os,
    version: platform.version,
    dark: colorScheme() === "dark",
  });
}

/**
 * Dialogs and form overlays keep a solid opaque reading surface: `token("popover")`.
 */
export function modalSurfaceStyle(): ViewStyle {
  return { backgroundColor: token("popover") };
}

/** Backwards-compatible alias for solid modal dialog/sheet surfaces. */
export function overlaySurfaceStyle(): ViewStyle {
  return modalSurfaceStyle();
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
  options?: { readonly reducedTransparency?: boolean; readonly highContrast?: boolean },
): ThemePatch["surfaces"] {
  const tier = resolveSurfaceTier(os, version);
  const opaque = tier === "flat-crisp" || prefersOpaqueSurface(options);
  const solidModal = {
    material: null,
    background: "popover" as const,
    border: "border" as const,
    light: { border: "border" as const },
    dark: { border: "border" as const },
  };
  if (!opaque) {
    const mat = tier === "apple-liquid-glass" ? "glass-regular" : "acrylic";
    const frostedOverlay = {
      material: mat as "glass-regular" | "acrylic",
      border: "border" as const,
      light: { border: "border" as const },
      dark: { border: "border" as const },
    };
    return {
      chrome: { material: mat },
      dock: { material: mat },
      overlay: frostedOverlay,
      modal: solidModal,
      hint: frostedOverlay,
    };
  }
  // Floating overlays (cards, toasts, popovers) on flat platforms rely on fill and elevation shadow
  // alone without a border; high-contrast mode restores the hairline outline.
  const overlayBorder = options?.highContrast ? ("border" as const) : ("transparent" as const);
  const flatOverlay = {
    material: null,
    background: "popover" as const,
    border: overlayBorder,
    light: { border: overlayBorder },
    dark: { border: overlayBorder },
  };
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
    overlay: flatOverlay,
    modal: solidModal,
    hint: flatOverlay,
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
/** Inside an opaque desktop pane or menu: short enough to leave the first and last line readable. */
export const DESKTOP_PANE_EDGE_FADE = 16;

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

export interface ScrollEdgeFadeOptions {
  /** Floating chrome overlaps this edge (e.g. title bar, sidebar footer, composer, mobile bubbles). */
  readonly floating?: boolean;
  /**
   * `true`: system-native blur where supported. `false`: a fade of the same length. Unset: blur on a
   * phone; on desktop the short fade of a pane, as blur there is only for the see-through window base
   * and what floats over the conversation.
   */
  readonly blur?: boolean;
}

/**
 * Edge transition of a scrolling column, gated by a single capability (`supportsBackdropFilter`).
 *
 * - Mobile, or a `floating` desktop edge with `blur: true`: `progressive-blur` (system-native
 *   compositor blur) where `supportsBackdropFilter(ctx.os)`, `linear-fade` otherwise.
 * - `floating` desktop edge without `blur`: the short `linear-fade` of an opaque pane or menu.
 * - Desktop non-floating edge: no top fade; hairline `linear-fade` above the composer.
 */
export function computeScrollEdgeFade(
  ctx: SurfacePlatformContext,
  edge: ScrollEdge,
  formFactor: "mobile" | "desktop",
  options?: ScrollEdgeFadeOptions,
): ScrollEdgeFadeSpec {
  if (formFactor === "desktop" && options?.floating !== true) {
    if (edge === "top") return { kind: "none", extension: 0, blur: 0 };
    return { kind: "linear-fade", extension: DESKTOP_EDGE_FADE_BOTTOM, blur: 0 };
  }
  if (formFactor === "desktop" && options?.blur === undefined) {
    return { kind: "linear-fade", extension: DESKTOP_PANE_EDGE_FADE, blur: 0 };
  }
  const extension = edge === "top" ? MOBILE_EDGE_FADE_TOP : MOBILE_EDGE_FADE_BOTTOM;
  if (options?.blur !== false && supportsBackdropFilter(ctx.os)) {
    return { kind: "progressive-blur", extension, blur: MOBILE_EDGE_BLUR_RADIUS };
  }
  return { kind: "linear-fade", extension, blur: 0 };
}

export function scrollEdgeFade(
  edge: ScrollEdge,
  formFactor: "mobile" | "desktop",
  options?: ScrollEdgeFadeOptions,
): ScrollEdgeFadeSpec {
  return computeScrollEdgeFade({ os: platform.os, version: platform.version }, edge, formFactor, options);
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
