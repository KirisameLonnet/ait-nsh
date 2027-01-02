import { describe, expect, open, test } from "nsh/test";

import { createProjectCreatePort } from "../runtime/project-create";
import { recordingCore } from "../runtime/testing";

describe("createProjectCreatePort", () => {
  test("sends exact search, clone, and create_directory requests", async () => {
    const { core, sent } = recordingCore();
    const port = createProjectCreatePort(core);
    const search = await port.searchGithubRepos("s1", "demo", 15);
    expect(search.status).toBe("success");
    const cloned = await port.cloneGithubRepo("s1", {
      repo: "owner/repo",
      targetDirectory: "/repos",
      cloneProtocol: "ssh",
      onProgress: () => {},
    });
    expect(cloned.checkoutPath).toBe("/repos/repo");
    const created = await port.createDirectory("s1", "/repos", "newdir");
    expect(created.directoryPath).toBe("/repos/newdir");

    expect(sent.map((s) => s.method)).toEqual([
      "workspace.github.search_repositories.request",
      "project.github.clone.request",
      "project.create_directory.request",
    ]);
    expect(sent[0].params).toEqual({ query: "demo", limit: 15 });
    expect(sent[1].params).toEqual({
      repo: "owner/repo",
      cloneProtocol: "ssh",
      targetDirectory: "/repos",
      progress: true,
    });
    expect(sent[2].params).toEqual({ parentPath: "/repos", name: "newdir" });
  });

  test("maps unauthenticated GitHub search response", async () => {
    const { core } = recordingCore();
    const base = core.host;
    core.host = (serverId) =>
      Object.assign({}, base(serverId), {
        request: async () => ({
          status: "unauthenticated",
          repositories: [],
          available: false,
          error: "Run gh auth login on the Host.",
        }),
      }) as ReturnType<typeof base>;
    const port = createProjectCreatePort(core);
    const res = await port.searchGithubRepos("s1", "");
    expect(res.status).toBe("unauthenticated");
    if (res.status === "unauthenticated") {
      expect(res.error).toContain("gh auth login");
    }
  });
});

describe("NewProjectModes views", () => {
  test("lists GitHub search results, clones a repo, and renders directory inputs", async () => {
    const app = await open("./project-create.fixture.tsx", { width: 800, height: 900, platform: "linux" });
    await app.waitFor("example/ait-demo");
    await app.waitFor("private");
    await app.waitFor("Clone");
    await app.waitFor("Parent directory");
    await app.waitFor("Directory name");
    await app.waitFor("Create");

    await app.press("example/ait-demo");
    await app.type("label:Clone destination directory", "/repos");
    await app.press("Clone");
    await app.waitUntil(() => app.texts("label:result").join("\n").includes("cloned:/repos/ait-demo"));
    app.dispose();
  });
});
