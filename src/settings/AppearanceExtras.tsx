/**
 * Extra Appearance settings sections ported from upstream Ait
 * (`vendor/ait/apps/mobile/src/screens/settings/appearance/`):
 * - Sidebar navigation item visibility & ordering (`sidebar-nav-section.tsx`)
 * - Syntax highlight theme selector (`SyntaxRow`)
 * - Live unified diff preview (`appearance-preview.tsx` + `preview-snippet.ts`)
 */

import { computed, platform, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  compensateUiFontScale,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_READING_MAX_WIDTH,
  DEFAULT_UI_FONT_SIZE,
  isFontFamilyInstalled,
  MAX_BODY_FONT_SIZE,
  MAX_CODE_FONT_SIZE,
  MAX_READING_MAX_WIDTH,
  MAX_UI_FONT_SIZE,
  MIN_BODY_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_READING_MAX_WIDTH,
  MIN_UI_FONT_SIZE,
  normalizeFontFamily,
  normalizeUiDensity,
  sanitizeFontFamily,
  UI_DENSITY_OPTIONS,
  type UiDensity,
} from "@/contracts";
import {
  reorderSidebarNavItem,
  resolveSidebarNavItems,
  setSidebarNavItemVisible,
  sidebarNavLabel,
} from "@/sidebar/nav-order";
import {
  applyAppearancePreferences,
  autoDisplayScale,
  DEFAULT_SYNTAX_THEME_ID,
  effectiveMonoFontFamily,
  resolvedColorScheme,
  resolveSyntaxPalette,
  setSyntaxTheme,
  SYNTAX_THEME_OPTIONS,
  syntaxThemeId,
  type SyntaxThemeId,
} from "@/theme";
import { Button, impactHaptic, Input, Item, ItemGroup, Slider, Switch } from "@/ui";

import {
  isNarrow,
  SettingsCard,
  SettingsChoiceRow,
  SettingsRow,
  SettingsSegmentedRow,
} from "./settings-ui";
import { listInstalledMonoFonts, listInstalledSystemFonts } from "./system-fonts";

export function SidebarNavSettingsSection() {
  const store = AitStoreContext();
  const prefs = computed(() => store.settings().sidebarNavItems ?? []);
  const items = computed(() =>
    resolveSidebarNavItems({
      preferences: prefs(),
      experimentalFeatures: store.settings().experimentalFeatures,
    }),
  );

  return (
    <SettingsCard class="gap-3 p-5">
      <View class="gap-0.5">
        <Text class="text-sm font-semibold text-foreground">Sidebar</Text>
        <Text class="text-xs text-muted-foreground">
          Choose which items appear at the top of the sidebar and in what order
        </Text>
      </View>

      {/* Every row is its own drag handle: press, hold and drag (insertion line, haptics, Alt+Up/Down and the move accessibility actions come with ItemGroup); no grip icon, no Up/Down buttons. */}
      <ItemGroup
        class={isNarrow() ? "gap-0.5" : "gap-0.5"}
        onReorder={(event) => {
          impactHaptic("light");
          store.updateSettings({
            sidebarNavItems: reorderSidebarNavItem({
              items: items(),
              from: event.from,
              to: event.to,
              previous: prefs(),
            }),
          });
        }}
      >
        <Each of={items()} key={(item) => item.key}>
          {(item) => (
            <Item size="sm" selectable={false} class="min-h-[44px] items-center justify-between gap-2 px-3">
              <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {sidebarNavLabel(item().id)}
              </Text>
              <Switch
                checked={item().visible}
                accessibilityLabel={sidebarNavLabel(item().id)}
                onCheckedChange={(visible) => {
                  const next = setSidebarNavItemVisible({
                    items: items(),
                    key: item().key,
                    visible,
                    previous: prefs(),
                  });
                  store.updateSettings({ sidebarNavItems: next });
                }}
              />
            </Item>
          )}
        </Each>
      </ItemGroup>
    </SettingsCard>
  );
}

const SYSTEM_DEFAULT_SENTINEL = "__system_default__";

