import { describe, expect, open, test } from "nsh/test";

import {
  buildDirectoryChoices,
  recommendedParentDirectories,
  validateDirectoryName,
} from "./NewProjectModes";
import { formatTerminalProfilePreview, selectRecentSessions } from "./NewWorkspaceFlow";

describe("start-flow helpers", () => {
  test("selectRecentSessions keeps up to 3 non-archived root agents newest first", () => {
    const mk = (id: string, updatedAt: number, status: "idle" | "archived" = "idle", parentAgentId?: string) => ({
      agent: {
        id,
        serverId: "s1",
        workspaceId: "w1",
        parentAgentId,
        title: `Agent ${id}`,
        status,
        providerId: "google",
        modelId: "gemini",
        modeId: "acceptEdits",
        unread: false,
        subagents: [],
        createdAt: updatedAt,
        updatedAt,
      },
      projectName: "demo",
    });
    const recent = selectRecentSessions([
      mk("a1", 10),
      mk("a2", 50),
      mk("a3", 30, "archived"),
      mk("a4", 40, "idle", "a1"),
      mk("a5", 20),
      mk("a6", 60),
    ]);
    expect(recent.map((r) => r.agent.id)).toEqual(["a6", "a2", "a5"]);
  });

  test("formatTerminalProfilePreview joins shell and args", () => {
    expect(formatTerminalProfilePreview({ id: "t1", name: "Codex", shell: "codex", args: ["--full-auto"] })).toBe(
      "codex --full-auto",
    );
    expect(formatTerminalProfilePreview({ id: "t2", name: "Blank" })).toBe("");
  });

  test("validateDirectoryName rejects empty, dot segments, and path separators", () => {
    expect(validateDirectoryName("")).not.toBeNull();
    expect(validateDirectoryName(".")).not.toBeNull();
    expect(validateDirectoryName("..")).not.toBeNull();
    expect(validateDirectoryName("a/b")).not.toBeNull();
    expect(validateDirectoryName("a\\b")).not.toBeNull();
    expect(validateDirectoryName("my-project")).toBeNull();
  });

  test("recommendedParentDirectories prioritizes last parent and buildDirectoryChoices flags existing paths", () => {
    const parents = recommendedParentDirectories(
      ["/code/alpha", "/code/beta", "/work/gamma"],
      "/work",
    );
    expect(parents).toEqual(["/work", "/code"]);

    const choices = buildDirectoryChoices({
      query: "",
      recommended: ["/code/alpha"],
      serverPaths: ["/code/alpha", "/code/delta"],
      existingPaths: ["/code/alpha"],
    });
    expect(choices).toEqual([
      { path: "/code/alpha", targetPath: undefined, alreadyExists: true },
      { path: "/code/delta", targetPath: undefined, alreadyExists: false },
    ]);

    const cloneChoices = buildDirectoryChoices({
      query: "",
      recommended: ["/code"],
      serverPaths: [],
      existingPaths: ["/code/alpha"],
      childName: "alpha",
    });
    expect(cloneChoices[0]?.alreadyExists).toBe(true);
    expect(cloneChoices[0]?.targetPath).toBe("/code/alpha");
  });
});

