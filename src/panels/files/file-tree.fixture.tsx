// Headless fixture for FileTreePanel disconnect/reconnect behavior.

import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type FileNodeEntry,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { FileTreePanel } from "./FileTreePanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const ENTRIES: readonly FileNodeEntry[] = [
  { path: "apps", name: "apps", isDir: true },
  { path: "docs", name: "docs", isDir: true },
  { path: "nsh.json", name: "nsh.json", isDir: false, size: 640 },
];

const disconnectedSig = signal(false);
const hostStatusSig = signal<"online" | "offline">("online");

const base = createMockAitStore();
const baseWorkspace = base.workspaces()[0]!;
const store = {
  ...base,
  workspaces: () => [
    {
      ...baseWorkspace,
      id: "w1",
      serverId: "s1",
      projectId: "p1",
      title: "demo-workspace",
      path: "/workspace/demo",
      branch: "main",
      archived: false,
    },
  ],
  hostSnapshot: () => ({
    serverId: "s1",
    status: hostStatusSig(),
    features: {} as never,
  }),
};

const daemon = {
  ...createMockDaemonClient(),
  async listDirectory(_workspaceId: string, dirPath: string) {
    if (disconnectedSig()) {
      throw Object.assign(
        new Error("Daemon connection closed (1006): Hub session closed (1006)."),
        { code: "core_connection_lost" },
      );
    }
    return dirPath === "" ? ENTRIES : [];
  },
};

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <View class="flex-1 flex-col bg-background">
        <View class="flex-row gap-2 p-1">
          <View
            role="button"
            testID="trigger-disconnect"
            onPress={() => {
              disconnectedSig.set(true);
              hostStatusSig.set("offline");
            }}
          >
            <Text class="text-xs">disconnect</Text>
          </View>
          <View
            role="button"
            testID="trigger-reconnect"
            onPress={() => {
              disconnectedSig.set(false);
              hostStatusSig.set("online");
            }}
          >
            <Text class="text-xs">reconnect</Text>
          </View>
        </View>
        <View class="flex-1 min-h-0">
          <FileTreePanel
            ctx={{
              serverId: "s1",
              workspaceId: "w1",
              panelId: "files-1",
              target: { kind: "files" },
              openTarget: () => {},
              closeSelf: () => {},
            }}
          />
        </View>
      </View>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
