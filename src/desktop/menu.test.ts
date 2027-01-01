import { describe, expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";

import { createCommandRegistry } from "@/contracts";
import { SHORTCUTS } from "@/shell/shortcuts";
import { buildApplicationMenu, buildDockMenu, MAC_MENU_SHORTCUT_IDS } from "./menu";

function flatten(items: readonly (MenuItem | null | undefined | false)[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const item of items) {
    if (!item) continue;
    out.push(item);
    if ("submenu" in item && item.submenu) out.push(...flatten(item.submenu));
  }
  return out;
}

describe("desktop application menu", () => {
  test("derives shortcuts from the shared CommandRegistry and SHORTCUTS table", () => {
    const registry = createCommandRegistry();
    for (const row of SHORTCUTS) {
      registry.register({
        id: row.id,
        title: row.label,
        category: "navigation",
        defaultShortcut: row.mac,
        run: () => {},
      });
    }
    registry.setShortcut("shell.toggle-sidebar", "mod+alt+b");

    const macMenu = buildApplicationMenu({
      appName: "Ait",
      registry,
      isMac: true,
      onNewWindow: () => {},
      onOpenSettings: () => {},
    });
    expect(macMenu[0]).toMatchObject({ label: "Ait" });
    const macFlat = flatten(macMenu);
    const toggleSidebar = macFlat.find((item) => "label" in item && item.label === "Toggle left sidebar");
    expect(toggleSidebar && "shortcut" in toggleSidebar ? toggleSidebar.shortcut : undefined).toBe(
      "mod+alt+b",
    );
    const dock = buildDockMenu({ onNewWindow: () => {}, onOpenSettings: () => {} });
    expect(dock).toHaveLength(2);

    // Every MAC_MENU_SHORTCUT_IDS entry exists in SHORTCUTS (no drift).
    for (const id of MAC_MENU_SHORTCUT_IDS) {
      expect(SHORTCUTS.some((row) => row.id === id)).toBe(true);
    }

    // Non-macOS omits the macOS App menu and leaves custom item shortcuts to keymap.bind.
    const linuxMenu = buildApplicationMenu({
      appName: "Ait",
      registry,
      isMac: false,
      onNewWindow: () => {},
    });
    expect(linuxMenu[0]).toMatchObject({ label: "File" });
    const linuxFlat = flatten(linuxMenu);
    const linuxSidebar = linuxFlat.find((item) => "label" in item && item.label === "Toggle left sidebar");
    expect(linuxSidebar && "shortcut" in linuxSidebar ? linuxSidebar.shortcut : undefined).toBeUndefined();
  });

  test("omits shortcut bindings while capturing a shortcut and disables unavailable commands", () => {
    const registry = createCommandRegistry();
    registry.register({
      id: "shell.new-project",
      title: "Open project",
      category: "workspace",
      defaultShortcut: "mod+o",
      when: () => false,
      run: () => {},
    });

    const menu = buildApplicationMenu({
      appName: "Ait",
      registry,
      isMac: true,
      capturingShortcut: true,
    });
    const item = flatten(menu).find((entry) => "label" in entry && entry.label === "Open project");
    expect(item && "disabled" in item ? item.disabled : undefined).toBe(true);
    expect(item && "shortcut" in item ? item.shortcut : undefined).toBeUndefined();
  });
});