function FontSettingRow(props: {
  readonly title: string;
  readonly accessibilityLabel: string;
  readonly value: string;
  readonly options: readonly { readonly family: string }[];
  readonly allInstalled: readonly { readonly family: string }[];
  readonly onCommit: (family: string) => void;
}) {
  const invalidDraftSig = signal<string | null>(null);
  const current = () => normalizeFontFamily(props.value);
  const missingSaved = () =>
    current().length > 0 &&
    props.allInstalled.length > 0 &&
    !isFontFamilyInstalled(current(), props.allInstalled);

  const choiceOptions = computed(() => {
    const seen = new Set<string>();
    const list: { value: string; label: string }[] = [
      { value: SYSTEM_DEFAULT_SENTINEL, label: "System default" },
    ];
    for (const entry of props.options) {
      const key = entry.family.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ value: entry.family, label: entry.family });
    }
    return list;
  });

  const selectedValue = () => {
    const cur = current();
    if (!cur || missingSaved()) return SYSTEM_DEFAULT_SENTINEL;
    const exact = props.options.find((entry) => entry.family.toLowerCase() === cur.toLowerCase());
    return exact ? exact.family : SYSTEM_DEFAULT_SENTINEL;
  };

  const description = () => {
    if (invalidDraftSig()) return invalidDraftSig()!;
    if (missingSaved()) {
      return `Font "${current()}" is not installed — using system default`;
    }
    return undefined;
  };

  const descriptionTone = () => (invalidDraftSig() || missingSaved() ? "warning" : "muted");

  return (
    <If
      when={props.options.length > 0}
      else={
        <SettingsRow
          title={props.title}
          description={description()}
          descriptionTone={descriptionTone()}
          trailing={
            <View class="flex-row items-center gap-2">
              <If when={current().length > 0}>
                <Button
                  size="sm"
                  variant="ghost"
                  accessibilityLabel={`Reset ${props.title.toLowerCase()}`}
                  onPress={() => {
                    invalidDraftSig.set(null);
                    props.onCommit("");
                  }}
                >
                  Reset
                </Button>
              </If>
              <View class={isNarrow() ? "w-40" : "w-48"}>
                <Input
                  size="sm"
                  value={current()}
                  placeholder="System default"
                  accessibilityLabel={props.accessibilityLabel}
                  onValueChange={(raw) => {
                    const sanitized = sanitizeFontFamily(raw);
                    if (sanitized === null) {
                      invalidDraftSig.set("Invalid font name — using system default");
                      props.onCommit("");
                      return;
                    }
                    invalidDraftSig.set(null);
                    props.onCommit(sanitized);
                  }}
                />
              </View>
            </View>
          }
        />
      }
    >
      <SettingsChoiceRow
        title={props.title}
        description={description()}
        value={selectedValue()}
        options={choiceOptions()}
        onChange={(next) => {
          invalidDraftSig.set(null);
          props.onCommit(next === SYSTEM_DEFAULT_SENTINEL ? "" : next);
        }}
      />
    </If>
  );
}

export function FontFamilySettingsRows() {
  const store = AitStoreContext();
  const installedFonts = computed(() => listInstalledSystemFonts());
  const monoFonts = computed(() => listInstalledMonoFonts(installedFonts()));

  const commitUiFont = (family: string) => {
    const next = normalizeFontFamily(family);
    store.updateSettings({ uiFontFamily: next });
    applyAppearancePreferences({
      ...store.settings(),
      uiFontFamily: next,
      installedFonts: installedFonts(),
    });
  };

  const commitMonoFont = (family: string) => {
    const next = normalizeFontFamily(family);
    store.updateSettings({ monoFontFamily: next });
    applyAppearancePreferences({
      ...store.settings(),
      monoFontFamily: next,
      installedFonts: installedFonts(),
    });
  };

  return (
    <View>
      <If when={platform.desktop}>
        <FontSettingRow
          title="Interface font"
          accessibilityLabel="Interface font family"
          value={store.settings().uiFontFamily ?? ""}
          options={installedFonts()}
          allInstalled={installedFonts()}
          onCommit={commitUiFont}
        />
      </If>

      <FontSettingRow
        title="Code font"
        accessibilityLabel="Code font family"
        value={store.settings().monoFontFamily ?? ""}
        options={monoFonts()}
        allInstalled={installedFonts()}
        onCommit={commitMonoFont}
      />
    </View>
  );
}

function SizeSliderRow(props: {
  readonly testID?: string;
  readonly title: string;
  readonly valueLabel: string;
  readonly accessibilityLabel: string;
  readonly resetLabel: string;
  readonly value: number;
  readonly defaultValue: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <View testID={props.testID} class="gap-1.5 py-2">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="min-w-0 shrink truncate text-sm font-medium text-foreground">
          {props.title}
        </Text>
        <View class="shrink-0 flex-row items-center gap-2">
          <If when={props.value !== props.defaultValue}>
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={props.resetLabel}
              onPress={() => props.onChange(props.defaultValue)}
            >
              Reset
            </Button>
          </If>
          <Text
            class="text-xs text-muted-foreground"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {props.valueLabel}
          </Text>
        </View>
      </View>
      <Slider
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        accessibilityLabel={props.accessibilityLabel}
        onValueChange={(val) => props.onChange(val)}
      />
    </View>
  );
}