describe("NewWorkspacePage and Add Project dialog", () => {
  test("renders full-page New workspace with ComposerBar, Launch switcher, refs, and Recent sessions", async () => {
    const app = await open("./start-flow.fixture.tsx", { width: 1100, height: 820, platform: "linux" });
    await app.waitFor("New workspace");
    await app.waitFor("Sonnet 4.6");
    await app.waitFor("Accept Edits");
    await app.waitFor("Recent");
    await app.waitFor("UI Foundation Bootstrap");

    // Open Starting ref picker (shows defaultBranch "ait-nsh") and verify branch + PR suggestions.
    await app.press("ait-nsh >> nth=1");
    await app.waitFor("feat/remote-branch");
    await app.waitFor("#42 Fix login redirect");
    await app.press("feat/remote-branch");

    // Switch launch mode to Terminal and verify terminal launch label.
    await app.press("Chat");
    await app.waitFor("Manage profiles");
    await app.press("Default Shell");
    await app.waitFor("label:Launch");

    // Switch back to Chat and create workspace.
    await app.press("Terminal");
    await app.waitFor("Chat");
    await app.press("Chat");
    await app.waitFor("label:Create");
    await app.press("label:Create");
    await app.waitUntil(() => app.texts().join("\n").includes("createWorkspace:proj-ait-nsh:worktree:feat/remote-branch"));
    await app.waitFor("text:nw:closed");
    app.dispose();
  });

  test("Add project shows Add host CTA when 0 online hosts exist", async () => {
    const app = await open("./start-flow.fixture.tsx", { width: 1100, height: 820, platform: "linux" });
    await app.waitFor("New workspace");
    await app.press("mode-add-project-offline");
    await app.waitFor("No connected hosts");
    await app.waitFor("Add host");
    app.dispose();
  });

  test("Add project shows live suggestions, Already exists, and opens New workspace after add", async () => {
    const app = await open("./start-flow.fixture.tsx", { width: 1100, height: 820, platform: "linux" });
    await app.waitFor("New workspace");
    await app.press("mode-add-project-online");
    await app.waitFor("/workspace/new-repo");
    await app.waitFor("Already exists");
    expect(app.texts()).not.toContain("Name (optional)");

    // Selecting a suggested new directory and submitting adds project and opens New workspace.
    await app.press("/workspace/new-repo");
    await app.press("id:add-project-submit");
    await app.waitUntil(() => app.texts().join("\n").includes("addProject:/workspace/new-repo"));
    await app.waitFor("text:nw:open");
    app.dispose();
  });

  const openPage = async () => {
    const app = await open("./start-flow.fixture.tsx", { width: 1300, height: 820, platform: "linux" });
    await app.waitFor("Recent");
    return { app, calls: () => app.texts("label:calls").join("") };
  };

  test("the first message is sent even when the Host lists the workspace after the page closed", async () => {
    const { app, calls } = await openPage();
    await app.press("text:host-late");
    await app.type("label:Message", "Fix the login redirect");
    await app.press("label:Create");
    await app.waitFor("text:nw:closed");
    expect(calls()).not.toContain("createAgent");
    await app.press("text:host-lists-it");
    await app.waitUntil(() => calls().includes("sendPrompt:Fix the login redirect"));
    expect(calls()).toContain("createAgent:wks-late");
    expect(app.texts("label:active-workspace")).toEqual(["wks-late"]);
    app.dispose();
  });

  test("leaving while the Host creates it still sends the message but does not pull the user back", async () => {
    const { app, calls } = await openPage();
    await app.press("text:host-slow");
    const before = app.texts("label:active-workspace");
    await app.type("label:Message", "Fix the login redirect");
    await app.press("label:Create");
    await app.waitUntil(() => calls().includes("createWorkspace"));
    await app.press("text:leave-page");
    await app.press("text:host-lists-it");
    await app.press("text:host-replies");
    await app.waitUntil(() => calls().includes("sendPrompt:Fix the login redirect"));
    expect(app.texts("label:active-workspace")).toEqual(before);
    app.dispose();
  });

  test("a pull request is checked out, and a refused terminal launch keeps its command", async () => {
    const { app, calls } = await openPage();
    await app.press("text:host-refuses");
    await app.press("ait-nsh >> nth=1");
    await app.press("#42 Fix login redirect");
    await app.press("Chat");
    await app.press("Default Shell");
    await app.type("label:Message", "npm run dev");
    await app.press("label:Launch");
    await app.waitFor("Disk is full");
    expect(calls()).toContain("createWorkspace:proj-ait-nsh:worktree::github#42:fix/login-redirect");
    expect(app.value("label:Message")).toBe("npm run dev");
    app.dispose();
  });
});
