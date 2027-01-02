// UI test fixture for WM-style multi-pane layout, workspace/host isolation, and layout persistence.

import { mount, Storage, Text, View } from "nsh";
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
  type WorkspaceDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AppShell } from "./AppShell";
import { getStripGeometrySnapshot } from "./DesktopShell";
import { registerAllPanels } from "./register-panels";
import { getDockLayout, resetDockLayoutMemory } from "./state";
import { tabGroups } from "./dock-layout";

initThemeBus(BUILTIN_THEME_PRESETS);
resetDockLayoutMemory();

const baseStore = createMockAitStore();
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = registerAllPanels(createPanelRegistry());

const HOST_A = "host-local";
const HOST_B = "host-remote";
const WKS_SHARED = "wks-foundation";

const EXTRA_WORKSPACES: readonly WorkspaceDescriptor[] = [
  {
    id: "wks-plain",
    serverId: HOST_A,
    projectId: "proj-plain",
    projectName: "plain-notes",
    title: "Plain Notes",
    path: "/workspace/plain-notes",
    isolation: "local",
    status: "done",
    unread: false,
    pinned: false,
    updatedAt: Date.now() - 60_000,
    labelIds: [],
  },
  {
    id: WKS_SHARED,
    serverId: HOST_B,
    projectId: "proj-remote",
    projectName: "remote-app",
    title: "Remote Same ID",
    branch: "main",
    path: "/remote/app",
    isolation: "local",
    status: "done",
    unread: false,
    pinned: false,
    updatedAt: Date.now() - 30_000,
    labelIds: [],
  },
];

const allWorkspaces = () => [...baseStore.workspaces(), ...EXTRA_WORKSPACES];
const store: AitStorePort = {
  ...baseStore,
  workspaces: allWorkspaces,
  workspaceById: (id, sid) =>
    baseStore.workspaceById(id, sid) ??
    EXTRA_WORKSPACES.find((w) => w.id === id && (sid == null || w.serverId === sid)),
  activeWorkspace: () => {
    const id = baseStore.activeWorkspaceId();
    const sid = baseStore.activeServerId() ?? undefined;
    return id ? allWorkspaces().find((w) => w.id === id && (sid == null || w.serverId === sid)) : undefined;
  },
};

// Add a non-Git project on host-local.
store.upsertProject({
  id: "proj-plain",
  serverId: HOST_A,
  name: "plain-notes",
  rootPath: "/workspace/plain-notes",
  git: false,
});
store.openWorkspaceTarget({ kind: "draft", draftId: "plain-draft" }, "center", {
  serverId: HOST_A,
  workspaceId: "wks-plain",
});

// Add a second host with the EXACT SAME workspace id ("wks-foundation") to test host isolation.
store.upsertHost(
  {
    id: HOST_B,
    name: "Remote Host",
    isLocal: false,
    preferredKind: "directTcp",
    endpoints: [{ id: "ep-remote", kind: "directTcp", label: "remote:7316", active: true }],
  },
  {
    serverId: HOST_B,
    status: "online",
    features: {
      workspaceNotepad: false,
      hostQueue: false,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: false,
      terminalProfiles: false,
      scripts: false,
    },
  },
);
store.upsertProject({
  id: "proj-remote",
  serverId: HOST_B,
  name: "remote-app",
  rootPath: "/remote/app",
  git: true,
});
store.openWorkspaceTarget({ kind: "draft", draftId: "remote-draft" }, "center", {
  serverId: HOST_B,
  workspaceId: WKS_SHARED,
});

