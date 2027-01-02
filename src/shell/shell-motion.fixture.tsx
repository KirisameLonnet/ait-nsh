// Virtual-clock motion test fixture for Group 1 desktop shell transitions.
// Uses zero shipped test scaffolding: only tracks mount counts and scroll offset inside test panels.

import type { ScrollRef } from "nsh";
import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  PanelRegistryContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AppShell } from "./AppShell";
import { registerAllPanels } from "./register-panels";
import { getDockLayout, resetDockLayoutMemory, setDockLayout } from "./state";

initThemeBus(BUILTIN_THEME_PRESETS);
resetDockLayoutMemory();

const HOST_ID = "host-local";
const WKS_ID = "wks-foundation";

const baseStore = createMockAitStore();
const store: AitStorePort = {
  ...baseStore,
  usageReports: (serverId) =>
    serverId === HOST_ID
      ? [
          {
            serverId: HOST_ID,
            providerId: "demo-provider",
            providerName: "Demo",
            updatedAt: Date.now(),
            windows: [{ id: "5h", label: "5h", used: 42, limit: 100, unit: "percent" as const, pinned: true }],
            history: [],
          },
        ]
      : [],
};

const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = registerAllPanels(createPanelRegistry());

const mountCounts = signal<Record<string, number>>({});
const centerScrollY = signal(0);
let centerScrollRef: ScrollRef | undefined;

function noteMount(key: string) {
  mountCounts.update((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
}

panels.register({
  kind: "agent",
  defaultZone: "center",
  allowedZones: ["center", "right", "bottom"],
  title: () => "UI Foundation Bootstrap",
  render: (ctx) => {
    noteMount(`agent:${ctx.panelId}`);
    return (
      <Scroll
        ref={(node) => { centerScrollRef = node; }}
        testID="motion-center-scroll"
        class="flex-1 bg-background"
        onScroll={(event) => centerScrollY.set(Math.round(event.offset.y))}
      >
        <View class="gap-3 p-4">
          {Array.from({ length: 30 }, (_, i) => (
            <View class="h-10 justify-center rounded-md bg-muted px-3">
              <Text class="text-xs text-foreground">{`Line ${i + 1}`}</Text>
            </View>
          ))}
        </View>
      </Scroll>
    );
  },
});

panels.register({
  kind: "changes_tree",
  defaultZone: "right",
  allowedZones: ["center", "right", "bottom"],
  title: () => "Changes",
  render: (ctx) => {
    noteMount(`changes:${ctx.panelId}`);
    return (
      <View testID="motion-right-panel" class="flex-1 bg-background p-4">
        <Text class="text-xs text-foreground">Changes content</Text>
      </View>
    );
  },
});

panels.register({
  kind: "draft",
  defaultZone: "center",
  allowedZones: ["center", "right", "bottom"],
  title: ({ target }) => (target.kind === "draft" ? `Draft ${target.draftId}` : "New Agent"),
  render: (ctx) => {
    noteMount(`draft:${ctx.panelId}`);
    return (
      <View testID={`motion-draft-${ctx.panelId}`} class="flex-1 bg-background p-4">
        <Text class="text-xs text-foreground">{`Draft panel ${ctx.panelId}`}</Text>
      </View>
    );
  },
});

panels.register({
  kind: "terminal",
  defaultZone: "bottom",
  allowedZones: ["center", "right", "bottom"],
  title: () => "Terminal",
  render: (ctx) => {
    noteMount(`terminal:${ctx.panelId}`);
    return (
      <View testID="motion-bottom-panel" class="flex-1 bg-background p-4">
        <Text class="text-xs text-foreground">Terminal content</Text>
      </View>
    );
  },
});

store.selectWorkspace(HOST_ID, WKS_ID);

let nextDraftSeq = 1;
function openCenterDraft() {
  const id = `d${nextDraftSeq++}`;
  store.openWorkspaceTarget({ kind: "draft", draftId: id }, "center", {
    serverId: HOST_ID,
    workspaceId: WKS_ID,
  });
}

function toggleBottomDock() {
  const layout = getDockLayout(WKS_ID, HOST_ID);
  if (!layout?.bottom) {
    store.openWorkspaceTarget({ kind: "terminal", terminalId: "term-bottom" }, "bottom", {
      serverId: HOST_ID,
      workspaceId: WKS_ID,
    });
    return;
  }
  const open = !(layout.bottom.open ?? true);
  setDockLayout(WKS_ID, { ...layout, bottom: { ...layout.bottom, open } }, HOST_ID, { userEdit: true });
}

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <CommandRegistryContext.Provider value={commands}>
            <PanelRegistryContext.Provider value={panels}>
              <View class="min-h-0 flex-1 flex-col bg-background">
                <View class="min-h-0 flex-1">
                  <AppShell />
                </View>
                <View class="h-5 shrink-0 flex-row items-center gap-2 px-2">
                  <Text testID="motion-state" class="text-[9px] text-muted-foreground">
                    {JSON.stringify({ scrollY: centerScrollY(), mounts: mountCounts() })}
                  </Text>
                  <View role="button" accessibilityLabel="open-center-tab" onPress={openCenterDraft}>
                    <Text class="text-[9px]">+Tab</Text>
                  </View>
                  <View role="button" accessibilityLabel="toggle-bottom-dock" onPress={toggleBottomDock}>
                    <Text class="text-[9px]">Bottom</Text>
                  </View>
                  <View
                    role="button"
                    accessibilityLabel="toggle-focus-mode"
                    onPress={() => store.updateSettings({ focusMode: !store.settings().focusMode })}
                  >
                    <Text class="text-[9px]">Focus</Text>
                  </View>
                  <View
                    role="button"
                    accessibilityLabel="scroll-center-200"
                    onPress={() => {
                      centerScrollRef?.scrollTo({ y: 200, animated: false });
                      centerScrollY.set(200);
                    }}
                  >
                    <Text class="text-[9px]">Scroll</Text>
                  </View>
                </View>
              </View>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