export function TypographyAndSizeCard() {
  const store = AitStoreContext();
  const installedFonts = computed(() => listInstalledSystemFonts());
  const density = computed<UiDensity>(() => normalizeUiDensity(store.settings().uiDensity));

  const applyWithPatch = (patch: Partial<ReturnType<typeof store.settings>>) => {
    store.updateSettings(patch);
    applyAppearancePreferences({
      ...store.settings(),
      ...patch,
      installedFonts: installedFonts(),
    });
  };

  const textSizeLabel = () => {
    const size = store.settings().uiFontSize;
    if (!platform.desktop && size === DEFAULT_UI_FONT_SIZE) return "System";
    return `${size}pt`;
  };

  return (
    <SettingsCard testID="typography-size-card" class="gap-1 px-5 py-3">
      <FontFamilySettingsRows />

      <SettingsSegmentedRow
        title="Interface size"
        description={
          density() === "auto" && autoDisplayScale() !== 1
            ? `Using ${autoDisplayScale().toFixed(2)}× for this display`
            : undefined
        }
        size="sm"
        value={density()}
        options={UI_DENSITY_OPTIONS}
        onChange={(val) => applyWithPatch({ uiDensity: normalizeUiDensity(val) })}
      />

      <SizeSliderRow
        testID="slider-text-size"
        title="Text size"
        valueLabel={textSizeLabel()}
        accessibilityLabel="Text size"
        resetLabel="Reset text size to default"
        value={store.settings().uiFontSize}
        defaultValue={DEFAULT_UI_FONT_SIZE}
        min={MIN_UI_FONT_SIZE}
        max={MAX_UI_FONT_SIZE}
        step={1}
        onChange={(v) => applyWithPatch({ uiFontSize: v })}
      />

      <SizeSliderRow
        testID="slider-message-text-size"
        title="Message text size"
        valueLabel={`${store.settings().bodyFontSize}pt`}
        accessibilityLabel="Message text size"
        resetLabel="Reset message text size to default"
        value={store.settings().bodyFontSize}
        defaultValue={DEFAULT_BODY_FONT_SIZE}
        min={MIN_BODY_FONT_SIZE}
        max={MAX_BODY_FONT_SIZE}
        step={1}
        onChange={(v) => store.updateSettings({ bodyFontSize: v })}
      />

      <SizeSliderRow
        testID="slider-code-size"
        title="Code size"
        valueLabel={`${store.settings().codeFontSize}pt`}
        accessibilityLabel="Code size"
        resetLabel="Reset code size to default"
        value={store.settings().codeFontSize}
        defaultValue={DEFAULT_CODE_FONT_SIZE}
        min={MIN_CODE_FONT_SIZE}
        max={MAX_CODE_FONT_SIZE}
        step={1}
        onChange={(v) => store.updateSettings({ codeFontSize: v })}
      />

      <SizeSliderRow
        testID="slider-content-width"
        title="Content width"
        valueLabel={`${store.settings().readingMaxWidth}px`}
        accessibilityLabel="Content width in pixels"
        resetLabel="Reset content width to default"
        value={store.settings().readingMaxWidth}
        defaultValue={DEFAULT_READING_MAX_WIDTH}
        min={MIN_READING_MAX_WIDTH}
        max={MAX_READING_MAX_WIDTH}
        step={20}
        onChange={(v) => store.updateSettings({ readingMaxWidth: v })}
      />
    </SettingsCard>
  );
}

export function SyntaxThemeRow() {
  const store = AitStoreContext();
  const currentId = computed<SyntaxThemeId>(
    () => store.settings().syntaxTheme ?? syntaxThemeId() ?? DEFAULT_SYNTAX_THEME_ID,
  );

  return (
    <SettingsChoiceRow
      title="Highlight theme"
      value={currentId()}
      options={SYNTAX_THEME_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label }))}
      onChange={(val) => {
        const next = val as SyntaxThemeId;
        setSyntaxTheme(next);
        store.updateSettings({ syntaxTheme: next });
      }}
    />
  );
}

