import { describe, expect, open, test } from "nsh/test";

import { createGitPort } from "../../runtime/git";
import { recordingCore } from "../../runtime/testing";

describe("createGitPort", () => {
  test("sends exact checkout.* methods and parameters", async () => {
    const { core, sent } = recordingCore();
    const port = createGitPort(core);
    await port.listCommits("s1/w1");
    await port.branchSuggestions("s1/w1", "feat", 20);
    await port.validateBranch("s1/w1", "feat/a");
    await port.switchBranch("s1/w1", "feat/a");
    await port.setBase("s1/w1", "main");
    await port.renameBranch("s1/w1", "feat/b");
    await port.stashList("s1/w1", false);
    await port.stashSave("s1/w1", "main");
    await port.stashPop("s1/w1", 0);
    await port.mergeFromBase("s1/w1", "main", true);
    await port.refresh("s1/w1");

    expect(sent.map((item) => item.method)).toEqual([
      "checkout.commits.list.request",
      "checkout.branch.suggestions.request",
      "checkout.branch.validate.request",
      "checkout.branch.switch.request",
      "checkout.set_base.request",
      "checkout.rename_branch.request",
      "checkout.stash.list.request",
      "checkout.stash.save.request",
      "checkout.stash.pop.request",
      "checkout.merge_from_base.request",
      "checkout.refresh.request",
    ]);
    expect(sent[4].params).toEqual({ cwd: "/repo", baseRef: "main", workspaceId: "w1" });
    expect(sent[8].params).toEqual({ cwd: "/repo", stashIndex: 0 });
    expect(sent[9].params).toEqual({ cwd: "/repo", baseRef: "main", requireCleanTarget: true });
  });

  test("preserves full error details on checkout failure", async () => {
    const { core } = recordingCore();
    const base = core.host;
    core.host = (serverId) =>
      Object.assign({}, base(serverId), {
        request: async () => ({
          cwd: "/repo",
          success: false,
          error: { message: "Merge conflict", details: "CONFLICT (content): src/a.ts" },
        }),
      }) as ReturnType<typeof base>;
    const port = createGitPort(core);
    let message = "";
    try {
      await port.mergeFromBase("s1/w1", "main");
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("Merge conflict");
    expect(message).toContain("CONFLICT (content): src/a.ts");
  });
});

describe("CommitsSection view", () => {
  test("expands, hides base commits, and opens commit_diff on press", async () => {
    const app = await open("./git.fixture.tsx", { width: 800, height: 600, platform: "linux" });
    await app.waitFor("Commits");
    await app.press("Commits");
    await app.waitFor("abcdef1");
    await app.waitFor("text:feat: wire commits section");
    expect(app.texts()).not.toContain("chore: on base");
    await app.press("text:feat: wire commits section");
    await app.waitUntil(() => app.texts().includes("abcdef1234567890"));
    app.dispose();
  });
});
