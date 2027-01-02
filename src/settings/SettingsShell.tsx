import type { JSX } from "nsh";
import { computed, safeArea, Scroll, signal, Text, View } from "nsh";

import { AitStoreContext, type PanelRegistration } from "@/contracts";
import { AddHostMethodModal, HostPicker } from "@/hosts";
import { SharedWithMePage } from "@/sharing";
import { COMPACT_BUBBLE, compactHeaderInset } from "@/theme";
import {
  ChevronLeftIcon,
  createNavStack,
  FloatingChrome,
  IconButton,
  NavPage,
  NavStack,
  OverflowText,
  ReadingCanvas,
  ScrollEdgeFade,
  Separator,
  SpringPress,
} from "@/ui";

import {
  APP_SETTINGS_SECTIONS,
  AppSettingsPageRouter,
  type AppSettingsSectionId,
} from "./AppSettingsPages";
import {
  HOST_SETTINGS_SECTIONS,
  HostSettingsPageRouter,
  type HostSettingsSectionId,
} from "./HostSettingsPages";
import { setSettingsPaneWidth } from "./settings-ui";

// ============================================================================
// Route & Section Normalization
// ============================================================================

export type SettingsSelection =
  | { readonly scope: "app"; readonly section: AppSettingsSectionId }
  | { readonly scope: "sharing" }
  | { readonly scope: "host"; readonly section: HostSettingsSectionId };

type CompactSettingsRoute =
  | { readonly kind: "index" }
  | { readonly kind: "app"; readonly section: AppSettingsSectionId }
  | { readonly kind: "sharing" }
  | { readonly kind: "host"; readonly section: HostSettingsSectionId };

// The section lists are read when called, never at module load: the welcome screen in `@/hosts`
// opens this shell, which makes an import cycle.
export function resolveInitialSettingsSelection(section?: string): SettingsSelection {
  if (section === "sharing") return { scope: "sharing" };
  if (HOST_SETTINGS_SECTIONS.some((s) => s.id === section)) {
    return { scope: "host", section: section as HostSettingsSectionId };
  }
  if (APP_SETTINGS_SECTIONS.some((s) => s.id === section)) {
    return { scope: "app", section: section as AppSettingsSectionId };
  }
  return { scope: "app", section: "general" };
}

function sectionTitleFor(selection: SettingsSelection): string {
  if (selection.scope === "sharing") return "Shared";
  if (selection.scope === "app") {
    return APP_SETTINGS_SECTIONS.find((s) => s.id === selection.section)?.label ?? "Settings";
  }
  return HOST_SETTINGS_SECTIONS.find((s) => s.id === selection.section)?.label ?? "Host Settings";
}

// ============================================================================
// SettingsShell (the phone's pages; a wide window has SettingsPage.tsx)
// ============================================================================

export interface SettingsShellProps {
  readonly initialSection?: string;
  readonly initialServerId?: string;
}

