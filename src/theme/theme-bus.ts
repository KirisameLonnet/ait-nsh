import { colorScheme, computed, setColorScheme, signal, Storage } from "nsh";
import {
  type AppTheme,
  type CorePalette,
  defineTheme,
  selectTheme,
  setMaterialIntensity,
} from "shadcn-nsh/theme";
import appleBase from "shadcn-nsh/themes/apple";
import shadcnBase from "shadcn-nsh/themes/shadcn";

import { IS_APPLE_PLATFORM, surfaceGateThemeSurfaces } from "./surface-gate";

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
const builtinPresetsSig = signal<readonly RegisteredThemePreset[]>([]);
const customPresetsSig = signal<readonly RegisteredThemePreset[]>([]);
const lastThemeErrorSig = signal<string | null>(null);

export const activeThemeId = () => activeThemeIdSig();
export const appearanceMode = () => appearanceModeSig();
export const resolvedColorScheme = () => colorScheme();
export const builtinThemePresets = () => builtinPresetsSig();
export const customThemePresets = () => customPresetsSig();
export const allThemePresets = computed<readonly RegisteredThemePreset[]>(() => [
  ...builtinPresetsSig(),
  ...customPresetsSig(),
]);
export const activeThemePreset = computed<RegisteredThemePreset | undefined>(() => {
  const id = activeThemeIdSig();
  return allThemePresets().find((p) => p.id === id);
});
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
    warning: str("warning") ?? (mode === "dark" ? "#fbbf24" : "#b45309"),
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

/**
 * Compiles a standard shadcn / tweakcn / ELY JSON theme into a platform-gated
 * `shadcn-nsh` `AppTheme`, preserving NSH 0.12 `syntax` highlighting palettes.
 */
export function compileThemeJson(
  id: string,
  label: string,
  json: StandardShadcnThemeJson,
): AppTheme {
  const base = IS_APPLE_PLATFORM ? appleBase : shadcnBase;
  const radius = parseRadiusPoints(json.cssVars.theme?.radius);
  const fontSans = json.cssVars.theme?.["font-sans"]
    ? String(json.cssVars.theme["font-sans"])
    : undefined;
  const fontMono = json.cssVars.theme?.["font-mono"]
    ? String(json.cssVars.theme["font-mono"])
    : undefined;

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
              container: Math.max(radius + 2, 8),
              modal: Math.max(radius + 4, 12),
              curve: IS_APPLE_PLATFORM ? "continuous" : "circular",
            },
          }
        : {
            radius: {
              curve: IS_APPLE_PLATFORM ? "continuous" : "circular",
            },
          }),
    },
    surfaces: surfaceGateThemeSurfaces(),
  });

  // Pass through NSH 0.12 `syntax` code highlighting palettes (or safe defaults)
  // so Editor, DiffView, and TextView code blocks switch in a single atomic frame.
  const lightSyntax = isSyntaxMap(json.cssVars.light.syntax)
    ? json.cssVars.light.syntax
    : DEFAULT_LIGHT_SYNTAX;
  const darkSyntax = isSyntaxMap(json.cssVars.dark.syntax)
    ? json.cssVars.dark.syntax
    : DEFAULT_DARK_SYNTAX;

  const nshTheme = compiled.theme as unknown as {
    cssVars: { light: Record<string, unknown>; dark: Record<string, unknown> };
  };
  nshTheme.cssVars.light = { ...nshTheme.cssVars.light, syntax: lightSyntax };
  nshTheme.cssVars.dark = { ...nshTheme.cssVars.dark, syntax: darkSyntax };

  return compiled;
}

/**
 * Single-frame atomic hot-switch across NSH core, shadcn-nsh, nsh-shadcn, and tyray-nsh-ui.
 */
export function applyThemePreset(preset: RegisteredThemePreset): boolean {
  try {
    const appTheme = compileThemeJson(preset.id, preset.label, preset.json);
    selectTheme(appTheme);
    setMaterialIntensity(IS_APPLE_PLATFORM ? 0.5 : 0);
    activeThemeIdSig.set(preset.id);
    lastThemeErrorSig.set(null);
    void Storage.setItem(STORAGE_KEY_THEME_ID, preset.id);
    return true;
  } catch (err) {
    lastThemeErrorSig.set(err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function applyThemeById(id: string): boolean {
  const target = allThemePresets().find((p) => p.id === id);
  if (!target) {
    lastThemeErrorSig.set(`Unknown theme preset: ${id}`);
    return false;
  }
  return applyThemePreset(target);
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

/**
 * Initializes the theme bus before first frame render:
 * 1. Synchronously applies the default preset to prevent startup flash.
 * 2. Asynchronously restores persisted appearance, custom themes, and active theme ID.
 */
export function initThemeBus(builtinPresets: readonly RegisteredThemePreset[] = []): void {
  if (builtinPresets.length > 0) {
    builtinPresetsSig.set(builtinPresets);
  }

  const fallback = builtinPresetsSig()[0];
  if (fallback) {
    applyThemePreset(fallback);
  }

  void (async () => {
    const [savedMode, savedCustom, savedId] = await Promise.all([
      Storage.getItem(STORAGE_KEY_APPEARANCE),
      Storage.getItem(STORAGE_KEY_CUSTOM_THEMES),
      Storage.getItem(STORAGE_KEY_THEME_ID),
    ]);

    if (savedMode === "light" || savedMode === "dark" || savedMode === "system") {
      setAppearance(savedMode);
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

    if (savedId) {
      const target = [...builtinPresetsSig(), ...customs].find((p) => p.id === savedId);
      if (target) applyThemePreset(target);
    }
  })();
}
