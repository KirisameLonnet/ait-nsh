import {
  Clipboard,
  computed,
  horizontalSizeClass,
  linkedSignal,
  type NotificationPermission,
  openUrl,
  platform,
  Scroll,
  signal,
  Text,
  token,
  View,
} from "nsh";

import { type AppUpdate, downloadUpdate, installAndRestart } from "nsh/updater";
import {
  AitStoreContext,
  type BrowserSearchEngine,
  type CommandCategory,
  CommandRegistryContext,
  type ComposerSendBehavior,
  effectiveAutoExpandReasoning,
  type LayoutDestinationSource,
  normalizeWorkDetailLevel,
  type PanelDestination,
  type ServiceUrlMode,
  WORK_DETAIL_DESCRIPTIONS,
  WORK_DETAIL_LABELS,
  WORK_DETAIL_LEVELS,
  type WorkDetailLevel,
} from "@/contracts";
import { hasConfiguredUpdater } from "@/desktop/updates";
import { notify } from "@/notifications";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  CheckIcon,
  CopyIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  GlobeIcon,
  Icon,
  Input,
  RotateCwIcon,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  SendIcon,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  ShortcutInput,
  Slider,
  SpringPress,
  StarIcon,
  Switch,
} from "@/ui";

// ============================================================================
// App Settings Sections (10 Sections)
// ============================================================================

