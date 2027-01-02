import {
  accentColor,
  colorScheme,
  computed,
  effect,
  platform,
  setColorScheme,
  setFontScale,
  signal,
  Storage,
} from "nsh";
import {
  type AppTheme,
  type CorePalette,
  defineTheme,
  selectTheme,
  setMaterialIntensity,
} from "shadcn-nsh/theme";
import appleBase from "shadcn-nsh/themes/apple";
import shadcnBase from "shadcn-nsh/themes/shadcn";

import {
  DEFAULT_UI_DENSITY,
  DEFAULT_UI_FONT_SIZE,
  isFontFamilyInstalled,
  normalizeFontFamily,
  normalizeUiDensity,
  resolveSystemMultipliedFontScale,
  type UiDensity,
} from "@/contracts";

import {
  AIT_THEME_FEEDBACK,
  AIT_THEME_MOTION,
  autoDisplayScale,
  buildThemeControls,
  buildThemeMetrics,
  resolveUiDensityScale,
  setAutoDisplayScale,
  setUiDensity,
} from "./design-tokens";
import { currentSystemFontScale, noteFontScaleMode } from "./display-scale";
import {
  applyGrayscaleHierarchy,
  publishThemeContrastWarnings,
} from "./grayscale-hierarchy";
import {
  buildMaterialThemePreset,
  DEFAULT_MATERIAL_CONTRAST,
  DEFAULT_MATERIAL_SEED,
  DEFAULT_MATERIAL_VARIANT,
  findMaterialSeedPreset,
  isMaterialContrast,
  isMaterialThemeId,
  isMaterialVariant,
  MATERIAL_CUSTOM_THEME_ID,
  type MaterialContrast,
  type MaterialPaletteConfig,
  type MaterialVariant,
  normalizeMaterialConfig,
} from "./material";
import {
  IS_APPLE_PLATFORM,
  isAppleOs,
  prefersOpaqueSurface,
  type SurfacePlatformContext,
  surfaceGateThemeSurfaces,
} from "./surface-gate";
import {
  DEFAULT_SYNTAX_THEME_ID,
  isSyntaxThemeId,
  resolveSyntaxThemeMap,
  type SyntaxThemeId,
} from "./syntax-themes";
import {
  computeThemeApplyKey,
  normalizeAccentHex,
  resolveEffectivePreset,
  resolveInitialThemeId,
  SYSTEM_THEME_ID,
} from "./system-accent";

export type AppearanceMode = "system" | "light" | "dark";

export interface SyntaxTokenStyle {
  readonly color?: string;
  readonly font_style?: "normal" | "italic" | "bold" | "bold italic" | string;
  readonly fontStyle?: "normal" | "italic" | "bold" | "bold italic" | string;
}

export interface SyntaxThemeMap {
  readonly comment?: SyntaxTokenStyle;
  readonly keyword?: SyntaxTokenStyle;
  readonly string?: SyntaxTokenStyle;
  readonly number?: SyntaxTokenStyle;
  readonly title?: SyntaxTokenStyle;
  readonly attribute?: SyntaxTokenStyle;
  readonly type?: SyntaxTokenStyle;
  readonly operator?: SyntaxTokenStyle;
  readonly [tokenName: string]: SyntaxTokenStyle | undefined;
}

export type ThemeCssVarValue = string | number | SyntaxThemeMap;

export interface StandardShadcnThemeJson {
  readonly id?: string;
  readonly name?: string;
  readonly label?: string;
  readonly cssVars: {
    readonly theme?: Record<string, string | number>;
    readonly light: Record<string, ThemeCssVarValue>;
    readonly dark: Record<string, ThemeCssVarValue>;
  };
}

export interface RegisteredThemePreset {
  readonly id: string;
  readonly label: string;
  readonly source: "builtin" | "ely" | "custom";
  readonly swatch?: string;
  readonly json: StandardShadcnThemeJson;
}

const STORAGE_KEY_THEME_ID = "ait.theme.activeId.v1";
const STORAGE_KEY_APPEARANCE = "ait.theme.appearance.v1";
const STORAGE_KEY_CUSTOM_THEMES = "ait.theme.customList.v1";
const STORAGE_KEY_SYNTAX_THEME = "ait.theme.syntaxId.v1";
const STORAGE_KEY_MATERIAL = "ait.theme.material.v1";

