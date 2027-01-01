// Fixture for ADR-005 remote loopback browser interception tests.
import { mount, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type PanelRenderContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import { setBrowserUrlRewriter } from "./BrowserBridge";
import { BrowserPanel } from "./BrowserPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
store.upsertHost({
  id: "host-remote-ssh",
  name: "Remote Dev Box",
  isLocal: false,
  preferredKind: "remoteSsh",
  endpoints: [{ id: "ep-ssh", kind: "remoteSsh", label: "ssh://devbox", active: true }],
});

const daemon = createMockDaemonClient();
let rewriterMode: "none" | "error" | "tunnel" = "none";

setBrowserUrlRewriter((ctx) => {
  if (rewriterMode === "none") return null;
  if (rewriterMode === "error") throw new Error("SSH tunnel port forward refused");
  return {
    physicalUrl: ctx.url.replace("http://localhost:3000", "http://127.0.0.1:59999"),
    logicalUrl: ctx.url,
    tunneled: true,
    tunnelLabel: "Tunnel :3000",
  };
});

const ctx: PanelRenderContext = {
  serverId: "host-remote-ssh",
  workspaceId: "wks-foundation",
  panelId: "panel-browser-remote",
  target: { kind: "browser", browserId: "br-remote" },
  openTarget: () => {},
  closeSelf: () => {},
};

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <View class="flex-1 bg-background">
        <View
          role="button"
          accessibilityLabel="Set tunnel error"
          onPress={() => {
            rewriterMode = "error";
          }}
          class="h-2 w-2"
        />
        <View
          role="button"
          accessibilityLabel="Enable tunnel"
          onPress={() => {
            rewriterMode = "tunnel";
          }}
          class="h-2 w-2"
        />
        <BrowserPanel ctx={ctx} browserId="br-remote" initialUrl="http://localhost:3000/app" />
      </View>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
