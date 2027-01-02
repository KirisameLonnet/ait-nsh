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
  SearchInput,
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
import { PaletteSection } from "./PaletteSection";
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
// 3. Appearance (Material You Palette + Density + Typography + Syntax)
// ============================================================================

export function AppearanceSettingsPage() {
  const store = AitStoreContext();

  return (
    <View class="gap-7">
      <PaletteSection />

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

      <SearchInput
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
