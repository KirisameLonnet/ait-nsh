import { describe, expect, open, test } from "nsh/test";

import { shouldAcceptSetupRevision } from "./port";
import { processCarriageReturns } from "./SetupPanel";
import { createWorkspaceSetupPort } from "../../runtime/setup";
import { recordingCore } from "../../runtime/testing";

describe("createWorkspaceSetupPort", () => {
  test("sends exact setup, worktree, and daemon config methods and bare ids", async () => {
    const { core, sent } = recordingCore();
    const port = createWorkspaceSetupPort(core);
    await port.setupStatus("s1/w1");
    await port.setupSummary("s1/w1");
    await port.setupRun("s1/w1");
    await port.listWorktrees("s1", { cwd: "/repo" });
    await port.createWorktree("s1", {
      cwd: "/repo",
      projectId: "s1/p1",
      worktreeSlug: "wt-a",
      refName: "main",
      action: "branch-off",
    });
    await port.archiveWorktree("s1", {
      worktreePath: "/repo-wt",
      branchName: "feat/a",
      workspaceId: "s1/w1",
      scope: "worktree",
    });
    await port.getWorkspacesConfig("s1");
    await port.patchWorkspacesConfig("s1", {
      autoArchiveAfterMerge: true,
      gitWorktreeSubcommand: "layerfs",
    });

    expect(sent.map((s) => s.method)).toEqual([
      "workspace.setup.status.request",
      "workspace.setup.summary.request",
      "workspace.setup.run.request",
      "workspace.worktree.list.request",
      "workspace.worktree.create.request",
      "workspace.worktree.archive.request",
      "daemon.config.get.request",
      "daemon.config.set.request",
    ]);
    expect(sent[0].params).toEqual({ workspaceId: "w1" });
    expect(sent[4].params).toEqual({
      cwd: "/repo",
      projectId: "p1",
      worktreeSlug: "wt-a",
      refName: "main",
      action: "branch-off",
    });
    expect(sent[5].params).toEqual({
      worktreePath: "/repo-wt",
      branchName: "feat/a",
      workspaceId: "w1",
      scope: "worktree",
    });
    expect(sent[7].params).toEqual({
      config: { autoArchiveAfterMerge: true, gitWorktreeSubcommand: "layerfs" },
    });
  });

  test("ignores stale setup revisions and normalizes carriage returns", () => {
    expect(shouldAcceptSetupRevision(3, 2)).toBe(false);
    expect(shouldAcceptSetupRevision(3, 3)).toBe(true);
    expect(shouldAcceptSetupRevision(3, 4)).toBe(true);
    expect(shouldAcceptSetupRevision(undefined, 1)).toBe(true);
    expect(processCarriageReturns("step 1\rstep 2\nok\rfinal")).toBe("step 2\nfinal");
  });

  test("does not retry setupRun when connection is lost", async () => {
    const { core } = recordingCore();
    const base = core.host;
    let attempts = 0;
    core.host = (serverId) =>
      Object.assign({}, base(serverId), {
        request: async () => {
          attempts += 1;
          const err = new Error("lost");
          (err as { code?: string }).code = "core_connection_lost";
          throw err;
        },
      }) as ReturnType<typeof base>;
    const port = createWorkspaceSetupPort(core);
    await expect(port.setupRun("s1/w1")).rejects.toThrow("lost");
    expect(attempts).toBe(1);
  });

  test("uses only real host features for setup capabilities", () => {
    const { core } = recordingCore();
    const port = createWorkspaceSetupPort(core);
    expect(port.host("s1")).toEqual({
      online: false,
      supportsSetupRun: false,
      supportsSetupObservation: false,
    });
  });
});

describe("SetupPanel view", () => {
  test("shows setup commands with normalized CR logs without duplicate header or embedded Worktrees section", async () => {
    const app = await open("./setup.fixture.tsx", { width: 900, height: 900, platform: "linux" });
    await app.waitFor("npm ci");
    await app.waitFor("added 120 packages");
    expect(app.shows("text:Workspace setup")).toBe(false);
    expect(app.shows("text:Worktrees")).toBe(false);
    expect(app.shows("text:New worktree")).toBe(false);
    app.dispose();
  });

  test("shows blocked setup warning, runs once on approve, and collapses auto-expanded command", async () => {
    const app = await open("./setup-states.fixture.tsx", { width: 900, height: 900, platform: "linux" });
    await app.waitFor("Setup was not run");
    await app.waitUntil(() => app.texts().some((t) => t.includes("other/fork")));
    await app.press("Run setup");
    await app.waitFor("Failed");
    await app.waitFor("npm run build");
    await app.waitFor("Exit code: 1");
    await app.waitFor("build failed");
    await app.press("npm run build");
    await app.waitUntil(() => !app.texts().includes("Exit code: 1"));
    app.dispose();
  });
});
