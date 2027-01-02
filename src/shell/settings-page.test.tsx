import { describe, expect, open, test } from "nsh/test";

import { APP_SCOPE, createMockAitStore } from "@/contracts";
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
      expect(app.texts()).not.toContain("Editor");
      expect(app.texts()).not.toContain("Shared");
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
  test("each entry point's section lands on its page and removes editor/sharing from settings", () => {
    const at = (section?: string) => resolveInitialSettingsSelection(section);
    expect(at()).toEqual({ scope: "app", section: "general" });
    expect(at("sharing")).toEqual({ scope: "app", section: "general" });
    expect(at("editor")).toEqual({ scope: "app", section: "general" });
    for (const section of ["host", "usage", "terminals", "workspaces", "projects"]) {
      expect(at(section)).toEqual({ scope: "host", section });
    }
  });

  test("openSettings('sharing') opens top-level Shared panel outside settings", () => {
    const store = createMockAitStore();
    store.openSettings("sharing");
    expect(store.settingsRoute()).toBeNull();
    const wsId = store.activeWorkspaceId()!;
    const srvId = store.activeServerId()!;
    expect(store.openPanels(wsId, srvId).some((panel) => panel.target.kind === "sharing")).toBe(true);

    store.selectWorkspace(srvId, "");
    store.openSettings("sharing");
    expect(store.settingsRoute()).toBeNull();
    expect(store.openPanels(APP_SCOPE).some((panel) => panel.target.kind === "sharing")).toBe(true);
  });
});
