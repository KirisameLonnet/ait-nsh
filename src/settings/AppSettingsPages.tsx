import {
  Clipboard,
  computed,
  horizontalSizeClass,
  type NotificationPermission,
  platform,
  signal,
  Text,
  token,
  View,
} from "nsh";

import {
  AitStoreContext,
  type CommandCategory,
  CommandRegistryContext,
  type ComposerSendBehavior,
  type LayoutDestinationSource,
  type PanelDestination,
  type ServiceUrlMode,
  type ToolDetailDensity,
} from "@/contracts";
import {
  activeThemeId,
  appearanceMode,
  type AppearanceMode,
  applySystemTheme,
  applyThemePreset,
  BUILTIN_THEME_PRESETS,
  customThemePresets,
  importCustomThemeJson,
  isSystemThemeAvailable,
  isMobileLayout,
  lastThemeContrastWarning,
  lastThemeError,
  type RegisteredThemePreset,
  removeCustomTheme,
  setAppearance,
  SURFACE_TIER,
  SYSTEM_THEME_ID,
  systemThemeSwatch,
  withAlpha,
} from "@/theme";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  ShortcutInput,
  Slider,
  SpringPress,
  Switch,
} from "@/ui";

// ============================================================================
// App Settings Sections (10 Sections)
// ============================================================================

import { AccountDevices } from "./AccountDevices";
import { AccountPanel } from "./AccountPanel";
import {
  checkClientUpdate,
  clearAllBrowserData,
  formatClientVersionDescription,
  hasAnyNotificationEnabled,
  isHostVersionAligned,
  readClientVersionInfo,
  readNotificationPermission,
  requestNotificationAccess,
  resolveBrowserIncognito,
  resolveNotificationPrefs,
  resolvePanelDestinations,
  resolveServiceUrlMode,
  sendTestClientNotification,
  updateNotificationPref,
  updatePanelDestination,
} from "./app-prefs";
import {
  AppearanceDiffPreview,
  FontFamilySettingsRows,
  SidebarNavSettingsSection,
  SyntaxThemeRow,
} from "./AppearanceExtras";
import { EditorSettingsSection } from "./EditorSettingsSection";
import { MicrophonePermissionRow, MicrophoneTestCard } from "./Microphone";
import {
  isNarrow,
  SettingsAction,
  SettingsCard,
  SettingsChoiceRow,
  SettingsRow,
  SettingsSegmentedRow,
  SettingsDivider,
} from "./settings-ui";

export type AppSettingsSectionId =
  | "general"
  | "online-service"
  | "appearance"
  | "layout"
  | "editor"
  | "shortcuts"
  | "notifications"
  | "permissions"
  | "devices"
  | "diagnostics"
  | "about";

export interface AppSettingsSectionMeta {
  readonly id: AppSettingsSectionId;
  readonly label: string;
  readonly description: string;
}

export const APP_SETTINGS_SECTIONS: readonly AppSettingsSectionMeta[] = [
  { id: "general", label: "General", description: "Messaging, language, terminal & browser defaults" },
  { id: "online-service", label: "Online Service", description: "Account & service entry" },
  { id: "appearance", label: "Appearance", description: "Themes, palettes, typography & reading density" },
  { id: "layout", label: "Layout", description: "Panel destinations & focus behavior" },
  { id: "editor", label: "Editor", description: "Native file editor typography" },
  { id: "shortcuts", label: "Shortcuts", description: "Keyboard bindings & quick recording" },
  { id: "notifications", label: "Notifications", description: "Alerts for approvals, completions & failures" },
  { id: "permissions", label: "Permissions", description: "Microphone access" },
  { id: "devices", label: "Devices", description: "Your account's devices" },
  { id: "diagnostics", label: "Diagnostics", description: "Audio test, health check & redacted logs" },
  { id: "about", label: "About", description: "Version, release channel & daemon alignment" },
];

// ============================================================================
// 1. General
// ============================================================================

