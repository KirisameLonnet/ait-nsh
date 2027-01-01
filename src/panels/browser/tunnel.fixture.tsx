// A browser tab of a remote Host against a bridge that fails, then forwards.

import { mount, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import { type BridgePort, setBridgePort } from "./bridge";
import { BrowserPanel } from "./BrowserPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
store.upsertHost({ id: "remote", name: "Remote", isLocal: false, preferredKind: "remoteSsh", endpoints: [] });

let attempts = 0;
setBridgePort({
  resolve: async (_serverId, url) => {
    attempts += 1;
    if (attempts === 1) throw new Error("the host refused the tunnel");
    return { src: url.replace("localhost:3000", "127.0.0.1:59999"), allowOrigin: null, display: url, forwarded: true };
  },
  displayUrl: (url) => url.replace("127.0.0.1:59999", "localhost:3000"),
  // A forward that stays up.
  forward: async () =>
    ({ view: () => ({ state: "listening" }), onChange: () => () => {} }) as unknown as Awaited<
      ReturnType<BridgePort["forward"]>
    >,
});

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={createMockDaemonClient()}>
      <View class="flex-1 bg-background">
        <BrowserPanel
          ctx={{
            serverId: "remote",
            workspaceId: "w",
            panelId: "p",
            target: { kind: "browser", browserId: "t" },
            openTarget: () => {},
            closeSelf: () => {},
          }}
          browserId="t"
          initialUrl="http://localhost:3000/app"
        />
      </View>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
