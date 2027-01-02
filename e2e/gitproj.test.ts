// Run by `node scripts/e2e.mjs gitproj`: real local git repo + local bare remote against a real aitd.
// Covers branch switching, commits history, stash save/pop, new directory project, and worktree setup run.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-gitproj.generated";

describe("git and project flows against a real daemon", () => {
  test("switches branch, reads commit history, stashes changes, creates directory project, and runs setup", async () => {
    const { port, token, projectsParent, newProjectName } = env as unknown as {
      port: number;
      token: string;
      projectsParent: string;
      newProjectName: string;
    };
    const app = await open("../App.tsx", { width: 1360, height: 900, platform: "linux" });
    const slow = { timeout: 30_000 };
    const dialogs: string[] = [];
    let dialogAnswer = "";
    app.onDialog((d) => {
      dialogs.push(String(d.title ?? ""));
      return dialogAnswer;
    });
    const seen = (text: string) => app.texts().some((one) => one.includes(text));
    const step = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
        console.log(`step ok: ${name}`);
      } catch (error) {
        console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
        throw error;
      }
    };
    const press = async (selector: string) => {
      await app.waitFor(selector, slow);
      await app.press(selector);
    };

    await step("connect host and open Changes tab", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      await press("text:New agent");
      await press("label:New tab");
      await press("text:Changes");
      await app.waitFor("Commits", slow);
    });

    await step("switch branch to feat/e2e-branch", async () => {
      await press("label:Git actions");
      await press("text:Switch branch…");
      await app.waitFor("text:feat/e2e-branch", slow);
      dialogAnswer = "Switch";
      await app.press("text:feat/e2e-branch");
      await app.waitUntil(() => !seen("Switch branch"), slow);
      expect(dialogs.some((t) => t.includes("feat/e2e-branch"))).toBe(true);
    });

    await step("read commits history on feat/e2e-branch", async () => {
      await press("Commits");
      await app.waitUntil(() => seen("feat: branch commit"), slow);
    });

    await step("stash and pop uncommitted changes", async () => {
      console.log("@@dirty");
      await press("label:Git actions");
      await press("text:Stashes…");
      await app.waitFor("text:Stash changes", slow);
      await app.press("text:Stash changes");
      await app.waitUntil(() => seen("stash@{0}"), slow);
      dialogAnswer = "Pop";
      await press("text:Pop");
      await app.waitUntil(() => !seen("stash@{0}"), slow);
      expect(dialogs.some((t) => t.includes("Pop stash@{0}?"))).toBe(true);
      await press("text:Close");
      await app.waitUntil(() => !seen("No stashes saved."), slow);
    });

    await step("create directory project", async () => {
      // The one over the workspaces; the sidebar's bottom row has another.
      await press("label:Add project >> nth=0");
      await press("text:New folder");
      await app.waitFor("label:Parent directory", slow);
      await app.type("label:Parent directory", projectsParent);
      await app.type("label:Directory name", newProjectName);
      await press("text:Create");
      await app.waitFor(`label:Project actions for ${newProjectName}`, slow);
      await app.waitUntil(() => !seen("Register a directory"), slow);
    });

    await step("create worktree workspace and watch setup script finish", async () => {
      await press("label:Create a new workspace for project-e2e");
      await app.waitFor("Step 3 of 4 · Base branch", slow);
      await press("Next");
      await press("Worktree");
      await press("Create");
      await app.waitUntil(() => !seen("Step 4 of 4"), slow);
      await app.waitUntil(() => !seen("Commits"), slow);
      await press("text:New agent");
      await press("label:New tab");
      await press("text:Setup");
      await app.waitFor("Workspace setup", slow);
      await app.waitUntil(() => seen("echo setup-marker-ok") && seen("setup-marker-ok"), slow);
      await app.waitFor("Completed", slow);
      expect(seen("Completed")).toBe(true);
    });

    app.dispose();
  }, 300_000);
});
