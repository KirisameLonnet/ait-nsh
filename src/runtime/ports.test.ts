import { describe, expect, test } from "nsh/test";

import { createBotPort } from "./bots";
import { createDaemonClient } from "./daemon";
import { createAitStore } from "./store";
import { exerciseBots, exerciseDaemon, exerciseStore, recordingCore, sampleTree, settle } from "./testing";

const storage = () => {
  const saved = new Map<string, string>();
  return {
    saved,
    getItem: async (name: string) => saved.get(name) ?? null,
    setItem: async (name: string, value: string) => void saved.set(name, value),
  };
};

describe("action port", () => {
  test("every method sends what the Host expects", async () => {
    const { core, sent, calls } = recordingCore();
    const client = createDaemonClient({ core, tree: () => sampleTree, activeServerId: () => "s1" });
    const used = await exerciseDaemon(client);
    expect(Object.keys(client).filter((name) => !used.has(name))).toEqual([]);
    const of = (method: string) => sent.filter((one) => one.method === method).map((one) => one.params);
    expect(of("agent.update.request")).toEqual([{ agentId: "a1", name: "Name" }]);
    expect(of("agent.side_question.cancel.request")).toEqual([{ agentId: "a1", recordId: "r1" }]);
    expect(of("provider.snapshot.refresh.request")).toEqual([{ providers: ["codex"] }]);
    expect(of("workspace.notepad.get.request")).toEqual([{ workspaceId: "w1" }]);
    expect(of("checkout.branch.suggestions.request")).toEqual([{ cwd: "/repo", query: "ma", limit: 5 }]);
    expect(of("directory.suggestions.request")).toContainEqual({
      query: "/re",
      limit: 5,
      includeFiles: false,
      includeDirectories: true,
    });
    expect(of("terminal.create.request")).toEqual([{ cwd: "/repo", workspaceId: "w1" }]);
    expect(of("checkout.discard_changes.request")).toEqual([{ cwd: "/repo", paths: ["a.txt"] }]);
    expect(of("fs.file.write.request")[0]).toMatchObject({ expectedModifiedAt: "2026-01-01T00:00:00.000Z" });
    expect(of("fs.entry.rename.request")).toEqual([{ cwd: "/repo", path: "dir/new.txt", name: "other.txt" }]);
    expect(of("agent.timeline.list_prompts.request")).toEqual([{ agentId: "a1" }]);
    expect(of("agent.timeline.export.request")).toEqual([
      { agentId: "a1", format: "markdown", scope: "conversation" },
    ]);
    expect(of("agent.timeline.export.cancel.request")).toEqual([
      { agentId: "a1", token: "tok-exp" },
    ]);
    expect(of("agent.history.get.request")).toEqual([
      { search: "hi", sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 20 } },
    ]);
    expect(calls).toContain("revealPrompt:epoch-1:1");
    expect(calls).toContain("rewind:msg1:both");
    expect(calls).toContain("answerPermission:perm:yes");
    expect(calls).toContain("dismissQuestion:perm");
    expect(calls).toContain('answerQuestion:[{"name":"q","options":[1],"other":"else"}]');
    expect(calls).toContain("submit:queue");
  });
});

