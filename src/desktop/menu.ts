// Application menu and Dock menu built strictly from the single source of truth
// (`src/shell/shortcuts.ts` and `CommandRegistryPort`) — no duplicated shortcut tables.

import { cleanup, effect, platform } from "nsh";
import { isAvailable as desktopAvailable, Menu, type MenuItem } from "nsh/desktop";

import type { CommandRegistryPort } from "@/contracts";
import { defaultKeys, SHORTCUTS } from "@/shell/shortcuts";

export interface ApplicationMenuOptions {
  readonly appName: string;
  readonly registry: CommandRegistryPort;
  readonly isMac: boolean;
  readonly capturingShortcut?: boolean;
  readonly onNewWindow?: () => void;
  readonly onOpenSettings?: () => void;
}

function commandItem(
  registry: CommandRegistryPort,
  id: string,
  options: {
    readonly isMac: boolean;
    readonly bindShortcut: boolean;
    readonly labelOverride?: string;
    readonly when?: "always" | "auto" | "notEditing";
  },
): MenuItem | null {
  const row = SHORTCUTS.find((entry) => entry.id === id);
  const command = registry.get(id);
  if (!command && !row) return null;
  const label = options.labelOverride ?? command?.title ?? row?.label ?? id;
  const shortcut = options.bindShortcut
    ? (registry.shortcutFor(id) ?? defaultKeys(id, options.isMac))
    : undefined;
  const enabled = command?.when ? command.when() : Boolean(command);
  return {
    label,
    shortcut,
    when: options.when ?? (row?.notEditing ? "notEditing" : "always"),
    disabled: !enabled,
    onSelect: () => {
      if (command && (!command.when || command.when())) {
        void command.run();
      }
    },
  };
}

/**
 * Pure builder for the application menu matching upstream `features/menu.ts`.
 * Every command shortcut comes from `CommandRegistryPort` / `SHORTCUTS`.
 * On macOS, native menu items carry shortcuts for display and execution (and `commands.ts`
 * avoids double-binding those ids); on Linux/Windows `keymap.bind` remains the single handler
 * so `yieldsToTerminal` and `inCommandCenter` semantics stay exact without double-firing.
 */
export function buildApplicationMenu(options: ApplicationMenuOptions): MenuItem[] {
  const { appName, registry, isMac } = options;
  const bindShortcut = isMac && !options.capturingShortcut;

  const fileSubmenu: (MenuItem | null)[] = [
    options.onNewWindow
      ? {
          label: "New Window",
          shortcut: bindShortcut ? "mod+shift+n" : undefined,
          onSelect: options.onNewWindow,
        }
      : null,
    commandItem(registry, "shell.new-project", { isMac, bindShortcut }),
    commandItem(registry, "shell.new-workspace", { isMac, bindShortcut }),
    { type: "separator" },
    commandItem(registry, "shell.new-tab", { isMac, bindShortcut }),
    commandItem(registry, "shell.close-tab", { isMac, bindShortcut }),
  ];

  const viewSubmenu: (MenuItem | null)[] = [
    commandItem(registry, "files.quickOpen", { isMac, bindShortcut }),
    commandItem(registry, "files.search", { isMac, bindShortcut }),
    { type: "separator" },
    commandItem(registry, "shell.toggle-sidebar", { isMac, bindShortcut }),
    commandItem(registry, "shell.toggle-explorer", { isMac, bindShortcut }),
    commandItem(registry, "shell.toggle-both", { isMac, bindShortcut }),
    commandItem(registry, "shell.focus-mode", { isMac, bindShortcut }),
    commandItem(registry, "shell.cycle-theme", { isMac, bindShortcut }),
    { type: "separator" },
    commandItem(registry, "shell.shortcuts", { isMac, bindShortcut }),
    { role: "toggleFullScreen" },
  ];

  const windowSubmenu: MenuItem[] = [
    { role: "minimize" },
    { role: "zoom" },
    ...(isMac ? [] : [{ type: "separator" as const }, { role: "close" as const }]),
  ];

  const items: MenuItem[] = [];
  if (isMac) {
    items.push({
      label: appName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        options.onOpenSettings
          ? {
              label: "Settings…",
              shortcut: bindShortcut ? registry.shortcutFor("shell.settings") ?? "mod+," : undefined,
              onSelect: options.onOpenSettings,
            }
          : commandItem(registry, "shell.settings", { isMac, bindShortcut }),
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  items.push(
    { label: "File", submenu: fileSubmenu },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    { label: "View", submenu: viewSubmenu },
    { label: "Window", submenu: windowSubmenu },
  );

  return items;
}

/** Command IDs whose shortcuts are registered in the macOS application menu. */
export const MAC_MENU_SHORTCUT_IDS: ReadonlySet<string> = new Set([
  "shell.settings",
  "shell.new-project",
  "shell.new-workspace",
  "shell.new-tab",
  "shell.close-tab",
  "files.quickOpen",
  "files.search",
  "shell.toggle-sidebar",
  "shell.toggle-explorer",
  "shell.toggle-both",
  "shell.focus-mode",
  "shell.cycle-theme",
  "shell.shortcuts",
]);

/** Builds the macOS Dock icon menu. */
export function buildDockMenu(options: {
  readonly onNewWindow?: () => void;
  readonly onOpenSettings?: () => void;
}): MenuItem[] {
  const items: MenuItem[] = [];
  if (options.onNewWindow) {
    items.push({ label: "New Window", onSelect: options.onNewWindow });
  }
  if (options.onOpenSettings) {
    items.push({ label: "Settings…", onSelect: options.onOpenSettings });
  }
  return items;
}

/** Installs the reactive desktop application menu (and macOS Dock menu) for the current owner. */
export function setupApplicationMenu(options: Omit<ApplicationMenuOptions, "isMac">): void {
  if (!desktopAvailable) return;
  const isMac = platform.os === "macos";
  effect(() => {
    Menu.setApplicationMenu(
      buildApplicationMenu({
        ...options,
        isMac,
      }),
    );
    if (isMac) {
      Menu.setDockMenu(
        buildDockMenu({
          onNewWindow: options.onNewWindow,
          onOpenSettings: options.onOpenSettings,
        }),
      );
    }
  });
  cleanup(() => {
    Menu.setApplicationMenu(null);
    if (isMac) Menu.setDockMenu(null);
  });
}
