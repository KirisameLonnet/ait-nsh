import { describe, expect, test } from "nsh/test";

import { start } from "./test-support";

describe("workspace storage", () => {
  test("nothing is shown as measured before a calculation", async () => {
    const { app, logged } = await start("ready", "storage");
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("Nothing has been measured yet.")));
    await app.press("text:Calculate");
    await logged("scan");
    app.dispose();
  });

  test("shows the Host's sizes, and archives only after the deletion is agreed to", async () => {
    const { app, log, logged } = await start("measured", "storage");
    await app.waitFor("4 MiB in total");
    await app.press("text:Compact & reclaim space");
    await app.waitFor("Compaction complete: freed 1 MiB (3 MiB → 2 MiB).");
    await app.press("text:Health check");
    await app.waitFor("Health check passed.");

    await app.press("label:Archive feature");
    await app.waitUntil(() => app.dialogs().length === 1);
    // No answer given: the dialog is cancelled and nothing is sent.
    expect(log().includes("archive")).toBe(false);
    expect(app.dialogs()[0]).toMatchObject({
      title: "Archive feature?",
      message:
        "Its agents and terminals are closed.\n\nArchiving deletes /wt/big and frees 3 MiB.\n\nThis workspace has uncommitted changes. They are deleted with the folder.\n\nCommits on a branch stay in the worktree's repository.",
    });
    app.onDialog(() => "Archive");
    await app.press("label:Archive main");
    await logged('archive "w2"');
    app.dispose();
  });

  test("offline says so", async () => {
    const { app } = await start("offline", "storage");
    await app.waitFor("Connect to this host to see workspace storage");
    app.dispose();
  });

  test("shows full health check failure details when storage doctor reports issues", async () => {
    const { app } = await start("doctorFailed", "storage");
    await app.waitFor("4 MiB in total");
    await app.press("text:Health check");
    await app.waitFor(
      "Health check found issues: corrupted blob 0123456789abcdef in pool-p; run manual recovery before compacting",
    );
    app.dispose();
  });
});
