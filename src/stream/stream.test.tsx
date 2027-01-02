import { describe, expect, open, test } from "nsh/test";

const OPEN_EXPORT = { width: 900, height: 1000, platform: "linux" } as const;
const OPEN_FOLLOW = { width: 800, height: 600, platform: "linux" } as const;
const LIST = "id:agent-timeline";
const JUMP = "label:Scroll to bottom";

describe("stream messages and timeline export", () => {
  test("exports timeline with scope and format and supports cancel and error", async () => {
    const app = await open("./stream-export.fixture.tsx", OPEN_EXPORT);
    await app.waitFor("label:Export and download");
    await app.press("Full timeline");
    await app.press("HTML");
    await app.press("label:Export and download");
    await app.waitFor("Saved chat.html");
    expect(app.texts().join("\n")).toContain("export:a1:timeline:html");

    await app.press("mode-hold");
    await app.press("label:Export and download");
    await app.waitFor("label:Cancel export");
    await app.press("label:Cancel export");
    await app.waitFor("Export cancelled.");
    expect(app.texts().join("\n")).toContain("cancel:a1:");

    await app.press("mode-error");
    await app.press("label:Export and download");
    await app.waitFor("Export exceeds the 16 MiB limit. Nothing was truncated.");

    await app.press("toggle-feature");
    await app.waitFor("Export unavailable. Connect to a host that supports timeline exports.");
    app.dispose();
  });

  test("renders Copy code, Spoke, Worked for duration with Failed status, and Rewind warning", async () => {
    const app = await open("./stream-export.fixture.tsx", OPEN_EXPORT);
    expect(app.texts()).toContain("Copy code");
    expect(app.texts()).toContain("Spoke");
    expect(app.texts()).toContain("Failed");
    expect(app.texts()).toContain("Worked for 5.0s");

    await app.press("label:Rewind to this message");
    await app.waitFor("This action cannot be undone");
    expect(app.texts()).toContain("Rewind conversation");
    expect(app.texts()).toContain("Rewind files");
    expect(app.texts()).toContain("Rewind conversation and files");
    await app.press("Rewind conversation");
    await app.waitUntil(() => app.texts().join("\n").includes("rewind:a1:t1:conversation"));
    app.dispose();
  });
});

describe("conversation", () => {
  test("follows the end until the reader leaves it, and keeps their place", async () => {
    const app = await open("stream.fixture.tsx", OPEN_FOLLOW);
    await app.waitFor("text:Message 139.");
    expect(app.shows(JUMP)).toBe(false);
    await app.press("text:add");
    await app.waitFor("text:Message 140.");

    await app.wheel(LIST, { x: 0, y: -600 });
    await app.waitFor(JUMP);
    const top = () => app.layout("text:Message 130.")!.y;
    const before = top();
    await app.press("text:add");
    await app.press("text:add");
    await app.waitUntil(() => app.shows(JUMP));
    expect(top()).toBe(before);

    await app.press(JUMP);
    await app.waitFor("text:Message 142.");
    await app.waitUntil(() => !app.shows(JUMP));
    app.dispose();
  });

  test("opens at its end when the history arrives after the view was built", async () => {
    const app = await open("stream.fixture.tsx", OPEN_FOLLOW);
    await app.press("text:loading");
    await app.press("text:read");
    await app.waitFor("text:Message 139.");
    await app.waitUntil(() => app.shows("text:Message 139.") && !app.shows(JUMP));
    app.dispose();
  });

  test("reads older messages near the top without moving the view", async () => {
    const app = await open("stream.fixture.tsx", OPEN_FOLLOW);
    await app.waitFor("text:Message 139.");
    await app.press("text:has older");
    expect(app.texts()).toContain("calls ");
    await app.wheel(LIST, { x: 0, y: -20000 });
    await app.waitFor("calls older");
    // The message that was first stays where it was; the older ones are above it.
    await app.waitFor("text:Message 99.");
    const first = app.layout("text:Message 100.")!.y;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(150);
    app.dispose();
  });

  test("says that older messages could not be read", async () => {
    const app = await open("stream.fixture.tsx", OPEN_FOLLOW);
    await app.waitFor("text:Message 139.");
    await app.press("text:older fails");
    await app.press("text:has older");
    await app.wheel(LIST, { x: 0, y: -20000 });
    await app.waitFor("Couldn't load agent history");
    app.dispose();
  });

  test("tells loading, failure, the empty conversation and a lost Host apart", async () => {
    const app = await open("stream.fixture.tsx", { ...OPEN_FOLLOW, clock: {} });
    await app.press("text:loading");
    expect(app.texts()).not.toContain("Start chatting with this agent...");
    await app.press("text:empty");
    await app.waitFor("Start chatting with this agent...");
    await app.press("text:failed");
    await app.waitFor("Failed to load agent");
    await app.waitFor("No history");
    await app.press("text:Retry");
    await app.waitFor("calls latest");
    await app.waitFor("text:Message 139.");

    await app.press("text:sync failed");
    await app.waitFor("Couldn't refresh agent history.");
    await app.press("text:Retry");
    await app.waitFor("calls latest,latest");

    await app.press("text:offline");
    await app.waitFor("Saved messages · pending update");
    expect(app.texts()).not.toContain("Reconnecting to host");
    await app.wait(2_000); // virtual time
    await app.waitFor("Reconnecting to host");
    await app.press("text:online");
    await app.press("text:catching up");
    await app.wait(2_000); // virtual time
    await app.waitFor("Updating messages");
    app.dispose();
  });

  test("clamps the active search hit when results shrink or clear", async () => {
    const app = await open("stream.fixture.tsx", OPEN_FOLLOW);
    await app.waitFor("text:Message 139.");
    await app.press("text:find");
    await app.waitFor("label:Find in conversation");
    await app.type("label:Find in conversation", "Message 13");
    await app.waitFor("text:1/10");
    await app.press("label:Next match");
    await app.waitFor("text:2/10");
    await app.press("label:Next match");
    await app.waitFor("text:3/10");

    // Shrink the stream to a single matching message: active hit clamps cleanly to 1/1.
    await app.press("text:shrink");
    await app.waitFor("text:1/1");

    // Empty the stream: hit counter shows 0.
    await app.press("text:empty");
    await app.waitFor("text:0");
    app.dispose();
  });
});