// Optional pre-seed of extra open panels when testing restore/migration scenes via Storage.
void Storage.getItem("wm.seedPanels").then((raw) => {
  if (!raw) return;
  try {
    const items = JSON.parse(raw) as {
      readonly serverId: string;
      readonly workspaceId: string;
      readonly kind: "agent" | "draft" | "files" | "changes_tree" | "pull_request";
      readonly id?: string;
      readonly title?: string;
      readonly zone?: "center" | "right" | "bottom";
    }[];
    for (const item of items) {
      if (item.kind === "agent") {
        const agentId = item.id ?? "seeded-agent";
        store.upsertAgent({
          id: agentId,
          serverId: item.serverId,
          workspaceId: item.workspaceId,
          title: item.title ?? agentId,
          providerId: "claude",
          modelId: "sonnet",
          modeId: "default",
          subagents: [],
          status: "idle",
          unread: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        store.openWorkspaceTarget({ kind: "agent", agentId }, item.zone ?? "center", {
          serverId: item.serverId,
          workspaceId: item.workspaceId,
        });
        continue;
      }
      const target =
        item.kind === "draft"
          ? ({ kind: "draft", draftId: item.id ?? "restored-draft" } as const)
          : ({ kind: item.kind } as const);
      store.openWorkspaceTarget(target, item.zone ?? "center", {
        serverId: item.serverId,
        workspaceId: item.workspaceId,
      });
    }
  } catch {
    // Ignore malformed test seed.
  }
});

// Start on host-local / wks-foundation.
store.selectWorkspace(HOST_A, WKS_SHARED);

function layoutSummary(): string {
  const ws = store.activeWorkspaceId();
  const sid = store.activeServerId();
  if (!ws || !sid) return "none";
  const layout = getDockLayout(ws, sid);
  if (!layout) return "empty";
  const centerGroups = tabGroups({ center: layout.center }).map((g) => g.panels.join(","));
  const rightGroups =
    layout.right && (layout.right.open ?? true)
      ? tabGroups({ center: layout.right.layout }).map((g) => g.panels.join(","))
      : [];
  const axis = layout.center.type === "split" ? layout.center.axis : "tabs";
  return `scope=${sid}/${ws}|axis=${axis}|center=${centerGroups.join(";")}|right=${rightGroups.join(";")}`;
}

function stripSummary(): string {
  const ws = store.activeWorkspaceId();
  const sid = store.activeServerId();
  if (!ws || !sid) return "strip=";
  const geom = getStripGeometrySnapshot(ws, sid);
  const stripState = geom
    ? geom.groups
        .map(
          (g) =>
            `${g.activeId ?? ""}:L${g.hasMoreLeft ? 1 : 0}R${g.hasMoreRight ? 1 : 0}:FL${g.fadedLeftIds.length}FR${g.fadedRightIds.length}:C${g.corners?.squareLeft ? "S" : "R"}${g.corners?.squareRight ? "S" : "R"}`,
        )
        .join(";")
    : "";
  return `strip=${stripState}`;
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
                {/* Invisible test readout + quick scope switcher buttons (test-only). */}
                <View class="flex-row items-center gap-1 px-2 py-0.5">
                  <View
                    role="button"
                    class="shrink-0"
                    accessibilityLabel="switch-host-a-git"
                    onPress={() => store.selectWorkspace(HOST_A, WKS_SHARED)}
                  >
                    <Text class="text-[10px]">A-git</Text>
                  </View>
                  <View
                    role="button"
                    class="shrink-0"
                    accessibilityLabel="switch-host-a-plain"
                    onPress={() => store.selectWorkspace(HOST_A, "wks-plain")}
                  >
                    <Text class="text-[10px]">A-plain</Text>
                  </View>
                  <View
                    role="button"
                    class="shrink-0"
                    accessibilityLabel="switch-host-b-same-id"
                    onPress={() => store.selectWorkspace(HOST_B, WKS_SHARED)}
                  >
                    <Text class="text-[10px]">B-same</Text>
                  </View>
                  <Text testID="wm-strip-summary" class="min-w-0 shrink text-[10px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {stripSummary()}
                  </Text>
                  <Text testID="wm-summary" class="min-w-0 shrink text-[10px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {layoutSummary()}
                  </Text>
                </View>
              </View>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