describe("store", () => {
  const connected = () => {
    const recorder = recordingCore();
    const saved = storage();
    const state = createAitStore({ core: recorder.core, storage: saved });
    state.started();
    return { ...recorder, ...state, saved };
  };

  test("settings open with no workspace selected, until one is", () => {
    const { store } = connected();
    store.openSettings();
    expect(store.openPanels("").map((panel) => panel.target.kind)).toEqual(["settings"]);
    store.selectWorkspace("s1", "s1/w1");
    expect(store.openPanels("")).toEqual([]);
  });

  test("app pages open with no workspace selected and replace each other", () => {
    const { store } = connected();
    store.openWorkspaceTarget({ kind: "files" });
    expect(store.openPanels("")).toEqual([]);
    for (const kind of ["taskboard", "sessions", "schedule", "bots"] as const) {
      store.openWorkspaceTarget({ kind });
      expect(store.openPanels("").map((panel) => panel.target.kind)).toEqual([kind]);
    }
    store.selectWorkspace("s1", "s1/w1");
    expect(store.openPanels("")).toEqual([]);
  });

  test("mutations send bare ids", async () => {
    const { store, sent } = connected();
    await exerciseStore(store);
    const of = (method: string) => sent.filter((one) => one.method === method).map((one) => one.params);
    expect(of("workspace.pin.set.request")).toEqual([{ workspaceId: "w1", pinned: true }]);
    expect(of("workspace.title.set.request")).toEqual([{ workspaceId: "w1", title: "Renamed" }]);
    expect(store.actionError?.()).toBeNull();
  });

  test("loading, ready and offline differ from empty", async () => {
    const { store, core } = connected();
    expect(store.schedules("s1")).toEqual([]);
    expect(store.resourceState?.("schedules", "s1")).toEqual({ status: "loading" });
    await settle();
    expect(store.resourceState?.("schedules", "s1")).toEqual({ status: "ready" });
    const gone = createAitStore({ core: { ...core, hosts: () => [] }, storage: storage() });
    gone.started();
    gone.store.schedules("s1");
    await settle();
    expect(gone.store.resourceState?.("schedules", "s1")).toEqual({ status: "offline" });
  });

  test("a changed schedule shows at once, then as the Host tells it", async () => {
    const recorder = recordingCore();
    let status = "active";
    const row = () => ({ id: "x", name: "Once", prompt: "go", status, cadence: { type: "once", at: "2030-01-01T00:00:00Z" } });
    const core = {
      ...recorder.core,
      host: (id: string) => ({
        ...recorder.core.host(id),
        request: async (method: string, params: never) =>
          method === "schedule.list.request" ? { schedules: [row()] } : recorder.core.host(id).request(method, params),
      }),
    } as typeof recorder.core;
    const { store, started } = createAitStore({ core, storage: storage() });
    started();
    store.schedules("s1");
    await settle();
    const before = store.schedules("s1")[0]!;
    expect(before.status).toBe("upcoming");
    // Its run ends meanwhile: the copy of the change must not hide that.
    status = "completed";
    store.upsertSchedule({ ...before, name: "Renamed" });
    expect(store.schedules("s1")[0]?.name).toBe("Renamed");
    await settle();
    expect(store.schedules("s1")[0]).toMatchObject({ name: "Once", status: "completed" });
    store.removeSchedule(before.id);
    expect(store.schedules("s1")).toEqual([]);
  });

  test("a row keeps its identity until the core changes it", () => {
    const { store } = connected();
    expect(store.workspaces()[0] === store.workspaces()[0]).toBe(true);
    expect(store.agentById("s1/a1")?.serverId).toBe("s1");
    expect(store.hosts()[0]?.id).toBe("s1");
  });

  test("panels and selection are this device's own", async () => {
    const { store, saved } = connected();
    store.selectWorkspace("s1", "s1/w1");
    store.openWorkspaceTarget({ kind: "files" });
    expect(store.openPanels("s1/w1").map((one) => one.panelId)).toEqual(["panel-files"]);
    expect(store.activePanelId("s1/w1")).toBe("panel-files");
    await settle();
    expect(saved.saved.get("ait.selection")).toBe('{"serverId":"s1","workspaceId":"s1/w1"}');
  });
});

describe("bot port", () => {
  test("a workspace's Bot is addressed by its key and every method is called", async () => {
    const { core, sent } = recordingCore();
    const port = createBotPort(core);
    const used = await exerciseBots(port);
    expect([...used].sort()).toEqual(Object.keys(port).sort());
    expect(sent.find((one) => one.method === "bot.setup.request")?.params).toMatchObject({ workspaceId: "w1" });
    // Unchanged members are not sent.
    expect(Object.keys(sent.find((one) => one.method === "bot.channel.qq.connect.request")?.params ?? {})).not.toContain("allowedSenders");
  });
});
