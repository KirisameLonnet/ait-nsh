import { describe, expect, open, test } from "nsh/test";

const ENTRY = "shell.fixture.tsx";

describe("adaptive shell", () => {
  test("desktop shows the tree, the open tab and a quiet status bar", async () => {
    const app = await open(ENTRY, { width: 1360, height: 860, platform: "linux" });
    const texts = app.texts();
    expect(texts).toContain("NSH UI Foundation");
    expect(texts).toContain("UI Foundation Bootstrap");
    expect(texts).toContain("Local Workstation");
    // Numbers stay behind popovers.
    expect(texts.some((t) => t.includes("CPU"))).toBe(false);
    // Sidebar toggle remains available across expanded and collapsed states.
    expect(app.shows("label:Toggle sidebar")).toBe(true);
    await app.press("label:Toggle sidebar");
    expect(app.shows("label:Toggle sidebar")).toBe(true);
    await app.press("label:Toggle sidebar");
    expect(app.shows("label:Toggle sidebar")).toBe(true);
    app.dispose();
  });

  test("phone shows the header with the project and the current tab", async () => {
    const app = await open(ENTRY, { width: 390, height: 844, platform: "android" });
    const texts = app.texts();
    expect(texts).toContain("ait-nsh");
    expect(texts).toContain("UI Foundation Bootstrap");
    app.dispose();
  });

  test("tablet renders", async () => {
    const app = await open(ENTRY, { width: 1024, height: 768, platform: "ios" });
    expect(app.texts()).toContain("UI Foundation Bootstrap");
    app.dispose();
  });
});
