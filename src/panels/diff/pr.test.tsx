import { describe, expect, open, test } from "nsh/test";

import { createPullRequestPort } from "../../runtime/pr";
import { recordingCore } from "../../runtime/testing";

describe("createPullRequestPort", () => {
  test("sends exact PR status, timeline, check details, update, and auto-merge requests", async () => {
    const { core, sent } = recordingCore();
    const port = createPullRequestPort(core);
    await port.getPrStatus("s1/w1", true);
    await port.getPrTimeline("s1/w1", { prNumber: 42, repoOwner: "example", repoName: "repo" });
    await port.getCheckDetails("s1/w1", { repoOwner: "example", repoName: "repo", checkRunId: 501 });
    await port.updatePr("s1/w1", "https://github.com/example/repo/pull/42", "ready");
    await port.setAutoMerge("s1/w1", true, "squash");

    expect(sent.map((s) => s.method)).toEqual([
      "checkout.pr.status.request",
      "checkout.pr.timeline.request",
      "checkout.forge.get_check_details.request",
      "checkout.pr.update.request",
      "checkout.github.set_auto_merge.request",
    ]);
    expect(sent[0].params).toEqual({ cwd: "/repo", preferCached: true });
    expect(sent[1].params).toEqual({ cwd: "/repo", prNumber: 42, repoOwner: "example", repoName: "repo" });
    expect(sent[2].params).toEqual({ cwd: "/repo", repoOwner: "example", repoName: "repo", checkRunId: 501 });
    expect(sent[3].params).toEqual({
      cwd: "/repo",
      expectedUrl: "https://github.com/example/repo/pull/42",
      action: "ready",
    });
    expect(sent[4].params).toEqual({ cwd: "/repo", enabled: true, mergeMethod: "squash" });
  });
});

describe("PullRequestPanel view", () => {
  test("renders PR checks, timeline comments, opens check details, and adds failing checks and comments to chat", async () => {
    const app = await open("./pr.fixture.tsx", { width: 900, height: 900, platform: "linux" });
    await app.waitFor("Add PR panel timeline");
    await app.waitFor("Mark ready");
    await app.waitFor("CI / build");
    await app.waitFor("CI / lint");
    await app.waitFor("alice");
    await app.waitFor("Please handle empty state.");
    await app.waitFor("bob");
    // Dynamic tab title reflects PR number; Overview|Diff toggle is removed.
    await app.waitFor("text:tab:#42");
    expect(app.shows("text:Overview")).toBe(false);

    // Passing check has no Add to chat button; failing check does.
    expect(app.shows("Add CI / lint to chat")).toBe(false);
    await app.press("Add CI / build to chat");
    await app.waitUntil(() => app.texts().some((t) => t.includes("PR #42 · CI / build")));

    // Single comment Add to chat attaches that comment.
    await app.press("Add alice comment to chat");
    await app.waitUntil(() => app.texts().some((t) => t.includes("PR #42 · alice")));

    // Add all to chat attaches remaining timeline items.
    await app.press("text:Add all to chat");
    await app.waitUntil(() => app.texts().some((t) => t.includes("PR #42 · bob")));

    // Clicking the check name still opens check details dialog.
    await app.press("CI / build");
    await app.waitFor("Type check failed");
    await app.waitFor("Type mismatch");
    app.dispose();
  });
});
