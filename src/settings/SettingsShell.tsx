import type { JSX } from "nsh";
import { computed, horizontalSizeClass, safeArea, Scroll, signal, Text, View } from "nsh";

import { AitStoreContext, type PanelRegistration } from "@/contracts";
import { AddHostMethodModal, HostPicker } from "@/hosts";
import { COMPACT_BUBBLE, compactHeaderInset, SURFACE_TIER } from "@/theme";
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
  SplitView,
  SplitViewDetail,
  SplitViewSidebar,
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
  | { readonly scope: "host"; readonly section: HostSettingsSectionId };

type CompactSettingsRoute =
  | { readonly kind: "index" }
  | { readonly kind: "app"; readonly section: AppSettingsSectionId }
  | { readonly kind: "host"; readonly section: HostSettingsSectionId };

// The section lists are read when called, never at module load: the welcome screen in `@/hosts`
// opens this shell, which makes an import cycle.
export function resolveInitialSettingsSelection(section?: string): SettingsSelection {
  if (HOST_SETTINGS_SECTIONS.some((s) => s.id === section)) {
    return { scope: "host", section: section as HostSettingsSectionId };
  }
  if (APP_SETTINGS_SECTIONS.some((s) => s.id === section)) {
    return { scope: "app", section: section as AppSettingsSectionId };
  }
  return { scope: "app", section: "general" };
}

function sectionTitleFor(selection: SettingsSelection): string {
  if (selection.scope === "app") {
    return APP_SETTINGS_SECTIONS.find((s) => s.id === selection.section)?.label ?? "Settings";
  }
  return HOST_SETTINGS_SECTIONS.find((s) => s.id === selection.section)?.label ?? "Host Settings";
}

// ============================================================================
// SettingsShell (Desktop SplitView + Mobile NavStack)
// ============================================================================

export interface SettingsShellProps {
  readonly initialSection?: string;
  readonly initialServerId?: string;
}

