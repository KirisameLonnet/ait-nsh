// Run by `node scripts/e2e.mjs shell`: projects, workspaces and shortcuts against a real daemon.

import { describe, open, test } from "nsh/test";

import env from "./env-shell.generated";

describe("the shell against a real daemon", () => {
  test("adds projects, creates workspaces and jumps with the keyboard", async () => {
    const { port, token, repositories } = env as unknown as {
      port: number;
      token: string;
      repositories: string[];
    };
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", { width: 1360, height: 900, platform: "linux" });
    const slow = { timeout: 30_000 };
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
    /** Presses once it is there: dialogs and menus take a moment to come in. */
    const press = async (selector: string) => {
      await app.waitFor(selector, slow);
      await app.press(selector);
    };
    const addProject = async (path: string, name: string) => {
      // The one over the workspaces; the sidebar's bottom row has another.
      await press("label:Add project >> nth=0");
      await app.waitFor("label:Project directory path", slow);
      await app.type("label:Project directory path", path);
      await app.submit("label:Project directory path");
      await app.waitFor(`label:Project actions for ${name}`, slow);
      await app.waitUntil(() => !seen("Register a directory"), slow);
    };

    await step("add the host", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
    });
    await step("app pages open with no workspace selected", async () => {
      await app.waitFor("Choose a workspace to start.", slow);
      for (const [row, content] of [
        ["Task Board", "Task Board"],
        ["Schedules", "Schedules"],
        ["History", "History"],
        ["Bots", "No Bots yet"],
      ]) {
        await press(`text:${row} >> nth=0`);
        await app.waitFor(`label:Close ${row}`, slow);
        await app.waitUntil(() => seen(content!), slow);
        await press(`label:Close ${row}`);
        await app.waitUntil(() => app.count(`label:Close ${row}`) === 0, slow);
      }
      await press("text:History >> nth=0");
      await app.waitFor("label:Close History", slow);
      await press("text:Seeded space >> nth=0");
      await app.waitUntil(() => app.count("label:Close History") === 0, slow);
    });
    await step("add two projects", async () => {
      await addProject(repositories[0]!, "alpha");
      await addProject(repositories[1]!, "beta");
    });
    await step("worktree workspace from the project menu", async () => {
      await press("label:Create a new workspace for alpha");
      await app.waitFor("Step 3 of 4 · Base branch", slow);
      await press("Next");
      await press("Worktree");
      await press("Create");
      await app.waitUntil(() => !seen("Step 4 of 4"), slow);
      ask("name-worktree");
      await app.waitFor("Tree space", slow);
    });
    await step("super workspace", async () => {
      await press("label:Create a new workspace for alpha");
      await app.waitFor("Step 3 of 4 · Base branch", slow);
      await press("Next");
      await press("Super workspace");
      await press("Create");
      await app.waitUntil(() => !seen("Step 4 of 4"), slow);
      ask("name-super");
      await app.waitFor("Super space", slow);
    });
    await step("add and remove a member", async () => {
      await app.rightClick("Super space >> nth=0");
      await press("Projects…");
      await press("Add beta");
      // Both are members once the Host says so.
      await app.waitFor("label:Remove beta", slow);
      await press("label:Remove alpha");
      await press("Remove");
      await app.waitUntil(() => app.count("label:Remove alpha") === 0 && seen("Add alpha"), slow);
      await press("Done");
      await app.waitUntil(() => !seen("Add alpha"), slow);
    });
    await step("command center jumps to a workspace", async () => {
      await app.keyboard.press("mod+k");
      await app.waitFor("label:Command center", slow);
      await app.type("Search files and commands", "Tree space");
      await app.keyboard.press("enter");
      await app.waitUntil(() => app.count("label:Command center") === 0, slow);
      // Pinning acts on the workspace jumped to; the script asks the daemon which one it was.
      await app.keyboard.press("mod+shift+p");
      await app.waitFor("Pinned", slow);
    });
  }, 300_000);
});
