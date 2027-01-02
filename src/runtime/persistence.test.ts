// What outlives the app: tabs and review comments come back; tabs of things that are gone close.

import type { TreeSnapshot } from "ait-client-core";
import { describe, expect, test } from "nsh/test";

import { APP_SCOPE } from "@/contracts";

import type { CorePort } from "./host";
import { createAitStore } from "./store";
import { recordingCore, sampleTree, settle } from "./testing";

const at = { serverId: "s1", workspaceId: "s1/w1" };

function memory() {
  const saved = new Map<string, string>();
  return {
    saved,
    getItem: async (name: string) => saved.get(name) ?? null,
    setItem: async (name: string, value: string) => void saved.set(name, value),
  };
}

/** A store on a Host whose tree the test moves. */
async function start(storage: ReturnType<typeof memory>, first: TreeSnapshot) {
  const recorder = recordingCore();
  let tree = first;
  let push = () => {};
  const core: CorePort = {
    ...recorder.core,
    tree: () => tree,
    onTree: (listener) => {
      push = () => listener({ baseRevision: -1 } as never);
      return () => {};
    },
  };
  const state = createAitStore({ core, storage });
  state.connect();
  await state.restore();
  state.started();
  return {
    ...state,
    move(next: TreeSnapshot) {
      tree = next;
      push();
    },
  };
}

const listed: TreeSnapshot = { ...sampleTree, listed: ["s1"] };
const kinds = (state: Awaited<ReturnType<typeof start>>) =>
  state.store.openPanels("s1/w1").map((one) => one.panelId);

describe("persistence", () => {
  test("tabs, the chosen one and review comments come back after a restart", async () => {
    const storage = memory();
    const before = await start(storage, listed);
    const { store } = before;
    store.openWorkspaceTarget({ kind: "agent", agentId: "s1/a1" }, "center", at);
    store.openWorkspaceTarget({ kind: "commit_diff", sha: "abc" }, "center", at);
    store.openWorkspaceTarget({ kind: "terminal", terminalId: "1700000000000" }, "bottom", at);
    store.openWorkspaceTarget({ kind: "files" }, "right", at);
    store.selectWorkspacePanel("s1/w1", "panel-agent:s1/a1");
    const draft = { id: "c1", path: "a.txt", line: 1, body: "why", compare: { mode: "uncommitted" } };
    store.addReviewCommentDraft("s1/w1", draft as never, "s1");
    const open = kinds(before);
    await settle();

    const after = await start(storage, listed);
    // The commit diff is gone, the new terminal is "the workspace's terminal".
    expect(kinds(after)).toHaveLength(open.length - 1);
    expect(after.store.openPanels("s1/w1").map((one) => one.target.kind)).toEqual(["agent", "terminal", "files"]);
    expect(after.store.openPanels("s1/w1")[1]!.target).toEqual({ kind: "terminal", terminalId: "main" });
    expect(after.store.activePanelId("s1/w1")).toBe("panel-agent:s1/a1");
    expect(after.store.reviewCommentDrafts("s1/w1").map((one) => one.body)).toEqual(["why"]);

    after.store.removeReviewCommentDraft("s1/w1", "c1");
    await settle();
    expect((await start(storage, listed)).store.reviewCommentDrafts("s1/w1")).toEqual([]);
  });

  test("tabs of a deleted agent or workspace close, once the Host was read", async () => {
    const storage = memory();
    const before = await start(storage, listed);
    before.store.openWorkspaceTarget({ kind: "agent", agentId: "s1/a1" }, "center", at);
    before.store.openWorkspaceTarget({ kind: "agent", agentId: "s1/gone" }, "center", at);
    before.store.openWorkspaceTarget({ kind: "files" }, "right", { serverId: "s1", workspaceId: "s1/deleted" });
    await settle();

    // Nothing is known of the Host yet: nothing closes.
    const after = await start(storage, { ...sampleTree, workspaces: [], agents: [], listed: [] });
    expect(kinds(after)).toHaveLength(2);
    after.move(listed);
    expect(kinds(after)).toEqual(["panel-agent:s1/a1"]);
    expect(after.store.activePanelId("s1/w1")).toBe("panel-agent:s1/a1");
    expect(after.store.openPanels("s1/deleted")).toEqual([]);
    // An agent that goes while the app runs takes its tab.
    after.move({ ...listed, agents: [] });
    expect(kinds(after)).toEqual([]);
  });

  test("a page of no workspace stays open while a Host is read for the first time", async () => {
    const storage = memory();
    const before = await start(storage, listed);
    before.store.openWorkspaceTarget({ kind: "agent", agentId: "s1/a1" }, "center", at);
    await settle();
    const after = await start(storage, { ...sampleTree, workspaces: [], agents: [], listed: [] });
    after.store.openWorkspaceTarget({ kind: "sharing" }, "center", { serverId: "", workspaceId: APP_SCOPE });
    after.move(listed);
    expect(after.store.openPanels(APP_SCOPE).map((one) => one.target.kind)).toEqual(["sharing"]);
  });
});