export function GeneralSettingsPage() {
  const store = AitStoreContext();
  const clearResultSig = signal<{ ok: boolean; message: string } | null>(null);
  const serviceUrlMode = computed(() => resolveServiceUrlMode(store.settings()));
  const browserIncognito = computed(() => resolveBrowserIncognito(store.settings()));

  const handleClearData = () => {
    clearResultSig.set(clearAllBrowserData());
  };

  return (
    <View class="gap-7">

      <SettingsCard class="px-5 py-2">
        <SettingsSegmentedRow
          title="Default send behavior"
          value={store.settings().defaultSendBehavior}
          options={[
            { value: "queue", label: "Queue" },
            { value: "steer", label: "Steer" },
            { value: "interrupt", label: "Interrupt" },
          ]}
          onChange={(val) =>
            store.updateSettings({ defaultSendBehavior: val as ComposerSendBehavior })
          }
        />

        <SettingsDivider />

        <SettingsChoiceRow
          title="Language"
          value={store.settings().language}
          options={[
            { value: "en", label: "English" },
            { value: "zh-CN", label: "简体中文" },
            { value: "ja", label: "日本語" },
          ]}
          onChange={(val) => store.updateSettings({ language: val })}
        />

        <SettingsDivider />

        <SettingsSegmentedRow
          title="Service URLs"
          value={serviceUrlMode()}
          options={[
            { value: "in-app", label: "In-app" },
            { value: "system", label: "System" },
          ]}
          onChange={(val) =>
            store.updateSettings({ serviceUrlMode: val as ServiceUrlMode })
          }
        />

        <SettingsDivider />

        <SettingsChoiceRow
          title="Terminal scrollback"
          value={String(store.settings().terminalScrollback)}
          options={[
            { value: "1000", label: "1,000 lines" },
            { value: "5000", label: "5,000 lines" },
            { value: "10000", label: "10,000 lines" },
            { value: "25000", label: "25,000 lines" },
          ]}
          onChange={(val) => store.updateSettings({ terminalScrollback: Number.parseInt(val, 10) })}
        />

        <SettingsDivider />

        <SettingsRow
          title="Private browser sessions"
          description="Applies to new browser tabs"
          trailing={
            <Switch
              checked={browserIncognito()}
              onCheckedChange={(checked) => store.updateSettings({ browserIncognito: checked })}
            />
          }
        />

        <SettingsDivider />

        <SettingsRow
          title="Browsing data"
          trailing={
            <SettingsAction
              label="Clear Data"
              onPress={handleClearData}
            />
          }
        />
      </SettingsCard>

      <If when={clearResultSig()}>
        {(result) => (
          <Text class={`text-xs ${result().ok ? "text-muted-foreground" : "text-destructive"}`}>
            {result().message}
          </Text>
        )}
      </If>
    </View>
  );
}

// ============================================================================
// 2. Online Service
// ============================================================================

export function OnlineServiceSettingsPage() {
  return (
    <View class="gap-7">
      <SettingsCard class="p-5">
        <AccountPanel details />
      </SettingsCard>
    </View>
  );
}

// ============================================================================
// 3. Appearance (Theme Bus + 24 ELY Palettes + Custom JSON Theme Importer)
// ============================================================================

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

