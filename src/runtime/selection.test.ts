// Which Host is in use: an open workspace decides it, and a Host that is late or away is not
// swapped for another.

import type { HostView } from "ait-client-core";
import { describe, expect, test } from "nsh/test";

import { createDaemonClient } from "./daemon";
import type { CorePort } from "./host";
import { createAitStore } from "./store";
import { recordingCore, sampleTree, settle } from "./testing";

const view = (serverId: string, status: HostView["status"] = "online") =>
  ({ serverId, label: serverId, status, connections: [], features: [], isLocal: false, error: null }) as unknown as HostView;

/** A store whose Host list the test moves, and a daemon port that notes which Host it asks. */
async function start(first: HostView[], selection?: { serverId: string; workspaceId: string }) {
  const recorder = recordingCore();
  let hosts = first;
  let push = () => {};
  const asked: string[] = [];
  const core: CorePort = {
    ...recorder.core,
    hosts: () => hosts,
    onHosts: (listener) => {
      push = () => listener(hosts);
      return () => {};
    },
    addHost: async () => {
      hosts = [...hosts, view("s2")];
      return view("s2");
    },
    removeHost: async (serverId: string) => {
      hosts = hosts.filter((one) => one.serverId !== serverId);
    },
    host: (serverId: string) => {
      const session = recorder.core.host(serverId);
      return {
        ...session,
        createAgent: (params: Parameters<typeof session.createAgent>[0]) => {
          asked.push(serverId);
          return session.createAgent(params);
        },
      } as typeof session;
    },
  };
  const saved = new Map<string, string>();
  if (selection) saved.set("ait.selection", JSON.stringify(selection));
  const state = createAitStore({
    core,
    storage: {
      getItem: async (name) => saved.get(name) ?? null,
      setItem: async (name, value) => void saved.set(name, value),
    },
  });
  state.connect();
  await state.restore();
  state.started();
  const daemon = createDaemonClient({ core, tree: () => sampleTree, activeServerId: state.activeServerId });
  return {
    store: state.store,
    saved,
    list(next: HostView[]) {
      hosts = next;
      push();
    },
    /** The Host an agent created now, naming none, is asked of. */
    async creates() {
      asked.length = 0;
      // A bare id: the Host is the one in use.
      await daemon.createAgent("w1", { providerId: "codex" }).catch(() => {});
      return asked.at(-1);
    },
  };
}

const at = { serverId: "s1", workspaceId: "s1/w1" };

describe("the Host in use", () => {
  test("stays the open workspace's when the list is rebuilt in another order", async () => {
    const app = await start([view("s1")]);
    app.store.selectWorkspace("s1", "s1/w1");
    app.list([view("s2"), view("s1")]);
    expect(app.store.activeServerId()).toBe("s1");
    expect(await app.creates()).toBe("s1");
  });

  test("is the restored one before its Host is listed, and shows as offline", async () => {
    const app = await start([view("s2")], at);
    expect(app.store.activeServerId()).toBe("s1");
    expect(app.store.hostSnapshot("s1")?.status).toBe("offline");
    app.list([view("s2"), view("s1")]);
    expect(app.store.activeServerId()).toBe("s1");
    expect(app.store.activeWorkspaceId()).toBe("s1/w1");
    expect(await app.creates()).toBe("s1");
  });

  test("is not changed by adding a Host while a workspace is open", async () => {
    const app = await start([view("s1")]);
    app.store.selectWorkspace("s1", "s1/w1");
    await app.store.addHost({
      id: "",
      name: "two",
      endpoints: [{ id: "", kind: "directTcp", host: "two", port: 1 }],
    } as never);
    expect(app.store.activeServerId()).toBe("s1");
    expect(await app.creates()).toBe("s1");
  });

  test("leaves with its workspace when it is removed", async () => {
    const app = await start([view("s1"), view("s2")]);
    app.store.selectWorkspace("s1", "s1/w1");
    app.store.removeHost("s1");
    await settle();
    expect(app.store.activeWorkspaceId()).toBe(null);
    expect(app.store.activeServerId()).toBe("s2");
    expect(app.saved.get("ait.selection")).toBe("null");
  });

  test("goes with a Host picked by hand, which leaves the workspace", async () => {
    const app = await start([view("s1"), view("s2")]);
    app.store.selectWorkspace("s1", "s1/w1");
    app.store.selectHost("s2");
    expect(app.store.activeServerId()).toBe("s2");
    expect(app.store.activeWorkspaceId()).toBe(null);
  });
});
