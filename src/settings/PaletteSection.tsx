// Material You palette picker for Settings -> Appearance.
//
// Follows Android "Wallpaper & style -> Color" structure with Ait tokens and components:
// - Live miniature Ait preview (sidebar, user bubble, assistant reply, buttons, code block)
//   paired with the Color scheme selector (System / Light / Dark)
// - 60pt 3-wedge Material You circles (primary top, secondary bottom-left, tertiary bottom-right)
//   with spring circle-to-squircle selection morph, tooltip on hover, long-press name hint,
//   and full accessibility labels (no noisy labels under swatches)
// - Groups: Ait, System (when OS accent exists), Colors (12 full-wheel seeds), Custom
//   (HCT Hue & Chroma sliders with per-frame throttling, Hex input, local image extraction via
//   official QuantizerCelebi + Score), Style (9 variants with mini swatch legends),
//   Contrast (Standard / Medium / High), collapsible More palettes (24 legacy ELY presets),
//   and Import JSON.

import type { JSX } from "nsh";
import {
  Animated,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  horizontalSizeClass,
  linkedSignal,
  Picker,
  platform,
  reduceMotion,
  Scroll,
  signal,
  Text,
  token,
  View,
} from "nsh";

import { AitStoreContext } from "@/contracts";
import {
  activeThemeId,
  AIT_BUILTIN_PRESETS,
  appearanceMode,
  type AppearanceMode,
  applyCustomMaterialSeed,
  applyMaterialSeedPreset,
  applySystemTheme,
  applyThemePreset,
  customThemePresets,
  DEFAULT_SYNTAX_THEME_ID,
  ELY_THEME_PRESETS,
  extractSeedColorsFromImageBytes,
  findMaterialSeedPreset,
  hctChromaGradientStops,
  hctHueGradientStops,
  hctToHex,
  hexToHct,
  importCustomThemeJson,
  IS_APPLE_PLATFORM,
  isMobileLayout,
  isSystemThemeAvailable,
  lastThemeContrastWarning,
  lastThemeError,
  MATERIAL_CONTRASTS,
  MATERIAL_CUSTOM_THEME_ID,
  MATERIAL_SEED_PRESETS,
  MATERIAL_VARIANTS,
  materialContrast,
  type MaterialContrast,
  materialSeedHex,
  materialSwatchColors,
  type MaterialSwatchColors,
  materialVariant,
  type MaterialVariant,
  MOTION_TOKENS,
  normalizeAccentHex,
  presetSwatchColors,
  removeCustomTheme,
  resolvedColorScheme,
  resolveSyntaxPalette,
  setAppearance,
  setMaterialContrast,
  setMaterialVariant,
  syntaxThemeId,
  SYSTEM_THEME_ID,
  systemThemeSwatch,
  withAlpha,
} from "@/theme";
import {
  AnimatedChevron,
  Badge,
  Button,
  CheckIcon,
  ChevronRightIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
  ImageIcon,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Slider,
  SpringPress,
  toast,
  tooltipBubble,
} from "@/ui";

import {
  isNarrow,
  SettingsAction,
  SettingsCard,
  SettingsDivider,
  SettingsRow,
  SettingsSegmentedRow,
} from "./settings-ui";

const SWATCH_SIZE = 60;
const LEGACY_SWATCH_SIZE = 48;
const VARIANT_ICON_SIZE = 26;

const SAMPLE_SHADCN_THEME_JSON = JSON.stringify(
  {
    name: "ocean-quiet",
    label: "Ocean Quiet",
    cssVars: {
      theme: { radius: "10px" },
      light: {
        background: "#f8fafc",
        foreground: "#0f172a",
        card: "#ffffff",
        "card-foreground": "#0f172a",
        popover: "#ffffff",
        "popover-foreground": "#0f172a",
        primary: "#0284c7",
        "primary-foreground": "#f8fafc",
        secondary: "#e2e8f0",
        "secondary-foreground": "#0f172a",
        muted: "#f1f5f9",
        "muted-foreground": "#64748b",
        accent: "#e0f2fe",
        "accent-foreground": "#0c4a6e",
        destructive: "#dc2626",
        border: "#e2e8f0",
        input: "#cbd5e1",
        ring: "#0284c7",
      },
      dark: {
        background: "#090d16",
        foreground: "#f1f5f9",
        card: "#0f172a",
        "card-foreground": "#f1f5f9",
        popover: "#0f172a",
        "popover-foreground": "#f1f5f9",
        primary: "#38bdf8",
        "primary-foreground": "#082f49",
        secondary: "#1e293b",
        "secondary-foreground": "#f1f5f9",
        muted: "#1e293b",
        "muted-foreground": "#94a3b8",
        accent: "#1e3a5f",
        "accent-foreground": "#e0f2fe",
        destructive: "#f87171",
        border: "#ffffff18",
        input: "#ffffff24",
        ring: "#38bdf8",
      },
    },
  },
  null,
  2,
);

const HUE_GRADIENT_BG = `linear-gradient(to right, ${hctHueGradientStops(12).join(", ")})`;

