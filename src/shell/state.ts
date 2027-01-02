// Shell-local UI state shared by the desktop, tablet and compact frames and by the shortcuts.
// Dock layouts, sidebar width and active panel ids live outside the component tree. The first two
// persist to `Storage`; the chosen tab persists with the tabs, in the store.

import { signal, Storage } from "nsh";
import type { DockAreaLayout } from "nsh/base";

import { hostScopedKey, type OpenWorkspacePanel } from "@/contracts";

import {
  DEFAULT_RIGHT_DOCK_SIZE,
  DOCK_LAYOUT_VERSION,
  parsePersistedWorkspaceLayout,
  serializeWorkspaceLayout,
} from "./dock-layout";

export type ExplorerKind = "changes_tree" | "files" | "pull_request";

export type StatusItemId = "host" | "branch" | "diff" | "context" | "usage" | "version";

export interface RightDockMeta {
  /** Whether default right-dock tabs (Changes/Files/PR or Files) have been initialized once. */
  readonly initialized: boolean;
  /** Whether the right dock stays open as an empty launcher when its tabs are all closed. */
  readonly emptyOpen: boolean;
  /** Last remembered width of the right dock. */
  readonly size: number;
}

const DEFAULT_RIGHT_DOCK_META: RightDockMeta = {
  initialized: false,
  emptyOpen: false,
  size: DEFAULT_RIGHT_DOCK_SIZE,
};

/** Quiet by default: only the host and the branch; every number lives in their popovers. */
const DEFAULT_STATUS_ITEMS: readonly StatusItemId[] = ["host", "branch"];
const DEFAULT_SIDEBAR_WIDTH = 300;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 600;

const STATUS_KEY = "ait.shell.statusItems.v1";
const SIDEBAR_WIDTH_KEY = "ait.shell.sidebarWidth.v1";
const DOCK_LAYOUT_V1_PREFIX = "ait.shell.dockLayout.v1";
const DOCK_LAYOUT_V2_PREFIX = "ait.shell.dockLayout.v2";

interface ScopedAnchor {
  readonly panelId: string;
  readonly scopeKey: string | null;
}

const sidebarVisibleSig = signal(true);
const sidebarWidthSig = signal(DEFAULT_SIDEBAR_WIDTH);
const drawerOpenSig = signal(false);
const switcherOpenSig = signal(false);
const explorerOpenSig = signal(false);
const explorerKindSig = signal<ExplorerKind>("changes_tree");
const layoutsSig = signal<Readonly<Record<string, DockAreaLayout>>>({});
const rightMetaSig = signal<Readonly<Record<string, RightDockMeta>>>({});
const activePanelsSig = signal<Readonly<Record<string, string | null>>>({});
const anchorSig = signal<ScopedAnchor | null>(null);
const renameAgentSig = signal<{ id: string; title: string; serverId?: string } | null>(null);
const renameTerminalSig = signal<{ id: string; title: string; serverId: string } | null>(null);
export interface CloseConfirmOptions {
  readonly closingPane?: boolean;
}

const closeConfirmSig = signal<readonly OpenWorkspacePanel[] | null>(null);
const closeConfirmOptionsSig = signal<CloseConfirmOptions | undefined>(undefined);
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
export const anchorPanelId = () => anchorSig()?.panelId ?? null;
export const renameAgent = () => renameAgentSig();
export const renameTerminal = () => renameTerminalSig();
export const closeConfirm = () => closeConfirmSig();
export const closeConfirmOptions = () => closeConfirmOptionsSig();
export const statusItems = () => statusItemsSig();

export const setSidebarVisible = (visible: boolean) => sidebarVisibleSig.set(visible);
export const setDrawerOpen = (open: boolean) => drawerOpenSig.set(open);
export const setSwitcherOpen = (open: boolean) => switcherOpenSig.set(open);
export const setExplorerOpen = (open: boolean) => explorerOpenSig.set(open);
export const setExplorerKind = (kind: ExplorerKind) => explorerKindSig.set(kind);
export const setAnchorPanelId = (
  panelId: string | null,
  workspaceId?: string,
  serverId?: string,
) => {
  if (panelId == null) {
    anchorSig.set(null);
    return;
  }
  const scopeKey = workspaceId ? dockLayoutKey(workspaceId, serverId) : null;
  anchorSig.set({ panelId, scopeKey });
};

/** Returns the anchor panel id only when it belongs to `(workspaceId, serverId)` (or is unscoped). */
export function anchorPanelIdFor(workspaceId: string, serverId?: string): string | null {
  const current = anchorSig();
  if (!current) return null;
  if (current.scopeKey != null && current.scopeKey !== dockLayoutKey(workspaceId, serverId)) {
    return null;
  }
  return current.panelId;
}

export const setRenameAgent = (
  agent: { id: string; title: string; serverId?: string } | null,
) => renameAgentSig.set(agent);
export const setRenameTerminal = (
  terminal: { id: string; title: string; serverId: string } | null,
) => renameTerminalSig.set(terminal);
export const setCloseConfirm = (
  panels: readonly OpenWorkspacePanel[] | null,
  options?: CloseConfirmOptions,
) => {
  closeConfirmSig.set(panels);
  closeConfirmOptionsSig.set(panels ? options : undefined);
};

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
  return `${DOCK_LAYOUT_V2_PREFIX}:${serverId ?? "global"}:${workspaceId}`;
}

export function legacyDockLayoutStorageKey(workspaceId: string, serverId?: string): string {
  return `${DOCK_LAYOUT_V1_PREFIX}:${serverId ?? "global"}:${workspaceId}`;
}