export function SettingsShell(props: SettingsShellProps) {
  const store = AitStoreContext();

  const selectedServerIdSig = signal<string>(
    props.initialServerId ?? store.activeServerId() ?? store.hosts()[0]?.id ?? "",
  );
  const addHostOpenSig = signal(false);

  // Mobile NavStack pushes detail sections from the root index page.
  const compactStack = createNavStack<CompactSettingsRoute>(
    props.initialSection
      ? (() => {
          const initial = resolveInitialSettingsSelection(props.initialSection);
          return [
            { kind: "index" },
            initial.scope === "sharing"
              ? { kind: "sharing" }
              : initial.scope === "app"
                ? { kind: "app", section: initial.section }
                : { kind: "host", section: initial.section },
          ];
        })()
      : [{ kind: "index" }],
  );

  // A removed Host gives way to another.
  const effectiveServerId = computed(
    () =>
      [selectedServerIdSig(), store.activeServerId()].find((id) =>
        store.hosts().some((host) => host.id === id),
      ) ??
      store.hosts()[0]?.id ??
      "",
  );

  const selectAppSection = (section: AppSettingsSectionId) =>
    compactStack.push({ kind: "app", section });

  const selectHostSection = (section: HostSettingsSectionId) =>
    compactStack.push({ kind: "host", section });

  const compactHeaderTop = () => safeArea().top + COMPACT_BUBBLE.top;
  const compactHeaderHeight = () => compactHeaderInset();

  const renderCompactFloatingHeader = (title: string, canGoBack: boolean) => (
    <View
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 20,
        paddingTop: compactHeaderTop(),
        paddingHorizontal: COMPACT_BUBBLE.edge,
        flexDirection: "row",
        alignItems: "center",
        gap: COMPACT_BUBBLE.gap,
        pointerEvents: "box-none",
      }}
    >
      <If when={canGoBack}>
        <FloatingChrome
          chromeRole="header-bubble"
          interactive
          class="items-center justify-center rounded-full"
          style={{
            width: COMPACT_BUBBLE.size,
            height: COMPACT_BUBBLE.size,
            padding: 3,
            overflow: "hidden",
          }}
        >
          <IconButton
            round
            icon={ChevronLeftIcon}
            accessibilityLabel="Back"
            style={{ width: 38, height: 38, minWidth: 38, minHeight: 38, borderRadius: 19 }}
            onPress={() => compactStack.pop()}
          />
        </FloatingChrome>
      </If>
      <FloatingChrome
        chromeRole="header-bubble"
        class="min-w-0 max-w-full flex-row items-center rounded-full"
        style={{
          height: COMPACT_BUBBLE.size,
          paddingHorizontal: 16,
          overflow: "hidden",
          flexShrink: 1,
        }}
      >
        <OverflowText
          text={title}
          align="start"
          class="text-sm font-semibold text-foreground"
          fadeWidth={18}
          surfaceToken="card"
        />
      </FloatingChrome>
    </View>
  );

  const renderCompactPage = (title: string, canGoBack: boolean, body: () => JSX.Element) => (
    <ReadingCanvas class="relative flex-1 bg-background">
      <Scroll
        class="flex-1"
        contentStyle={{
          paddingTop: compactHeaderHeight() + 8,
          paddingBottom: safeArea().bottom + 28,
        }}
      >
        {body()}
      </Scroll>
      <ScrollEdgeFade edge="top" inset={compactHeaderHeight()} />
      <ScrollEdgeFade edge="bottom" inset={safeArea().bottom} />
      {renderCompactFloatingHeader(title, canGoBack)}
    </ReadingCanvas>
  );

  const renderSidebarNavContent = () => (
    <View class="gap-6 p-4">
        {/* App Section (10 Items) */}
        <View class="gap-0.5">
          <Text class="px-2.5 pb-1 text-xs font-semibold text-muted-foreground">App</Text>
          <Each of={APP_SETTINGS_SECTIONS} key={(s) => s.id}>
            {(item) => {
              return (
                <SpringPress
                  compact
                  onPress={() => selectAppSection(item().id)}
                  class="min-h-[48px] flex-row items-center justify-between rounded-xl px-3.5 py-3 hover:bg-ait-hover active:bg-ait-hover"
                >
                  <Text class="text-[15px] font-medium text-foreground">
                    {item().label}
                  </Text>
                    <Text class="text-sm text-muted-foreground">›</Text>
                </SpringPress>
              );
            }}
          </Each>
          <SpringPress
            compact
            onPress={() => compactStack.push({ kind: "sharing" })}
            class="min-h-[48px] flex-row items-center justify-between rounded-xl px-3.5 py-3 hover:bg-ait-hover active:bg-ait-hover"
          >
            <Text class="text-[15px] font-medium text-foreground">Shared</Text>
            <Text class="text-sm text-muted-foreground">›</Text>
          </SpringPress>
        </View>

        <Separator />

        {/* Host Section (HostPicker + 11 Items) */}
        <View class="gap-2">
          <Text class="px-2.5 text-xs font-semibold text-muted-foreground">Host</Text>
          <View class="px-0.5">
            <HostPicker
              value={effectiveServerId()}
              size="md"
              showActiveConnection
              allowAdd
              onValueChange={(sid) => selectedServerIdSig.set(sid)}
              onAddHost={() => addHostOpenSig.set(true)}
            />
          </View>

          <View class="gap-0.5 pt-1">
            <Each of={HOST_SETTINGS_SECTIONS} key={(s) => s.id}>
              {(item) => {
                return (
                  <SpringPress
                    compact
                    onPress={() => selectHostSection(item().id)}
                    class="min-h-[48px] flex-row items-center justify-between rounded-xl px-3.5 py-3 hover:bg-ait-hover active:bg-ait-hover"
                  >
                    <Text class="text-[15px] font-medium text-foreground">
                      {item().label}
                    </Text>
                      <Text class="text-sm text-muted-foreground">›</Text>
                  </SpringPress>
                );
              }}
            </Each>
          </View>
        </View>
      </View>
  );

  const renderDetailContent = (sel: SettingsSelection) => (
    <View
      class="mx-auto w-full max-w-3xl px-4 pb-4"
      onLayout={(event) => setSettingsPaneWidth(Math.round(event.bounds.size.width))}
    >
      <If when={sel.scope === "app"}>
        <AppSettingsPageRouter
          section={(sel as { scope: "app"; section: AppSettingsSectionId }).section}
        />
      </If>
      <If when={sel.scope === "sharing"}>
        <SharedWithMePage />
      </If>
      <If when={sel.scope === "host"}>
        <HostSettingsPageRouter
          serverId={effectiveServerId()}
          section={(sel as { scope: "host"; section: HostSettingsSectionId }).section}
        />
      </If>
    </View>
  );

  return (
    <View class="flex-1 bg-background">
        <NavStack state={compactStack} class="flex-1">
          {(route) => {
            if (route.kind === "index") {
              return (
                <NavPage title="Settings" header={<View style={{ height: 0 }} />}>
                  {renderCompactPage("Settings", false, renderSidebarNavContent)}
                </NavPage>
              );
            }
            if (route.kind === "app") {
              const title = sectionTitleFor({ scope: "app", section: route.section });
              return (
                <NavPage title={title} header={<View style={{ height: 0 }} />}>
                  {renderCompactPage(title, true, () =>
                    renderDetailContent({ scope: "app", section: route.section }),
                  )}
                </NavPage>
              );
            }
            if (route.kind === "sharing") {
              return (
                <NavPage title="Shared" header={<View style={{ height: 0 }} />}>
                  {renderCompactPage("Shared", true, () => renderDetailContent({ scope: "sharing" }))}
                </NavPage>
              );
            }
            const title = sectionTitleFor({ scope: "host", section: route.section });
            return (
              <NavPage title={title} header={<View style={{ height: 0 }} />}>
                {renderCompactPage(title, true, () =>
                  renderDetailContent({ scope: "host", section: route.section }),
                )}
              </NavPage>
            );
          }}
        </NavStack>

      <AddHostMethodModal
        open={addHostOpenSig()}
        onOpenChange={(o) => addHostOpenSig.set(o)}
        onHostAdded={(host) => selectedServerIdSig.set(host.id)}
      />
    </View>
  );
}

// ============================================================================
// Panel Registration ("settings")
// ============================================================================

export const settingsPanelRegistration: PanelRegistration<"settings"> = {
  kind: "settings",
  allowedZones: ["center"],
  singleton: true,
  closable: true,
  title: () => "Settings",
  render: (ctx) => {
    const target = ctx.target;
    const section = target.kind === "settings" ? target.section : undefined;
    const serverId = target.kind === "settings" ? target.serverId ?? ctx.serverId : ctx.serverId;
    return <SettingsShell initialSection={section} initialServerId={serverId} />;
  },
};
