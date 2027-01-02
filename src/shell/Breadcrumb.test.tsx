import { describe, expect, open, test } from "nsh/test";

import { createMockAitStore } from "@/contracts";

import type { ShellActions } from "./actions";
import { pagePath } from "./Breadcrumb";

const shellOf = (patch: object) => ({ store: { ...createMockAitStore(), ...patch } }) as unknown as ShellActions;

describe("the path at the window's corner", () => {
  test("names the project and the workspace", () => {
    const shell = shellOf({ activeWorkspace: () => ({ projectName: "ait", title: "Fix login" }) });
    expect(pagePath(shell)).toEqual(["ait", "Fix login"]);
  });

  test("names the settings section over the workspace behind it", () => {
    const shell = shellOf({ settingsRoute: () => ({ section: "appearance" }) });
    expect(pagePath(shell)).toEqual(["Settings", "Appearance"]);
  });

  test("is the app's name while nothing is open", () => {
    expect(pagePath(shellOf({ activeWorkspace: () => null }))).toEqual(["Ait"]);
  });

  test("a narrow room shortens the workspace, never a short project name", async () => {
    const app = await open("./breadcrumb.fixture.tsx", { width: 600, height: 200, platform: "macos" });
    const natural = app.layout("id:natural")!.width;
    const room = app.layout("id:narrow")!;
    expect(app.layout("id:narrow >> text:ait-nsh")!.width).toBeGreaterThanOrEqual(natural - 1);
    const title = app.layout("id:narrow >> text:A workspace with a title far longer than the room")!;
    expect(title.x).toBeLessThan(room.x + room.width);
    app.dispose();
  });
});
