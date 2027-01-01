// Application menu after upstream `features/menu.ts`: the app menu (macOS), File > New Window,
// Edit, View and Window. It lists no command of `shell/shortcuts.ts`, so that table stays the one
// place a command's keys are written and `keymap.bind` their one handler. Upstream's zoom, reload
// and developer tools items have no NSH equivalent and are left out.

import { cleanup, effect, platform } from "nsh";
import { isAvailable as desktopAvailable, Menu, type MenuItem } from "nsh/desktop";

export interface ApplicationMenuOptions {
  readonly appName: string;
  readonly isMac: boolean;
  readonly canOpenWindow: boolean;
  readonly onNewWindow: () => void;
}

/** Pure builder of the application menu. */
export function buildApplicationMenu(options: ApplicationMenuOptions): MenuItem[] {
  const { appName, isMac } = options;
  const appMenu: MenuItem = {
    label: appName,
    submenu: [
      { role: "about" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "showAll" },
      { type: "separator" },
      { role: "quit" },
    ],
  };
  return [
    ...(isMac ? [appMenu] : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Window",
          shortcut: "mod+shift+n",
          disabled: !options.canOpenWindow,
          onSelect: options.onNewWindow,
        },
      ],
    },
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
    { label: "View", submenu: [{ role: "toggleFullScreen" }] },
    // No `close` role: its platform shortcut is Ctrl+W outside macOS, which closes a tab here.
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }] },
  ];
}

export interface ApplicationMenuOwner {
  readonly canOpenWindow: () => boolean;
  readonly onNewWindow: () => void;
}

// Every window renders the shell; the menu belongs to the app and stays until the last one goes.
let owners = 0;

/** Installs the application menu for the current owner; call from a component body. */
export function setupApplicationMenu(appName: string, owner: ApplicationMenuOwner): void {
  if (!desktopAvailable) return;
  owners += 1;
  effect(() => {
    Menu.setApplicationMenu(
      buildApplicationMenu({
        appName,
        isMac: platform.os === "macos",
        canOpenWindow: owner.canOpenWindow(),
        onNewWindow: owner.onNewWindow,
      }),
    );
  });
  cleanup(() => {
    owners -= 1;
    if (owners === 0) Menu.setApplicationMenu(null);
  });
}