const DEFAULT_LIGHT_SYNTAX: SyntaxThemeMap = {
  comment: { color: "#6b7280", font_style: "italic" },
  keyword: { color: "#be185d", font_style: "normal" },
  string: { color: "#15803d", font_style: "normal" },
  number: { color: "#1d4ed8", font_style: "normal" },
  title: { color: "#6d28d9", font_style: "normal" },
  attribute: { color: "#b45309", font_style: "normal" },
  type: { color: "#0f766e", font_style: "normal" },
};

const DEFAULT_DARK_SYNTAX: SyntaxThemeMap = {
  comment: { color: "#8b92a1", font_style: "italic" },
  keyword: { color: "#f472b6", font_style: "normal" },
  string: { color: "#4ade80", font_style: "normal" },
  number: { color: "#60a5fa", font_style: "normal" },
  title: { color: "#c084fc", font_style: "normal" },
  attribute: { color: "#fbbf24", font_style: "normal" },
  type: { color: "#2dd4bf", font_style: "normal" },
};

const activeThemeIdSig = signal<string>("ait-quiet-default");
const appearanceModeSig = signal<AppearanceMode>("system");
const syntaxThemeIdSig = signal<SyntaxThemeId | null>(null);
const uiFontFamilyOverrideSig = signal<string>("");
const monoFontFamilyOverrideSig = signal<string>("");
const uiDensityOverrideSig = signal<UiDensity>(DEFAULT_UI_DENSITY);
const appliedComponentScaleSig = signal<number>(1);
const materialConfigSig = signal<MaterialPaletteConfig>({
  seedHex: DEFAULT_MATERIAL_SEED,
  variant: DEFAULT_MATERIAL_VARIANT,
  contrast: DEFAULT_MATERIAL_CONTRAST,
});
const builtinPresetsSig = signal<readonly RegisteredThemePreset[]>([]);
const customPresetsSig = signal<readonly RegisteredThemePreset[]>([]);
const lastThemeErrorSig = signal<string | null>(null);
let lastAppliedKey: string | null = null;
let reactiveAccentWired = false;

export const activeThemeId = () => activeThemeIdSig();
export const appearanceMode = () => appearanceModeSig();
export const resolvedColorScheme = () => colorScheme();
export const syntaxThemeId = () => syntaxThemeIdSig();
export const activeUiFontFamilyOverride = () => uiFontFamilyOverrideSig();
export const activeMonoFontFamilyOverride = () => monoFontFamilyOverrideSig();
export const activeUiDensityOverride = () => uiDensityOverrideSig();
export const effectiveUiFontFamily = (): string | undefined => uiFontFamilyOverrideSig() || undefined;
export const effectiveMonoFontFamily = (): string | undefined =>
  monoFontFamilyOverrideSig() || undefined;
export const materialConfig = () => materialConfigSig();
export const materialSeedHex = () => materialConfigSig().seedHex;
export const materialVariant = () => materialConfigSig().variant;
export const materialContrast = () => materialConfigSig().contrast;
export const systemThemeSwatch = computed<string | null>(() => normalizeAccentHex(accentColor()));
export const isSystemThemeAvailable = computed<boolean>(() => systemThemeSwatch() !== null);
export const builtinThemePresets = () => builtinPresetsSig();
export const customThemePresets = () => customPresetsSig();
export const allThemePresets = computed<readonly RegisteredThemePreset[]>(() => [
  ...builtinPresetsSig(),
  ...customPresetsSig(),
]);

/** Whether Material palettes should use opaque window-base contrast levels instead of system glass. */
export function useOpaqueMaterialBase(
  os: string = platform.os,
  ctx?: Pick<SurfacePlatformContext, "reducedTransparency" | "highContrast">,
): boolean {
  return !isAppleOs(os) || prefersOpaqueSurface(ctx);
}

