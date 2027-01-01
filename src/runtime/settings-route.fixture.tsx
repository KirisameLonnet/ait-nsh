// Test entry: what the runtime store does with settings in a window, where `horizontalSizeClass`
// answers for a wide one. Each case prints what it saw.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { createAitStore } from "./store";
import { recordingCore } from "./testing";

const lines = signal<readonly string[]>([]);
const say = (name: string, value: unknown) =>
  lines.update((all) => [...all, `${name} ${JSON.stringify(value)}`]);

const storage = (entries: Record<string, string> = {}) => {
  const saved = new Map(Object.entries(entries));
  return {
    getItem: async (name: string) => saved.get(name) ?? null,
    setItem: async (name: string, value: string) => void saved.set(name, value),
  };
};

async function run() {
  const first = createAitStore({ core: recordingCore().core, storage: storage() });
  first.started();
  const { store } = first;
  store.selectWorkspace("s1", "s1/w1");
  store.openWorkspaceTarget({ kind: "files" });
  const kinds = () => store.openPanels("s1/w1").map((panel) => panel.target.kind);
  const active = store.activePanelId("s1/w1");
  store.openSettings("usage", "s1");
  say("route", store.settingsRoute?.());
  say("kept", [kinds(), store.activePanelId("s1/w1") === active]);
  store.selectWorkspacePanel("s1/w1", active!);
  say("chosen", store.settingsRoute?.());
  store.openSettings();
  store.closeSettings?.();
  say("closed", [store.settingsRoute?.(), kinds()]);

  const tab = (workspaceId: string, kind: string) => ({
    panelId: `panel-${kind}`,
    workspaceId,
    serverId: "s1",
    zone: "center",
    target: { kind },
  });
  const old = createAitStore({
    core: recordingCore().core,
    storage: storage({
      "ait.workspaceLayout": JSON.stringify({
        panels: {
          "s1/w1": [tab("s1/w1", "files"), tab("s1/w1", "settings")],
          "s1/w2": [tab("s1/w2", "settings")],
        },
        active: { "s1/w1": "panel-settings", "s1/w2": "panel-settings" },
      }),
    }),
  });
  old.started();
  await old.restore();
  for (const id of ["s1/w1", "s1/w2"]) {
    say(`old ${id}`, [
      old.store.openPanels(id).map((panel) => panel.target.kind),
      old.store.activePanelId(id),
    ]);
  }
  say("done", true);
}

void run().catch((error: unknown) => say("failed", String(error)));

mount(() => (
  <Window id="main">
    {() => (
      <View>
        <Each of={lines()} key={(line) => line}>
          {(line) => <Text>{line()}</Text>}
        </Each>
      </View>
    )}
  </Window>
));
