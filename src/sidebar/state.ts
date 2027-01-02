// Sidebar-local UI state: dialog targets, collapsed sections, row density, and store-backed
// label / project / import / share / new-window actions.

import { batch, Clipboard, signal, Storage } from "nsh";
import { isAvailable as desktopAvailable, openPath, revealPath } from "nsh/desktop";

import { createDesktopOpenerPort } from "@/desktop/opener";
import type { AitStorePort, ProjectDescriptor, WorkspaceDescriptor, WorkspaceLabel } from "@/contracts";
import { isGuestHost, visibleHosts } from "@/hosts";
import { impactHaptic, moveItem, toast } from "@/ui";

import { buildSections, flattenSections, workspaceOrderKey } from "./model";

export interface ImportSessionTarget {
  readonly serverId?: string;
  readonly workspaceId?: string;
  readonly cwd?: string;
}

const renameTargetSig = signal<WorkspaceDescriptor | null>(null);
const archiveTargetSig = signal<WorkspaceDescriptor | null>(null);
const shareTargetSig = signal<WorkspaceDescriptor | null>(null);
const newWorkspaceOpenSig = signal(false);
const newProjectOpenSig = signal(false);
const importSessionTargetSig = signal<ImportSessionTarget | null>(null);
const recoveryOpenSig = signal(false);
const labelManagerOpenSig = signal(false);
const labelManagerServerSig = signal<string | null>(null);
const collapsedSig = signal<ReadonlySet<string>>(new Set());

export const renameTarget = () => renameTargetSig();
export const archiveTarget = () => archiveTargetSig();
export const shareTarget = () => shareTargetSig();
export const newWorkspaceOpen = () => newWorkspaceOpenSig();
export const newProjectOpen = () => newProjectOpenSig();
export const importSessionTarget = () => importSessionTargetSig();
export const recoveryOpen = () => recoveryOpenSig();
export const labelManagerOpen = () => labelManagerOpenSig();
export const labelManagerServerId = () => labelManagerServerSig();
export const collapsedSections = () => collapsedSig();

export const setRenameTarget = (ws: WorkspaceDescriptor | null) => renameTargetSig.set(ws);
export const setArchiveTarget = (ws: WorkspaceDescriptor | null) => archiveTargetSig.set(ws);
export const setShareTarget = (ws: WorkspaceDescriptor | null) => shareTargetSig.set(ws);
export interface NewWorkspacePreset {
  readonly serverId: string;
  readonly projectId: string;
}

const presetSig = signal<NewWorkspacePreset | null>(null);
/** The project the new workspace flow was opened for. */
export const newWorkspacePreset = () => presetSig();

/** Opens the new workspace flow, for one project when it is named. */
export function openNewWorkspace(preset?: NewWorkspacePreset) {
  batch(() => {
    presetSig.set(preset ?? null);
    newWorkspaceOpenSig.set(true);
  });
}
export const setNewWorkspaceOpen = (open: boolean) => {
  if (open) openNewWorkspace();
  else newWorkspaceOpenSig.set(false);
};
export const setNewProjectOpen = (open: boolean) => newProjectOpenSig.set(open);
export const setImportSessionTarget = (target: ImportSessionTarget | null) =>
  importSessionTargetSig.set(target);
export const setRecoveryOpen = (open: boolean) => recoveryOpenSig.set(open);
export const setLabelManagerOpen = (open: boolean, serverId?: string) => {
  batch(() => {
    labelManagerOpenSig.set(open);
    labelManagerServerSig.set(open ? (serverId ?? null) : null);
  });
};

let openNewWindowHandler: ((ws: WorkspaceDescriptor) => void) | null = null;

/** Registered by AppShell so Sidebar can open a workspace in a new desktop window without cyclic imports. */
export function setOpenNewWindowHandler(handler: ((ws: WorkspaceDescriptor) => void) | null): void {
  openNewWindowHandler = handler;
}

export function openWorkspaceInNewWindow(ws: WorkspaceDescriptor): void {
  if (!desktopAvailable) {
    toast.info("Multiple windows are only supported on desktop");
    return;
  }
  if (!openNewWindowHandler) {
    toast.error("New window handler is not ready");
    return;
  }
  openNewWindowHandler(ws);
}

