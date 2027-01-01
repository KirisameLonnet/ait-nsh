// Test entry: the terminal panel on the in-memory ports, and a Mermaid block beside it.

import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type PanelRenderContext,
} from "@/contracts";
import { MermaidDiagram } from "@/stream/MermaidDiagram";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { TerminalPanel } from "./TerminalPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const daemon = createMockDaemonClient();
const workspaceId = store.workspaces()[0].id;
const context = {
  workspaceId,
  target: { kind: "terminal", terminalId: "main" },
} as unknown as PanelRenderContext;

const code = signal<string | null>(null);
const streaming = signal(false);
const show = (source: string, growing: boolean) => {
  streaming.set(growing);
  code.set(source);
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <View class="flex-1 bg-background">
            <Button onPress={() => show("flowchart LR\n  A-->B", false)}>diagram</Button>
            <Button onPress={() => show("flowchart LR\n  A-->B\n  B-->", true)}>unfinished</Button>
            <Button onPress={() => show("flowchart LR\n  A-->B\n  B-->", false)}>broken</Button>
            <Button onPress={() => show('flowchart LR\n  A@{ img: "https://x.invalid/a.png" }', false)}>unsafe</Button>
            <If when={code()} else={<TerminalPanel ctx={context} />}>
              {(source) => <MermaidDiagram code={source()} streaming={streaming()} />}
            </If>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
