import { describe, expect, open, test } from "nsh/test";

import { resolveInitialSettingsSelection } from "@/settings/SettingsShell";

const ENTRY = "shell.fixture.tsx";
const desktop = { width: 1360, height: 860, platform: "linux" } as const;

describe("settings on a wide window", () => {
  test("takes the sidebar's place, and Back or Escape returns to the same tab", async () => {
    const app = await open(ENTRY, desktop);
    await app.press("label:Toggle sidebar");
    await app.press("label:Toggle sidebar");
    const before = app.texts();
    for (const leave of ["label:Back", "escape"]) {
      await app.keyboard.press("mod+,");
      await app.waitFor("label:Back");
      expect(app.texts()).toContain("App");
      expect(app.texts()).toContain("Appearance");
      expect(app.texts()).not.toContain("UI Foundation Bootstrap");
      if (leave === "escape") await app.keyboard.press("escape");
      else await app.press(leave);
      await app.waitUntil(() => app.count("label:Back") === 0);
      expect(app.texts()).toEqual(before);
    }
    app.dispose();
  });

  test("tablet has the same page", async () => {
    const app = await open(ENTRY, { width: 1024, height: 768, platform: "ios" });
    // The native split view takes presses itself and has none without a real platform: use keys.
    await app.keyboard.press("mod+,");
    await app.waitFor("label:Back");
    await app.keyboard.press("escape");
    await app.waitFor("UI Foundation Bootstrap");
    app.dispose();
  });
});

describe("settings sections", () => {
  test("each entry point's section lands on its page", () => {
    const at = (section?: string) => resolveInitialSettingsSelection(section);
    expect(at()).toEqual({ scope: "app", section: "general" });
    expect(at("sharing")).toEqual({ scope: "host", section: "access-rules" });
    for (const section of ["host", "usage", "terminals", "workspaces", "projects"]) {
      expect(at(section)).toEqual({ scope: "host", section });
    }
  });
});