export async function openWorkspaceInFileManager(ws: WorkspaceDescriptor, isLocalHost: boolean): Promise<void> {
  if (!desktopAvailable || !isLocalHost) {
    toast.info("File manager is only available for local workspaces on desktop");
    return;
  }
  // `openPath` needs the fs capability, which this app does not take: use the native opener.
  const opener = createDesktopOpenerPort();
  if (opener.isSupported()) {
    try {
      opener.openWithDefault(ws.path);
    } catch (error) {
      toast.error("Could not open in file manager", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }
  try {
    await openPath(ws.path);
  } catch {
    try {
      await revealPath(ws.path);
    } catch (error) {
      toast.error("Could not open in file manager", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

const membersTargetSig = signal<WorkspaceDescriptor | null>(null);
const removeProjectSig = signal<ProjectDescriptor | null>(null);
const limitsSig = signal<ReadonlyMap<string, number>>(new Map());
const pinnedProjectsSig = signal<ReadonlySet<string>>(new Set());
const PINNED_PROJECTS_KEY = "ait.sidebar.pinnedProjects.v1";
const pinnedOrderSig = signal<readonly string[]>([]);
const PINNED_ORDER_KEY = "ait.sidebar.pinnedOrder.v1";

/** Keys (`workspaceOrderKey`) of the pinned workspaces in this device's order. */
export const pinnedOrder = () => pinnedOrderSig();

/** Writes a drag inside the pinned group: `from` / `to` index the full pinned list. */
export function reorderPinned(all: readonly WorkspaceDescriptor[], from: number, to: number) {
  const next = moveItem(all.map(workspaceOrderKey), from, to);
  impactHaptic("light");
  pinnedOrderSig.set(next);
  void Storage.setItem(PINNED_ORDER_KEY, JSON.stringify(next));
}

/** The super workspace whose projects are being managed. */
export const membersTarget = () => membersTargetSig();
export const setMembersTarget = (ws: WorkspaceDescriptor | null) => membersTargetSig.set(ws);
export const removeProjectTarget = () => removeProjectSig();
export const setRemoveProjectTarget = (project: ProjectDescriptor | null) => removeProjectSig.set(project);
/** How many rows each section shows, where "Show more" was pressed. */
export const sectionLimits = () => limitsSig();
export const setSectionLimit = (key: string, limit: number | null) =>
  limitsSig.update((map) => {
    const next = new Map(map);
    if (limit == null) next.delete(key);
    else next.set(key, limit);
    return next;
  });
/** Section keys of the projects this device keeps on top. */
export const pinnedProjects = () => pinnedProjectsSig();

export function toggleProjectPin(key: string) {
  pinnedProjectsSig.update((set) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  void Storage.setItem(PINNED_PROJECTS_KEY, JSON.stringify([...pinnedProjectsSig()]));
}

export function toggleSection(key: string) {
  collapsedSig.update((set) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  });
}

// --- Row density ---------------------------------------------------------------

const DENSITY_KEY = "ait.sidebar.detailedRows.v1";
const detailedRowsSig = signal(false);

/** Off by default: rows are a status dot and a title. */
export const detailedRows = () => detailedRowsSig();

export function setDetailedRows(on: boolean) {
  detailedRowsSig.set(on);
  void Storage.setItem(DENSITY_KEY, on ? "1" : "0");
}

let restored = false;

export function restoreSidebarState() {
  if (restored) return;
  restored = true;
  void Storage.getItem(DENSITY_KEY).then((raw) => {
    if (raw === "1") detailedRowsSig.set(true);
  });
  void Storage.getItem(PINNED_ORDER_KEY).then((raw) => {
    if (!raw) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) pinnedOrderSig.set(parsed.map(String));
    } catch {
      // Keep the recency order.
    }
  });
  void Storage.getItem(PINNED_PROJECTS_KEY).then((raw) => {
    if (!raw) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) pinnedProjectsSig.set(new Set(parsed.map(String)));
    } catch {
      // Start with none pinned.
    }
  });
}

// --- Store-backed Labels -------------------------------------------------------

export const LABEL_COLOR_TOKENS: readonly WorkspaceLabel["colorToken"][] = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "primary",
  "info",
  "success",
  "warning",
  "destructive",
];

export function effectiveLabels(store: AitStorePort, serverId?: string): readonly WorkspaceLabel[] {
  return store.labels(serverId);
}

export function effectiveLabelIds(ws: WorkspaceDescriptor): readonly string[] {
  return ws.labelIds;
}

export function effectiveWorkspaces(store: AitStorePort): readonly WorkspaceDescriptor[] {
  return store.workspaces();
}

/** The sections of the tree as they are filtered and grouped now. */
export function sidebarSections(store: AitStorePort) {
  const allowedHostIds = new Set(visibleHosts(store.hosts()).map((host) => host.id));
  const hostsById = new Map(store.hosts().map((host) => [host.id, host]));
  const workspaces = effectiveWorkspaces(store).filter((ws) => {
    const host = hostsById.get(ws.serverId);
    return !host || !isGuestHost(host) || allowedHostIds.has(ws.serverId);
  });
  const projects = store.projects().filter((project) => {
    const host = hostsById.get(project.serverId);
    return !host || !isGuestHost(host) || allowedHostIds.has(project.serverId);
  });
  return buildSections(
    workspaces,
    projects,
    store.sidebarPrefs(),
    pinnedProjects(),
    pinnedOrder(),
  );
}

/** The workspaces on screen, top to bottom: what the number and previous/next keys walk. */
export function orderedWorkspaces(store: AitStorePort): WorkspaceDescriptor[] {
  return flattenSections(sidebarSections(store), collapsedSections(), sectionLimits()).flatMap(
    (row) => (row.type === "workspace" ? [row.workspace] : []),
  );
}

export function toggleWorkspaceLabel(store: AitStorePort, ws: WorkspaceDescriptor, labelId: string) {
  const assigned = !ws.labelIds.includes(labelId);
  store.setWorkspaceLabel(ws.id, labelId, assigned, ws.serverId);
}

export function createLabel(
  store: AitStorePort,
  name: string,
  colorToken?: WorkspaceLabel["colorToken"],
  serverId?: string,
) {
  const trimmed = name.trim();
  if (!trimmed) return;
  const existing = store.labels(serverId);
  const chosenColor =
    colorToken ?? LABEL_COLOR_TOKENS[existing.length % LABEL_COLOR_TOKENS.length] ?? "chart-1";
  store.createLabel({ name: trimmed, colorToken: chosenColor }, serverId);
}

export function updateLabel(
  store: AitStorePort,
  labelId: string,
  patch: Partial<Omit<WorkspaceLabel, "id">>,
  serverId?: string,
) {
  store.updateLabel(labelId, patch, serverId);
}

export function deleteLabel(store: AitStorePort, labelId: string, serverId?: string) {
  batch(() => {
    store.deleteLabel(labelId, serverId);
    const prefs = store.sidebarPrefs();
    if (prefs.labelFilterIds.includes(labelId)) {
      store.updateSidebarPrefs({
        labelFilterIds: prefs.labelFilterIds.filter((id) => id !== labelId),
      });
    }
  });
}

// --- Workspace actions -------------------------------------------------------

export function copyText(text: string, what: string) {
  void Clipboard.writeText(text).then((result) => {
    if (result === "failed") toast.error(`Could not copy ${what}`);
    else toast(`Copied ${what}`);
  });
}

/** Archives at once (optimistic) and offers Undo; a store that throws is rolled back. */
export function archiveWithUndo(store: AitStorePort, ws: WorkspaceDescriptor) {
  try {
    store.archiveWorkspace(ws.id, ws.serverId);
  } catch (error) {
    store.restoreWorkspace(ws.id, ws.serverId);
    toast.error("Archive failed", {
      description: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  toast(`Archived ${ws.title}`, {
    action: { label: "Undo", onPress: () => store.restoreWorkspace(ws.id, ws.serverId) },
  });
}
