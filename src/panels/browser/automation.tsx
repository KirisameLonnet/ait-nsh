// Lets the agents of each Host drive the browser tabs of this window, and keeps the pages of the
// tabs that are not on screen.

import type { AutomationTab, TabRequest } from "ait-browser-bridge";
import { cleanup, computed, effect, signal, untracked, View } from "nsh";

import { AitStoreContext, type AitStorePort, type OpenWorkspacePanel } from "@/contracts";
import { bareId } from "@/runtime/keys";

import { bridgePort, BrowserAutomation } from "./bridge";
import { BrowserPanel } from "./BrowserPanel";
import {
  automationId,
  browserTab,
  browserView,
  isShown,
  keepResident,
  nextLoad,
  residentTabs,
  updateBrowserTab,
} from "./tabs";

const HOST_KIND = "ait-nsh-desktop";

type Automation = InstanceType<typeof BrowserAutomation>;

const automations = signal<Readonly<Record<string, Automation>>>({});

/** The automation of a Host, for the panels that show its pages. */
export const browserAutomation = (serverId: string): Automation | undefined => automations()[serverId];

interface Tab {
  browserId: string;
  panel: OpenWorkspacePanel;
}

/** Every browser tab open on a Host, in every workspace. */
function tabsOf(store: AitStorePort, serverId: string): Tab[] {
  return store
    .workspaces()
    .filter((workspace) => workspace.serverId === serverId)
    .flatMap((workspace) => store.openPanels(workspace.id, serverId))
    .flatMap((panel) =>
      panel.target.kind === "browser" ? [{ browserId: panel.target.browserId, panel }] : [],
    );
}

function describeTabs(store: AitStorePort, serverId: string): AutomationTab[] {
  return tabsOf(store, serverId).map(({ browserId, panel }) => {
    const state = browserTab(browserId);
    return {
      browserId: automationId(browserId),
      workspaceId: bareId(panel.workspaceId),
      url: state.url,
      title: state.title,
      active:
        store.activeWorkspaceId() === panel.workspaceId &&
        store.activePanelId(panel.workspaceId, serverId) === panel.panelId,
      loading: state.loading,
      canGoBack: state.canGoBack,
      canGoForward: state.canGoForward,
    };
  });
}

/** Does what a command needs of a tab; `open` answers with the new tab's id. */
export async function performTabOperation(
  store: AitStorePort,
  serverId: string,
  { browserId: asked, operation }: TabRequest,
  published: () => void = () => {},
): Promise<string> {
  if (operation.type === "open") {
    const workspace = store
      .workspaces()
      .find(
        (one) =>
          one.serverId === serverId &&
          (operation.workspaceId == null
            ? one.id === store.activeWorkspaceId()
            : bareId(one.id) === operation.workspaceId),
      );
    if (!workspace) throw new Error("This window does not show that workspace.");
    const browserId = crypto.randomUUID();
    const url = operation.url ?? "about:blank";
    updateBrowserTab(browserId, { url, loading: operation.url != null });
    const loaded = operation.url == null ? undefined : nextLoad(browserId);
    keepResident(browserId, true);
    store.openWorkspaceTarget({ kind: "browser", browserId }, "center", {
      serverId,
      workspaceId: workspace.id,
      background: true,
    });
    published();
    await browserView(browserId);
    await loaded;
    return browserId;
  }

  const tab = tabsOf(store, serverId).find((one) => automationId(one.browserId) === asked);
  if (!tab) throw new Error(`No browser tab ${asked}.`);
  const { browserId, panel } = tab;
  if (operation.type === "close") {
    keepResident(browserId, false);
    store.closeWorkspacePanel(panel.workspaceId, panel.panelId, serverId);
    published();
    return "";
  }
  if (!isShown(browserId)) keepResident(browserId, true);
  const view = await browserView(browserId);
  const web = view.web();
  if (!web) throw new Error("The tab has no web view.");
  switch (operation.type) {
    case "navigate":
      view.navigate(bridgePort().displayUrl(operation.src));
      break;
    case "back":
      web.goBack();
      break;
    case "forward":
      web.goForward();
      break;
    case "reload":
      web.reload();
      break;
    case "run":
      web.injectJavaScript(operation.script);
      break;
    case "click":
      web.sendInput({ type: "click", x: operation.x, y: operation.y });
      break;
    case "text":
      web.sendInput({ type: "text", text: operation.text });
      break;
    case "key":
      web.sendInput({ type: "key", key: operation.key as "Enter" });
      break;
    case "resize":
      updateBrowserTab(browserId, { size: { width: operation.width, height: operation.height } });
      break;
    case "cursor":
      break;
  }
  return "";
}

/** One registration at a Host, for as long as the Host is known. */
function HostAutomation(props: { serverId: string }) {
  const store = AitStoreContext();
  const serverId = untracked(() => props.serverId);
  let automation: Automation | undefined;
  const publish = () => automation?.setTabs(untracked(() => describeTabs(store, serverId)));
  // The extension awaits what `perform` returns, though its declaration says `string`.
  const perform = ((request: TabRequest) =>
    performTabOperation(store, serverId, request, publish)) as unknown as (request: TabRequest) => string;
  try {
    automation = new BrowserAutomation({ serverId, hostKind: HOST_KIND }, perform);
  } catch (error) {
    console.warn(`No browser automation for ${serverId}: ${String(error)}`);
    return null;
  }
  const made = automation;
  automations.update((map) => ({ ...map, [serverId]: made }));
  effect(() => {
    made.setTabs(describeTabs(store, serverId));
  });
  cleanup(() => {
    made.close();
    automations.update((map) => {
      const next = { ...map };
      delete next[serverId];
      return next;
    });
  });
  return null;
}

/** Mounted once, beside the shell. */
export function BrowserResidency() {
  const store = AitStoreContext();
  const serverIds = computed(() => store.hosts().map((host) => host.id));
  const hidden = computed(() =>
    store
      .hosts()
      .flatMap((host) => tabsOf(store, host.id))
      .filter((tab) => residentTabs().includes(tab.browserId) && !isShown(tab.browserId)),
  );
  return (
    <View
      class="pointer-events-none"
      style={{ position: "absolute", left: -20000, top: 0, width: 1280, height: 800 }}
    >
      <Each of={serverIds()} key={(id) => id}>
        {(id) => <HostAutomation serverId={id()} />}
      </Each>
      <Each of={hidden()} key={(tab) => tab.browserId}>
        {(tab) => (
          <View class="h-full w-full">
            <BrowserPanel
              resident
              browserId={tab().browserId}
              ctx={{
                serverId: tab().panel.serverId,
                workspaceId: tab().panel.workspaceId,
                panelId: tab().panel.panelId,
                target: tab().panel.target,
                openTarget: () => {},
                closeSelf: () => {},
              }}
            />
          </View>
        )}
      </Each>
    </View>
  );
}
