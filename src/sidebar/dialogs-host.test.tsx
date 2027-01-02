import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 900, height: 800, platform: "linux" } as const;

describe("SidebarDialogs host scoping", () => {
  test("LabelManagerDialog lists and mutates labels on the workspace's Host, not the active Host", async () => {
    const app = await open("./dialogs-host.fixture.tsx", OPEN);
    await app.press("Open s2 labels");
    await app.waitFor("s2-only");
    expect(app.texts()).not.toContain("s1-only");

    await app.type("label:New label name", "ops");
    await app.press("Add");
    await app.waitUntil(() => app.texts("label:log").join("\n").includes("createLabel:s2:ops"));

    await app.press("label:Delete label s2-only");
    await app.waitUntil(() =>
      app.texts("label:log").join("\n").includes("deleteLabel:s2:s2/s2-only"),
    );
    app.dispose();
  });

  test("ImportSessionDialog pins serverId and workspaceId on open even if active workspace changes", async () => {
    const app = await open("./dialogs-host.fixture.tsx", OPEN);
    // The active workspace moves to s2/w2 while the dialog is open.
    await app.press("Switch on list");
    await app.press("Open import active");
    await app.waitFor("S1 Session");
    await app.waitFor("text:active:s2/w2");
    await app.press("label:Import S1 Session");
    await app.waitUntil(() =>
      app.texts("label:log").join("\n").includes("importSession:s1:s1/w1"),
    );
    app.dispose();
  });

  test("ImportSessionDialog opened for a specific serverId does not inherit another Host's active workspace", async () => {
    const app = await open("./dialogs-host.fixture.tsx", OPEN);
    await app.press("Select s2/w2");
    await app.press("Open import s1 only");
    await app.waitFor("S1 Session");
    await app.press("label:Import S1 Session");
    await app.waitUntil(() =>
      app.texts("label:log").join("\n").includes("importSession:s1:none"),
    );
    app.dispose();
  });

  test("ImportSessionDialog toggles Show all and refreshes", async () => {
    const app = await open("./dialogs-host.fixture.tsx", OPEN);
    await app.press("Open import active");
    await app.waitFor("S1 Session");
    expect(app.texts()).toContain("Show all");
    expect(app.texts("label:log").join("\n")).toContain("listImport:s1:/repo1");

    await app.press("Show all");
    await app.waitUntil(() => app.texts("label:log").join("\n").includes("listImport:s1:none"));
    app.dispose();
  });

  test("LabelManagerDialog and ImportSessionDialog reset draft and query when reopened", async () => {
    const app = await open("./dialogs-host.fixture.tsx", { ...OPEN, reducedMotion: true });
    await app.press("Open s2 labels");
    await app.waitFor("label:New label name");
    await app.type("label:New label name", "temp-draft");
    expect(app.value("label:New label name")).toBe("temp-draft");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Manage labels"));

    await app.press("Open s2 labels");
    await app.waitFor("label:New label name");
    expect(app.value("label:New label name")).toBe("");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Manage labels"));

    await app.press("Open import active");
    await app.waitFor("label:Filter external sessions");
    await app.type("label:Filter external sessions", "narrow");
    expect(app.value("label:Filter external sessions")).toBe("narrow");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("Import session"));

    await app.press("Open import active");
    await app.waitFor("label:Filter external sessions");
    expect(app.value("label:Filter external sessions")).toBe("");
    app.dispose();
  });
});
