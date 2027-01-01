/**
 * Extra Appearance settings sections ported from upstream Ait
 * (`vendor/ait/apps/mobile/src/screens/settings/appearance/`):
 * - Sidebar navigation item visibility & ordering (`sidebar-nav-section.tsx`)
 * - Syntax highlight theme selector (`SyntaxRow`)
 * - Live unified diff preview (`appearance-preview.tsx` + `preview-snippet.ts`)
 */

import { computed, platform, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import {
  moveSidebarNavItem,
  resolveSidebarNavItems,
  setSidebarNavItemVisible,
  sidebarNavLabel,
} from "@/sidebar/nav-order";
import {
  DEFAULT_SYNTAX_THEME_ID,
  resolvedColorScheme,
  resolveSyntaxPalette,
  setSyntaxTheme,
  SYNTAX_THEME_OPTIONS,
  syntaxThemeId,
  type SyntaxThemeId,
} from "@/theme";
import {
  Button,
  Input,
  Separator,
  Switch,
} from "@/ui";

import { isNarrow, SettingsCard, SettingsChoiceRow } from "./settings-ui";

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

      <View class={isNarrow() ? "" : "rounded-md border border-border bg-background"}>
        <Each of={items()} key={(item) => item.key}>
          {(item, index) => (
            <View>
              <If when={index() > 0}>
                <Separator />
              </If>
              <View class={`flex-row items-center justify-between gap-2 py-2.5 ${isNarrow() ? "" : "px-3"}`}>
                <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {sidebarNavLabel(item().id)}
                </Text>
                <View class="flex-row items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={index() === 0}
                    accessibilityLabel={`Move ${sidebarNavLabel(item().id)} up`}
                    onPress={() => {
                      const next = moveSidebarNavItem({
                        items: items(),
                        key: item().key,
                        direction: "up",
                        previous: prefs(),
                      });
                      store.updateSettings({ sidebarNavItems: next });
                    }}
                  >
                    Up
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={index() === items().length - 1}
                    accessibilityLabel={`Move ${sidebarNavLabel(item().id)} down`}
                    onPress={() => {
                      const next = moveSidebarNavItem({
                        items: items(),
                        key: item().key,
                        direction: "down",
                        previous: prefs(),
                      });
                      store.updateSettings({ sidebarNavItems: next });
                    }}
                  >
                    Down
                  </Button>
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
                </View>
              </View>
            </View>
          )}
        </Each>
      </View>
    </SettingsCard>
  );
}

export function FontFamilySettingsRows() {
  const store = AitStoreContext();

  return (
    <View class="gap-3">
      <If when={platform.desktop}>
        <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1">
          <View class="min-w-[140px] flex-1 gap-0.5">
            <Text class="text-xs font-medium text-foreground">Interface font</Text>
            <Text class="text-xs text-muted-foreground">
              Used across the app. Leave empty for the system default
            </Text>
          </View>
          <View class={isNarrow() ? "w-full" : "w-48"}>
            <Input
              size="sm"
              value={store.settings().uiFontFamily ?? ""}
              placeholder="System default"
              accessibilityLabel="Interface font family"
              onValueChange={(value) => store.updateSettings({ uiFontFamily: value.trim() })}
            />
          </View>
        </View>
      </If>

      <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1">
        <View class="min-w-[140px] flex-1 gap-0.5">
          <Text class="text-xs font-medium text-foreground">Code font</Text>
          <Text class="text-xs text-muted-foreground">
            Used in code, diffs, and the terminal output. Leave empty for the system default
          </Text>
        </View>
        <View class={isNarrow() ? "w-full" : "w-48"}>
          <Input
            size="sm"
            value={store.settings().monoFontFamily ?? ""}
            placeholder="System default"
            accessibilityLabel="Code font family"
            onValueChange={(value) => store.updateSettings({ monoFontFamily: value.trim() })}
          />
        </View>
      </View>
    </View>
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
  const codeFamily = computed(() => {
    const raw = store.settings().monoFontFamily?.trim();
    return raw ? raw : undefined;
  });

  const colorFor = (role: PreviewSpan["role"]) => palette()[role];

  return (
    <View
      class={`overflow-hidden rounded-lg bg-card py-2 ${isNarrow() ? "" : "border border-border"}`}
      accessibilityLabel="Live preview of content typography, syntax theme, and code font"
    >
      <Text
        class="px-3 pb-2 text-foreground"
        style={{ fontSize: store.settings().bodyFontSize }}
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
                fontSize: store.settings().codeFontSize,
                ...(codeFamily() ? { fontFamily: codeFamily() } : {}),
              }}
            >
              {row().marker}
            </Text>
            <Text
              class="flex-1 font-mono"
              style={{
                fontSize: store.settings().codeFontSize,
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
