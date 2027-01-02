// Shell-local UI state shared by the desktop, tablet and compact frames and by the shortcuts.
// Dock layouts, sidebar width and active panel ids live outside the component tree. The first two
// persist to `Storage`; the chosen tab persists with the tabs, in the store.

import { signal, Storage } from "nsh";
import type { DockAreaLayout } from "nsh/base";

import { hostScopedKey, type OpenWorkspacePanel } from "@/contracts";

export type ExplorerKind = "changes_tree" | "files" | "pull_request";

export type StatusItemId = "host" | "branch" | "diff" | "context" | "usage" | "version";

/** Quiet by default: only the host and the branch; every number lives in their popovers. */
const DEFAULT_STATUS_ITEMS: readonly StatusItemId[] = ["host", "branch"];
const DEFAULT_SIDEBAR_WIDTH = 300;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 600;

const STATUS_KEY = "ait.shell.statusItems.v1";
const SIDEBAR_WIDTH_KEY = "ait.shell.sidebarWidth.v1";
const DOCK_LAYOUT_PREFIX = "ait.shell.dockLayout.v1";

const sidebarVisibleSig = signal(true);
const sidebarWidthSig = signal(DEFAULT_SIDEBAR_WIDTH);
const drawerOpenSig = signal(false);
const switcherOpenSig = signal(false);
const explorerOpenSig = signal(false);
const explorerKindSig = signal<ExplorerKind>("changes_tree");
const layoutsSig = signal<Readonly<Record<string, DockAreaLayout>>>({});
const activePanelsSig = signal<Readonly<Record<string, string | null>>>({});
const anchorSig = signal<string | null>(null);
const renameAgentSig = signal<{ id: string; title: string; serverId?: string } | null>(null);
const renameTerminalSig = signal<{ id: string; title: string; serverId: string } | null>(null);
const closeConfirmSig = signal<readonly OpenWorkspacePanel[] | null>(null);
const statusItemsSig = signal<readonly StatusItemId[]>(DEFAULT_STATUS_ITEMS);

const terminalFocusSig = signal(false);
const shortcutsOpenSig = signal(false);
const tabMenuSig = signal<string | null>(null);
const paneZoomRestores = new Map<string, () => void>();

/** Registers a callback to un-maximize the active zoomed pane of a desktop DockWorkspace. */
export function registerPaneZoomRestore(
  workspaceId: string,
  restore: () => void,
  serverId?: string,
): () => void {
  const key = dockLayoutKey(workspaceId, serverId);
  paneZoomRestores.set(key, restore);
  return () => {
    if (paneZoomRestores.get(key) === restore) paneZoomRestores.delete(key);
  };
}

/** Restores any maximized pane in `(workspaceId, serverId)` before splitting. */
export function restoreZoomedPane(workspaceId: string, serverId?: string): void {
  paneZoomRestores.get(dockLayoutKey(workspaceId, serverId))?.();
}

export function clearPaneZoomRestores(): void {
  paneZoomRestores.clear();
}

/** A terminal has the keyboard: the Ctrl chords are its own. */
export const terminalFocused = () => terminalFocusSig();
export const setTerminalFocused = (focused: boolean) => terminalFocusSig.set(focused);
export const shortcutsOpen = () => shortcutsOpenSig();
export const setShortcutsOpen = (open: boolean) => shortcutsOpenSig.set(open);
/** The pane (by its displayed panel) whose "new tab" menu is open; "" for a frame without panes. */
export const tabMenuAnchor = () => tabMenuSig();
export const setTabMenuAnchor = (panelId: string | null) => tabMenuSig.set(panelId);

export const sidebarVisible = () => sidebarVisibleSig();
export const sidebarWidth = () => sidebarWidthSig();
export const drawerOpen = () => drawerOpenSig();
export const switcherOpen = () => switcherOpenSig();
export const explorerOpen = () => explorerOpenSig();
export const explorerKind = () => explorerKindSig();
export const dockLayouts = () => layoutsSig();
export const rememberedActivePanels = () => activePanelsSig();
export const anchorPanelId = () => anchorSig();
export const renameAgent = () => renameAgentSig();
export const renameTerminal = () => renameTerminalSig();
export const closeConfirm = () => closeConfirmSig();
export const statusItems = () => statusItemsSig();