function resolveBusEffectivePreset(
  activeId: string,
  presets: readonly RegisteredThemePreset[],
): RegisteredThemePreset | undefined {
  const cfg = materialConfigSig();
  const opaqueBase = useOpaqueMaterialBase();
  if (activeId === MATERIAL_CUSTOM_THEME_ID) {
    return buildMaterialThemePreset({
      id: MATERIAL_CUSTOM_THEME_ID,
      label: "Custom",
      seedHex: cfg.seedHex,
      variant: cfg.variant,
      contrast: cfg.contrast,
      opaqueBase,
    });
  }
  const seedPreset = findMaterialSeedPreset(activeId);
  if (seedPreset) {
    return buildMaterialThemePreset({
      id: seedPreset.id,
      label: seedPreset.label,
      seedHex: seedPreset.seedHex,
      variant: cfg.variant,
      contrast: cfg.contrast,
      opaqueBase,
    });
  }
  return resolveEffectivePreset({
    activeId,
    accentHex: accentColor(),
    defaultPreset: builtinPresetsSig()[0],
    presets,
  });
}

export const activeThemePreset = computed<RegisteredThemePreset | undefined>(() =>
  resolveBusEffectivePreset(activeThemeIdSig(), allThemePresets()),
);
export const lastThemeError = () => lastThemeErrorSig();

/**
 * Extracts valid palette tokens from shadcn/tweakcn/ELY JSON and fills
 * safe defaults for semantic tokens required by `shadcn-nsh`.
 */
function normalizePalette(
  raw: Record<string, ThemeCssVarValue>,
  mode: "light" | "dark",
): Partial<CorePalette> {
  const str = (key: string): string | undefined => {
    const v = raw[key];
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
  };

  const border = str("border") ?? (mode === "dark" ? "#ffffff1a" : "#e4e4e7");
  return {
    ...(str("background") ? { background: str("background")! } : {}),
    ...(str("card") ? { card: str("card")! } : {}),
    ...(str("popover") ? { popover: str("popover")! } : {}),
    ...(str("muted") ? { muted: str("muted")! } : {}),
    ...(str("foreground") ? { foreground: str("foreground")! } : {}),
    ...(str("muted-foreground") ? { "muted-foreground": str("muted-foreground")! } : {}),
    ...(str("primary") ? { primary: str("primary")! } : {}),
    ...(str("primary-foreground") ? { "primary-foreground": str("primary-foreground")! } : {}),
    ...(str("primary-ink") ? { "primary-ink": str("primary-ink")! } : {}),
    ...(str("secondary") ? { secondary: str("secondary")! } : {}),
    ...(str("accent") ? { accent: str("accent")! } : {}),
    border,
    line: str("line") ?? border,
    ...(str("input") ? { input: str("input")! } : {}),
    ...(str("ring") ? { ring: str("ring")! } : {}),
    info: str("info") ?? (mode === "dark" ? "#60a5fa" : "#1d4ed8"),
    success: str("success") ?? (mode === "dark" ? "#4ade80" : "#15803d"),
    warning: str("warning") ?? (mode === "dark" ? "#facc15" : "#947000"),
    ...(str("destructive") ? { destructive: str("destructive")! } : {}),
    ...(str("card-foreground") ? { "card-foreground": str("card-foreground")! } : {}),
    ...(str("popover-foreground") ? { "popover-foreground": str("popover-foreground")! } : {}),
    ...(str("secondary-foreground")
      ? { "secondary-foreground": str("secondary-foreground")! }
      : {}),
    ...(str("accent-foreground") ? { "accent-foreground": str("accent-foreground")! } : {}),
    ...(str("chart-1") ? { "chart-1": str("chart-1")! } : {}),
    ...(str("chart-2") ? { "chart-2": str("chart-2")! } : {}),
    ...(str("chart-3") ? { "chart-3": str("chart-3")! } : {}),
    ...(str("chart-4") ? { "chart-4": str("chart-4")! } : {}),
    ...(str("chart-5") ? { "chart-5": str("chart-5")! } : {}),
  };
}