export interface PaletteSectionProps {
  /** Opens the Custom color panel expanded initially (used by screenshots/tests). */
  readonly initialCustomOpen?: boolean;
  /** Optional local image byte provider override (defaults to `Picker.pickImages`). */
  readonly onPickImageBytes?: () => Promise<Uint8Array | null>;
}

// ============================================================================
// 3-Wedge Material You Swatch Circle
// ============================================================================

function MaterialSwatchCircle(props: {
  readonly label: string;
  readonly colors: MaterialSwatchColors;
  readonly selected: boolean;
  readonly size?: number;
  readonly testID?: string;
  readonly onPress: () => void;
}) {
  const size = () => props.size ?? SWATCH_SIZE;
  const innerSize = () => size() - 8;
  const progress = createAnimatedValue(props.selected ? 1 : 0);

  effect(() => {
    const target = props.selected ? 1 : 0;
    if (reduceMotion()) {
      progress.set(target);
      return;
    }
    const anim = Animated.spring(progress, {
      ...MOTION_TOKENS.springSnappy,
      toValue: target,
    });
    anim.start();
    return () => anim.stop();
  });

  const outerRadius = () => (props.selected ? Math.round(size() * 0.3) : size() / 2);
  const innerRadius = () => (props.selected ? Math.round(innerSize() * 0.25) : innerSize() / 2);

  const checkScale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.6, 1],
  });

  return (
    <SpringPress
      compact
      role="radio"
      accessible
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      tooltip={tooltipBubble(props.label)}
      onLongPress={() => toast(props.label)}
      onPress={() => props.onPress()}
      style={{
        width: size(),
        height: size(),
        borderRadius: outerRadius(),
        ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
        borderWidth: 2,
        borderColor: props.selected ? token("primary") : "transparent",
        padding: 2,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        transitionProperty: "border-radius, border-color",
        transitionDuration: reduceMotion() ? 0 : 180,
        transitionTimingFunction: "spring(380, 30, 0.9)",
      }}
    >
      <View
        style={{
          position: "relative",
          width: innerSize(),
          height: innerSize(),
          borderRadius: innerRadius(),
          ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
          overflow: "hidden",
          transitionProperty: "border-radius",
          transitionDuration: reduceMotion() ? 0 : 180,
          transitionTimingFunction: "spring(380, 30, 0.9)",
        }}
      >
        {/* Top half: Primary */}
        <View
          style={{
            width: innerSize(),
            height: innerSize() / 2,
            backgroundColor: props.colors.primary,
          }}
        />
        {/* Bottom half: Secondary (left) & Tertiary (right) */}
        <View
          style={{
            flexDirection: "row",
            width: innerSize(),
            height: innerSize() / 2,
          }}
        >
          <View style={{ flex: 1, backgroundColor: props.colors.secondary }} />
          <View style={{ flex: 1, backgroundColor: props.colors.tertiary }} />
        </View>

        {/* Centered selection check badge */}
        <If when={props.selected}>
          <View
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: Math.round(innerSize() * 0.44),
                height: Math.round(innerSize() * 0.44),
                borderRadius: 999,
                backgroundColor: token("background"),
                alignItems: "center",
                justifyContent: "center",
                opacity: progress,
                transform: [{ scale: checkScale }],
              }}
            >
              <Icon
                icon={CheckIcon}
                size={Math.round(innerSize() * 0.26)}
                tint={token("primary")}
              />
            </View>
          </View>
        </If>
      </View>
    </SpringPress>
  );
}

// ============================================================================
// Miniature 3-Wedge Legend Icon (for Style / Variant Selector)
// ============================================================================

function MiniTriSwatch(props: { readonly colors: MaterialSwatchColors; readonly size?: number }) {
  const s = () => props.size ?? VARIANT_ICON_SIZE;
  return (
    <View
      style={{
        width: s(),
        height: s(),
        borderRadius: s() / 2,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: withAlpha(String(token("foreground")), 0.14),
        flexShrink: 0,
      }}
    >
      <View style={{ width: s(), height: s() / 2, backgroundColor: props.colors.primary }} />
      <View style={{ flexDirection: "row", width: s(), height: s() / 2 }}>
        <View style={{ flex: 1, backgroundColor: props.colors.secondary }} />
        <View style={{ flex: 1, backgroundColor: props.colors.tertiary }} />
      </View>
    </View>
  );
}

// ============================================================================
// Responsive Horizontal Strip (mobile) / Wrapped Row (desktop)
// ============================================================================

function SwatchRow(props: { readonly children: JSX.Element }) {
  return (
    <If
      when={isMobileLayout() || isNarrow()}
      else={<View class="flex-row flex-wrap items-center gap-3">{props.children}</View>}
    >
      <Scroll
        horizontal
        scrollbar={false}
        class="w-full"
        contentStyle={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 2 }}
      >
        {props.children}
      </Scroll>
    </If>
  );
}

// ============================================================================
// Live Miniature Ait Interface Preview
// ============================================================================

