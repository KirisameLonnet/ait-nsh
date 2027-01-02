import { mount, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type PanelRenderContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { BrowserPanel, setPendingBrowserAnnotation } from "./BrowserPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const ws = store.workspaces()[0]!;
const daemon = createMockDaemonClient();
const BROWSER_ID = "br-annotate-test";

setPendingBrowserAnnotation(BROWSER_ID, null);

const ctx: PanelRenderContext = {
  serverId: ws.serverId,
  workspaceId: ws.id,
  panelId: "panel-browser-annotate",
  target: { kind: "browser", browserId: BROWSER_ID },
  openTarget: () => {},
  closeSelf: () => {},
};

function AnnotateFixture() {
  const attached = () => store.composerAttachments("agent-foundation", ws.serverId);
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <View class="flex-1 flex-col bg-background">
          <View class="flex-row items-center gap-2 p-2">
            <Button
              size="sm"
              onPress={() =>
                setPendingBrowserAnnotation(BROWSER_ID, {
                  picked: {
                    selector: "button.checkout",
                    tagName: "button",
                    role: "button",
                    textExcerpt: "Checkout",
                    url: "https://example.com/cart",
                  },
                  targetId: "agent-foundation",
                  serverId: ws.serverId,
                  comment: "",
                })
              }
            >
              Simulate element pick
            </Button>
            <Text accessibilityLabel="attached-elements">
              {`attached:${attached()
                .map((a) => (a.kind === "browser_element" ? `${a.annotation.selector}|${a.annotation.note ?? ""}` : a.kind))
                .join(";")}`}
            </Text>
          </View>
          <BrowserPanel ctx={ctx} browserId={BROWSER_ID} initialUrl="https://example.com/cart" resident />
        </View>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <AnnotateFixture />);
