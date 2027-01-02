import { describe, expect, test } from "nsh/test";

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
});
