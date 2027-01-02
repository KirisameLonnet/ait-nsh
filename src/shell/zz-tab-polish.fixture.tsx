// Temporary visual-verification fixture for items 8, 9, 10, 11 (deleted after shots).

import { mount, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  PanelRegistryContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { createShellActions, ShellContext } from "./actions";
import { DesktopShell } from "./DesktopShell";
import { registerAllPanels } from "./register-panels";
import { resetDockLayoutMemory } from "./state";

initThemeBus(BUILTIN_THEME_PRESETS);
resetDockLayoutMemory();

const store = createMockAitStore();
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const registry = registerAllPanels(createPanelRegistry());
const shell = createShellActions(store, daemon, registry, () => "desktop");

const HOST = "host-local";
const WKS = "wks-foundation";

void Storage.getItem("zz.seedPanels").then((raw) => {
  if (!raw) return;
  try {
    const items = JSON.parse(raw) as {
      readonly kind: "agent" | "files" | "changes_tree" | "pull_request";
      readonly id?: string;
      readonly title?: string;
      readonly providerId?: string;
      readonly zone?: "center" | "right" | "bottom";
    }[];
    for (const item of items) {
      if (item.kind === "agent") {
        const agentId = item.id ?? "seeded-agent";
        store.upsertAgent({
          id: agentId,
          serverId: HOST,
          workspaceId: WKS,
          title: item.title ?? agentId,
          providerId: item.providerId ?? "claude",
          modelId: "sonnet",
          modeId: "default",
          subagents: [],
          status: "idle",
          unread: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        store.openWorkspaceTarget({ kind: "agent", agentId }, item.zone ?? "center", {
          serverId: HOST,
          workspaceId: WKS,
        });
      } else {
        store.openWorkspaceTarget({ kind: item.kind }, item.zone ?? "center", {
          serverId: HOST,
          workspaceId: WKS,
        });
      }
    }
  } catch {
    // ignore
  }
});

// Strong two-color gradient base to expose any notch, seam, or painted solid-color fade.
const GRADIENT_BASE = {
  backgroundColor: "transparent",
  backgroundImage: "linear-gradient(135deg, #e11d48 0%, #0284c7 100%)",
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <CommandRegistryContext.Provider value={commands}>
            <PanelRegistryContext.Provider value={registry}>
              <ShellContext.Provider value={shell}>
                <View class="min-h-0 flex-1">
                  <DesktopShell backdropStyle={GRADIENT_BASE} />
                </View>
              </ShellContext.Provider>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
