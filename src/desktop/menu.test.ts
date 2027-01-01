import { describe, expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";

import { SHORTCUTS } from "@/shell/shortcuts";
import { buildApplicationMenu } from "./menu";

function flatten(items: readonly (MenuItem | null | undefined | false)[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const item of items) {
    if (!item) continue;
    out.push(item);
    if ("submenu" in item && item.submenu) out.push(...flatten(item.submenu));
  }
  return out;
}

const labels = (menu: readonly MenuItem[]) => menu.map((item) => ("label" in item ? item.label : ""));

describe("desktop application menu", () => {
  test("has upstream's menus, and the app menu on macOS only", () => {
    const options = { appName: "Ait", canOpenWindow: true, onNewWindow: () => {} };
    expect(labels(buildApplicationMenu({ ...options, isMac: true }))).toEqual([
      "Ait",
      "File",
      "Edit",
      "View",
      "Window",
    ]);
    expect(labels(buildApplicationMenu({ ...options, isMac: false }))).toEqual([
      "File",
      "Edit",
      "View",
      "Window",
    ]);
  });

  test("takes no keystroke of the shortcut table", () => {
    const menu = flatten(
      buildApplicationMenu({ appName: "Ait", isMac: false, canOpenWindow: true, onNewWindow: () => {} }),
    );
    const table = new Set(SHORTCUTS.flatMap((row) => [row.mac, row.other, ...(row.aliases ?? [])]));
    for (const item of menu) {
      if ("shortcut" in item && item.shortcut) expect(table.has(item.shortcut)).toBe(false);
      expect("role" in item && item.role === "close").toBe(false);
    }
  });

  test("disables New Window while there is nothing to open", () => {
    const menu = flatten(
      buildApplicationMenu({ appName: "Ait", isMac: false, canOpenWindow: false, onNewWindow: () => {} }),
    );
    const item = menu.find((entry) => "label" in entry && entry.label === "New Window");
    expect(item && "disabled" in item ? item.disabled : undefined).toBe(true);
  });
});