interface PreviewSpan {
  readonly text: string;
  readonly role: "base" | "comment" | "keyword" | "string" | "number" | "function" | "type";
}

interface PreviewDiffRow {
  readonly key: string;
  readonly marker: string;
  readonly kind: "context" | "remove" | "add";
  readonly spans: readonly PreviewSpan[];
}

// Mirrors vendor/ait/apps/mobile/src/screens/settings/appearance/preview-snippet.ts
const PREVIEW_ROWS: readonly PreviewDiffRow[] = [
  {
    key: "c-0",
    marker: "  ",
    kind: "context",
    spans: [{ text: "// Format a price for display", role: "comment" }],
  },
  {
    key: "r-1",
    marker: "- ",
    kind: "remove",
    spans: [
      { text: "export function ", role: "keyword" },
      { text: "formatPrice", role: "function" },
      { text: "(cents: ", role: "base" },
      { text: "number", role: "type" },
      { text: ") {", role: "base" },
    ],
  },
  {
    key: "a-1",
    marker: "+ ",
    kind: "add",
    spans: [
      { text: "export function ", role: "keyword" },
      { text: "formatPrice", role: "function" },
      { text: "(cents: ", role: "base" },
      { text: "number", role: "type" },
      { text: "): ", role: "base" },
      { text: "string", role: "type" },
      { text: " {", role: "base" },
    ],
  },
  {
    key: "c-2",
    marker: "  ",
    kind: "context",
    spans: [
      { text: "  const ", role: "keyword" },
      { text: "amount = cents / ", role: "base" },
      { text: "100", role: "number" },
      { text: ";", role: "base" },
    ],
  },
  {
    key: "r-3",
    marker: "- ",
    kind: "remove",
    spans: [
      { text: "  return ", role: "keyword" },
      { text: '"$"', role: "string" },
      { text: " + amount;", role: "base" },
    ],
  },
  {
    key: "a-3",
    marker: "+ ",
    kind: "add",
    spans: [
      { text: "  return ", role: "keyword" },
      { text: "`$${amount.toFixed(2)}`", role: "string" },
      { text: ";", role: "base" },
    ],
  },
  {
    key: "c-4",
    marker: "  ",
    kind: "context",
    spans: [{ text: "}", role: "base" }],
  },
];

export function AppearanceDiffPreview() {
  const store = AitStoreContext();
  const palette = computed(() =>
    resolveSyntaxPalette(
      store.settings().syntaxTheme ?? syntaxThemeId() ?? DEFAULT_SYNTAX_THEME_ID,
      resolvedColorScheme() === "dark" ? "dark" : "light",
    ),
  );
  const codeFamily = computed(() => effectiveMonoFontFamily());

  const colorFor = (role: PreviewSpan["role"]) => palette()[role];

  const bodyPreviewPt = computed(() =>
    compensateUiFontScale(store.settings().bodyFontSize, store.settings().uiFontSize),
  );
  const codePreviewPt = computed(() =>
    compensateUiFontScale(store.settings().codeFontSize, store.settings().uiFontSize),
  );

  return (
    <View
      class={`overflow-hidden py-2 ${isNarrow() ? "rounded-lg bg-card" : ""}`}
      accessibilityLabel="Live preview of content typography, syntax theme, and code font"
    >
      <Text
        class="px-3 pb-2 text-foreground"
        style={{ fontSize: bodyPreviewPt() }}
      >
        Readable content and code preview
      </Text>
      <Each of={PREVIEW_ROWS} key={(row) => row.key}>
        {(row) => (
          <View
            class={`flex-row px-3 py-0.5 ${
              row().kind === "add"
                ? "bg-success/10"
                : row().kind === "remove"
                  ? "bg-destructive/10"
                  : ""
            }`}
          >
            <Text
              class={`font-mono ${
                row().kind === "add"
                  ? "text-success"
                  : row().kind === "remove"
                    ? "text-destructive"
                    : "text-muted-foreground"
              }`}
              style={{
                fontSize: codePreviewPt(),
                ...(codeFamily() ? { fontFamily: codeFamily() } : {}),
              }}
            >
              {row().marker}
            </Text>
            <Text
              class="flex-1 font-mono"
              style={{
                fontSize: codePreviewPt(),
                ...(codeFamily() ? { fontFamily: codeFamily() } : {}),
              }}
            >
              <Each of={row().spans} key={(_, i) => `${row().key}-${i}`}>
                {(span) => <Text style={{ color: colorFor(span().role) }}>{span().text}</Text>}
              </Each>
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}
