import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 900, height: 1000, platform: "linux" } as const;

describe("stream messages and timeline export", () => {
  test("exports timeline with scope and format and supports cancel and error", async () => {
    const app = await open("./stream.fixture.tsx", OPEN);
    await app.waitFor("Export and download");
    await app.press("Whole saved Timeline");
    await app.press("HTML (.html)");
    await app.press("Export and download");
    await app.waitFor("Saved chat.html");
    expect(app.texts().join("\n")).toContain("export:a1:timeline:html");

    await app.press("mode-hold");
    await app.press("Export and download");
    await app.waitFor("Cancel export");
    await app.press("Cancel export");
    await app.waitFor("Export cancelled.");
    expect(app.texts().join("\n")).toContain("cancel:a1:");

    await app.press("mode-error");
    await app.press("Export and download");
    await app.waitFor("Export exceeds the 16 MiB limit. Nothing was truncated.");

    await app.press("toggle-feature");
    await app.waitFor("Export unavailable. Connect to a host that supports timeline exports.");
    app.dispose();
  });

  test("renders Copy code, Spoke, Worked for duration with Failed status, and Rewind warning", async () => {
    const app = await open("./stream.fixture.tsx", OPEN);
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