export function parseRadiusPoints(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.endsWith("rem")) {
    const n = Number.parseFloat(trimmed);
    return Number.isFinite(n) ? Math.round(n * 16) : undefined;
  }
  if (trimmed.endsWith("px")) {
    const n = Number.parseFloat(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  const plain = Number.parseFloat(trimmed);
  return Number.isFinite(plain) ? plain : undefined;
}

function isSyntaxMap(val: unknown): val is SyntaxThemeMap {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export interface ThemeTypographyOverrides {
  readonly uiFontFamily?: string;
  readonly monoFontFamily?: string;
  readonly uiDensity?: UiDensity;
  readonly autoDisplayScale?: number;
}

/**
 * Compiles a standard shadcn / tweakcn / ELY JSON theme into a platform-gated
 * `shadcn-nsh` `AppTheme`, preserving NSH 0.12 `syntax` highlighting palettes.
 */
export function compileThemeJson(
  id: string,
  label: string,
  json: StandardShadcnThemeJson,
  syntaxOverride?: SyntaxThemeId | null,
  typography?: ThemeTypographyOverrides,
): AppTheme {
  const base = IS_APPLE_PLATFORM ? appleBase : shadcnBase;
  const radius = parseRadiusPoints(json.cssVars.theme?.radius);
  const presetFontSans = json.cssVars.theme?.["font-sans"]
    ? String(json.cssVars.theme["font-sans"])
    : undefined;
  const presetFontMono = json.cssVars.theme?.["font-mono"]
    ? String(json.cssVars.theme["font-mono"])
    : undefined;
  const overrideSans = normalizeFontFamily(
    typography?.uiFontFamily !== undefined ? typography.uiFontFamily : uiFontFamilyOverrideSig(),
  );
  const overrideMono = normalizeFontFamily(
    typography?.monoFontFamily !== undefined
      ? typography.monoFontFamily
      : monoFontFamilyOverrideSig(),
  );
  const fontSans = overrideSans || presetFontSans;
  const fontMono = overrideMono || presetFontMono;
  const density = normalizeUiDensity(
    typography?.uiDensity !== undefined ? typography.uiDensity : uiDensityOverrideSig(),
  );
  const resolvedAutoScale =
    typography?.autoDisplayScale !== undefined ? typography.autoDisplayScale : autoDisplayScale();

  const compiled = defineTheme({
    id,
    label,
    extends: base.spec,
    tokens: {
      light: normalizePalette(json.cssVars.light, "light"),
      dark: normalizePalette(json.cssVars.dark, "dark"),
      ...(fontSans || fontMono
        ? {
            font: {
              ...(fontSans ? { sans: fontSans } : {}),
              ...(fontMono ? { mono: fontMono } : {}),
            },
          }
        : {}),
      ...(radius !== undefined
        ? {
            radius: {
              control: radius,
              container: Math.max(radius + 2, 12),
              modal: Math.max(radius + 4, 14),
              curve: IS_APPLE_PLATFORM ? "continuous" : "circular",
            },
          }
        : {
            radius: {
              control: 8,
              container: 12,
              modal: 14,
              curve: IS_APPLE_PLATFORM ? "continuous" : "circular",
            },
          }),
    },
    metrics: buildThemeMetrics(density, resolvedAutoScale),
    controls: buildThemeControls(density, resolvedAutoScale),
    feedback: AIT_THEME_FEEDBACK,
    motion: AIT_THEME_MOTION,
    surfaces: surfaceGateThemeSurfaces(),
  });

  // Pass through NSH 0.12 `syntax` code highlighting palettes (or the chosen
  // independent syntax theme / safe defaults) in a single atomic frame.
  const lightSyntax = syntaxOverride
    ? resolveSyntaxThemeMap(syntaxOverride, "light")
    : isSyntaxMap(json.cssVars.light.syntax)
      ? json.cssVars.light.syntax
      : DEFAULT_LIGHT_SYNTAX;
  const darkSyntax = syntaxOverride
    ? resolveSyntaxThemeMap(syntaxOverride, "dark")
    : isSyntaxMap(json.cssVars.dark.syntax)
      ? json.cssVars.dark.syntax
      : DEFAULT_DARK_SYNTAX;

  const nshTheme = compiled.theme as unknown as {
    cssVars: { light: Record<string, unknown>; dark: Record<string, unknown> };
  };
  nshTheme.cssVars.light = { ...nshTheme.cssVars.light, syntax: lightSyntax };
  nshTheme.cssVars.dark = { ...nshTheme.cssVars.dark, syntax: darkSyntax };
  applyGrayscaleHierarchy(compiled, json);

  return compiled;
}

function busApplyKey(activeId: string): string {
  const cfg = materialConfigSig();
  const base = computeThemeApplyKey({
    mode: colorScheme(),
    accentHex: accentColor(),
    activeId,
    syntaxThemeId: syntaxThemeIdSig(),
  });
  return `${base}|${cfg.seedHex}|${cfg.variant}|${cfg.contrast}|${uiFontFamilyOverrideSig()}|${monoFontFamilyOverrideSig()}|${uiDensityOverrideSig()}|${appliedComponentScaleSig()}`;
}

function persistMaterialConfig(): void {
  void Storage.setItem(STORAGE_KEY_MATERIAL, JSON.stringify(materialConfigSig()));
}

function commitEffectiveTheme(
  activeId: string,
  effective: RegisteredThemePreset,
  persist: boolean,
): boolean {
  const nextSyntax = syntaxThemeIdSig();
  const nextKey = busApplyKey(activeId);
  try {
    const appTheme = compileThemeJson(effective.id, effective.label, effective.json, nextSyntax);
    selectTheme(appTheme);
    setMaterialIntensity(IS_APPLE_PLATFORM ? 0.5 : 0);
    lastAppliedKey = nextKey;
    publishThemeContrastWarnings(appTheme);
    activeThemeIdSig.set(activeId);
    lastThemeErrorSig.set(null);
    if (persist) {
      void Storage.setItem(STORAGE_KEY_THEME_ID, activeId);
    }
    return true;
  } catch (err) {
    lastThemeErrorSig.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * Single-frame atomic hot-switch across NSH core, shadcn-nsh, nsh-shadcn, and tyray-nsh-ui.
 */
export function applyThemePreset(preset: RegisteredThemePreset): boolean {
  return commitEffectiveTheme(preset.id, preset, true);
}

/**
 * Selects the dynamic System accent palette while persisting `"system"` even if
 * the OS temporarily reports no accent color (display falls back to default).
 */
export function applySystemTheme(persist = true): boolean {
  const effective = resolveBusEffectivePreset(SYSTEM_THEME_ID, allThemePresets());
  if (!effective) {
    activeThemeIdSig.set(SYSTEM_THEME_ID);
    if (persist) void Storage.setItem(STORAGE_KEY_THEME_ID, SYSTEM_THEME_ID);
    return false;
  }
  return commitEffectiveTheme(SYSTEM_THEME_ID, effective, persist);
}

/** Selects a curated Material You seed preset (`material-seed-*`). */
export function applyMaterialSeedPreset(presetId: string, persist = true): boolean {
  const seedPreset = findMaterialSeedPreset(presetId);
  if (!seedPreset) {
    lastThemeErrorSig.set(`Unknown Material seed preset: ${presetId}`);
    return false;
  }
  materialConfigSig.update((prev) => ({ ...prev, seedHex: seedPreset.seedHex }));
  if (persist) persistMaterialConfig();
  const effective = resolveBusEffectivePreset(seedPreset.id, allThemePresets());
  return effective ? commitEffectiveTheme(seedPreset.id, effective, persist) : false;
}

/**
 * Applies a custom Material You seed color (from HCT sliders, hex entry, or image extraction).
 * Pass `{ persist: false }` during continuous drag and `{ persist: true }` on commit.
 */
export function applyCustomMaterialSeed(
  seedHex: string,
  options?: { readonly persist?: boolean },
): boolean {
  const normalized = normalizeAccentHex(seedHex);
  if (!normalized) {
    lastThemeErrorSig.set(`Invalid seed color: ${seedHex}`);
    return false;
  }
  const persist = options?.persist ?? true;
  materialConfigSig.update((prev) => ({ ...prev, seedHex: normalized }));
  if (persist) persistMaterialConfig();
  const effective = resolveBusEffectivePreset(MATERIAL_CUSTOM_THEME_ID, allThemePresets());
  return effective ? commitEffectiveTheme(MATERIAL_CUSTOM_THEME_ID, effective, persist) : false;
}

function isDynamicThemeActive(id: string): boolean {
  return isMaterialThemeId(id);
}

/** Styling the system theme, which keeps its greys, starts a palette of its own from the accent. */
function systemSeed(options?: { readonly activateIfStatic?: boolean }): { readonly seedHex?: string } {
  const accent = options?.activateIfStatic && activeThemeIdSig() === SYSTEM_THEME_ID ? systemThemeSwatch() : null;
  return accent ? { seedHex: accent } : {};
}

/** Updates the Material You style variant and immediately repaints when a dynamic theme is active. */
export function setMaterialVariant(
  variant: MaterialVariant,
  options?: { readonly persist?: boolean; readonly activateIfStatic?: boolean },
): boolean {
  const nextVariant = isMaterialVariant(variant) ? variant : DEFAULT_MATERIAL_VARIANT;
  const persist = options?.persist ?? true;
  materialConfigSig.update((prev) => ({ ...prev, ...systemSeed(options), variant: nextVariant }));
  if (persist) persistMaterialConfig();

  const curId = activeThemeIdSig();
  const targetId = isDynamicThemeActive(curId)
    ? curId
    : options?.activateIfStatic
      ? MATERIAL_CUSTOM_THEME_ID
      : null;
  if (!targetId) return true;
  const effective = resolveBusEffectivePreset(targetId, allThemePresets());
  return effective ? commitEffectiveTheme(targetId, effective, persist) : false;
}

/** Updates the Material You contrast level and immediately repaints when a dynamic theme is active. */
export function setMaterialContrast(
  contrast: MaterialContrast,
  options?: { readonly persist?: boolean; readonly activateIfStatic?: boolean },
): boolean {
  const nextContrast = isMaterialContrast(contrast) ? contrast : DEFAULT_MATERIAL_CONTRAST;
  const persist = options?.persist ?? true;
  materialConfigSig.update((prev) => ({ ...prev, ...systemSeed(options), contrast: nextContrast }));
  if (persist) persistMaterialConfig();

  const curId = activeThemeIdSig();
  const targetId = isDynamicThemeActive(curId)
    ? curId
    : options?.activateIfStatic
      ? MATERIAL_CUSTOM_THEME_ID
      : null;
  if (!targetId) return true;
  const effective = resolveBusEffectivePreset(targetId, allThemePresets());
  return effective ? commitEffectiveTheme(targetId, effective, persist) : false;
}

export function applyThemeById(id: string): boolean {
  if (id === SYSTEM_THEME_ID) {
    return applySystemTheme(true);
  }
  if (id === MATERIAL_CUSTOM_THEME_ID) {
    return applyCustomMaterialSeed(materialConfigSig().seedHex, { persist: true });
  }
  if (findMaterialSeedPreset(id)) {
    return applyMaterialSeedPreset(id, true);
  }
  const target = allThemePresets().find((p) => p.id === id);
  if (!target) {
    lastThemeErrorSig.set(`Unknown theme preset: ${id}`);
    return false;
  }
  return applyThemePreset(target);
}

/**
 * Selects an independent syntax highlighting theme (matching `@ait/highlight`)
 * and immediately re-applies the active theme so code blocks repaint in one frame.
 */
export function setSyntaxTheme(id: SyntaxThemeId, persist = true): boolean {
  const resolved: SyntaxThemeId = isSyntaxThemeId(id) ? id : DEFAULT_SYNTAX_THEME_ID;
  syntaxThemeIdSig.set(resolved);
  if (persist) {
    void Storage.setItem(STORAGE_KEY_SYNTAX_THEME, resolved);
  }
  const effective = resolveBusEffectivePreset(activeThemeIdSig(), allThemePresets());
  return effective ? commitEffectiveTheme(activeThemeIdSig(), effective, false) : false;
}

export interface AppearancePreferencesInput {
  readonly uiFontFamily?: unknown;
  readonly monoFontFamily?: unknown;
  readonly uiFontSize?: unknown;
  readonly uiDensity?: unknown;
  readonly autoDisplayScale?: number;
  readonly systemFontScale?: number;
  readonly installedFonts?: readonly { readonly family: string }[];
}

/**
 * Applies user font family, system-multiplied UI font scale (`setFontScale`), and component
 * density / Auto display scale preferences app-wide in a single atomic frame.
 * Safe on invalid/out-of-range inputs and idempotent when nothing changed.
 */
export function applyAppearancePreferences(input: AppearancePreferencesInput): boolean {
  const rawUiFont = normalizeFontFamily(input.uiFontFamily);
  const rawMonoFont = normalizeFontFamily(input.monoFontFamily);
  const installed = input.installedFonts ?? [];
  const nextUiFont =
    installed.length > 0 && !isFontFamilyInstalled(rawUiFont, installed) ? "" : rawUiFont;
  const nextMonoFont =
    installed.length > 0 && !isFontFamilyInstalled(rawMonoFont, installed) ? "" : rawMonoFont;
  const nextDensity = normalizeUiDensity(input.uiDensity);
  const nextAutoScale =
    input.autoDisplayScale !== undefined
      ? setAutoDisplayScale(input.autoDisplayScale)
      : autoDisplayScale();
  const sysFontScale =
    input.systemFontScale !== undefined ? input.systemFontScale : currentSystemFontScale();

  // Compose OS text scale × Auto display scale (when Auto) × user text-size ratio.
  const scale = resolveSystemMultipliedFontScale({
    uiFontSize: input.uiFontSize ?? DEFAULT_UI_FONT_SIZE,
    uiDensity: nextDensity,
    autoDisplayScale: nextAutoScale,
    systemFontScale: sysFontScale,
  });
  noteFontScaleMode(scale === "system");
  setFontScale(scale);

  // Apply density token signal so reactive `designTokens()` readers update immediately.
  setUiDensity(nextDensity);

  const nextComponentScale = resolveUiDensityScale(nextDensity, nextAutoScale);
  const themeChanged =
    uiFontFamilyOverrideSig() !== nextUiFont ||
    monoFontFamilyOverrideSig() !== nextMonoFont ||
    uiDensityOverrideSig() !== nextDensity ||
    Math.abs(appliedComponentScaleSig() - nextComponentScale) > 1e-4;

  if (!themeChanged) return true;

  uiFontFamilyOverrideSig.set(nextUiFont);
  monoFontFamilyOverrideSig.set(nextMonoFont);
  uiDensityOverrideSig.set(nextDensity);
  appliedComponentScaleSig.set(nextComponentScale);

  const effective = resolveBusEffectivePreset(activeThemeIdSig(), allThemePresets());
  return effective ? commitEffectiveTheme(activeThemeIdSig(), effective, false) : true;
}

/** Restores font family, UI text scale, and density overrides back to their untouched defaults. */
export function resetAppearancePreferences(): boolean {
  return applyAppearancePreferences({
    uiFontFamily: "",
    monoFontFamily: "",
    uiFontSize: DEFAULT_UI_FONT_SIZE,
    uiDensity: DEFAULT_UI_DENSITY,
  });
}

/**
 * Validates and imports a user-supplied shadcn / tweakcn / ELY JSON theme string.
 */
export function importCustomThemeJson(
  rawText: string,
  customLabel?: string,
): RegisteredThemePreset {
  const parsed = JSON.parse(rawText) as StandardShadcnThemeJson;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !parsed.cssVars ||
    typeof parsed.cssVars.light !== "object" ||
    typeof parsed.cssVars.dark !== "object"
  ) {
    throw new Error("Invalid theme JSON: missing cssVars.light or cssVars.dark");
  }

  const id = parsed.id?.trim() || `custom-${Date.now()}`;
  const label = customLabel?.trim() || parsed.label?.trim() || parsed.name?.trim() || "Custom Theme";
  const primarySwatch =
    typeof parsed.cssVars.light.primary === "string" ? parsed.cssVars.light.primary : undefined;

  const preset: RegisteredThemePreset = {
    id,
    label,
    source: "custom",
    swatch: primarySwatch,
    json: parsed,
  };

  // Compile and apply before persisting so broken JSON never corrupts storage.
  const ok = applyThemePreset(preset);
  if (!ok) {
    throw new Error(lastThemeErrorSig() ?? "Theme failed validation");
  }

  customPresetsSig.update((list) => [...list.filter((p) => p.id !== id), preset]);
  void Storage.setItem(STORAGE_KEY_CUSTOM_THEMES, JSON.stringify(customPresetsSig()));
  return preset;
}

export function removeCustomTheme(id: string): void {
  const next = customPresetsSig().filter((p) => p.id !== id);
  customPresetsSig.set(next);
  void Storage.setItem(STORAGE_KEY_CUSTOM_THEMES, JSON.stringify(next));
  if (activeThemeIdSig() === id) {
    const fallback = builtinPresetsSig()[0];
    if (fallback) applyThemePreset(fallback);
  }
}

export function setAppearance(mode: AppearanceMode): void {
  appearanceModeSig.set(mode);
  setColorScheme(mode);
  void Storage.setItem(STORAGE_KEY_APPEARANCE, mode);
}

let pendingReactiveApply = false;

function wireReactiveSystemAccent(): void {
  if (reactiveAccentWired) return;
  reactiveAccentWired = true;
  effect(() => {
    colorScheme();
    accentColor();
    const activeId = activeThemeIdSig();
    syntaxThemeIdSig();
    materialConfigSig();
    const nextKey = busApplyKey(activeId);
    if (nextKey === lastAppliedKey) return;
    if (activeId !== SYSTEM_THEME_ID) {
      lastAppliedKey = nextKey;
      return;
    }
    if (pendingReactiveApply) return;
    pendingReactiveApply = true;
    queueMicrotask(() => {
      pendingReactiveApply = false;
      const curId = activeThemeIdSig();
      if (curId !== SYSTEM_THEME_ID) return;
      const curKey = busApplyKey(curId);
      if (curKey === lastAppliedKey) return;
      const effective = resolveBusEffectivePreset(curId, allThemePresets());
      if (effective) {
        commitEffectiveTheme(curId, effective, false);
      }
    });
  });
}

/**
 * Initializes the theme bus before first frame render:
 * 1. Synchronously applies the platform default preset without overwriting Storage.
 * 2. Reacts to runtime `accentColor()` and `colorScheme()` changes without loops or flash.
 * 3. Asynchronously restores persisted appearance, Material You config, syntax theme, custom themes, and active theme ID.
 */
export function initThemeBus(builtinPresets: readonly RegisteredThemePreset[] = []): void {
  if (builtinPresets.length > 0) {
    builtinPresetsSig.set(builtinPresets);
  }

  const initialId = resolveInitialThemeId(platform.os, null);
  const initialEffective = resolveBusEffectivePreset(initialId, builtinPresetsSig());
  if (initialEffective) {
    commitEffectiveTheme(initialId, initialEffective, false);
  }
  wireReactiveSystemAccent();

  void (async () => {
    const [savedMode, savedCustom, savedId, savedSyntax, savedMaterial] = await Promise.all([
      Storage.getItem(STORAGE_KEY_APPEARANCE),
      Storage.getItem(STORAGE_KEY_CUSTOM_THEMES),
      Storage.getItem(STORAGE_KEY_THEME_ID),
      Storage.getItem(STORAGE_KEY_SYNTAX_THEME),
      Storage.getItem(STORAGE_KEY_MATERIAL),
    ]);

    if (savedMode === "light" || savedMode === "dark" || savedMode === "system") {
      appearanceModeSig.set(savedMode);
      setColorScheme(savedMode);
    }

    if (savedSyntax && isSyntaxThemeId(savedSyntax)) {
      syntaxThemeIdSig.set(savedSyntax);
    }

    if (savedMaterial) {
      try {
        materialConfigSig.set(normalizeMaterialConfig(JSON.parse(savedMaterial)));
      } catch {
        materialConfigSig.set(normalizeMaterialConfig(null));
      }
    } else {
      materialConfigSig.set(normalizeMaterialConfig(null));
    }

    let customs: RegisteredThemePreset[] = [];
    if (savedCustom) {
      try {
        const parsed = JSON.parse(savedCustom) as unknown;
        if (Array.isArray(parsed)) {
          customs = parsed.filter(
            (item): item is RegisteredThemePreset =>
              typeof item === "object" &&
              item !== null &&
              typeof (item as RegisteredThemePreset).id === "string" &&
              typeof (item as RegisteredThemePreset).json?.cssVars?.light === "object",
          );
          customPresetsSig.set(customs);
        }
      } catch {
        // Ignore corrupted custom theme payload in Storage.
      }
    }

    const allPresets = [...builtinPresetsSig(), ...customs];
    const rawResolvedId = resolveInitialThemeId(platform.os, savedId);
    const knownId =
      rawResolvedId === SYSTEM_THEME_ID ||
      isMaterialThemeId(rawResolvedId) ||
      allPresets.some((p) => p.id === rawResolvedId)
        ? rawResolvedId
        : resolveInitialThemeId(platform.os, null);

    const effective = resolveBusEffectivePreset(knownId, allPresets);
    if (effective) {
      commitEffectiveTheme(knownId, effective, false);
    }
  })();
}
