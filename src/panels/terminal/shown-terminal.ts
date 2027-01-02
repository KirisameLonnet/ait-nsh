// Which terminal a terminal panel shows. A panel's target often names a request ("new terminal",
// "main"), not a terminal, so its tab menu and tab bar ask here for the real one.

import { signal } from "nsh";

import type { OpenWorkspacePanel, TerminalSummary } from "@/contracts";

import { newTerminalRequest } from "./logic";

export interface ShownTerminal {
  readonly id: string;
  readonly title: string;
}

const readers = new Map<string, () => ShownTerminal | undefined>();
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
  if (targetId === "main" || newTerminalRequest(targetId)) return undefined;
  return { id: targetId, title: "" };
}
