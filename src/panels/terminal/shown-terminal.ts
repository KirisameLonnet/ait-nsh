// Which terminal a terminal panel shows and the actions its mounted view exposes. A panel's target
// often names a request ("new terminal"), not a terminal, so its tab menu and tab bar ask here for
// the real one.

import { signal } from "nsh";

import type { OpenWorkspacePanel, TerminalSummary } from "@/contracts";

import { newTerminalRequest } from "./logic";

export interface ShownTerminal {
  readonly id: string;
  readonly title: string;
}

export interface TerminalTabActions {
  readonly openFind: () => void;
  readonly paste: () => Promise<void>;
  readonly openLinks: () => Promise<void>;
  readonly clear: () => void;
  readonly readOnly: () => boolean;
}

const readers = new Map<string, () => ShownTerminal | undefined>();
const actionHandlers = new Map<string, TerminalTabActions>();
const readersVersion = signal(0);

const keyOf = (serverId: string, workspaceId: string, targetId: string | undefined) =>
  `${serverId}|${workspaceId}|${targetId ?? ""}`;

/** Registers what a mounted panel shows; the result removes it. */
export function registerShownTerminal(
  panel: { readonly serverId: string; readonly workspaceId: string; readonly targetId?: string },
  read: () => ShownTerminal | undefined,
): () => void {
  const key = keyOf(panel.serverId, panel.workspaceId, panel.targetId);
  readers.set(key, read);
  readersVersion.update((v) => v + 1);
  return () => {
    if (readers.get(key) === read) {
      readers.delete(key);
      readersVersion.update((v) => v + 1);
    }
  };
}

/** Registers Find/Paste/Links/Clear handlers for a mounted terminal tab so the tab context menu can invoke them. */
export function registerTerminalActions(
  panel: { readonly serverId: string; readonly workspaceId: string; readonly targetId?: string },
  actions: TerminalTabActions,
): () => void {
  const key = keyOf(panel.serverId, panel.workspaceId, panel.targetId);
  actionHandlers.set(key, actions);
  readersVersion.update((v) => v + 1);
  return () => {
    if (actionHandlers.get(key) === actions) {
      actionHandlers.delete(key);
      readersVersion.update((v) => v + 1);
    }
  };
}

/** Returns the mounted action handlers for a terminal panel, if mounted. */
export function terminalActionsFor(panel: OpenWorkspacePanel): TerminalTabActions | undefined {
  if (panel.target.kind !== "terminal") return undefined;
  readersVersion();
  return actionHandlers.get(keyOf(panel.serverId, panel.workspaceId, panel.target.terminalId));
}

export function titleOfTerminal(one: TerminalSummary, renamed?: string, oscTitle?: string): string {
  return renamed?.trim() || one.title?.trim() || oscTitle?.trim() || one.name;
}

/** Reactive title for the workspace tab bar; updates when the terminal loads, emits a title, or is renamed. */
export function shownTerminalTitle(panel: {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly targetId?: string;
}): string | undefined {
  readersVersion();
  const read = readers.get(keyOf(panel.serverId, panel.workspaceId, panel.targetId));
  const title = read?.()?.title?.trim();
  return title || undefined;
}

/** The terminal shown in `panel`'s tab; undefined while none exists yet. */
export function shownTerminal(panel: OpenWorkspacePanel): ShownTerminal | undefined {
  if (panel.target.kind !== "terminal") return undefined;
  readersVersion();
  const targetId = panel.target.terminalId;
  const read = readers.get(keyOf(panel.serverId, panel.workspaceId, targetId));
  const shown = read?.();
  if (shown) return shown;
  // Not listed yet: a tab of a terminal is still that terminal's.
  if (!targetId.trim() || targetId === "main" || newTerminalRequest(targetId)) return undefined;
  return { id: targetId, title: "" };
}
