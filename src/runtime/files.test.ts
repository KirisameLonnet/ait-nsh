import { Core } from "ait-client-core";
import { describe, expect, test } from "nsh/test";

import { createDaemonClient } from "./daemon";
import { recordingCore, sampleTree } from "./testing";

function fileRecorder() {
  const recorder = recordingCore();
  return { ...recorder, core: { ...recorder.core, fileTarget: Core.fileTarget } };
}

describe("workspace file targets", () => {
  test("reads and writes an absolute file in another worktree through its owning Host", async () => {
    const recorder = fileRecorder();
    const hosts: string[] = [];
    const core = {
      ...recorder.core,
      host: (serverId: string) => {
        hosts.push(serverId);
        return recorder.core.host(serverId);
      },
    };
    const client = createDaemonClient({ core, tree: () => sampleTree, activeServerId: () => "other" });
    const path = "/other-worktree/report.md";
    const file = await client.readFile("s1/w1", path);
    await client.writeFile("s1/w1", path, "updated", file.revision);
    expect(hosts).toEqual(["s1", "s1"]);
    expect(recorder.sent).toEqual([
      {
        method: "fs.explorer.request",
        params: { cwd: "/", path, mode: "file", acceptBinary: true },
      },
      {
        method: "fs.file.write.request",
        params: { cwd: "/", path, content: "updated", expectedModifiedAt: "2026-01-01T00:00:00.000Z", expectedRevision: "r1" },
      },
    ]);
  });

  test("keeps workspace-relative reads within the workspace", async () => {
    const { core, sent } = fileRecorder();
    const client = createDaemonClient({ core, tree: () => sampleTree, activeServerId: () => "s1" });
    await client.readFile("s1/w1", "report.md");
    await client.readFile("s1/w1", "/repo/report.md");
    await client.readFile("s1/w1", "../other-worktree/report.md");
    expect(sent.map((one) => one.params.cwd)).toEqual(["/repo", "/repo", "/repo"]);
  });

  test("preserves a remote Host's denial without a local retry", async () => {
    const recorder = fileRecorder();
    const hosts: string[] = [];
    const core = {
      ...recorder.core,
      host: (serverId: string) => {
        hosts.push(serverId);
        return {
          ...recorder.core.host(serverId),
          readFile: async () => { throw new Error("Access to daemon state is not allowed"); },
        } as unknown as ReturnType<typeof recorder.core.host>;
      },
    };
    const client = createDaemonClient({ core, tree: () => sampleTree, activeServerId: () => "local" });
    await expect(client.readFile("s1/w1", "/private/state.md")).rejects.toThrow("Access to daemon state is not allowed");
    expect(hosts).toEqual(["s1"]);
  });

  test("uses the external scope when checking and recreating a deleted file", async () => {
    const { core, sent } = fileRecorder();
    const client = createDaemonClient({ core, tree: () => sampleTree, activeServerId: () => "s1" });
    await client.listDirectory("s1/w1", "/other-worktree");
    await client.createFileOrDir("s1/w1", "/other-worktree/report.md", false);
    expect(sent).toEqual([
      {
        method: "fs.explorer.request",
        params: { cwd: "/", path: "/other-worktree", mode: "list" },
      },
      {
        method: "fs.entry.create.request",
        params: { cwd: "/", parentPath: "/other-worktree", name: "report.md", kind: "file" },
      },
    ]);
  });

  test("keeps the read revision isolated between Hosts with matching workspace IDs", async () => {
    const { core } = fileRecorder();
    const peer = { ...sampleTree.workspaces[0]!, key: "s2/w1", serverId: "s2" };
    const tree = { ...sampleTree, workspaces: [...sampleTree.workspaces, peer] };
    const client = createDaemonClient({ core, tree: () => tree, activeServerId: () => "s1" });
    await client.readFile("s1/w1", "/other-worktree/report.md");
    await expect(client.writeFile("s2/w1", "/other-worktree/report.md", "different Host")).rejects.toThrow("Read the file before writing it.");
  });
});