export function SettingsShell(props: SettingsShellProps) {
  const store = AitStoreContext();
  const isCompact = computed(() => horizontalSizeClass() === "compact");

  const selectionSig = signal<SettingsSelection>(
    resolveInitialSettingsSelection(props.initialSection),
  );
  const selectedServerIdSig = signal<string>(
    props.initialServerId ?? store.activeServerId() ?? store.hosts()[0]?.id ?? "",
  );
  const addHostOpenSig = signal(false);

  // Desktop SplitView uses two lightweight single-route NavStacks as required by shadcn-nsh SplitView.
  const desktopSidebarStack = createNavStack<string>(["sidebar"]);
  const desktopDetailStack = createNavStack<string>(["detail"]);

  // Mobile NavStack pushes detail sections from the root index page.
  const compactStack = createNavStack<CompactSettingsRoute>(
    props.initialSection
      ? (() => {
          const initial = resolveInitialSettingsSelection(props.initialSection);
          return [
            { kind: "index" },
            initial.scope === "app"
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

  const selectAppSection = (section: AppSettingsSectionId) => {
    selectionSig.set({ scope: "app", section });
    if (isCompact()) {
      compactStack.push({ kind: "app", section });
    }
  };

  const selectHostSection = (section: HostSettingsSectionId) => {
    selectionSig.set({ scope: "host", section });
    if (isCompact()) {
      compactStack.push({ kind: "host", section });
    }
  };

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
              const active = computed(
                () =>
                  !isCompact() &&
                  selectionSig().scope === "app" &&
                  selectionSig().section === item().id,
              );
              return (
                <SpringPress
                  compact
                  onPress={() => selectAppSection(item().id)}
                  class={`${
                    isCompact()
                      ? "min-h-[48px] flex-row items-center justify-between rounded-xl px-3.5 py-3"
                      : "min-h-[32px] flex-row items-center justify-between rounded-lg px-2.5 py-1.5"
                  } ${active() ? "bg-ait-selected" : "hover:bg-ait-hover active:bg-ait-hover"}`}
                >
                  <Text
                    class={`${isCompact() ? "text-[15px]" : "text-sm"} ${
                      active() ? "font-semibold text-foreground" : "font-medium text-foreground"
                    }`}
                  >
                    {item().label}
                  </Text>
                  <If when={isCompact()}>
                    <Text class="text-sm text-muted-foreground">›</Text>
                  </If>
                </SpringPress>
              );
            }}
          </Each>
        </View>

        <Separator />

        {/* Host Section (HostPicker + 11 Items) */}
        <View class="gap-2">
          <Text class="px-2.5 text-xs font-semibold text-muted-foreground">Host</Text>
          <View class="px-0.5">
            <HostPicker
              value={effectiveServerId()}
              size={isCompact() ? "md" : "sm"}
              showActiveConnection
              allowAdd
              onValueChange={(sid) => selectedServerIdSig.set(sid)}
              onAddHost={() => addHostOpenSig.set(true)}
            />
          </View>

          <View class="gap-0.5 pt-1">
            <Each of={HOST_SETTINGS_SECTIONS} key={(s) => s.id}>
              {(item) => {
                const active = computed(
                  () =>
                    !isCompact() &&
                    selectionSig().scope === "host" &&
                    selectionSig().section === item().id,
                );
                return (
                  <SpringPress
                    compact
                    onPress={() => selectHostSection(item().id)}
                    class={`${
                      isCompact()
                        ? "min-h-[48px] flex-row items-center justify-between rounded-xl px-3.5 py-3"
                        : "min-h-[32px] flex-row items-center justify-between rounded-lg px-2.5 py-1.5"
                    } ${active() ? "bg-ait-selected" : "hover:bg-ait-hover active:bg-ait-hover"}`}
                  >
                    <Text
                      class={`${isCompact() ? "text-[15px]" : "text-sm"} ${
                        active() ? "font-semibold text-foreground" : "font-medium text-foreground"
                      }`}
                    >
                      {item().label}
                    </Text>
                    <If when={isCompact()}>
                      <Text class="text-sm text-muted-foreground">›</Text>
                    </If>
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
      class={isCompact() ? "mx-auto w-full max-w-3xl px-4 pb-4" : "mx-auto w-full max-w-3xl px-8 py-6"}
      onLayout={(event) => setSettingsPaneWidth(Math.round(event.bounds.size.width))}
    >
      <If when={sel.scope === "app"}>
        <AppSettingsPageRouter
          section={(sel as { scope: "app"; section: AppSettingsSectionId }).section}
        />
      </If>
      <If when={sel.scope === "host"}>
        <HostSettingsPageRouter
          serverId={effectiveServerId()}
          section={(sel as { scope: "host"; section: HostSettingsSectionId }).section}
        />
      </If>
    </View>
  );

  const renderDetailPage = (sel: SettingsSelection) => (
    <ReadingCanvas class="flex-1">
      <Scroll class="flex-1">{renderDetailContent(sel)}</Scroll>
    </ReadingCanvas>
  );

  return (
    <View class="flex-1 bg-background">
      <If
        when={isCompact()}
        else={
          <SplitView
            class="flex-1"
            sidebarWidth={{ ideal: 240, min: 220, max: 320 }}
            sidebar={
              <NavStack state={desktopSidebarStack} class="flex-1">
                {() => (
                  <SplitViewSidebar
                    title="Settings"
                    class={SURFACE_TIER === "flat-crisp" ? "bg-ait-sidebar border-r border-ait-divider" : undefined}
                  >
                    <View class={SURFACE_TIER === "flat-crisp" ? "min-h-0 flex-1 bg-ait-sidebar" : "min-h-0 flex-1"}>
                      <Scroll class="flex-1">{renderSidebarNavContent()}</Scroll>
                    </View>
                  </SplitViewSidebar>
                )}
              </NavStack>
            }
            detail={
              <NavStack state={desktopDetailStack} class="flex-1">
                {() => (
                  <SplitViewDetail title={sectionTitleFor(selectionSig())}>
                    {renderDetailPage(selectionSig())}
                  </SplitViewDetail>
                )}
              </NavStack>
            }
          />
        }
      >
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
      </If>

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
