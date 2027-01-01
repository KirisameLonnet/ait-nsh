/**
 * Top-level sidebar navigation visibility and ordering model, ported from
 * upstream Ait (`vendor/ait/apps/mobile/src/sidebar-nav/model.ts`).
 */

import type { SidebarNavPreference } from "@/contracts";
import { moveItem } from "@/ui/lib/move-item";

export const BUILTIN_SIDEBAR_NAV_IDS = [
  "new-workspace",
  "tasks",
  "history",
  "search",
  "shared",
  "schedules",
  "bots",
] as const;

export type BuiltinSidebarNavId = (typeof BUILTIN_SIDEBAR_NAV_IDS)[number];

export interface SidebarNavItem {
  readonly key: BuiltinSidebarNavId;
  readonly id: BuiltinSidebarNavId;
  readonly visible: boolean;
}

const BUILTIN_LABELS: Record<BuiltinSidebarNavId, string> = {
  "new-workspace": "New workspace",
  tasks: "Task Board",
  history: "History",
  search: "Search",
  shared: "Shared",
  schedules: "Schedules",
  bots: "Bots",
};

const EXPERIMENTAL_IDS: ReadonlySet<BuiltinSidebarNavId> = new Set(["bots"]);

export function sidebarNavLabel(id: BuiltinSidebarNavId): string {
  return BUILTIN_LABELS[id];
}

function isBuiltinSidebarNavId(key: string): key is BuiltinSidebarNavId {
  return (BUILTIN_SIDEBAR_NAV_IDS as readonly string[]).includes(key);
}

/**
 * Resolves offered items in display order. Experimental items are hidden when
 * `experimentalFeatures` is off while preserving their saved preference.
 */
export function resolveSidebarNavItems(input: {
  readonly preferences: readonly SidebarNavPreference[];
  readonly experimentalFeatures?: boolean;
}): SidebarNavItem[] {
  const items: SidebarNavItem[] = [];
  const placed = new Set<string>();
  const offered = (id: BuiltinSidebarNavId) =>
    input.experimentalFeatures === true || !EXPERIMENTAL_IDS.has(id);

  for (const preference of input.preferences) {
    if (placed.has(preference.key)) continue;
    if (isBuiltinSidebarNavId(preference.key) && offered(preference.key)) {
      placed.add(preference.key);
      items.push({ key: preference.key, id: preference.key, visible: preference.visible });
    }
  }

  for (const id of BUILTIN_SIDEBAR_NAV_IDS) {
    if (placed.has(id) || !offered(id)) continue;
    items.push({ key: id, id, visible: true });
  }
  return items;
}

function toPreferences(
  items: readonly SidebarNavItem[],
  previous: readonly SidebarNavPreference[],
): SidebarNavPreference[] {
  const remaining = items.map(({ key, visible }) => ({ key, visible }));
  const availableKeys = new Set<string>(remaining.map((p) => p.key));
  const preferences: SidebarNavPreference[] = [];
  const seen = new Set<string>();

  for (const preference of previous) {
    if (seen.has(preference.key)) continue;
    seen.add(preference.key);

    if (availableKeys.has(preference.key)) {
      const next = remaining.shift();
      if (next) preferences.push(next);
      continue;
    }

    if (isBuiltinSidebarNavId(preference.key)) {
      preferences.push({ key: preference.key, visible: preference.visible });
    }
  }

  preferences.push(...remaining);
  return preferences;
}

export function setSidebarNavItemVisible(input: {
  readonly items: readonly SidebarNavItem[];
  readonly key: string;
  readonly visible: boolean;
  readonly previous: readonly SidebarNavPreference[];
}): SidebarNavPreference[] {
  const items = input.items.map((item) =>
    item.key === input.key ? { ...item, visible: input.visible } : item,
  );
  return toPreferences(items, input.previous);
}

export function moveSidebarNavItem(input: {
  readonly items: readonly SidebarNavItem[];
  readonly key: string;
  readonly direction: "up" | "down";
  readonly previous: readonly SidebarNavPreference[];
}): SidebarNavPreference[] {
  const from = input.items.findIndex((item) => item.key === input.key);
  const to = input.direction === "up" ? from - 1 : from + 1;
  if (from === -1 || to < 0 || to >= input.items.length) {
    return toPreferences(input.items, input.previous);
  }
  const items = [...input.items];
  const [moved] = items.splice(from, 1);
  if (moved) items.splice(to, 0, moved);
  return toPreferences(items, input.previous);
}

/** The write of a drag (`ItemGroup` `onReorder`): the row at `from` lands at `to`. */
export function reorderSidebarNavItem(input: {
  readonly items: readonly SidebarNavItem[];
  readonly from: number;
  readonly to: number;
  readonly previous: readonly SidebarNavPreference[];
}): SidebarNavPreference[] {
  return toPreferences(moveItem(input.items, input.from, input.to), input.previous);
}