function PaletteLivePreview() {
  const store = AitStoreContext();
  const isDark = computed(() => resolvedColorScheme() === "dark");
  const syntax = computed(() =>
    resolveSyntaxPalette(
      store.settings().syntaxTheme ?? syntaxThemeId() ?? DEFAULT_SYNTAX_THEME_ID,
      isDark() ? "dark" : "light",
    ),
  );

  return (
    <View
      testID="palette-live-preview"
      accessibilityLabel="Live theme preview"
      class="flex-row gap-2 rounded-2xl bg-ait-sidebar p-2.5"
    >
      {/* Mini sidebar */}
      <View class={`${isNarrow() ? "w-[88px]" : "w-[136px]"} shrink-0 gap-1.5 py-1`}>
        <View class="flex-row items-center gap-1 px-2 pb-1">
          <View class="size-2 rounded-full bg-destructive/70" />
          <View class="size-2 rounded-full bg-warning/70" />
          <View class="size-2 rounded-full bg-success/70" />
        </View>
        <View class="flex-row items-center gap-1.5 rounded-lg bg-ait-selected px-2 py-1.5">
          <View class="size-1.5 shrink-0 rounded-full bg-primary" />
          <Text class="line-clamp-1 flex-1 text-[11px] font-medium text-foreground">
            Workspace
          </Text>
        </View>
        <View class="flex-row items-center gap-1.5 rounded-lg px-2 py-1">
          <View class="size-1.5 shrink-0 rounded-full bg-muted-foreground/45" />
          <Text class="line-clamp-1 flex-1 text-[11px] text-muted-foreground">Design</Text>
        </View>
        <View class="flex-row items-center gap-1.5 rounded-lg px-2 py-1">
          <View class="size-1.5 shrink-0 rounded-full bg-info" />
          <Text class="line-clamp-1 flex-1 text-[11px] text-muted-foreground">Build</Text>
        </View>
      </View>

      {/* Mini reading panel */}
      <View class="min-w-0 flex-1 gap-2 rounded-xl bg-background p-3">
        {/* User message */}
        <View class="self-end rounded-xl bg-muted px-2.5 py-1.5">
          <Text class="text-[11px] text-foreground">Refine the color balance</Text>
        </View>

        {/* Assistant reply */}
        <View class="gap-1.5">
          <Text class="text-[11px] text-foreground">
            Applied HCT tones with readable surfaces.
          </Text>

          {/* Mini code block */}
          <View class="rounded-lg bg-muted px-2.5 py-1.5">
            <Text class="font-mono text-[10px]">
              <Text style={{ color: syntax().keyword }}>const </Text>
              <Text style={{ color: syntax().base }}>scheme = </Text>
              <Text style={{ color: syntax().function }}>tonalSpot</Text>
              <Text style={{ color: syntax().base }}>(</Text>
              <Text style={{ color: syntax().string }}>"{materialSeedHex()}"</Text>
              <Text style={{ color: syntax().base }}>);</Text>
            </Text>
          </View>
        </View>

        {/* Mini action buttons + semantic status dots */}
        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
          <View class="flex-row items-center gap-1.5">
            <View class="rounded-md bg-primary px-2.5 py-1">
              <Text class="text-[10px] font-medium text-primary-foreground">Apply</Text>
            </View>
            <View class="rounded-md bg-secondary px-2.5 py-1">
              <Text class="text-[10px] font-medium text-secondary-foreground">Preview</Text>
            </View>
          </View>
          <View class="flex-row items-center gap-1.5">
            <View class="size-2 rounded-full bg-success" />
            <View class="size-2 rounded-full bg-warning" />
            <View class="size-2 rounded-full bg-destructive" />
            <View class="size-2 rounded-full bg-info" />
          </View>
        </View>
      </View>
    </View>
  );
}

// ============================================================================
// Main Palette Section
// ============================================================================

