// Which terminal a terminal panel shows. A panel's target often names a request ("new terminal",
// "main"), not a terminal, so its tab menu asks here for the real one.

import type { OpenWorkspacePanel, TerminalSummary } from "@/contracts";

import { newTerminalRequest } from "./logic";

export interface ShownTerminal {
  readonly id: string;
  readonly title: string;
}

const readers = new Map<string, () => ShownTerminal | undefined>();

const keyOf = (serverId: string, workspaceId: string, targetId: string | undefined) =>
  `${serverId}|${workspaceId}|${targetId ?? ""}`;

/** Registers what a mounted panel shows; the result removes it. */
export function registerShownTerminal(
  panel: { readonly serverId: string; readonly workspaceId: string; readonly targetId?: string },
  read: () => ShownTerminal | undefined,
): () => void {
  const key = keyOf(panel.serverId, panel.workspaceId, panel.targetId);
  readers.set(key, read);
  return () => {
    if (readers.get(key) === read) readers.delete(key);
  };
}

export function titleOfTerminal(one: TerminalSummary, renamed?: string): string {
  return renamed || one.title || one.name;
}

/** The terminal shown in `panel`'s tab; undefined while none exists yet. */
export function shownTerminal(panel: OpenWorkspacePanel): ShownTerminal | undefined {
  if (panel.target.kind !== "terminal") return undefined;
  const targetId = panel.target.terminalId;
  const read = readers.get(keyOf(panel.serverId, panel.workspaceId, targetId));
  if (read) return read();
  if (targetId === "main" || newTerminalRequest(targetId)) return undefined;
  return { id: targetId, title: "" };
}
