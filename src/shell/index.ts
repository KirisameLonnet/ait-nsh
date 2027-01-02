export { type ShellActions, type ShellMode, useShell } from "./actions";
export { AppShell, shellMode } from "./AppShell";
export { PanelHost, panelTitle } from "./PanelHost";
export {
  registerAllPanels,
  type RegisterAllPanelsOptions,
  taskboardPanelRegistration,
} from "./register-panels";
export { StatusBar } from "./StatusBar";
export {
  FULL_SCREEN_TITLE_BAR_HEIGHT,
  resolveTitleBarArea,
  type ResolveTitleBarAreaParams,
  titleBarArea,
} from "./title-bar-area";
export { TitleBarChrome } from "./TitleBarChrome";
export { CompactHeader } from "./CompactHeader";
export { SheetStack } from "./SheetStack";
export {
  clampSidebarWidth,
  dockLayoutKey,
  dockLayoutStorageKey,
  getDockLayout,
  getRememberedActivePanel,
  rememberActivePanel,
  restoreDockLayout,
  restoreShellState,
  restoreSidebarWidth,
  setDockLayout,
  setSidebarWidth,
  sidebarWidth,
} from "./state";
