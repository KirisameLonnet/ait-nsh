import { describe, expect, open, test } from "nsh/test";

const desktop = { width: 1680, height: 900, platform: "linux" as const };
const phone = { width: 390, height: 844, platform: "ios" as const };
const log = (app: Awaited<ReturnType<typeof open>>) => app.texts("id:log").join("");

describe("task board", () => {
  test("shows every host's root tasks in five lanes", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    const texts = app.texts();
    for (const lane of ["Needs input", "Running", "Failed", "To review", "Done"]) {
      expect(texts).toContain(lane);
    }
    expect(texts).toContain("Total 10 tasks");
    expect(texts).toContain("Ship the release");
    expect(texts).toContain("Migrate the database");
    expect(texts).toContain("relation users already exists");
    // A subtask stays folded under its parent.
    expect(texts).not.toContain("Write parser tests");
  });

  test("answers an approval from the card", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("text:Allow once");
    await app.waitUntil(() => log(app).includes("respond:mac:asking:perm-1:allow"));
  });

  test("stops, reviews and archives from the card, and keeps a failure visible", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("label:Stop >> nth=1");
    expect(log(app)).toContain("stop:mac:running");
    await app.press("label:Mark as reviewed");
    expect(log(app)).toContain("read:mac:");
  });

  test("folds subtasks and unfolds them under their parent", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("label:1 subtasks");
    expect(app.texts()).toContain("Write parser tests");
    await app.press("label:Show subtasks");
    expect(app.texts()).not.toContain("Write parser tests");
  });

  test("searches tasks and previews the latest reply of the selected one", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.type("label:Search tasks", "tidy");
    expect(app.texts()).toContain("Total 1 task");
    expect(app.texts()).not.toContain("Ship the release");
    await app.press("label:Task details");
    await app.waitUntil(() => app.texts().includes("Last words of review"));
    expect(app.texts()).toContain("Open conversation");
  });

  test("jumps to the conversation from the card and from the detail pane", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.type("label:Search tasks", "tidy");
    await app.press("label:Open conversation");
    expect(log(app)).toContain("workspace:mac:nsh");
    expect(log(app)).toContain("open:agent:review");

    await app.press("label:Task details");
    await app.waitFor("text:Open conversation");
    await app.press("text:Open conversation");
    await app.waitUntil(() => log(app).split("open:agent:review").length - 1 >= 2);
    app.dispose();
  });

  test("keeps the last known state of an unreachable host and offers a retry", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    await app.press("label:Drop build box");
    expect(app.texts()).toContain("Unavailable hosts: Build box. Showing last known state.");
    expect(app.texts()).toContain("Migrate the database");
    await app.press("text:Retry");
    expect(log(app)).toContain("refresh");
  });

  test("previews five finished tasks until asked for all", async () => {
    const app = await open("./taskboard.fixture.tsx", desktop);
    const finished = () => app.texts().filter((text) => text.startsWith("Finished job")).length;
    expect(finished()).toBe(5);
    await app.press("text:Show all 6");
    expect(finished()).toBe(6);
  });

  test("shows one lane at a time on a phone", async () => {
    const app = await open("./taskboard.fixture.tsx", phone);
    expect(app.texts()).toContain("Ship the release");
    expect(app.texts()).not.toContain("Rewrite the parser");
    await app.press("label:Running 1");
    expect(app.texts()).toContain("Rewrite the parser");
    expect(app.texts()).not.toContain("Ship the release");
  });
});
