// The user's order of a workspace's center tabs on phone and tablet. The store lists panels in the
// order they opened; a drag in the tab switcher writes the order here (persisted, per workspace).

import { signal, Storage } from "nsh";

import { hostScopedKey, type OpenWorkspacePanel } from "@/contracts";
import { impactHaptic, moveItem } from "@/ui";

const TAB_ORDER_PREFIX = "ait.shell.tabOrder.v1";

const orderSig = signal<Readonly<Record<string, readonly string[]>>>({});
const restored = new Set<string>();

export function tabOrderKey(workspaceId: string, serverId?: string): string {
  return serverId ? hostScopedKey(serverId, workspaceId) : workspaceId;
}

function storageKey(workspaceId: string, serverId?: string): string {
  return `${TAB_ORDER_PREFIX}:${serverId ?? "global"}:${workspaceId}`;
}

/** `list` with the ids of `order` first, in that order; the rest keep their relative order after. */
export function applyTabOrder<T extends { readonly panelId: string }>(
  list: readonly T[],
  order: readonly string[] | undefined,
): readonly T[] {
  if (!order || order.length === 0) return list;
  const rank = new Map(order.map((id, index) => [id, index]));
  const known = list.filter((item) => rank.has(item.panelId));
  const unknown = list.filter((item) => !rank.has(item.panelId));
  known.sort((a, b) => (rank.get(a.panelId) ?? 0) - (rank.get(b.panelId) ?? 0));
  return [...known, ...unknown];
}

export function savedTabOrder(workspaceId: string, serverId?: string): readonly string[] | undefined {
  return orderSig()[tabOrderKey(workspaceId, serverId)];
}

export function setTabOrder(workspaceId: string, ids: readonly string[], serverId?: string) {
  const key = tabOrderKey(workspaceId, serverId);
  orderSig.update((map) => ({ ...map, [key]: ids }));
  void Storage.setItem(storageKey(workspaceId, serverId), JSON.stringify(ids));
}

export function restoreTabOrder(workspaceId: string, serverId?: string) {
  const key = tabOrderKey(workspaceId, serverId);
  if (restored.has(key)) return;
  restored.add(key);
  void Storage.getItem(storageKey(workspaceId, serverId)).then((raw) => {
    if (!raw) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        orderSig.update((map) => (map[key] ? map : { ...map, [key]: parsed.map(String) }));
      }
    } catch {
      // Keep the opening order.
    }
  });
}

/** Moves `panel` within `panels` (the displayed center tabs) and remembers the result. */
export function reorderCenterTabs(
  panels: readonly OpenWorkspacePanel[],
  from: number,
  to: number,
) {
  const first = panels[0];
  if (!first) return;
  const ids = moveItem(
    panels.map((panel) => panel.panelId),
    from,
    to,
  );
  impactHaptic("light");
  setTabOrder(first.workspaceId, ids, first.serverId);
}
