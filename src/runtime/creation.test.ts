import { describe, expect, test } from "nsh/test";

import { createDaemonClient } from "./daemon";
import { recordingCore, sampleTree } from "./testing";

const lost = () => Object.assign(new Error("gone"), { code: "core_connection_lost" });

/** A core that loses the first answer to a creation, then says what `snapshot` became of it. */
function losing(snapshot: unknown) {
  const { core, sent } = recordingCore();
  let lose = true;
  const host = core.host("s1");
  const client = createDaemonClient({
    core: {
      ...core,
      host: () =>
        ({
          ...host,
          async request(method: string, params: unknown) {
            const answer = await host.request(method, params);
            if (method === "workspace.create.request" && lose) {
              lose = false;
              throw lost();
            }
            return answer;
          },
          subscribe(method: string, params: unknown, listener: (event: never) => void) {
            sent.push({ method, params: params as Record<string, unknown> });
            listener({ type: "snapshot", result: { snapshot } } as never);
            return () => {};
          },
        }) as unknown as ReturnType<typeof core.host>,
    } as typeof core,
    tree: () => sampleTree,
    activeServerId: () => "s1",
  });
  const creations = () => sent.filter((one) => one.method === "workspace.create.request");
  return { client, creations, sent };
}

const ask = { serverId: "s1", projectId: "s1/p1", isolation: "worktree" } as const;

describe("creating a workspace over a lost connection", () => {
  test("what the Host made is found, and nothing is sent twice", async () => {
    const { client, creations, sent } = losing({ phase: "completed", workspace: { id: "w9" } });
    expect(await client.createWorkspace(ask)).toEqual({ workspaceId: "s1/w9" });
    expect(creations()).toHaveLength(1);
    expect(sent.find((one) => one.method === "creation.subscribe.request")?.params).toEqual({
      kind: "workspace",
      idempotencyKey: creations()[0]?.params.idempotencyKey,
    });
  });

  test("a Host that never saw it leaves the ask to be repeated under the same key", async () => {
    const { client, creations } = losing(null);
    await expect(client.createWorkspace(ask)).rejects.toMatchObject({ code: "core_connection_lost" });
    await client.createWorkspace(ask);
    const keys = creations().map((one) => one.params.idempotencyKey);
    expect(keys).toEqual([keys[0], keys[0]]);
    // Once made, the same ask is a new workspace.
    await client.createWorkspace(ask);
    expect(creations()[2]?.params.idempotencyKey === keys[0]).toBe(false);
  });
});

test("a pull request is checked out at its own head, not branched off from its branch name", async () => {
  const { core, sent } = recordingCore();
  const client = createDaemonClient({ core, tree: () => sampleTree, activeServerId: () => "s1" });
  await client.createWorkspace({
    ...ask,
    changeRequest: { forge: "github", number: 42, headRefName: "fix/login" },
  });
  const { source } = sent.find((one) => one.method === "workspace.create.request")!.params as {
    source: Record<string, unknown>;
  };
  expect(source).toMatchObject({
    kind: "worktree",
    action: "checkout",
    refName: "fix/login",
    checkoutSource: { kind: "change_request", forge: "github", number: 42 },
    githubPrNumber: 42,
  });
  expect(source.baseBranch).toBe(undefined);
});
