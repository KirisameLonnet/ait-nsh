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
  sidebar: {
    material: "sidebar",
    blending: "withinWindow",
    state: "followsWindowActiveState",
  },
  "dock-pill": { material: "hudWindow", blending: "withinWindow", state: "active" },
  popover: { material: "popover", blending: "behindWindow", state: "active" },
  sheet: { material: "sheet", blending: "withinWindow", state: "active" },
};

const IOS_MATERIAL_BY_ROLE: Record<FloatingChromeRole, BackdropMaterial> = {
  header: "regular",
  composer: "regular",
  sidebar: "regular",
  "dock-pill": "thin",
  popover: "regular",
  sheet: "thick",
};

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
    const borderClass =
      role === "header"
        ? "border-b border-ait-divider"
        : role === "sidebar"
          ? "border-r border-ait-divider"
          : "border border-ait-divider";
    return {
      tier,
      class: `glass-none ${bgClass} ${borderClass}`,
      style: { glassEffect: "none" },
      platformProps: {},
      enablesScrollRefraction: false,
    };
  }

  const dark = ctx.dark ?? colorScheme() === "dark";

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
      enablesScrollRefraction: role === "header" || role === "composer" || role === "dock-pill",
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
    enablesScrollRefraction: role === "header" || role === "composer" || role === "dock-pill",
  };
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
      overlay: { material: "acrylic" },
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