import { AccountDevices } from "./AccountDevices";
import { AccountPanel } from "./AccountPanel";
import {
  BROWSER_SEARCH_ENGINES,
  checkClientUpdate,
  clearAllBrowserData,
  formatClientVersionDescription,
  hasAnyNotificationEnabled,
  isBrowserSearchTemplate,
  isHostVersionAligned,
  readClientVersionInfo,
  readNotificationPermission,
  requestNotificationAccess,
  resolveBrowserIncognito,
  resolveBrowserSearchEngine,
  resolveBrowserShowAgentCursor,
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
import { collectAppDiagnosticReport, playTestAudioTone } from "./diagnostics";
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

const SEND_BEHAVIOR_DESCRIPTIONS: Record<ComposerSendBehavior, string> = {
  interrupt: "When the agent is running, Enter interrupts. Command/Ctrl+Enter queues.",
  steer: "When the agent is running, Enter steers the active turn. Command/Ctrl+Enter queues.",
  queue: "When the agent is running, Enter queues. Command/Ctrl+Enter submits.",
};

export function GeneralSettingsPage() {
  const store = AitStoreContext();
  const clearResultSig = signal<{ ok: boolean; message: string } | null>(null);
  const confirmClearSig = signal(false);
  const serviceUrlMode = computed(() => resolveServiceUrlMode(store.settings()));
  const browserIncognito = computed(() => resolveBrowserIncognito(store.settings()));
  const searchEngine = computed(() => resolveBrowserSearchEngine(store.settings()));
  const savedCustomUrl = computed(() => store.settings().browserCustomSearchUrl ?? "");
  const customUrlDraftSig = linkedSignal(() => savedCustomUrl());
  const customUrlInvalidSig = signal(false);
  const showAgentCursor = computed(() => resolveBrowserShowAgentCursor(store.settings()));

  const commitCustomUrl = () => {
    const value = customUrlDraftSig().trim();
    if (value !== "" && !isBrowserSearchTemplate(value)) {
      customUrlInvalidSig.set(true);
      return;
    }
    customUrlInvalidSig.set(false);
    customUrlDraftSig.set(value);
    if (value !== savedCustomUrl()) {
      store.updateSettings({ browserCustomSearchUrl: value });
    }
  };

  const handleClearData = () => {
    clearResultSig.set(clearAllBrowserData());
  };

  return (
    <View class="gap-7">
      <SettingsCard class="px-5 py-2">
        <SettingsSegmentedRow
          title="Default send"
          description={SEND_BEHAVIOR_DESCRIPTIONS[store.settings().defaultSendBehavior]}
          value={store.settings().defaultSendBehavior}
          options={[
            { value: "interrupt", label: "Interrupt" },
            { value: "steer", label: "Steer" },
            { value: "queue", label: "Queue" },
          ]}
          onChange={(val) =>
            store.updateSettings({ defaultSendBehavior: val as ComposerSendBehavior })
          }
        />

        <SettingsDivider />

        <SettingsChoiceRow
          title="Language"
          description="App language"
          value="en"
          options={[{ value: "en", label: "English" }]}
          onChange={(val) => store.updateSettings({ language: val })}
        />

        <If when={platform.desktop}>
          <SettingsDivider />

          <SettingsSegmentedRow
            title="Service URLs"
            description="Where to open URLs from running scripts"
            value={serviceUrlMode()}
            options={[
              { value: "in-app", label: "In-app" },
              { value: "system", label: "System" },
            ]}
            onChange={(val) =>
              store.updateSettings({ serviceUrlMode: val as ServiceUrlMode })
            }
          />
        </If>

        <SettingsDivider />

        <SettingsChoiceRow
          title="Terminal scrollback"
          description="Lines kept in the built-in terminal buffer"
          value={String(store.settings().terminalScrollback)}
          options={[
            { value: "1000", label: "1,000 lines" },
            { value: "5000", label: "5,000 lines" },
            { value: "10000", label: "10,000 lines" },
            { value: "25000", label: "25,000 lines" },
          ]}
          onChange={(val) => store.updateSettings({ terminalScrollback: Number.parseInt(val, 10) })}
        />
      </SettingsCard>

      <If when={platform.desktop}>
        <View class="gap-2">
          <Text class="text-xs font-semibold text-muted-foreground">Browser</Text>
          <SettingsCard class="px-5 py-2">
            <SettingsChoiceRow
              title="Default search engine"
              value={searchEngine()}
              options={BROWSER_SEARCH_ENGINES.map((engine) => ({ value: engine, label: engine }))}
              onChange={(val) => {
                customUrlInvalidSig.set(false);
                store.updateSettings({ browserSearchEngine: val as BrowserSearchEngine });
              }}
            />

            <If when={searchEngine() === "Custom"}>
              <SettingsDivider />
              <View class="gap-1.5 py-3">
                <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <View class="min-w-[140px] flex-1 gap-0.5">
                    <Text class="text-sm font-medium text-foreground">Search URL</Text>
                    <Text class="text-xs text-muted-foreground">
                      Use %s where the search terms go
                    </Text>
                  </View>
                  <View class={isNarrow() ? "w-full flex-row items-center gap-2" : "w-[280px] flex-row items-center gap-2"}>
                    <View class="flex-1">
                      <Input
                        size="sm"
                        accessibilityLabel="Search URL"
                        value={customUrlDraftSig()}
                        placeholder="https://duckduckgo.com/?q=%s"
                        onValueChange={(next) => {
                          customUrlDraftSig.set(next);
                          if (customUrlInvalidSig() && (next.trim() === "" || isBrowserSearchTemplate(next))) {
                            customUrlInvalidSig.set(false);
                          }
                        }}
                        onBlur={commitCustomUrl}
                        onSubmit={commitCustomUrl}
                      />
                    </View>
                    <Button
                      size="sm"
                      variant={isNarrow() ? "ghost" : "outline"}
                      disabled={customUrlDraftSig().trim() === savedCustomUrl()}
                      onPress={commitCustomUrl}
                    >
                      Save
                    </Button>
                  </View>
                </View>
                <If when={customUrlInvalidSig()}>
                  <Text class="text-xs text-destructive">
                    Enter an http or https URL that contains %s
                  </Text>
                </If>
              </View>
            </If>

            <SettingsDivider />

            <SettingsRow
              title="Show agent cursor"
              trailing={
                <Switch
                  checked={showAgentCursor()}
                  accessibilityLabel="Show agent cursor"
                  onCheckedChange={(checked) =>
                    store.updateSettings({ browserShowAgentCursor: checked })
                  }
                />
              }
            />

            <SettingsDivider />

            <SettingsRow
              title="Private browser sessions"
              description="Applies to new browser tabs"
              trailing={
                <Switch
                  checked={browserIncognito()}
                  accessibilityLabel="Private browser sessions"
                  onCheckedChange={(checked) => store.updateSettings({ browserIncognito: checked })}
                />
              }
            />
          </SettingsCard>
        </View>

        <View class="gap-2">
          <Text class="text-xs font-semibold text-muted-foreground">Browser data</Text>
          <SettingsCard class="px-5 py-2">
            <SettingsRow
              title="Cookies and site data"
              description="Browser tabs share sign-ins and site data across Ait."
              trailing={
                <SettingsAction
                  label="Clear browser data"
                  destructive
                  onPress={() => confirmClearSig.set(true)}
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
      </If>

      <AlertDialog
        open={confirmClearSig()}
        onOpenChange={(open) => confirmClearSig.set(open)}
        onAction={(id) => {
          if (id === "confirm-clear") handleClearData();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear browser data?</AlertDialogTitle>
            <AlertDialogDescription>
              Sites will be signed out and open browser tabs will reload.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="confirm-clear" role="destructive">
              Clear browser data
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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

const WORK_DETAIL_OPTIONS = WORK_DETAIL_LEVELS.map((value) => ({
  value,
  label: WORK_DETAIL_LABELS[value],
}));

function WorkDetailsPreview(props: {
  readonly level: WorkDetailLevel;
  readonly alwaysExpandReasoning: boolean;
}) {
  return (
    <View testID="work-details-preview" class="gap-1 pb-2 pl-2">
      <If when={props.level === "compact"}>
        <Text class="truncate text-xs text-muted-foreground">
          Edited 2 files, ran 1 command
        </Text>
      </If>
      <If when={props.level === "standard"}>
        <>
          <Text class="truncate text-xs text-muted-foreground">
            Edited 2 files · Running npm test
          </Text>
          <Text class="truncate pl-2.5 text-xs text-muted-foreground/75">
            Checking auth flow before updating tests…
          </Text>
        </>
      </If>
      <If when={props.level === "detailed"}>
        <>
          <Text class="truncate text-xs text-muted-foreground">
            Thought · Checking auth flow before updating tests…
          </Text>
          <If when={props.alwaysExpandReasoning}>
            <Text class="pl-2.5 text-xs text-muted-foreground/75">
              Verify token refresh edge cases and update unit assertions.
            </Text>
          </If>
          <Text class="truncate text-xs text-muted-foreground">Edited auth.ts</Text>
          <Text class="truncate text-xs text-muted-foreground">Running npm test</Text>
        </>
      </If>
      <If when={props.level === "verbose"}>
        <>
          <Text class="truncate text-xs text-muted-foreground">Thought for 1.4s</Text>
          <Text class="pl-2.5 text-xs text-muted-foreground/75">
            Checking auth flow before updating tests. Verify token refresh edge cases and update unit assertions.
          </Text>
          <Text class="truncate text-xs text-muted-foreground">Edited auth.ts</Text>
          <Text class="truncate text-xs text-muted-foreground">Ran npm test</Text>
        </>
      </If>
    </View>
  );
}

export function AppearanceSettingsPage() {
  const store = AitStoreContext();
  const workDetailLevel = computed(() =>
    normalizeWorkDetailLevel(store.settings().toolDetailDensity),
  );
  const effectiveReasoningExpanded = computed(() =>
    effectiveAutoExpandReasoning(workDetailLevel(), store.settings().autoExpandReasoning),
  );

  return (
    <View class="gap-7">
      <PaletteSection />

      {/* Work details & stream behavior */}
      <SettingsCard testID="work-details-card" class="px-5 py-2">
        <SettingsSegmentedRow
          title="Work details"
          description={WORK_DETAIL_DESCRIPTIONS[workDetailLevel()]}
          size="sm"
          value={workDetailLevel()}
          options={WORK_DETAIL_OPTIONS}
          onChange={(val) =>
            store.updateSettings({ toolDetailDensity: normalizeWorkDetailLevel(val) })
          }
        />

        <WorkDetailsPreview
          level={workDetailLevel()}
          alwaysExpandReasoning={effectiveReasoningExpanded()}
        />

        <SettingsDivider />

        <SettingsRow
          title="Always expand reasoning"
          description={
            workDetailLevel() === "verbose" ? "Always on in Verbose mode" : undefined
          }
          trailing={
            <Switch
              accessibilityLabel="Always expand reasoning"
              checked={effectiveReasoningExpanded()}
              disabled={workDetailLevel() === "verbose"}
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
  readonly description: string;
  readonly allowExplorer?: boolean;
}[] = [
  {
    id: "explorerFiles",
    label: "Selecting a file in Explorer",
    description: "Open files selected in the Explorer sidebar beside your work",
  },
  {
    id: "diffs",
    label: "Opening a diff",
    description: "Open diffs from Explorer and agent conversations beside your work",
  },
  {
    id: "chatFiles",
    label: "Opening a file from an agent chat",
    description: "Open file links and tool-call files beside the conversation",
  },
  {
    id: "diffFiles",
    label: "Opening a file from Changes",
    description: "Open source files selected from a diff beside it",
  },
  {
    id: "subagents",
    label: "Opening a subagent",
    description: "Open subagents beside their parent agent",
  },
  {
    id: "pullRequests",
    label: "Opening a pull request from Changes",
    description: "Open pull request details beside Changes",
    allowExplorer: true,
  },
];

const SIDE_OPTIONS = [
  { value: "main", label: "Main panel" },
  { value: "side", label: "On the side" },
] as const;

const PR_OPTIONS = [
  { value: "main", label: "Main panel" },
  { value: "side", label: "On the side" },
  { value: "explorer", label: "Explorer sidebar" },
] as const;

export function LayoutSettingsPage() {
  const store = AitStoreContext();
  const destinations = computed(() => resolvePanelDestinations(store.settings()));

  return (
    <View class="gap-7">
      <View class="gap-2">
        <Text class="text-xs font-semibold text-muted-foreground">Open location</Text>
        <SettingsCard class="px-5 py-2">
          <Each of={LAYOUT_SOURCES} key={(s) => s.id}>
            {(src, index) => (
              <View>
                <If when={index() > 0}>
                  <SettingsDivider />
                </If>
                <SettingsChoiceRow
                  title={src().label}
                  description={src().description}
                  value={destinations()[src().id]}
                  options={src().allowExplorer ? PR_OPTIONS : SIDE_OPTIONS}
                  onChange={(val) =>
                    updatePanelDestination(store, src().id, val as PanelDestination)
                  }
                />
              </View>
            )}
          </Each>
        </SettingsCard>
      </View>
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

const MACOS_NOTIFICATIONS_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.Notifications-Settings.extension";

export function NotificationsSettingsPage() {
  const store = AitStoreContext();
  const prefs = computed(() => resolveNotificationPrefs(store.settings()));
  const permissionSig = signal<NotificationPermission | null>(null);
  const refreshingSig = signal(false);
  const busySig = signal(false);
  const statusSig = signal<{ ok: boolean; message: string } | null>(null);

  const refreshPermission = async () => {
    refreshingSig.set(true);
    try {
      permissionSig.set(await readNotificationPermission());
    } finally {
      refreshingSig.set(false);
    }
  };

  void refreshPermission();

  const permissionLabel = computed(() => {
    const perm = permissionSig();
    if (perm === "granted") return "Granted";
    if (perm === "denied") return "Denied in system settings";
    if (perm === "unavailable") return "Unable to read notification permission.";
    if (perm === "default") return "Permission not requested";
    return "Checking…";
  });

  const testHint = computed(() => {
    if (!prefs().enabled) return "Turn notifications on before testing";
    if (permissionSig() !== "granted") return "Allow notification access before testing";
    return "Send a notification using these settings";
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
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-xs font-semibold text-muted-foreground">Notifications</Text>
          <Button
            size="sm"
            variant="ghost"
            disabled={busySig() || refreshingSig()}
            accessibilityLabel="Refresh notification permission"
            onPress={() => {
              void refreshPermission();
            }}
          >
            <View class="flex-row items-center gap-1.5">
              <Icon icon={RotateCwIcon} size={14} tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">
                {refreshingSig() ? "Refreshing..." : "Refresh"}
              </Text>
            </View>
          </Button>
        </View>

        <SettingsCard class="px-5 py-2">
          <SettingsRow
            title="Show notifications"
            description="Show desktop notifications when an agent finishes or needs you"
            trailing={
              <Switch
                checked={prefs().enabled}
                accessibilityLabel="Show notifications"
                onCheckedChange={(v) => updateNotificationPref(store, { enabled: v })}
              />
            }
          />
          <SettingsDivider />
          <SettingsRow
            title="Notification permission"
            description={permissionLabel()}
            trailing={
              <If
                when={permissionSig() === "granted"}
                else={
                  <If
                    when={permissionSig() === "denied" && platform.os === "macos"}
                    else={
                      <Button
                        size="sm"
                        variant={isNarrow() ? "ghost" : "outline"}
                        disabled={busySig() || refreshingSig() || permissionSig() !== "default"}
                        onPress={() => {
                          void handleRequestPermission();
                        }}
                      >
                        {busySig() ? "Requesting..." : "Request"}
                      </Button>
                    }
                  >
                    <Button
                      size="sm"
                      variant={isNarrow() ? "ghost" : "outline"}
                      onPress={() => {
                        void openUrl(MACOS_NOTIFICATIONS_SETTINGS_URL);
                      }}
                    >
                      Open Settings
                    </Button>
                  </If>
                }
              >
                <View class="flex-row items-center gap-1.5 rounded-full bg-muted px-2.5 py-1">
                  <Icon icon={CheckIcon} size={12} tint={token("muted-foreground")} />
                  <Text class="text-xs text-muted-foreground">Granted</Text>
                </View>
              </If>
            }
          />
          <SettingsDivider />
          <SettingsRow
            title="Play sound"
            description="Play a sound when a desktop notification arrives"
            trailing={
              <Switch
                checked={prefs().sound}
                disabled={!prefs().enabled}
                accessibilityLabel="Play sound"
                onCheckedChange={(v) => updateNotificationPref(store, { sound: v })}
              />
            }
          />
          <SettingsDivider />
          <SettingsRow
            title="Test notification"
            description={testHint()}
            trailing={
              <Button
                size="sm"
                variant={isNarrow() ? "ghost" : "outline"}
                disabled={
                  busySig() ||
                  refreshingSig() ||
                  permissionSig() !== "granted" ||
                  !hasAnyNotificationEnabled(prefs())
                }
                onPress={() => {
                  void handleSendTest();
                }}
              >
                {busySig() ? "Sending..." : "Send"}
              </Button>
            }
          />
        </SettingsCard>
      </View>

      <View class="gap-2">
        <Text class="text-xs font-semibold text-muted-foreground">Events</Text>
        <SettingsCard class="px-5 py-2">
          <SettingsRow
            title="Approval & question prompts"
            trailing={
              <Switch
                checked={prefs().needsInput}
                disabled={!prefs().enabled}
                accessibilityLabel="Approval & question prompts"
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
                disabled={!prefs().enabled}
                accessibilityLabel="Turn completed"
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
                disabled={!prefs().enabled}
                accessibilityLabel="Errors & failures"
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
                disabled={!prefs().enabled}
                accessibilityLabel="Scheduled runs"
                onCheckedChange={(v) => updateNotificationPref(store, { scheduleDone: v })}
              />
            }
          />
        </SettingsCard>
      </View>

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
  const refreshVersionSig = signal(0);
  const refreshingSig = signal(false);
  const notifPermissionSig = signal<NotificationPermission | null>(null);
  const notifRequestingSig = signal(false);

  const refreshAll = async () => {
    refreshingSig.set(true);
    refreshVersionSig.update((n) => n + 1);
    try {
      if (platform.os === "macos") {
        notifPermissionSig.set(await readNotificationPermission());
      }
    } finally {
      refreshingSig.set(false);
    }
  };

  if (platform.os === "macos") {
    void readNotificationPermission().then((perm) => notifPermissionSig.set(perm));
  }

  const notifLabel = computed(() => {
    const perm = notifPermissionSig();
    if (perm === "granted") return "Granted";
    if (perm === "denied") return "Denied in system settings";
    if (perm === "unavailable") return "Unavailable on this build";
    if (perm === "default") return "Permission not requested";
    return "Checking…";
  });

  const requestNotif = async () => {
    notifRequestingSig.set(true);
    try {
      const result = await requestNotificationAccess();
      notifPermissionSig.set(result.permission);
    } finally {
      notifRequestingSig.set(false);
    }
  };

  return (
    <View class="gap-7">
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-xs font-semibold text-muted-foreground">Permissions</Text>
          <Button
            size="sm"
            variant="ghost"
            disabled={refreshingSig()}
            accessibilityLabel="Refresh desktop permissions"
            onPress={() => {
              void refreshAll();
            }}
          >
            <View class="flex-row items-center gap-1.5">
              <Icon icon={RotateCwIcon} size={14} tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">
                {refreshingSig() ? "Refreshing..." : "Refresh"}
              </Text>
            </View>
          </Button>
        </View>

        <SettingsCard class="px-5 py-2">
          <MicrophonePermissionRow refreshVersion={() => refreshVersionSig()} />

          <If when={platform.os === "macos"}>
            <SettingsDivider />
            <SettingsRow
              title="Notifications"
              description={notifLabel()}
              trailing={
                <If
                  when={notifPermissionSig() === "granted"}
                  else={
                    <If
                      when={notifPermissionSig() === "denied"}
                      else={
                        <Button
                          size="sm"
                          variant={isNarrow() ? "ghost" : "outline"}
                          disabled={notifRequestingSig() || notifPermissionSig() !== "default"}
                          accessibilityLabel="Request notification permission"
                          onPress={() => {
                            void requestNotif();
                          }}
                        >
                          {notifRequestingSig() ? "Requesting..." : "Request"}
                        </Button>
                      }
                    >
                      <Button
                        size="sm"
                        variant={isNarrow() ? "ghost" : "outline"}
                        accessibilityLabel="Open Notifications settings"
                        onPress={() => {
                          void openUrl(MACOS_NOTIFICATIONS_SETTINGS_URL);
                        }}
                      >
                        Open Settings
                      </Button>
                    </If>
                  }
                >
                  <View class="flex-row items-center gap-1.5 rounded-full bg-muted px-2.5 py-1">
                    <Icon icon={CheckIcon} size={12} tint={token("muted-foreground")} />
                    <Text class="text-xs text-muted-foreground">Granted</Text>
                  </View>
                </If>
              }
            />
          </If>
        </SettingsCard>
      </View>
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
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");

  const dialogOpenSig = signal(false);
  const loadingSig = signal(false);
  const reportSig = signal<string | null>(null);
  const copyFeedbackSig = signal<string | null>(null);

  const playingSig = signal(false);
  const audioResultSig = signal<{ ok: boolean; message: string } | null>(null);

  const runDiagnostic = async () => {
    loadingSig.set(true);
    copyFeedbackSig.set(null);
    try {
      const report = await collectAppDiagnosticReport(store);
      reportSig.set(report);
    } catch (err) {
      reportSig.set(`Failed to collect diagnostic report: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      loadingSig.set(false);
    }
  };

  const openDiagnostic = () => {
    dialogOpenSig.set(true);
    void runDiagnostic();
  };

  const copyDiagnostic = async () => {
    const report = reportSig();
    if (!report) return;
    try {
      await Clipboard.writeText(report);
      copyFeedbackSig.set("Copied diagnostic");
    } catch {
      copyFeedbackSig.set("Failed to copy diagnostic");
    }
  };

  const handlePlayAudio = async () => {
    if (playingSig()) return;
    playingSig.set(true);
    audioResultSig.set(null);
    try {
      const result = await playTestAudioTone();
      audioResultSig.set(result);
    } finally {
      playingSig.set(false);
    }
  };

  const renderDiagnosticBody = () => (
    <View class="gap-3">
      <View class="flex-row items-center justify-between gap-2">
        <If when={copyFeedbackSig()} else={<View />}>
          {(msg) => <Text class="text-xs text-muted-foreground">{msg()}</Text>}
        </If>
        <View class="flex-row items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={!reportSig() || loadingSig()}
            accessibilityLabel="Copy diagnostic"
            onPress={() => {
              void copyDiagnostic();
            }}
          >
            <View class="flex-row items-center gap-1.5">
              <Icon icon={CopyIcon} size={14} tint={token("muted-foreground")} />
              <Text class="text-xs text-foreground">Copy</Text>
            </View>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={loadingSig()}
            accessibilityLabel={loadingSig() ? "Refreshing diagnostic" : "Refresh diagnostic"}
            onPress={() => {
              void runDiagnostic();
            }}
          >
            <View class="flex-row items-center gap-1.5">
              <Icon icon={RotateCwIcon} size={14} tint={token("muted-foreground")} />
              <Text class="text-xs text-foreground">
                {loadingSig() ? "Refreshing..." : "Refresh"}
              </Text>
            </View>
          </Button>
        </View>
      </View>

      <View class="rounded-lg bg-muted p-3">
        <Scroll style={{ maxHeight: 340 }}>
          <Text class="font-mono text-xs text-foreground">
            {loadingSig() && !reportSig()
              ? "Running diagnostic..."
              : (reportSig() ?? "No diagnostic available")}
          </Text>
        </Scroll>
      </View>
    </View>
  );

  return (
    <View class="gap-7">
      <View class="gap-2">
        <Text class="text-xs font-semibold text-muted-foreground">Diagnostics</Text>
        <SettingsCard class="px-5 py-2">
          <SettingsRow
            title="App diagnostic"
            description="Collect connection, daemon, provider, desktop, and log details"
            trailing={
              <Button
                size="sm"
                variant={isNarrow() ? "ghost" : "outline"}
                accessibilityLabel="Run app diagnostic"
                onPress={openDiagnostic}
              >
                Run
              </Button>
            }
          />
          <SettingsDivider />
          <SettingsRow
            title="Test audio"
            description={audioResultSig()?.message}
            trailing={
              <Button
                size="sm"
                variant={isNarrow() ? "ghost" : "outline"}
                disabled={playingSig()}
                accessibilityLabel="Play test audio"
                onPress={() => {
                  void handlePlayAudio();
                }}
              >
                {playingSig() ? "Playing..." : "Play test"}
              </Button>
            }
          />
        </SettingsCard>
      </View>

      <MicrophoneTestCard />

      <If
        when={isCompact()}
        else={
          <Dialog open={dialogOpenSig()} onOpenChange={(open) => dialogOpenSig.set(open)}>
            <DialogContent width={600}>
              <DialogHeader>
                <DialogTitle>App diagnostic</DialogTitle>
                <DialogDescription>
                  Sensitive tokens, credentials, and email addresses are redacted.
                </DialogDescription>
              </DialogHeader>
              {renderDiagnosticBody()}
              <DialogFooter>
                <Button size="sm" onPress={() => dialogOpenSig.set(false)}>
                  Close
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        }
      >
        <Sheet open={dialogOpenSig()} onOpenChange={(open) => dialogOpenSig.set(open)}>
          <SheetContent side="bottom" detents={["large"]}>
            <SheetHeader>
              <SheetTitle>App diagnostic</SheetTitle>
              <SheetDescription>
                Sensitive tokens, credentials, and email addresses are redacted.
              </SheetDescription>
            </SheetHeader>
            <View class="px-4 py-2">{renderDiagnosticBody()}</View>
            <SheetFooter>
              <Button size="sm" onPress={() => dialogOpenSig.set(false)}>
                Close
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </If>
    </View>
  );
}

// ============================================================================
// 10. About (`nsh/updater` + Host Version Alignment)
// ============================================================================

const COMMUNITY_LINKS = [
  { label: "Star", url: "https://github.com/ait-app/ait", icon: StarIcon },
  { label: "Email", url: "mailto:dong@necoex.com", icon: SendIcon },
  { label: "Homepage", url: "https://ait-app.com", icon: GlobeIcon },
] as const;

export interface AboutSettingsPageProps {
  /** Override for tests; defaults to `hasConfiguredUpdater()`. */
  readonly updaterConfigured?: boolean;
}

export function AboutSettingsPage(props?: AboutSettingsPageProps) {
  const store = AitStoreContext();
  const runtimeInfo = readClientVersionInfo();
  const updaterConfigured = props?.updaterConfigured ?? hasConfiguredUpdater();
  const checkingUpdateSig = signal(false);
  const installingUpdateSig = signal(false);
  const confirmInstallSig = signal(false);
  const availableUpdateSig = signal<AppUpdate | null>(null);
  const updateResultSig = signal<{ ok: boolean; message: string } | null>(null);

  const handleCheckUpdate = async () => {
    checkingUpdateSig.set(true);
    updateResultSig.set(null);
    try {
      const result = await checkClientUpdate(store.settings().updateChannel, {
        development: runtimeInfo.development,
      });
      if (result.status === "available") {
        availableUpdateSig.set(result.update);
        notify({
          id: `app-update:${result.version}`,
          source: "update",
          level: "info",
          title: `Update v${result.version.replace(/^v/i, "")} available`,
          body: result.message,
        });
      } else {
        availableUpdateSig.set(null);
      }
      updateResultSig.set({ ok: result.status !== "error", message: result.message });
    } finally {
      checkingUpdateSig.set(false);
    }
  };

  const handleInstallUpdate = async () => {
    const update = availableUpdateSig();
    if (!update || installingUpdateSig()) return;
    if (!update.canInstall) {
      await openUrl(update.url);
      return;
    }
    installingUpdateSig.set(true);
    updateResultSig.set(null);
    try {
      await downloadUpdate();
      await installAndRestart();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateResultSig.set({
        ok: false,
        message: msg,
      });
      notify({
        id: "app-update-error",
        source: "update",
        level: "error",
        title: "Update installation failed",
        body: msg,
      });
    } finally {
      installingUpdateSig.set(false);
    }
  };

  const formatHostVersion = (version: string | undefined) => {
    const trimmed = version?.trim();
    if (!trimmed) return "—";
    return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
  };

  return (
    <View class="gap-7">
      <View class="gap-2">
        <Text class="text-xs font-semibold text-muted-foreground">About</Text>
        <SettingsCard class="px-5 py-2">
          <SettingsRow
            title="App version"
            description="This device"
            trailing={
              <Text class="text-xs text-muted-foreground">
                {formatClientVersionDescription(runtimeInfo, platform.os)}
              </Text>
            }
          />

          <If when={platform.desktop && updaterConfigured}>
            <SettingsDivider />

            <SettingsSegmentedRow
              title="Release channel"
              description="Switch to Beta to get updates sooner and help shape them"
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
          </If>

          <SettingsDivider />

          <SettingsRow
            title="Experimental features"
            description="Enable features under testing, including Bots and remote desktop."
            trailing={
              <Switch
                checked={store.settings().experimentalFeatures}
                accessibilityLabel="Experimental features"
                onCheckedChange={(v) => store.updateSettings({ experimentalFeatures: v })}
              />
            }
          />

          <If when={platform.desktop && updaterConfigured}>
            <SettingsDivider />

            <SettingsRow
              title="App updates"
              description={updateResultSig()?.message}
              trailing={
                <View class="flex-row items-center gap-2">
                  <Button
                    size="sm"
                    variant={isNarrow() ? "ghost" : "outline"}
                    disabled={checkingUpdateSig() || installingUpdateSig()}
                    onPress={() => {
                      void handleCheckUpdate();
                    }}
                  >
                    {checkingUpdateSig() ? "Checking..." : "Check"}
                  </Button>
                  <If when={availableUpdateSig()}>
                    {(update) => (
                      <Button
                        size="sm"
                        disabled={checkingUpdateSig() || installingUpdateSig()}
                        onPress={() => {
                          if (update().canInstall) confirmInstallSig.set(true);
                          else void handleInstallUpdate();
                        }}
                      >
                        {installingUpdateSig()
                          ? "Installing..."
                          : `Update to v${update().version.replace(/^v/i, "")}`}
                      </Button>
                    )}
                  </If>
                </View>
              }
            />
          </If>
        </SettingsCard>
      </View>

      <If when={store.hosts().length > 0}>
        <View class="gap-2">
          <Text class="text-xs font-semibold text-muted-foreground">Connected hosts</Text>
          <SettingsCard class="px-5 py-2">
            <Each of={store.hosts()} key={(h) => h.id}>
              {(host, index) => {
                const online = computed(() => store.hostSnapshot(host().id)?.status === "online");
                const alignment = computed(() =>
                  online() ? isHostVersionAligned(runtimeInfo.version, host().daemonVersion) : null,
                );
                return (
                  <View>
                    <If when={index() > 0}>
                      <SettingsDivider />
                    </If>
                    <SettingsRow
                      title={host().name}
                      description={
                        alignment() === false ? "Version differs from this device" : undefined
                      }
                      trailing={
                        <Text
                          class={`text-xs ${
                            alignment() === false ? "text-warning" : "text-muted-foreground"
                          }`}
                        >
                          {online() ? formatHostVersion(host().daemonVersion) : "Offline"}
                        </Text>
                      }
                    />
                  </View>
                );
              }}
            </Each>
          </SettingsCard>
        </View>
      </If>

      <View class="flex-row items-center justify-center gap-2 pt-2">
        <Each of={COMMUNITY_LINKS} key={(link) => link.label}>
          {(link) => (
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={link().label}
              onPress={() => void openUrl(link().url)}
            >
              <View class="flex-row items-center gap-1.5">
                <Icon icon={link().icon} size={14} tint={token("muted-foreground")} />
                <Text class="text-xs text-muted-foreground">{link().label}</Text>
              </View>
            </Button>
          )}
        </Each>
      </View>

      <AlertDialog
        open={confirmInstallSig()}
        onOpenChange={(open) => confirmInstallSig.set(open)}
        onAction={(id) => {
          if (id === "confirm-install") void handleInstallUpdate();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Install desktop update</AlertDialogTitle>
            <AlertDialogDescription>
              This updates Ait on this computer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="confirm-install">Install update</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