export const setSidebarVisible = (visible: boolean) => sidebarVisibleSig.set(visible);
export const setDrawerOpen = (open: boolean) => drawerOpenSig.set(open);
export const setSwitcherOpen = (open: boolean) => switcherOpenSig.set(open);
export const setExplorerOpen = (open: boolean) => explorerOpenSig.set(open);
export const setExplorerKind = (kind: ExplorerKind) => explorerKindSig.set(kind);
export const setAnchorPanelId = (panelId: string | null) => anchorSig.set(panelId);
export const setRenameAgent = (
  agent: { id: string; title: string; serverId?: string } | null,
) => renameAgentSig.set(agent);
export const setRenameTerminal = (
  terminal: { id: string; title: string; serverId: string } | null,
) => renameTerminalSig.set(terminal);
export const setCloseConfirm = (panels: readonly OpenWorkspacePanel[] | null) =>
  closeConfirmSig.set(panels);

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
}

export function setSidebarWidth(width: number) {
  const clamped = clampSidebarWidth(width);
  if (sidebarWidthSig() === clamped) return;
  sidebarWidthSig.set(clamped);
  void Storage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
}

export function dockLayoutKey(workspaceId: string, serverId?: string): string {
  return serverId ? hostScopedKey(serverId, workspaceId) : workspaceId;
}

export function dockLayoutStorageKey(workspaceId: string, serverId?: string): string {
  return `${DOCK_LAYOUT_PREFIX}:${serverId ?? "global"}:${workspaceId}`;
}

export function getDockLayout(
  workspaceId: string,
  serverId?: string,
): DockAreaLayout | undefined {
  const map = layoutsSig();
  if (serverId) {
    return map[dockLayoutKey(workspaceId, serverId)] ?? map[workspaceId];
  }
  return map[workspaceId];
}

export function setDockLayout(
  workspaceId: string,
  layout: DockAreaLayout,
  serverId?: string,
) {
  const key = dockLayoutKey(workspaceId, serverId);
  let changed = false;
  layoutsSig.update((map) => {
    if (map[key] === layout) return map;
    changed = true;
    return { ...map, [key]: layout };
  });
  if (changed) {
    void Storage.setItem(dockLayoutStorageKey(workspaceId, serverId), JSON.stringify(layout));
  }
}

export function getRememberedActivePanel(
  workspaceId: string,
  serverId?: string,
): string | null | undefined {
  const map = activePanelsSig();
  return serverId ? (map[dockLayoutKey(workspaceId, serverId)] ?? map[workspaceId]) : map[workspaceId];
}

export function rememberActivePanel(
  workspaceId: string,
  panelId: string | null,
  serverId?: string,
) {
  const key = dockLayoutKey(workspaceId, serverId);
  if (activePanelsSig()[key] === panelId) return;
  activePanelsSig.update((map) => ({ ...map, [key]: panelId }));
}

const restoredLayouts = new Set<string>();

function isDockLayout(value: unknown): value is DockAreaLayout {
  if (!value || typeof value !== "object") return false;
  const center = (value as { center?: unknown }).center;
  if (!center || typeof center !== "object") return false;
  const type = (center as { type?: unknown }).type;
  return type === "tabs" || type === "split";
}

export function restoreDockLayout(workspaceId: string, serverId?: string) {
  const key = dockLayoutKey(workspaceId, serverId);
  if (restoredLayouts.has(key)) return;
  restoredLayouts.add(key);
  void Storage.getItem(dockLayoutStorageKey(workspaceId, serverId)).then((raw) => {
    if (!raw) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isDockLayout(parsed)) {
        layoutsSig.update((map) => ({ ...map, [key]: parsed }));
      }
    } catch {
      // Ignore corrupt persisted layout and let reconciliation rebuild cleanly.
    }
  });
}

let statusRestored = false;
let sidebarWidthRestored = false;

export function restoreStatusItems() {
  if (statusRestored) return;
  statusRestored = true;
  void Storage.getItem(STATUS_KEY).then((raw) => {
    if (!raw) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) statusItemsSig.set(parsed as StatusItemId[]);
    } catch {
      // Keep the quiet default.
    }
  });
}

export function restoreSidebarWidth() {
  if (sidebarWidthRestored) return;
  sidebarWidthRestored = true;
  void Storage.getItem(SIDEBAR_WIDTH_KEY).then((raw) => {
    if (!raw) return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) sidebarWidthSig.set(clampSidebarWidth(parsed));
  });
}

export function restoreShellState() {
  restoreStatusItems();
  restoreSidebarWidth();
}

export function toggleStatusItem(id: StatusItemId) {
  statusItemsSig.update((list) =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id],
  );
  void Storage.setItem(STATUS_KEY, JSON.stringify(statusItemsSig()));
}
