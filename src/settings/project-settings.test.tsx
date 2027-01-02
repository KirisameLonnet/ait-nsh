import { describe, expect, open, test } from "nsh/test";

import { createProjectSettingsPort } from "../runtime/project-settings";
import { recordingCore } from "../runtime/testing";
import { applyDraftToConfig, configToDraft, validateScript } from "./project-config-form";

describe("project config form helpers", () => {
  test("round-trips worktree hooks, scripts, and metadata prompts while preserving unknown fields", () => {
    const base = {
      customField: 123,
      worktree: { setup: ["npm ci", "npm run build"], teardown: "echo bye", terminals: [] },
      scripts: {
        dev: { command: "npm run dev", type: "service", port: 3000, extra: true },
      },
      metadataGeneration: {
        title: { instructions: "keep me" },
        branchName: { instructions: "feat/" },
      },
    };
    const draft = configToDraft(base);
    expect(draft.setupOriginalKind).toBe("array");
    expect(draft.setupText).toBe("npm ci\nnpm run build");
    expect(draft.teardownOriginalKind).toBe("string");
    expect(draft.scripts.length).toBe(1);
    expect(draft.metadataPrompts.branchName).toBe("feat/");

    const next = applyDraftToConfig({
      draft: {
        ...draft,
        metadataPrompts: { ...draft.metadataPrompts, commitMessage: "Conventional" },
      },
      base,
    });
    expect(next.customField).toBe(123);
    expect(next.worktree?.setup).toEqual(["npm ci", "npm run build"]);
    expect(next.worktree?.teardown).toBe("echo bye");
    expect(next.worktree?.terminals).toEqual([]);
    expect(next.scripts?.dev?.extra).toBe(true);
    expect(next.metadataGeneration?.title?.instructions).toBe("keep me");
    expect(next.metadataGeneration?.commitMessage?.instructions).toBe("Conventional");
  });

  test("validates required and duplicate script names", () => {
    const a = {
      id: "1",
      name: "dev",
      commandText: "npm run dev",
      commandOriginalKind: "string" as const,
      type: "",
      portText: "",
      rawEntry: {},
    };
    const b = { ...a, id: "2" };
    expect(validateScript(a, [a, b]).nameError).toBe("Another script already uses this name");
    expect(validateScript({ ...a, name: "  " }, [a]).nameError).toBe("Name is required");
    expect(validateScript({ ...a, commandText: "" }, [a]).commandError).toBe("Command is required");
  });
});

describe("createProjectSettingsPort", () => {
  test("sends exact protocol methods and bare project ids", async () => {
    const { core, sent } = recordingCore();
    const port = createProjectSettingsPort(core);
    await port.rename("s1", "s1/p1", "Renamed");
    await port.getIcon("s1", "s1/p1");
    await port.setIcon("s1", "s1/p1", { type: "upload", data: "AA==" });
    await port.readConfig("s1", "/repo");
    await port.writeConfig("s1", "/repo", { worktree: { setup: "npm ci" } }, { mtimeMs: 1, size: 2 });

    expect(sent.map((item) => item.method)).toEqual([
      "project.rename.request",
      "project.icon.get.request",
      "project.icon.set.request",
      "project.config.read.request",
      "project.config.write.request",
    ]);
    expect(sent[0].params).toEqual({ projectId: "p1", customName: "Renamed" });
    expect(sent[1].params).toEqual({ projectId: "p1" });
    expect(sent[2].params).toEqual({ projectId: "p1", source: { type: "upload", data: "AA==" } });
    expect(sent[3].params).toEqual({ repoRoot: "/repo" });
    expect(sent[4].params).toEqual({
      repoRoot: "/repo",
      config: { worktree: { setup: "npm ci" } },
      expectedRevision: { mtimeMs: 1, size: 2 },
    });
  });

  test("returns stale_project_config without throwing", async () => {
    const { core } = recordingCore();
    const base = core.host;
    core.host = (serverId) =>
      Object.assign({}, base(serverId), {
        request: async () => ({
          ok: false,
          repoRoot: "/repo",
          error: { code: "stale_project_config", currentRevision: { mtimeMs: 99, size: 10 } },
        }),
      }) as ReturnType<typeof base>;
    const port = createProjectSettingsPort(core);
    const result = await port.writeConfig("s1", "/repo", {}, { mtimeMs: 1, size: 2 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("stale_project_config");
    }
  });
});

describe("ProjectSettingsSection view", () => {
  test("loads config, shows uncommitted warning, and saves", async () => {
    const app = await open("project-settings.fixture.tsx", { width: 900, height: 1400, platform: "linux" });
    await app.waitFor("Worktree lifecycle hooks");
    await app.waitFor("Commit ait.json changes");
    await app.waitFor("Scripts");
    await app.waitFor("dev");
    await app.waitFor("Save");
    await app.press("Save");
    await app.waitFor("label:calls");
    await app.waitUntil(() => app.texts().some((t) => t.includes("write:/tmp/demo:100")));
    app.dispose();
  });

  test("ProjectEditDialog resets unsaved edits when closed and reopened", async () => {
    const app = await open("project-settings.fixture.tsx", { width: 900, height: 1400, platform: "linux" });
    await app.waitFor("label:Edit project");
    await app.press("label:Edit project");
    await app.waitFor("label:Project name");
    expect(app.value("label:Project name")).toBe("");
    await app.type("label:Project name", "demo-edited");
    expect(app.value("label:Project name")).toBe("demo-edited");
    await app.press("Cancel");
    await app.waitUntil(() => !app.shows("label:Project name"));

    await app.press("label:Edit project");
    await app.waitFor("label:Project name");
    expect(app.value("label:Project name")).toBe("");
    app.dispose();
  });
});