export function AppearanceSettingsPage() {
  const store = AitStoreContext();
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");

  const importModalOpenSig = signal(false);
  const customLabelSig = signal("");
  const customJsonSig = signal("");
  const importErrorSig = signal<string | null>(null);
  const importSuccessSig = signal<string | null>(null);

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

  const swatchDotStyle = (swatch?: string) => ({
    ...(swatch ? { backgroundColor: swatch } : {}),
    borderWidth: 1,
    borderColor: withAlpha(String(token("foreground")), 0.32),
  });

  type PaletteCell =
    | { readonly kind: "system"; readonly id: string }
    | { readonly kind: "preset"; readonly id: string; readonly preset: RegisteredThemePreset }
    | { readonly kind: "spacer"; readonly id: string };

  const paletteRows = computed<readonly (readonly PaletteCell[])[]>(() => {
    const cols = isMobileLayout() || isNarrow() ? 2 : 4;
    const cells: PaletteCell[] = [
      ...(isSystemThemeAvailable() ? [{ kind: "system" as const, id: SYSTEM_THEME_ID }] : []),
      ...BUILTIN_THEME_PRESETS.map((preset) => ({
        kind: "preset" as const,
        id: preset.id,
        preset,
      })),
    ];
    const rows: PaletteCell[][] = [];
    for (let i = 0; i < cells.length; i += cols) {
      const row = cells.slice(i, i + cols);
      while (row.length < cols) {
        row.push({ kind: "spacer", id: `spacer-${i}-${row.length}` });
      }
      rows.push(row);
    }
    return rows;
  });

  const renderSwatchTile = (preset: RegisteredThemePreset) => {
    const isActive = computed(() => activeThemeId() === preset.id);
    return (
      <SpringPress
        compact
        onPress={() => {
          applyThemePreset(preset);
          importSuccessSig.set(null);
        }}
        class={`${
          isMobileLayout()
            ? "min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2.5 rounded-xl border px-3 py-2.5"
            : "min-w-0 flex-1 flex-row items-center gap-2.5 rounded-md border px-2.5 py-2"
        } ${
          isActive()
            ? "border-primary bg-ait-selected"
            : isNarrow()
              ? "border-transparent bg-card"
              : "border-ait-divider bg-card hover:bg-ait-hover"
        }`}
      >
        <View class="h-4 w-4 shrink-0 rounded-full" style={swatchDotStyle(preset.swatch)} />
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {preset.label}
        </Text>
      </SpringPress>
    );
  };

  const renderSystemSwatchTile = () => (
    <SpringPress
      compact
      accessibilityLabel="System accent palette"
      onPress={() => {
        applySystemTheme();
        importSuccessSig.set(null);
      }}
      class={`${
        isMobileLayout()
          ? "min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2.5 rounded-xl border px-3 py-2.5"
          : "min-w-0 flex-1 flex-row items-center gap-2.5 rounded-md border px-2.5 py-2"
      } ${
        activeThemeId() === SYSTEM_THEME_ID
          ? "border-primary bg-accent"
          : isNarrow()
            ? "border-transparent bg-card"
            : "border-ait-divider bg-card hover:bg-ait-hover"
      }`}
    >
      <View
        class="h-4 w-4 shrink-0 rounded-full"
        style={swatchDotStyle(systemThemeSwatch() ?? undefined)}
      />
      <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
        System
      </Text>
    </SpringPress>
  );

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
          <View class={`rounded-md bg-card p-2.5 ${isNarrow() ? "" : "border border-destructive"}`}>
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

      {/* Color scheme */}
      <SettingsCard class="px-5 py-2">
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

      {/* Built-in Theme Palette Grid (Ait Quiet Default + 24 ELY) */}
      <SettingsCard class="gap-3.5 p-5">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Text class="text-sm font-semibold text-foreground">
            Palettes ({BUILTIN_THEME_PRESETS.length})
          </Text>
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
            <View class={`rounded-md p-2.5 ${isNarrow() ? "" : "border border-destructive bg-ait-card-header"}`}>
              <Text class="text-xs text-destructive">{err()}</Text>
            </View>
          )}
        </If>

        <If when={lastThemeContrastWarning()}>
          {(warn) => (
            <View class={`rounded-md p-2.5 ${isNarrow() ? "" : "border border-warning bg-ait-card-header"}`}>
              <Text class="text-xs text-warning">{warn()}</Text>
            </View>
          )}
        </If>

        <If when={importSuccessSig()}>
          {(msg) => (
            <View class={`rounded-md p-2.5 ${isNarrow() ? "" : "border border-success bg-muted"}`}>
              <Text class="text-xs text-success">{msg()}</Text>
            </View>
          )}
        </If>

        <View testID="appearance-palette-grid" class="gap-2">
          <Each of={paletteRows()} key={(row) => row[0]?.id ?? ""}>
            {(row) => (
              <View class="flex-row gap-2">
                <Each of={row()} key={(cell) => cell.id}>
                  {(cell) => (
                    <>
                      <If when={cell().kind === "spacer"}>
                        <View class="min-w-0 flex-1" />
                      </If>
                      <If when={cell().kind === "system"}>
                        {renderSystemSwatchTile()}
                      </If>
                      <If when={cell().kind === "preset" ? cell() : null}>
                        {(presetCell) =>
                          renderSwatchTile(
                            (presetCell() as Extract<PaletteCell, { kind: "preset" }>).preset,
                          )
                        }
                      </If>
                    </>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>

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
                        style={swatchDotStyle(preset().swatch)}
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

      {/* Reading Density & Stream Behavior */}
      <SettingsCard class="px-5 py-2">
        <SettingsSegmentedRow
          title="Tool detail density"
          size="sm"
          value={store.settings().toolDetailDensity}
          options={[
            { value: "overview", label: "Overview" },
            { value: "detailed", label: "Detailed" },
          ]}
          onChange={(val) =>
            store.updateSettings({ toolDetailDensity: val as ToolDetailDensity })
          }
        />

        <SettingsDivider />

        <SettingsRow
          title="Auto-expand reasoning"
          trailing={
            <Switch
              checked={store.settings().autoExpandReasoning}
              onCheckedChange={(checked) => store.updateSettings({ autoExpandReasoning: checked })}
            />
          }
        />

        <If when={platform.desktop}>
          <SettingsDivider />

          <SettingsRow
            title="Chat outline"
            description="Show an outline for jumping between prompts"
            trailing={
              <Switch
                checked={store.settings().chatOutlineEnabled !== false}
                accessibilityLabel="Chat outline"
                onCheckedChange={(checked) => store.updateSettings({ chatOutlineEnabled: checked })}
              />
            }
          />
        </If>
      </SettingsCard>

      <SidebarNavSettingsSection />

      {/* Typography & Reading Width Sliders */}
      <SettingsCard class="gap-5 p-5">
        <Text class="text-sm font-semibold text-foreground">Typography & Reading Width</Text>

        <FontFamilySettingsRows />

        <View class="gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Interface font size</Text>
            <Text class="text-xs text-muted-foreground">{store.settings().uiFontSize}pt</Text>
          </View>
          <Slider
            min={10}
            max={21}
            step={1}
            value={store.settings().uiFontSize}
            accessibilityLabel="Interface font size"
            onValueChange={(v) => store.updateSettings({ uiFontSize: v })}
          />
        </View>

        <View class="gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Body reading font size</Text>
            <Text class="text-xs text-muted-foreground">{store.settings().bodyFontSize}pt</Text>
          </View>
          <Slider
            min={10}
            max={21}
            step={1}
            value={store.settings().bodyFontSize}
            accessibilityLabel="Body reading font size"
            onValueChange={(v) => store.updateSettings({ bodyFontSize: v })}
          />
        </View>

        <View class="gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-foreground">Code & terminal font size</Text>
            <Text class="text-xs text-muted-foreground">{store.settings().codeFontSize}pt</Text>
          </View>
          <Slider
            min={9}
            max={22}
            step={1}
            value={store.settings().codeFontSize}
            accessibilityLabel="Code font size"
            onValueChange={(v) => store.updateSettings({ codeFontSize: v })}
          />
        </View>

        <View class="gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-xs font-medium text-foreground">Content width</Text>
            <View class="flex-row items-center gap-2">
              <If when={store.settings().readingMaxWidth !== 820}>
                <Button
                  size="sm"
                  variant="ghost"
                  accessibilityLabel="Reset content width to default"
                  onPress={() => store.updateSettings({ readingMaxWidth: 820 })}
                >
                  Reset
                </Button>
              </If>
              <Text class="text-xs text-muted-foreground">{store.settings().readingMaxWidth}px</Text>
            </View>
          </View>
          <Slider
            min={600}
            max={4000}
            step={20}
            value={store.settings().readingMaxWidth}
            accessibilityLabel="Content width in pixels"
            onValueChange={(v) => store.updateSettings({ readingMaxWidth: v })}
          />
        </View>
      </SettingsCard>

      {/* Syntax Highlighting & Live Diff Preview */}
      <SettingsCard class="gap-3 p-5">
        <Text class="text-sm font-semibold text-foreground">Syntax</Text>
        <SyntaxThemeRow />
        <AppearanceDiffPreview />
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

// ============================================================================
// 4. Layout
// ============================================================================

const LAYOUT_SOURCES: readonly {
  readonly id: LayoutDestinationSource;
  readonly label: string;
  readonly defaultDest: PanelDestination;
}[] = [
  { id: "agent", label: "New agent sessions", defaultDest: "main" },
  { id: "file", label: "Files opened from chat or tree", defaultDest: "main" },
  { id: "diff", label: "Working & turn diffs", defaultDest: "side" },
  { id: "terminal", label: "Terminal tabs", defaultDest: "side" },
  { id: "browser", label: "Embedded browser tabs", defaultDest: "side" },
  { id: "changes", label: "Changes & PR inspector", defaultDest: "explorer" },
];

export function LayoutSettingsPage() {
  const store = AitStoreContext();
  const destinations = computed(() => resolvePanelDestinations(store.settings()));

  return (
    <View class="gap-7">
      <Text class="text-xs text-muted-foreground">{"Default panel destinations."}</Text>

      <SettingsCard class="px-5 py-2">
        <SettingsRow
          title="Focus mode"
          trailing={
            <Switch
              checked={store.settings().focusMode}
              onCheckedChange={(checked) => store.updateSettings({ focusMode: checked })}
            />
          }
        />

        <Each of={LAYOUT_SOURCES} key={(s) => s.id}>
          {(src) => (
            <View>
              <SettingsDivider />
              <SettingsSegmentedRow
                title={src().label}
                size="sm"
                value={destinations()[src().id] ?? src().defaultDest}
                options={[
                  { value: "main", label: "Main" },
                  { value: "side", label: "Side" },
                  { value: "explorer", label: "Explorer" },
                ]}
                onChange={(val) =>
                  updatePanelDestination(store, src().id, val as PanelDestination)
                }
              />
            </View>
          )}
        </Each>
      </SettingsCard>
    </View>
  );
}

// ============================================================================
// 5. Shortcuts (Connected to CommandRegistryContext + ShortcutInput)
// ============================================================================

const SHORTCUT_CATEGORIES: readonly { readonly id: CommandCategory; readonly label: string }[] = [
  { id: "navigation", label: "Navigation" },
  { id: "workspace", label: "Workspace" },
  { id: "agent", label: "Agent" },
  { id: "composer", label: "Composer" },
  { id: "panel", label: "Panels" },
  { id: "git", label: "Git & Diff" },
  { id: "theme", label: "Theme" },
  { id: "settings", label: "Settings" },
];

const FALLBACK_SHORTCUT_PREVIEW: readonly {
  readonly id: string;
  readonly title: string;
  readonly category: CommandCategory;
  readonly defaultShortcut: string;
}[] = [
  { id: "nav.quickOpen", title: "Quick Open & Command Palette", category: "navigation", defaultShortcut: "mod+k" },
  { id: "nav.toggleSidebar", title: "Toggle Left Sidebar", category: "navigation", defaultShortcut: "mod+b" },
  { id: "workspace.newAgent", title: "New Agent Tab", category: "workspace", defaultShortcut: "mod+t" },
  { id: "composer.altSend", title: "Alternate Send Mode", category: "composer", defaultShortcut: "mod+enter" },
  { id: "settings.open", title: "Open Settings", category: "settings", defaultShortcut: "mod+," },
];

export function ShortcutsSettingsPage() {
  const registry = CommandRegistryContext();
  const querySig = signal("");

  const effectiveCommands = computed(() => {
    const registered = registry.list();
    const base =
      registered.length > 0
        ? registered.map((c) => ({
            id: c.id,
            title: c.title,
            subtitle: c.subtitle,
            category: c.category,
            defaultShortcut: c.defaultShortcut,
          }))
        : FALLBACK_SHORTCUT_PREVIEW.map((c) => ({
            ...c,
            subtitle: undefined,
          }));

    const q = querySig().trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q),
    );
  });

  const grouped = computed(() =>
    SHORTCUT_CATEGORIES.map((cat) => ({
      ...cat,
      items: effectiveCommands().filter((c) => c.category === cat.id),
    })).filter((g) => g.items.length > 0),
  );

  return (
    <View class="gap-7">
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant={isNarrow() ? "ghost" : "outline"} onPress={() => registry.resetShortcuts()}>
          Reset All
        </Button>
      </View>

      <Input
        size="sm"
        value={querySig()}
        placeholder="Filter commands…"
        onValueChange={(v) => querySig.set(v)}
      />

      <If
        when={grouped().length > 0}
        else={<Text class="text-xs text-muted-foreground">No matching shortcuts.</Text>}
      >
        <View class="gap-4">
          <Each of={grouped()} key={(g) => g.id}>
            {(group) => (
              <View class="gap-2">
                <Text class="text-xs font-semibold text-muted-foreground">{group().label}</Text>
                <SettingsCard class="gap-1 px-5 py-1.5">
                  <Each of={group().items} key={(item) => item.id}>
                    {(cmd) => {
                      const activeBinding = computed(
                        () => registry.shortcutFor(cmd().id) ?? cmd().defaultShortcut ?? "",
                      );
                      return (
                        <View class="flex-row items-center justify-between gap-3 py-2">
                          <View class="min-w-0 flex-1">
                            <Text class="truncate text-sm font-medium text-foreground">
                              {cmd().title}
                            </Text>
                            <Text class="truncate text-xs text-muted-foreground">{cmd().id}</Text>
                          </View>

                          <View class="flex-row items-center gap-1.5">
                            <View class="w-40">
                              <ShortcutInput
                                size="sm"
                                value={activeBinding()}
                                placeholder="Record shortcut"
                                onValueChange={(nextVal) =>
                                  registry.setShortcutOverride(cmd().id, nextVal || "")
                                }
                              />
                            </View>
                            <Button
                              size="sm"
                              variant="ghost"
                              onPress={() => registry.setShortcutOverride(cmd().id, null)}
                            >
                              Reset
                            </Button>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </SettingsCard>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

// ============================================================================
// 6. Notifications
// ============================================================================

export function NotificationsSettingsPage() {
  const store = AitStoreContext();
  const prefs = computed(() => resolveNotificationPrefs(store.settings()));
  const permissionSig = signal<NotificationPermission | null>(null);
  const busySig = signal(false);
  const statusSig = signal<{ ok: boolean; message: string } | null>(null);

  void readNotificationPermission().then((perm) => permissionSig.set(perm));

  const permissionLabel = computed(() => {
    const perm = permissionSig();
    if (perm === "granted") return "Allowed";
    if (perm === "denied") return "Denied in system settings";
    if (perm === "unavailable") return "Unavailable on this build";
    if (perm === "default") return "Permission not requested";
    return "Checking…";
  });

  const handleRequestPermission = async () => {
    busySig.set(true);
    statusSig.set(null);
    try {
      const result = await requestNotificationAccess();
      permissionSig.set(result.permission);
      if (result.error) statusSig.set({ ok: false, message: result.error });
    } finally {
      busySig.set(false);
    }
  };

  const handleSendTest = async () => {
    busySig.set(true);
    statusSig.set(null);
    try {
      const result = await sendTestClientNotification(prefs());
      permissionSig.set(result.permission);
      statusSig.set({ ok: result.ok, message: result.message });
    } finally {
      busySig.set(false);
    }
  };

  return (
    <View class="gap-7">

      <SettingsCard class="px-5 py-2">
        <SettingsRow
          title="Notification permission"
          description={permissionLabel()}
          trailing={
            <Button
              size="sm"
              variant="outline"
              disabled={busySig() || permissionSig() !== "default"}
              onPress={() => {
                void handleRequestPermission();
              }}
            >
              {permissionSig() === "granted" ? "Allowed" : "Request"}
            </Button>
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Approval & question prompts"
          trailing={
            <Switch
              checked={prefs().needsInput}
              onCheckedChange={(v) => updateNotificationPref(store, { needsInput: v })}
            />
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Turn completed"
          trailing={
            <Switch
              checked={prefs().completed}
              onCheckedChange={(v) => updateNotificationPref(store, { completed: v })}
            />
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Errors & failures"
          trailing={
            <Switch
              checked={prefs().failed}
              onCheckedChange={(v) => updateNotificationPref(store, { failed: v })}
            />
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Scheduled runs"
          trailing={
            <Switch
              checked={prefs().scheduleDone}
              onCheckedChange={(v) => updateNotificationPref(store, { scheduleDone: v })}
            />
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Notification sound"
          trailing={
            <Switch
              checked={prefs().sound}
              onCheckedChange={(v) => updateNotificationPref(store, { sound: v })}
            />
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Test notification"
          trailing={
            <Button
              size="sm"
              variant="outline"
              disabled={
                busySig() ||
                permissionSig() !== "granted" ||
                !hasAnyNotificationEnabled(prefs())
              }
              onPress={() => {
                void handleSendTest();
              }}
            >
              Send
            </Button>
          }
        />
      </SettingsCard>

      <If when={statusSig()}>
        {(status) => (
          <Text class={`text-xs ${status().ok ? "text-success" : "text-destructive"}`}>
            {status().message}
          </Text>
        )}
      </If>
    </View>
  );
}

// ============================================================================
// 7. Permissions (Desktop System Permissions)
// ============================================================================

export function PermissionsSettingsPage() {
  return (
    <View class="gap-7">
      <SettingsCard class="px-5 py-2">
        <MicrophonePermissionRow />
      </SettingsCard>
    </View>
  );
}

// ============================================================================
// 8. Devices
// ============================================================================

export function DevicesSettingsPage() {
  return (
    <View class="gap-7">
      <AccountDevices />
    </View>
  );
}

// ============================================================================
// 9. Diagnostics
// ============================================================================

export function DiagnosticsSettingsPage() {
  const store = AitStoreContext();
  const exportStatusSig = signal<string | null>(null);
  const copySanitizedReport = async () => {
    const report = {
      generatedAt: new Date().toISOString(),
      platform: { os: platform.os, version: platform.version, desktop: platform.desktop },
      surfaceTier: SURFACE_TIER,
      activeThemeId: activeThemeId(),
      appearance: appearanceMode(),
      hosts: store.hosts().map((h) => ({
        id: h.id,
        isLocal: h.isLocal,
        preferredKind: h.preferredKind,
        daemonVersion: h.daemonVersion ?? "unknown",
        status: store.hostSnapshot(h.id)?.status ?? "idle",
        latencyMs: store.hostSnapshot(h.id)?.latencyMs ?? null,
      })),
    };
    await Clipboard.writeText(JSON.stringify(report, null, 2));
    exportStatusSig.set("Redacted diagnostic report copied to clipboard.");
  };

  return (
    <View class="gap-7">

      <MicrophoneTestCard />

      <SettingsCard class="gap-3 p-5">
        <View class="flex-row items-center justify-between gap-2">
          <View class="gap-0.5">
            <Text class="text-sm font-medium text-foreground">Diagnostic report</Text>
            <Text class="text-xs text-muted-foreground">Redacted JSON without secrets.</Text>
          </View>
          <Button
            size="sm"
            variant={isNarrow() ? "ghost" : "outline"}
            onPress={() => {
              void copySanitizedReport();
            }}
          >
            Copy Report
          </Button>
        </View>

        <If when={exportStatusSig()}>
          {(msg) => <Text class="text-xs text-success">{msg()}</Text>}
        </If>
      </SettingsCard>
    </View>
  );
}

// ============================================================================
// 10. About (`nsh/updater` + Host Version Alignment)
// ============================================================================

export function AboutSettingsPage() {
  const store = AitStoreContext();
  const runtimeInfo = readClientVersionInfo();
  const checkingUpdateSig = signal(false);
  const updateResultSig = signal<{ ok: boolean; message: string } | null>(null);

  const handleCheckUpdate = async () => {
    checkingUpdateSig.set(true);
    updateResultSig.set(null);
    try {
      const result = await checkClientUpdate(store.settings().updateChannel, {
        development: runtimeInfo.development,
      });
      updateResultSig.set({ ok: result.status !== "error", message: result.message });
    } finally {
      checkingUpdateSig.set(false);
    }
  };

  return (
    <View class="gap-7">

      <SettingsCard class="px-5 py-2">
        <SettingsRow
          title="Ait NSH Client"
          description={formatClientVersionDescription(runtimeInfo, platform.os)}
          trailing={
            <Button
              size="sm"
              variant={isNarrow() ? "ghost" : "outline"}
              pending={checkingUpdateSig()}
              onPress={() => {
                void handleCheckUpdate();
              }}
            >
              Check Updates
            </Button>
          }
        />

        <If when={updateResultSig()}>
          {(result) => (
            <View class="pb-2">
              <Text
                class={`text-xs ${result().ok ? "text-muted-foreground" : "text-destructive"}`}
              >
                {result().message}
              </Text>
            </View>
          )}
        </If>

        <SettingsDivider />

        <SettingsSegmentedRow
          title="Update channel"
          size="sm"
          value={store.settings().updateChannel}
          options={[
            { value: "stable", label: "Stable" },
            { value: "beta", label: "Beta" },
          ]}
          onChange={(v) =>
            store.updateSettings({ updateChannel: v as "stable" | "beta" })
          }
        />

        <SettingsDivider />

        <SettingsRow
          title="Experimental features"
          trailing={
            <Switch
              checked={store.settings().experimentalFeatures}
              onCheckedChange={(v) => store.updateSettings({ experimentalFeatures: v })}
            />
          }
        />
      </SettingsCard>

      {/* Host Daemon Version Alignment */}
      <SettingsCard class="gap-3 p-5">
        <Text class="text-sm font-semibold text-foreground">Host Daemon Alignment</Text>
        <Each of={store.hosts()} key={(h) => h.id}>
          {(host) => {
            const alignment = computed(() =>
              isHostVersionAligned(runtimeInfo.version, host().daemonVersion),
            );
            return (
              <View class="flex-row items-center justify-between gap-2 py-1">
                <View class="min-w-0 flex-1">
                  <Text class="truncate text-xs font-medium text-foreground">{host().name}</Text>
                  <Text class="text-xs text-muted-foreground">
                    Daemon {host().daemonVersion ?? "unknown"}
                  </Text>
                </View>
                <Badge size="sm" variant="outline">
                  {alignment() === true
                    ? "Aligned"
                    : alignment() === false
                      ? "Version differs"
                      : "Unknown"}
                </Badge>
              </View>
            );
          }}
        </Each>
      </SettingsCard>
    </View>
  );
}

// ============================================================================
// Dispatcher for All 10 App Sections
// ============================================================================

export function AppSettingsPageRouter(props: { readonly section: AppSettingsSectionId }) {
  return (
    <View class="flex-1">
      <If when={props.section === "general"}>
        <GeneralSettingsPage />
      </If>
      <If when={props.section === "online-service"}>
        <OnlineServiceSettingsPage />
      </If>
      <If when={props.section === "appearance"}>
        <AppearanceSettingsPage />
      </If>
      <If when={props.section === "layout"}>
        <LayoutSettingsPage />
      </If>
      <If when={props.section === "editor"}>
        <EditorSettingsSection />
      </If>
      <If when={props.section === "shortcuts"}>
        <ShortcutsSettingsPage />
      </If>
      <If when={props.section === "notifications"}>
        <NotificationsSettingsPage />
      </If>
      <If when={props.section === "permissions"}>
        <PermissionsSettingsPage />
      </If>
      <If when={props.section === "devices"}>
        <DevicesSettingsPage />
      </If>
      <If when={props.section === "diagnostics"}>
        <DiagnosticsSettingsPage />
      </If>
      <If when={props.section === "about"}>
        <AboutSettingsPage />
      </If>
    </View>
  );
}