export function getDockLayout(
  workspaceId: string,
  serverId?: string,
): DockAreaLayout | undefined {
  return layoutsSig()[dockLayoutKey(workspaceId, serverId)];
}

export function getRightDockMeta(workspaceId: string, serverId?: string): RightDockMeta {
  return rightMetaSig()[dockLayoutKey(workspaceId, serverId)] ?? DEFAULT_RIGHT_DOCK_META;
}

const restoreState = new Map<string, "loading" | "loaded">();
const dirtyWhileLoading = new Set<string>();
const restorePromises = new Map<string, Promise<void>>();

function persistWorkspaceLayout(workspaceId: string, serverId?: string) {
  const key = dockLayoutKey(workspaceId, serverId);
  if (restoreState.get(key) === "loading") return;
  const layout = layoutsSig()[key];
  if (!layout) return;
  const meta = rightMetaSig()[key] ?? DEFAULT_RIGHT_DOCK_META;
  const payload = serializeWorkspaceLayout({
    version: DOCK_LAYOUT_VERSION,
    layout,
    rightInitialized: meta.initialized,
    rightEmptyOpen: meta.emptyOpen,
    rightSize: layout.right?.size ?? meta.size,
  });
  void Storage.setItem(dockLayoutStorageKey(workspaceId, serverId), payload);
}

export function setRightDockMeta(
  workspaceId: string,
  patch: Partial<RightDockMeta>,
  serverId?: string,
) {
  const key = dockLayoutKey(workspaceId, serverId);
  const current = rightMetaSig()[key] ?? DEFAULT_RIGHT_DOCK_META;
  const next: RightDockMeta = {
    initialized: patch.initialized ?? current.initialized,
    emptyOpen: patch.emptyOpen ?? current.emptyOpen,
    size: patch.size ?? current.size,
  };
  if (
    next.initialized === current.initialized &&
    next.emptyOpen === current.emptyOpen &&
    next.size === current.size
  ) {
    return;
  }
  rightMetaSig.update((map) => ({ ...map, [key]: next }));
  if (restoreState.get(key) === "loading") {
    dirtyWhileLoading.add(key);
  } else {
    persistWorkspaceLayout(workspaceId, serverId);
  }
}

export function setDockLayout(
  workspaceId: string,
  layout: DockAreaLayout,
  serverId?: string,
  options?: { readonly userEdit?: boolean },
) {
  const key = dockLayoutKey(workspaceId, serverId);
  let changed = false;
  layoutsSig.update((map) => {
    if (map[key] === layout) return map;
    changed = true;
    return { ...map, [key]: layout };
  });
  if (layout.right?.size != null) {
    const currentMeta = rightMetaSig()[key] ?? DEFAULT_RIGHT_DOCK_META;
    if (currentMeta.size !== layout.right.size || !currentMeta.initialized) {
      rightMetaSig.update((map) => ({
        ...map,
        [key]: {
          ...currentMeta,
          initialized: true,
          size: layout.right!.size!,
        },
      }));
    }
  }
  if (!changed) return;
  if (restoreState.get(key) === "loading") {
    if (options?.userEdit) dirtyWhileLoading.add(key);
    return;
  }
  persistWorkspaceLayout(workspaceId, serverId);
}

export function getRememberedActivePanel(
  workspaceId: string,
  serverId?: string,
): string | null | undefined {
  return activePanelsSig()[dockLayoutKey(workspaceId, serverId)];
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

export function restoreDockLayout(workspaceId: string, serverId?: string): Promise<void> {
  const key = dockLayoutKey(workspaceId, serverId);
  const existing = restorePromises.get(key);
  if (existing) return existing;
  restoreState.set(key, "loading");
  const promise = (async () => {
    try {
      const v2Key = dockLayoutStorageKey(workspaceId, serverId);
      const rawV2 = await Storage.getItem(v2Key);
      let persisted = parsePersistedWorkspaceLayout(rawV2);
      let migrated = false;
      if (!persisted) {
        const rawV1 = await Storage.getItem(legacyDockLayoutStorageKey(workspaceId, serverId));
        persisted = parsePersistedWorkspaceLayout(rawV1);
        migrated = persisted != null;
      }
      restoreState.set(key, "loaded");
      if (dirtyWhileLoading.delete(key)) {
        persistWorkspaceLayout(workspaceId, serverId);
        return;
      }
      if (persisted) {
        layoutsSig.update((map) => ({ ...map, [key]: persisted!.layout }));
        rightMetaSig.update((map) => ({
          ...map,
          [key]: {
            initialized: persisted!.rightInitialized ?? Boolean(persisted!.layout.right),
            emptyOpen: persisted!.rightEmptyOpen ?? false,
            size: persisted!.rightSize ?? persisted!.layout.right?.size ?? DEFAULT_RIGHT_DOCK_SIZE,
          },
        }));
        if (migrated) {
          persistWorkspaceLayout(workspaceId, serverId);
        }
      }
    } catch {
      restoreState.set(key, "loaded");
      // Ignore corrupt persisted layout and let reconciliation rebuild cleanly.
    }
  })();
  restorePromises.set(key, promise);
  return promise;
}

/** Resets in-memory workspace layout caches (for tests simulating app restart). */
export function resetDockLayoutMemory() {
  layoutsSig.set({});
  rightMetaSig.set({});
  activePanelsSig.set({});
  anchorSig.set(null);
  tabMenuSig.set(null);
  restoreState.clear();
  dirtyWhileLoading.clear();
  restorePromises.clear();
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
