import { describe, expect, open, test } from "nsh/test";

const desktop = { width: 1680, height: 900, platform: "linux" as const };
const phone = { width: 390, height: 844, platform: "ios" as const };
const log = (app: Awaited<ReturnType<typeof open>>) => app.texts("id:log").join("");

describe("task board", () => {
  test("shows every host's root tasks in four lanes and puts failures in To review", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    const texts = app.texts();
    for (const lane of ["Needs attention", "Running", "To review", "Done"]) {
      expect(texts).toContain(lane);
    }
    expect(texts).not.toContain("Failed");
    expect(texts).toContain("Total 10 tasks");
    expect(texts).toContain("Ship the release");
    expect(texts).toContain("Migrate the database");
    expect(texts).toContain("relation users already exists");
    expect(texts).toContain("feat/parser");
    // Subtasks stay folded under their parent.
    expect(texts).not.toContain("Write parser tests");
    app.dispose();
  });

  test("answers an approval from the card", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("text:Allow once");
    await app.waitUntil(() => log(app).includes("respond:mac:asking:perm-1:allow"));
    app.dispose();
  });

  test("stops and reviews from the card with labeled buttons, without inline archive/open", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    const texts = app.texts();
    expect(texts).toContain("Stop");
    expect(texts).toContain("Mark as reviewed");
    expect(texts).not.toContain("Archive");
    expect(texts).not.toContain("Open conversation");

    await app.press("label:Stop >> nth=1");
    expect(log(app)).toContain("stop:mac:running");
    await app.press("label:Mark as reviewed");
    expect(log(app)).toContain("read:mac:");
    app.dispose();
  });

  test("folds subtasks and unfolds them under their parent", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("label:2 subtasks");
    expect(app.texts()).toContain("Write parser tests");
    expect(app.texts()).toContain("Verify AST edge cases");
    await app.press("label:Show subtasks");
    expect(app.texts()).not.toContain("Write parser tests");
    app.dispose();
  });

  test("searches tasks, previews latest reply, and separates managed vs provider subagents in detail", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.type("label:Search tasks", "Rewrite");
    expect(app.texts()).toContain("Total 1 task");
    expect(app.texts()).not.toContain("Ship the release");
    await app.press("label:Task details");
    await app.waitUntil(() => app.texts().includes("Last words of running"));
    expect(app.texts()).toContain("Subtasks");
    expect(app.texts()).toContain("Subagents · claude");
    expect(app.texts()).toContain("Open conversation");
    app.dispose();
  });

  test("jumps to the conversation from the context menu and from the detail pane", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.type("label:Search tasks", "tidy");
    await app.rightClick("text:Tidy the docs");
    await app.waitFor("text:Open conversation");
    await app.press("text:Open conversation");
    expect(log(app)).toContain("workspace:mac:nsh");
    expect(log(app)).toContain("open:agent:review");

    await app.press("label:Task details");
    await app.waitFor("text:Open conversation");
    await app.press("text:Open conversation");
    await app.waitUntil(() => log(app).split("open:agent:review").length - 1 >= 2);
    app.dispose();
  });

  test("collapses a lane showing its name and count, then expands it again", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("label:Collapse To review");
    expect(app.texts()).toContain("To review 2");
    expect(app.texts()).not.toContain("Tidy the docs");
    await app.press("label:Expand To review");
    expect(app.texts()).toContain("Tidy the docs");
    app.dispose();
  });

  test("keeps offline banner visible both with tasks and when empty with partial offline hosts", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("label:Drop build box");
    expect(app.texts()).toContain("Unavailable hosts: Build box. Showing last known state.");
    expect(app.texts()).toContain("Migrate the database");
    await app.press("text:Retry");
    expect(log(app)).toContain("refresh");

    // Partial offline with zero tasks still surfaces the offline banner alongside the empty state.
    await app.press("label:Clear tasks");
    expect(app.texts()).toContain("Unavailable hosts: Build box. Showing last known state.");
    expect(app.texts()).toContain("Your tasks, in one place");
    app.dispose();
  });

  test("previews five finished tasks until asked for all", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    const finished = () => app.texts().filter((text) => text.startsWith("Finished job")).length;
    expect(finished()).toBe(5);
    await app.press("text:Show all 6");
    expect(finished()).toBe(6);
    app.dispose();
  });

  test("shows one lane at a time on a phone", async () => {
    const app = await open("./taskboard.fixture.tsx", phone);
    expect(app.texts()).toContain("Ship the release");
    expect(app.texts()).not.toContain("Rewrite the parser");
    await app.press("label:Running 1");
    expect(app.texts()).toContain("Rewrite the parser");
    expect(app.texts()).not.toContain("Ship the release");
    app.dispose();
  });
});
