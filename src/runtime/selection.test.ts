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
  /** Every request with the Host it went to. */
  const routed: { serverId: string; method: string; params: unknown }[] = [];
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
        request: (...args: Parameters<typeof session.request>) => {
          routed.push({ serverId, method: args[0], params: args[1] });
          return session.request(...args);
        },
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
  // `w1` on both Hosts, so an agent can be asked of either.
  const w1 = sampleTree.workspaces[0]!;
  const tree = { ...sampleTree, workspaces: [w1, { ...w1, key: "s2/w1", serverId: "s2" }] };
  const daemon = createDaemonClient({ core, tree: () => tree, activeServerId: state.activeServerId });
  return {
    store: state.store,
    daemon,
    routed,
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
  test("stays the open workspace's when another Host arrives first and the list is rebuilt", async () => {
    const app = await start([]);
    app.store.selectWorkspace("s1", "s1/w1");
    app.list([view("s2")]);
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

  test("keeps an offline relay Host listed and leaves its workspace selected", async () => {
    const app = await start([view("s1"), view("s2")]);
    app.store.selectWorkspace("s1", "s1/w1");
    app.list([view("s1", "offline"), view("s2")]);
    expect(app.store.activeWorkspaceId()).toBe("s1/w1");
    expect(app.store.activeServerId()).toBe("s1");
    expect(app.store.hostSnapshot("s1")?.status).toBe("offline");
    expect(app.store.hosts().find((h) => h.id === "s1")?.preferredKind).toBe("accountRelay");
    expect(await app.creates()).toBe("s1");
  });

  test("clears selection when the open workspace's Host disappears from the pushed list", async () => {
    const app = await start([view("s1"), view("s2")]);
    app.store.selectWorkspace("s1", "s1/w1");
    app.list([view("s2")]);
    expect(app.store.activeWorkspaceId()).toBe(null);
    expect(app.store.activeServerId()).toBe("s2");
    expect(app.saved.get("ait.selection")).toBe("null");
    expect(await app.creates()).toBe("s2");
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

  test("routes label operations to the explicit serverId even when another Host is active", async () => {
    const app = await start([view("s1"), view("s2")]);
    app.store.selectWorkspace("s1", "s1/w1");
    const created = app.store.createLabel({ name: "ops", colorToken: "chart-1" }, "s2");
    expect(created.id).toBe("s2/ops");
    expect(app.store.labels("s2").map((l) => l.name)).toContain("ops");
    expect(app.store.labels("s1").map((l) => l.name)).not.toContain("ops");

    app.routed.length = 0;
    app.store.updateLabel(created.id, { name: "infra" }, "s2");
    await settle();
    expect(app.routed.find((c) => c.method === "workspace.label.update.request")).toEqual({
      serverId: "s2",
      method: "workspace.label.update.request",
      params: { name: "ops", newName: "infra", color: undefined },
    });
    expect(app.store.labels("s2").map((l) => l.id)).toContain("s2/infra");

    app.routed.length = 0;
    app.store.deleteLabel("s2/infra", "s2");
    await settle();
    expect(app.routed.find((c) => c.method === "workspace.label.delete.request")).toEqual({
      serverId: "s2",
      method: "workspace.label.delete.request",
      params: { name: "infra" },
    });
  });

  test("importSession rejects a workspace belonging to another Host and keys bare workspace ids", async () => {
    const app = await start([view("s1"), view("s2")]);
    app.store.selectWorkspace("s1", "s1/w1");
    await expect(
      app.daemon.forServer("s1").importSession({
        providerId: "codex",
        providerHandleId: "h1",
        workspaceId: "s2/w2",
      }),
    ).rejects.toThrow("does not belong to Host s1");

    app.routed.length = 0;
    const imported = await app.daemon.forServer("s2").importSession({
      providerId: "codex",
      providerHandleId: "h2",
      workspaceId: "w2",
    });
    expect(app.routed.find((c) => c.method === "agent.import.request")).toEqual({
      serverId: "s2",
      method: "agent.import.request",
      params: {
        providerId: "codex",
        providerHandleId: "h2",
        sessionId: undefined,
        cwd: undefined,
        workspaceId: "w2",
      },
    });
    expect(imported.serverId).toBe("s2");
    expect(imported.workspaceId).toBe("s2/w2");
  });
});
