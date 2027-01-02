// Fixture for verifying SidebarDialogs host scoping (Manage labels + Import session).

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type DaemonClientPort,
  type WorkspaceDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { setImportSessionTarget, setLabelManagerOpen } from "./state";
import { SidebarDialogs } from "./WorkspaceDialogs";

initThemeBus(BUILTIN_THEME_PRESETS);

const logSig = signal<readonly string[]>([]);
const record = (entry: string) => logSig.update((lines) => [...lines, entry]);

const mock = createMockAitStore();
const baseHost = mock.hosts()[0]!;
const ws1: WorkspaceDescriptor = {
  id: "s1/w1",
  serverId: "s1",
  projectId: "s1/p1",
  projectName: "p1",
  title: "W1",
  path: "/repo1",
  isolation: "local",
  status: "done",
  unread: false,
  pinned: false,
  updatedAt: 1,
  labelIds: ["s1/s1-only"],
};
const ws2: WorkspaceDescriptor = {
  id: "s2/w2",
  serverId: "s2",
  projectId: "s2/p2",
  projectName: "p2",
  title: "W2",
  path: "/repo2",
  isolation: "local",
  status: "done",
  unread: false,
  pinned: false,
  updatedAt: 2,
  labelIds: ["s2/s2-only"],
};

const activeServerSig = signal<string | null>("s1");
const activeWorkspaceSig = signal<string | null>("s1/w1");
const labelsByServer = signal<Record<string, { id: string; name: string; colorToken: "chart-1" | "chart-2" }[]>>({
  s1: [{ id: "s1/s1-only", name: "s1-only", colorToken: "chart-1" }],
  s2: [{ id: "s2/s2-only", name: "s2-only", colorToken: "chart-2" }],
});

const store = {
  ...mock,
  hosts: () => [
    { ...baseHost, id: "s1", name: "Host One", isLocal: false },
    { ...baseHost, id: "s2", name: "Host Two", isLocal: false },
  ],
  workspaces: () => [ws1, ws2],
  workspaceById: (id: string) => (id === "s1/w1" ? ws1 : id === "s2/w2" ? ws2 : undefined),
  activeServerId: () => activeServerSig(),
  activeWorkspaceId: () => activeWorkspaceSig(),
  activeWorkspace: () => (activeWorkspaceSig() === "s1/w1" ? ws1 : activeWorkspaceSig() === "s2/w2" ? ws2 : undefined),
  selectWorkspace: (serverId: string, workspaceId: string) => {
    activeServerSig.set(serverId);
    activeWorkspaceSig.set(workspaceId);
  },
  labels: (serverId?: string) => {
    const sid = serverId ?? activeServerSig() ?? "s1";
    return labelsByServer()[sid] ?? [];
  },
  createLabel: (label: { name: string; colorToken: "chart-1" | "chart-2" }, serverId?: string) => {
    const sid = serverId ?? activeServerSig() ?? "s1";
    record(`createLabel:${sid}:${label.name}`);
    const created = { ...label, id: `${sid}/${label.name}` };
    labelsByServer.update((map) => ({ ...map, [sid]: [...(map[sid] ?? []), created] }));
    return created;
  },
  updateLabel: (labelId: string, patch: { name?: string; colorToken?: "chart-1" | "chart-2" }, serverId?: string) => {
    const sid = serverId ?? activeServerSig() ?? "s1";
    record(`updateLabel:${sid}:${labelId}`);
    labelsByServer.update((map) => ({
      ...map,
      [sid]: (map[sid] ?? []).map((one) => (one.id === labelId ? { ...one, ...patch } : one)),
    }));
  },
  deleteLabel: (labelId: string, serverId?: string) => {
    const sid = serverId ?? activeServerSig() ?? "s1";
    record(`deleteLabel:${sid}:${labelId}`);
    labelsByServer.update((map) => ({
      ...map,
      [sid]: (map[sid] ?? []).filter((one) => one.id !== labelId),
    }));
  },
};

// An open dialog covers the buttons, so the test arms the switch and listing sessions makes it.
let switchOnList = false;

const baseDaemon = createMockDaemonClient();
function scopedDaemon(scope?: string): DaemonClientPort {
  const srv = () => scope ?? activeServerSig() ?? "s1";
  return {
    ...baseDaemon,
    forServer: (serverId) => scopedDaemon(serverId),
    listImportableSessions: async (opts) => {
      const sid = srv();
      record(`listImport:${sid}:${opts?.cwd ?? "none"}`);
      if (switchOnList) {
        switchOnList = false;
        queueMicrotask(() => store.selectWorkspace("s2", "s2/w2"));
      }
      return {
        entries: [
          {
            providerId: "codex",
            providerHandleId: `${sid}-h1`,
            cwd: opts?.cwd ?? "/repo1",
            title: `${sid.toUpperCase()} Session`,
            updatedAt: 1,
          },
        ],
      };
    },
    importSession: async (input) => {
      const sid = srv();
      record(`importSession:${sid}:${input.workspaceId ?? "none"}`);
      return {
        id: `${sid}/a1`,
        serverId: sid,
        workspaceId: input.workspaceId ?? `${sid}/w1`,
        title: "Imported",
        status: "idle",
        providerId: input.providerId,
        modelId: "m1",
        modeId: "default",
        unread: false,
        subagents: [],
        createdAt: 1,
        updatedAt: 1,
      };
    },
  };
}

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={scopedDaemon()}>
          <View class="flex-1 gap-2 bg-background p-4">
            <View class="flex-row flex-wrap gap-2">
              <Button size="sm" onPress={() => setLabelManagerOpen(true, "s2")}>
                Open s2 labels
              </Button>
              <Button size="sm" onPress={() => setImportSessionTarget({})}>
                Open import active
              </Button>
              <Button size="sm" onPress={() => setImportSessionTarget({ serverId: "s1" })}>
                Open import s1 only
              </Button>
              <Button size="sm" onPress={() => store.selectWorkspace("s2", "s2/w2")}>
                Select s2/w2
              </Button>
              <Button size="sm" onPress={() => (switchOnList = true)}>
                Switch on list
              </Button>
              <Button size="sm" onPress={() => store.selectWorkspace("s1", "s1/w1")}>
                Select s1/w1
              </Button>
            </View>
            <Text>{`active:${activeWorkspaceSig()}`}</Text>
            <Text accessibilityLabel="log">{logSig().join("\n")}</Text>
            <SidebarDialogs />
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
