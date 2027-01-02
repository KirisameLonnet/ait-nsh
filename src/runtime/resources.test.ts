// A read that did not settle is asked again, on a clock the test turns by hand.

import { describe, expect, test } from "nsh/test";

import { createResources, type Later } from "./resources";
import { createAitStore } from "./store";
import { recordingCore, sampleTree } from "./testing";

const settled = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

function clock() {
  const waiting = new Map<() => void, number>();
  const later: Later = (milliseconds, run) => {
    waiting.set(run, milliseconds);
    return () => waiting.delete(run);
  };
  const turn = async () => {
    const due = [...waiting];
    waiting.clear();
    for (const [run] of due) run();
    await settled();
  };
  return { later, turn, delays: () => [...waiting.values()] };
}

describe("resources", () => {
  test("a failed read is tried again 3 times and then left", async () => {
    const { later, turn, delays } = clock();
    let loads = 0;
    const read = createResources(() => true, later).entry(
      "s",
      "providers",
      "",
      async () => {
        loads += 1;
        throw new Error("probe timed out");
      },
      { retry: true },
    );
    await settled();
    for (const delay of [1_000, 2_000, 4_000]) {
      expect(delays()).toEqual([delay]);
      await turn();
    }
    expect(delays()).toEqual([]);
    expect(loads).toBe(4);
    expect(read.state().status).toBe("error");
  });

  test("an answer that is still loading is asked again until it is not", async () => {
    const { later, turn, delays } = clock();
    const answers = ["loading", "ready"];
    const read = createResources(() => true, later).entry("s", "providers", "", async () => answers.shift() ?? "", {
      pollWhile: (value) => value === "loading",
    });
    await settled();
    expect(delays()).toEqual([1_000]);
    await turn();
    expect(read.value()).toBe("ready");
    expect(delays()).toEqual([]);
  });

  test("other reads fail once", async () => {
    const { later, delays } = clock();
    createResources(() => true, later).entry("s", "config", "", async () => {
      throw new Error("no");
    });
    await settled();
    expect(delays()).toEqual([]);
  });

  test("store reloadResource hits scripts:<id> and commands:<id> without reloading sibling prefixes, and reports ready/error/offline", async () => {
    const { core, sent } = recordingCore();
    const w1 = sampleTree.workspaces[0]!;
    const w10 = { ...w1, key: "s1/w10", workspaceId: "w10" };
    let hostStatus: "online" | "offline" = "online";
    let failScripts = false;
    let onHostsCb: ((hosts: ReturnType<typeof core.hosts>) => void) | undefined;

    const baseHost = core.host("s1");
    const baseHostView = core.hosts()[0]!;
    core.onHosts = (cb) => {
      onHostsCb = cb;
      return () => {};
    };
    core.hosts = () => [{ ...baseHostView, status: hostStatus }];
    core.tree = () => ({ ...sampleTree, workspaces: [w1, w10] });
    core.host = () =>
      Object.assign({}, baseHost, {
        request: async (method: string, params: unknown) => {
          if (method === "workspace.script.list.request" && failScripts) {
            throw new Error("scripts rpc failed");
          }
          return baseHost.request(method, params);
        },
      }) as ReturnType<typeof core.host>;

    const storage = {
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
    };
    const runtime = createAitStore({ core, storage });
    runtime.connect();
    runtime.started();

    // Load both w1 and w10 scripts so both entries exist in resources.
    runtime.store.workspaceScripts("s1/w1");
    runtime.store.workspaceScripts("s1/w10");
    await settled();
    sent.length = 0;

    // Reloading w1 must hit ONLY w1, not w10.
    await runtime.store.reloadResource?.("scripts", "s1/w1");
    const scriptReqs = sent.filter((s) => s.method === "workspace.script.list.request");
    expect(scriptReqs).toEqual([{ method: "workspace.script.list.request", params: { workspaceId: "w1" } }]);
    expect(runtime.store.resourceState?.("scripts", "s1/w1")?.status).toBe("ready");

    // Failed reload reports error state.
    failScripts = true;
    await runtime.store.reloadResource?.("scripts", "s1/w1");
    expect(runtime.store.resourceState?.("scripts", "s1/w1")).toEqual({
      status: "error",
      error: "scripts rpc failed",
    });

    // Offline reload reports offline state.
    failScripts = false;
    hostStatus = "offline";
    onHostsCb?.(core.hosts());
    await runtime.store.reloadResource?.("scripts", "s1/w1");
    expect(runtime.store.resourceState?.("scripts", "s1/w1")?.status).toBe("offline");

    // Commands reload also hits exact agent entry.
    hostStatus = "online";
    onHostsCb?.(core.hosts());
    sent.length = 0;
    await runtime.store.reloadResource?.("commands", "s1/a1");
    const cmdReqs = sent.filter((s) => s.method === "agent.commands.list.v2.request");
    expect(cmdReqs).toEqual([{ method: "agent.commands.list.v2.request", params: { agentId: "a1" } }]);
    expect(runtime.store.resourceState?.("commands", "s1/a1")?.status).toBe("ready");
  });
});