export function PaletteSection(props: PaletteSectionProps) {
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");
  const isDark = computed(() => resolvedColorScheme() === "dark");

  // Active customizer & collapsible state
  const customOpenSig = signal(
    props.initialCustomOpen === true || activeThemeId() === MATERIAL_CUSTOM_THEME_ID,
  );
  const moreOpenSig = signal(activeThemeId().startsWith("ely-"));

  // Local HCT + Hex editor state derived from materialSeedHex() without effect-driven writes.
  const dragHctSig = signal<{
    readonly hue: number;
    readonly chroma: number;
    readonly seedHex: string;
  } | null>(null);
  const hueSig = computed(() => dragHctSig()?.hue ?? hexToHct(materialSeedHex()).hue);
  const chromaSig = computed(
    () => dragHctSig()?.chroma ?? Math.max(0, Math.min(120, hexToHct(materialSeedHex()).chroma)),
  );
  const hexDraftSig = linkedSignal(() => dragHctSig()?.seedHex ?? materialSeedHex());
  const hexErrorSig = signal<string | null>(null);

  // Extracted candidate colors from local image
  const extractedSeedsSig = signal<readonly string[]>([]);
  const extractBusySig = signal(false);
  const extractErrorSig = signal<string | null>(null);

  // Import JSON modal state
  const importModalOpenSig = signal(false);
  const customLabelSig = signal("");
  const customJsonSig = signal("");
  const importErrorSig = signal<string | null>(null);
  const importSuccessSig = signal<string | null>(null);

  const clearEditorOverride = () => {
    dragHctSig.set(null);
    hexErrorSig.set(null);
  };

  // Per-frame throttled custom seed apply while dragging sliders
  let pendingHex: string | null = null;
  let rafHandle: number | null = null;
  const scheduleDragApply = (hex: string) => {
    pendingHex = hex;
    if (rafHandle != null) return;
    rafHandle = requestAnimationFrame(() => {
      rafHandle = null;
      const next = pendingHex;
      pendingHex = null;
      if (!next) return;
      applyCustomMaterialSeed(next, { persist: false });
    });
  };

  const commitCustomHex = (hex: string) => {
    if (rafHandle != null) {
      cancelAnimationFrame(rafHandle);
      rafHandle = null;
    }
    pendingHex = null;
    applyCustomMaterialSeed(hex, { persist: true });
  };

  cleanup(() => {
    if (rafHandle != null) {
      cancelAnimationFrame(rafHandle);
      rafHandle = null;
    }
  });

  const effectivePreviewSeed = computed(() => {
    if (activeThemeId() === SYSTEM_THEME_ID) {
      return systemThemeSwatch() ?? materialSeedHex();
    }
    const seedPreset = findMaterialSeedPreset(activeThemeId());
    if (seedPreset) return seedPreset.seedHex;
    return materialSeedHex();
  });

  const activePaletteSummary = computed(() => {
    const id = activeThemeId();
    if (id === SYSTEM_THEME_ID) {
      const v = MATERIAL_VARIANTS.find((item) => item.id === materialVariant())?.label ?? "";
      return `System · ${v}`;
    }
    if (id === MATERIAL_CUSTOM_THEME_ID) {
      const v = MATERIAL_VARIANTS.find((item) => item.id === materialVariant())?.label ?? "";
      return `Custom (${materialSeedHex()}) · ${v}`;
    }
    const matSeed = findMaterialSeedPreset(id);
    if (matSeed) {
      const v = MATERIAL_VARIANTS.find((item) => item.id === materialVariant())?.label ?? "";
      return `${matSeed.label} · ${v}`;
    }
    const builtin =
      AIT_BUILTIN_PRESETS.find((p) => p.id === id) ??
      ELY_THEME_PRESETS.find((p) => p.id === id) ??
      customThemePresets().find((p) => p.id === id);
    return builtin?.label ?? id;
  });

  const chromaGradientBg = computed(
    () => `linear-gradient(to right, ${hctChromaGradientStops(hueSig(), 6).join(", ")})`,
  );

  const handleHueChange = (nextHue: number) => {
    const clamped = Math.max(0, Math.min(359, Math.round(nextHue)));
    const chroma = chromaSig();
    const hex = hctToHex(clamped, chroma);
    dragHctSig.set({ hue: clamped, chroma, seedHex: hex });
    hexErrorSig.set(null);
    scheduleDragApply(hex);
  };

  const handleHueCommit = (nextHue: number) => {
    const clamped = Math.max(0, Math.min(359, Math.round(nextHue)));
    const chroma = chromaSig();
    const hex = hctToHex(clamped, chroma);
    dragHctSig.set({ hue: clamped, chroma, seedHex: hex });
    hexErrorSig.set(null);
    commitCustomHex(hex);
  };

  const handleChromaChange = (nextChroma: number) => {
    const clamped = Math.max(0, Math.min(120, Math.round(nextChroma)));
    const hue = hueSig();
    const hex = hctToHex(hue, clamped);
    dragHctSig.set({ hue, chroma: clamped, seedHex: hex });
    hexErrorSig.set(null);
    scheduleDragApply(hex);
  };

  const handleChromaCommit = (nextChroma: number) => {
    const clamped = Math.max(0, Math.min(120, Math.round(nextChroma)));
    const hue = hueSig();
    const hex = hctToHex(hue, clamped);
    dragHctSig.set({ hue, chroma: clamped, seedHex: hex });
    hexErrorSig.set(null);
    commitCustomHex(hex);
  };

  const handleHexChange = (raw: string) => {
    hexDraftSig.set(raw);
    const trimmed = raw.trim();
    const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
    const normalized = normalizeAccentHex(withHash);
    if (!normalized) {
      hexErrorSig.set(trimmed.length > 0 ? "Enter a hex color like #6750a4" : null);
      return;
    }
    hexErrorSig.set(null);
    const hct = hexToHct(normalized);
    dragHctSig.set({
      hue: hct.hue,
      chroma: Math.max(0, Math.min(120, hct.chroma)),
      seedHex: normalized,
    });
    commitCustomHex(normalized);
  };

  const handlePickImage = async () => {
    extractErrorSig.set(null);
    extractBusySig.set(true);
    try {
      let bytes: Uint8Array | null = null;
      if (props.onPickImageBytes) {
        bytes = await props.onPickImageBytes();
      } else {
        const picked = await Picker.pickImages({ multiple: false });
        const file = picked[0]?.file;
        if (file) {
          bytes = new Uint8Array(await file.arrayBuffer());
        }
      }
      if (!bytes || bytes.length === 0) return;
      const candidates = await extractSeedColorsFromImageBytes(bytes, 4);
      extractedSeedsSig.set(candidates);
      if (candidates[0]) {
        clearEditorOverride();
        commitCustomHex(candidates[0]);
      }
    } catch (err) {
      extractErrorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      extractBusySig.set(false);
    }
  };

  const handleImportJson = () => {
    importErrorSig.set(null);
    importSuccessSig.set(null);
    const raw = customJsonSig().trim();
    if (!raw) {
      importErrorSig.set("Paste a valid shadcn / tweakcn / ELY theme JSON payload.");
      return;
    }
    try {
      const created = importCustomThemeJson(raw, customLabelSig().trim() || undefined);
      importSuccessSig.set(`Applied custom theme “${created.label}”.`);
      customLabelSig.set("");
      customJsonSig.set("");
      importModalOpenSig.set(false);
    } catch (err) {
      importErrorSig.set(err instanceof Error ? err.message : String(err));
    }
  };

  const renderImportBody = () => (
    <View class="gap-3.5">
      <View class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">Theme Label (optional)</Text>
        <Input
          size="sm"
          value={customLabelSig()}
          placeholder="My Custom Theme"
          onValueChange={(v) => customLabelSig.set(v)}
        />
      </View>

      <View class="gap-1.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-xs font-medium text-muted-foreground">
            shadcn / tweakcn / ELY JSON
          </Text>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              customJsonSig.set(SAMPLE_SHADCN_THEME_JSON);
              customLabelSig.set("Ocean Quiet");
              importErrorSig.set(null);
            }}
          >
            Load Sample JSON
          </Button>
        </View>
        <Input
          size="sm"
          multiline
          grow={10}
          value={customJsonSig()}
          placeholder='{"cssVars": {"light": {...}, "dark": {...}}}'
          onValueChange={(v) => {
            customJsonSig.set(v);
            importErrorSig.set(null);
          }}
        />
      </View>

      <If when={importErrorSig()}>
        {(err) => (
          <View class="rounded-md bg-muted p-2.5">
            <Text class="text-xs text-destructive">{err()}</Text>
          </View>
        )}
      </If>
    </View>
  );

  const renderImportFooter = () => (
    <View class="flex-row items-center justify-end gap-2">
      <Button size="sm" variant="ghost" onPress={() => importModalOpenSig.set(false)}>
        Cancel
      </Button>
      <Button size="sm" onPress={handleImportJson}>
        Validate & Apply Theme
      </Button>
    </View>
  );

  return (
    <View class="gap-7">
      {/* Live Preview + Color Scheme */}
      <SettingsCard class="gap-3 p-5">
        <PaletteLivePreview />

        <SettingsSegmentedRow
          title="Color scheme"
          value={appearanceMode()}
          options={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          onChange={(val) => setAppearance(val as AppearanceMode)}
        />
      </SettingsCard>

      {/* Material You Palette Picker */}
      <SettingsCard class="gap-4 p-5">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-semibold text-foreground">Palette</Text>
            <Text class="truncate text-xs text-muted-foreground">{activePaletteSummary()}</Text>
          </View>
          <SettingsAction
            label="Import JSON"
            onPress={() => {
              importErrorSig.set(null);
              importModalOpenSig.set(true);
            }}
          />
        </View>

        <If when={lastThemeError()}>
          {(err) => (
            <View class="rounded-md bg-muted p-2.5">
              <Text class="text-xs text-destructive">{err()}</Text>
            </View>
          )}
        </If>

        <If when={lastThemeContrastWarning()}>
          {(warn) => (
            <View class="rounded-md bg-muted p-2.5">
              <Text class="text-xs text-warning">{warn()}</Text>
            </View>
          )}
        </If>

        <If when={importSuccessSig()}>
          {(msg) => (
            <View class="rounded-md bg-muted p-2.5">
              <Text class="text-xs text-success">{msg()}</Text>
            </View>
          )}
        </If>

        <View testID="appearance-palette-grid" class="gap-6">
          {/* Group 1: Ait + System */}
          <View class="gap-2.5">
            <Text class="text-xs font-medium text-muted-foreground">Ait</Text>
            <SwatchRow>
              <Each of={AIT_BUILTIN_PRESETS} key={(p) => p.id}>
                {(preset) => (
                  <MaterialSwatchCircle
                    testID={`palette-swatch-${preset().id}`}
                    label={preset().label}
                    colors={presetSwatchColors(preset(), isDark())}
                    selected={activeThemeId() === preset().id}
                    onPress={() => {
                      clearEditorOverride();
                      applyThemePreset(preset());
                      importSuccessSig.set(null);
                    }}
                  />
                )}
              </Each>
            </SwatchRow>
          </View>

          <If when={isSystemThemeAvailable()}>
            <View class="gap-2.5">
              <Text class="text-xs font-medium text-muted-foreground">System</Text>
              <SwatchRow>
                <MaterialSwatchCircle
                  testID="palette-swatch-system"
                  label="System"
                  colors={materialSwatchColors(
                    systemThemeSwatch() ?? materialSeedHex(),
                    materialVariant(),
                    materialContrast(),
                    isDark(),
                  )}
                  selected={activeThemeId() === SYSTEM_THEME_ID}
                  onPress={() => {
                    clearEditorOverride();
                    applySystemTheme();
                    importSuccessSig.set(null);
                  }}
                />
              </SwatchRow>
            </View>
          </If>

          {/* Group 2: Basic Seed Colors (2 balanced rows of 6 on desktop, horizontal strip on mobile) */}
          <View class="gap-2.5">
            <Text class="text-xs font-medium text-muted-foreground">Colors</Text>
            <If
              when={isMobileLayout() || isNarrow()}
              else={
                <View class="gap-3">
                  <Each
                    of={[MATERIAL_SEED_PRESETS.slice(0, 6), MATERIAL_SEED_PRESETS.slice(6)]}
                    key={(row) => row[0]?.id ?? ""}
                  >
                    {(row) => (
                      <View class="flex-row items-center gap-3.5">
                        <Each of={row()} key={(seed) => seed.id}>
                          {(seed) => (
                            <MaterialSwatchCircle
                              testID={`palette-swatch-${seed().id}`}
                              label={seed().label}
                              colors={materialSwatchColors(
                                seed().seedHex,
                                materialVariant(),
                                materialContrast(),
                                isDark(),
                              )}
                              selected={activeThemeId() === seed().id}
                              onPress={() => {
                                clearEditorOverride();
                                applyMaterialSeedPreset(seed().id);
                                importSuccessSig.set(null);
                              }}
                            />
                          )}
                        </Each>
                      </View>
                    )}
                  </Each>
                </View>
              }
            >
              <SwatchRow>
                <Each of={MATERIAL_SEED_PRESETS} key={(seed) => seed.id}>
                  {(seed) => (
                    <MaterialSwatchCircle
                      testID={`palette-swatch-${seed().id}`}
                      label={seed().label}
                      colors={materialSwatchColors(
                        seed().seedHex,
                        materialVariant(),
                        materialContrast(),
                        isDark(),
                      )}
                      selected={activeThemeId() === seed().id}
                      onPress={() => {
                        clearEditorOverride();
                        applyMaterialSeedPreset(seed().id);
                        importSuccessSig.set(null);
                      }}
                    />
                  )}
                </Each>
              </SwatchRow>
            </If>
          </View>

          {/* Group 3: Custom Color (HCT Hue + Chroma + Hex + Local Image Extraction) */}
          <View testID="palette-custom-section" class="gap-3">
            <SpringPress
              compact
              testID="palette-custom-toggle"
              accessibilityLabel="Custom color"
              accessibilityState={{ expanded: customOpenSig() }}
              onPress={() => customOpenSig.update((open) => !open)}
              class="min-h-[36px] flex-row items-center justify-between gap-2 rounded-lg py-1"
            >
              <View class="flex-row items-center gap-2">
                <Text class="text-xs font-medium text-muted-foreground">Custom</Text>
                <MiniTriSwatch
                  size={18}
                  colors={materialSwatchColors(
                    materialSeedHex(),
                    materialVariant(),
                    materialContrast(),
                    isDark(),
                  )}
                />
                <If when={activeThemeId() === MATERIAL_CUSTOM_THEME_ID}>
                  <Text class="font-mono text-xs text-foreground">{materialSeedHex()}</Text>
                </If>
              </View>
              <View class="flex-row items-center gap-1.5">
                <Text class="text-xs text-muted-foreground">
                  {customOpenSig() ? "Hide" : "Customize"}
                </Text>
                <AnimatedChevron expanded={customOpenSig()} icon={ChevronRightIcon} size={13} />
              </View>
            </SpringPress>

            <If when={customOpenSig()}>
              <View testID="palette-custom-panel" class="gap-4 rounded-xl bg-muted/60 p-4">
                {/* Hue slider with integrated rainbow HCT gradient track */}
                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-medium text-foreground">Hue</Text>
                    <Text class="font-mono text-xs text-muted-foreground">{hueSig()}°</Text>
                  </View>
                  <Slider
                    min={0}
                    max={359}
                    step={1}
                    value={hueSig()}
                    accessibilityLabel="Seed color hue"
                    trackStyle={{ height: 10, borderRadius: 999, backgroundImage: HUE_GRADIENT_BG }}
                    rangeStyle={{ backgroundColor: "transparent" }}
                    onValueChange={handleHueChange}
                    onValueCommit={handleHueCommit}
                  />
                </View>

                {/* Chroma slider with integrated dynamic HCT chroma gradient track */}
                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-medium text-foreground">Chroma</Text>
                    <Text class="font-mono text-xs text-muted-foreground">{chromaSig()}</Text>
                  </View>
                  <Slider
                    min={0}
                    max={120}
                    step={1}
                    value={chromaSig()}
                    accessibilityLabel="Seed color chroma"
                    trackStyle={{
                      height: 10,
                      borderRadius: 999,
                      backgroundImage: chromaGradientBg(),
                    }}
                    rangeStyle={{ backgroundColor: "transparent" }}
                    onValueChange={handleChromaChange}
                    onValueCommit={handleChromaCommit}
                  />
                </View>

                {/* Hex input + From image action */}
                <View class="flex-row flex-wrap items-center gap-2.5">
                  <View class="min-w-[140px] flex-1 flex-row items-center gap-2">
                    <View
                      class="size-7 shrink-0 rounded-full"
                      style={{
                        backgroundColor: materialSeedHex(),
                        borderWidth: 1,
                        borderColor: withAlpha(String(token("foreground")), 0.18),
                      }}
                    />
                    <View class="min-w-0 flex-1">
                      <Input
                        testID="palette-hex-input"
                        size="sm"
                        value={hexDraftSig()}
                        placeholder="#6750a4"
                        accessibilityLabel="Custom seed hex color"
                        onValueChange={handleHexChange}
                      />
                    </View>
                  </View>
                  <Button
                    testID="palette-from-image-btn"
                    size="sm"
                    variant="outline"
                    pending={extractBusySig()}
                    accessibilityLabel="Extract palette colors from local image"
                    onPress={() => void handlePickImage()}
                  >
                    <View class="flex-row items-center gap-1.5">
                      <Icon icon={ImageIcon} size={14} tint={token("foreground")} />
                      <Text class="text-xs font-medium text-foreground">From image</Text>
                    </View>
                  </Button>
                </View>

                <If when={hexErrorSig()}>
                  {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
                </If>

                <If when={extractErrorSig()}>
                  {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
                </If>

                {/* Extracted candidate swatches (up to 4) */}
                <If when={extractedSeedsSig().length > 0}>
                  <View testID="palette-extracted-row" class="gap-2">
                    <Text class="text-xs font-medium text-muted-foreground">
                      Extracted from image
                    </Text>
                    <SwatchRow>
                      <Each of={extractedSeedsSig()} key={(hex) => hex}>
                        {(hex, idx) => (
                          <MaterialSwatchCircle
                            testID={`palette-extracted-${idx()}`}
                            label={`Image color ${idx() + 1} (${hex()})`}
                            colors={materialSwatchColors(
                              hex(),
                              materialVariant(),
                              materialContrast(),
                              isDark(),
                            )}
                            selected={
                              activeThemeId() === MATERIAL_CUSTOM_THEME_ID &&
                              materialSeedHex() === hex()
                            }
                            onPress={() => {
                              clearEditorOverride();
                              commitCustomHex(hex());
                            }}
                          />
                        )}
                      </Each>
                    </SwatchRow>
                  </View>
                </If>
              </View>
            </If>
          </View>

          {/* Group 4: Style (9 Material You Variants) */}
          <View class="gap-2.5">
            <Text class="text-xs font-medium text-muted-foreground">Style</Text>
            <If
              when={isMobileLayout() || isNarrow()}
              else={
                <View testID="palette-variant-list" class="flex-row flex-wrap gap-2">
                  <Each of={MATERIAL_VARIANTS} key={(v) => v.id}>
                    {(v) => {
                      const isActive = computed(() => materialVariant() === v().id);
                      return (
                        <SpringPress
                          compact
                          role="radio"
                          accessible
                          testID={`palette-variant-${v().id}`}
                          accessibilityLabel={v().label}
                          accessibilityState={{ selected: isActive() }}
                          onPress={() => {
                            setMaterialVariant(v().id, { activateIfStatic: true });
                            importSuccessSig.set(null);
                          }}
                          class={`flex-row items-center gap-2 rounded-xl px-2.5 py-2 ${
                            isActive()
                              ? "bg-ait-selected"
                              : "bg-transparent hover:bg-ait-hover"
                          }`}
                        >
                          <MiniTriSwatch
                            colors={materialSwatchColors(
                              effectivePreviewSeed(),
                              v().id,
                              materialContrast(),
                              isDark(),
                            )}
                          />
                          <Text class="text-xs font-medium text-foreground">{v().label}</Text>
                        </SpringPress>
                      );
                    }}
                  </Each>
                </View>
              }
            >
              <Scroll
                horizontal
                scrollbar={false}
                testID="palette-variant-list"
                class="w-full"
                contentStyle={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 }}
              >
                <Each of={MATERIAL_VARIANTS} key={(v) => v.id}>
                  {(v) => {
                    const isActive = computed(() => materialVariant() === v().id);
                    return (
                      <SpringPress
                        compact
                        role="radio"
                        accessible
                        testID={`palette-variant-${v().id}`}
                        accessibilityLabel={v().label}
                        accessibilityState={{ selected: isActive() }}
                        onPress={() => {
                          setMaterialVariant(v().id, { activateIfStatic: true });
                          importSuccessSig.set(null);
                        }}
                        class={`shrink-0 flex-row items-center gap-2 rounded-xl px-3 py-2 ${
                          isActive() ? "bg-ait-selected" : "bg-card"
                        }`}
                      >
                        <MiniTriSwatch
                          colors={materialSwatchColors(
                            effectivePreviewSeed(),
                            v().id,
                            materialContrast(),
                            isDark(),
                          )}
                        />
                        <Text class="text-xs font-medium text-foreground">{v().label}</Text>
                      </SpringPress>
                    );
                  }}
                </Each>
              </Scroll>
            </If>
          </View>

          {/* Group 5: Contrast (Standard / Medium / High) */}
          <SettingsRow
            title="Contrast"
            trailing={
              <SegmentedControl
                size="sm"
                value={materialContrast()}
                onValueChange={(val) => {
                  if (val !== materialContrast()) {
                    setMaterialContrast(val as MaterialContrast, { activateIfStatic: true });
                  }
                }}
              >
                <Each of={MATERIAL_CONTRASTS} key={(c) => c.id}>
                  {(c) => (
                    <SegmentedControlItem value={c().id}>{c().label}</SegmentedControlItem>
                  )}
                </Each>
              </SegmentedControl>
            }
          />

          {/* Group 6: Collapsible More palettes (24 legacy ELY presets) */}
          <View class="gap-3">
            <SpringPress
              compact
              testID="palette-more-toggle"
              accessibilityLabel="More palettes"
              accessibilityState={{ expanded: moreOpenSig() }}
              onPress={() => moreOpenSig.update((open) => !open)}
              class="min-h-[36px] flex-row items-center justify-between gap-2 rounded-lg py-1"
            >
              <Text class="text-xs font-medium text-muted-foreground">
                More palettes ({ELY_THEME_PRESETS.length})
              </Text>
              <AnimatedChevron expanded={moreOpenSig()} icon={ChevronRightIcon} size={13} />
            </SpringPress>

            <If when={moreOpenSig()}>
              <View testID="palette-more-grid">
                <SwatchRow>
                  <Each of={ELY_THEME_PRESETS} key={(p) => p.id}>
                    {(preset) => (
                      <MaterialSwatchCircle
                        testID={`palette-swatch-${preset().id}`}
                        size={LEGACY_SWATCH_SIZE}
                        label={preset().label}
                        colors={presetSwatchColors(preset(), isDark())}
                        selected={activeThemeId() === preset().id}
                        onPress={() => {
                          applyThemePreset(preset());
                          importSuccessSig.set(null);
                        }}
                      />
                    )}
                  </Each>
                </SwatchRow>
              </View>
            </If>
          </View>
        </View>

        {/* Custom Imported JSON Themes */}
        <If when={customThemePresets().length > 0}>
          <SettingsDivider />
          <View class="gap-2">
            <Text class="text-xs font-medium text-muted-foreground">Custom Imported Themes</Text>
            <View class="gap-1.5">
              <Each of={customThemePresets()} key={(p) => p.id}>
                {(preset) => (
                  <View
                    class={`flex-row items-center justify-between gap-2 rounded-md px-3 py-2 ${isNarrow() ? "bg-card" : "bg-muted"}`}
                  >
                    <View class="flex-row items-center gap-2">
                      <View
                        class="h-3.5 w-3.5 rounded-full"
                        style={{
                          ...(preset().swatch ? { backgroundColor: preset().swatch } : {}),
                          borderWidth: 1,
                          borderColor: withAlpha(String(token("foreground")), 0.36),
                        }}
                      />
                      <Text class="text-xs font-medium text-foreground">{preset().label}</Text>
                      <If when={activeThemeId() === preset().id}>
                        <Badge size="sm" variant="outline">
                          Active
                        </Badge>
                      </If>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => applyThemePreset(preset())}
                      >
                        Apply
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => removeCustomTheme(preset().id)}
                      >
                        Remove
                      </Button>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      </SettingsCard>

      {/* JSON Theme Import Modal */}
      <If
        when={isCompact()}
        else={
          <Dialog open={importModalOpenSig()} onOpenChange={(o) => importModalOpenSig.set(o)}>
            <DialogContent width={540}>
              <DialogHeader>
                <DialogTitle>Import JSON Theme</DialogTitle>
                <DialogDescription>
                  Paste any standard shadcn/ui, tweakcn, or ELY theme JSON with light and dark
                  cssVars.
                </DialogDescription>
              </DialogHeader>
              {renderImportBody()}
              <DialogFooter>{renderImportFooter()}</DialogFooter>
            </DialogContent>
          </Dialog>
        }
      >
        <Sheet open={importModalOpenSig()} onOpenChange={(o) => importModalOpenSig.set(o)}>
          <SheetContent side="bottom" detents={["large"]}>
            <SheetHeader>
              <SheetTitle>Import JSON Theme</SheetTitle>
              <SheetDescription>
                Paste a standard shadcn/ui or tweakcn JSON theme.
              </SheetDescription>
            </SheetHeader>
            <View class="px-4 py-2">{renderImportBody()}</View>
            <SheetFooter>{renderImportFooter()}</SheetFooter>
          </SheetContent>
        </Sheet>
      </If>
    </View>
  );
}
