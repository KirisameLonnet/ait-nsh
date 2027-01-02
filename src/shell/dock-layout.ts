// Keeps a `DockArea` layout in step with the store's open panels without losing how the user arranged
// them. Pure functions, no signals.

import type { DockAreaLayout, DockNode, DockRegion } from "nsh/base";

import type { PanelHostZone } from "@/contracts";

export interface LayoutPanel {
  readonly panelId: string;
  readonly zone: PanelHostZone;
}

export type AllowedZonesResolver = (panelId: string) => readonly PanelHostZone[] | undefined;

export interface ReconcileOptions {
  /** The store's selected panel: displayed in whichever group holds it. */
  readonly activeId: string | null;
  /** New center panels join the group holding this one (else the first group). */
  readonly anchorId?: string | null;
  /** Open the dock holding `activeId` (set when the selection has just changed). */
  readonly reveal?: boolean;
  /** Optional zone policy per panel; any panel sitting in a disallowed region is homed back. */
  readonly allowedZones?: AllowedZonesResolver;
}

const RIGHT_DOCK_SIZE = 320;
const BOTTOM_DOCK_SIZE = 240;

type TabsNode = Extract<DockNode, { type: "tabs" }>;

function collectTabs(node: DockNode, out: TabsNode[]) {
  if (node.type === "tabs") out.push(node);
  else for (const child of node.children) collectTabs(child, out);
}

/** Every tab group of a layout, center first. */
export function tabGroups(layout: DockAreaLayout): TabsNode[] {
  const out: TabsNode[] = [];
  collectTabs(layout.center, out);
  for (const region of [layout.left, layout.right, layout.bottom]) {
    if (region) collectTabs(region.layout, out);
  }
  return out;
}

/** The panels displayed right now, one per non-empty group. */
export function displayedPanels(layout: DockAreaLayout): string[] {
  return tabGroups(layout).flatMap((group) => {
    const panel = group.panels[group.activeIndex ?? 0];
    return panel ? [panel] : [];
  });
}

/**
 * The tab the user chose in a reported layout: the newly displayed one of a group whose tabs are
 * unchanged. A tab dragged between groups changes both, so it chooses nothing.
 */
export function pickedPanel(before: DockAreaLayout, after: DockAreaLayout): string | undefined {
  const key = (group: TabsNode) => [...group.panels].sort().join("\n");
  const shown = (group: TabsNode) => group.panels[group.activeIndex ?? 0];
  const previous = new Map(tabGroups(before).map((group) => [key(group), shown(group)]));
  const changed = tabGroups(after).find(
    (group) => previous.has(key(group)) && previous.get(key(group)) !== shown(group),
  );
  return changed && shown(changed);
}

/** Drops panels not in `keep`, and the groups and splits that empties. */
function prune(node: DockNode, keep: ReadonlySet<string>): DockNode | null {
  if (node.type === "tabs") {
    const panels = node.panels.filter((id) => keep.has(id));
    if (panels.length === 0) return null;
    const previous = node.panels[node.activeIndex ?? 0];
    const index = previous ? panels.indexOf(previous) : -1;
    const activeIndex =
      index >= 0 ? index : Math.min(node.activeIndex ?? 0, panels.length - 1);
    return { ...node, panels, activeIndex };
  }
  const children: DockNode[] = [];
  const sizes: (number | null)[] = [];
  node.children.forEach((child, i) => {
    const kept = prune(child, keep);
    if (!kept) return;
    children.push(kept);
    sizes.push(node.sizes?.[i] ?? null);
  });
  if (children.length === 0) return null;
  return { ...node, children, ...(node.sizes ? { sizes } : {}) };
}

function pruneRegion(
  region: DockRegion | null | undefined,
  keep: ReadonlySet<string>,
): DockRegion | null {
  if (!region) return null;
  const layout = prune(region.layout, keep);
  return layout ? { ...region, layout } : null;
}

/**
 * Keeps only panels that are allowed in `zone` inside `node`, recording any evicted panel ids into
 * `displaced` so callers can re-home them to their first allowed zone.
 */
function pruneByZone(
  node: DockNode,
  zone: PanelHostZone | "left",
  allowedZones: AllowedZonesResolver,
  displaced: string[],
): DockNode | null {
  if (node.type === "tabs") {
    const panels: string[] = [];
    for (const id of node.panels) {
      const allowed = allowedZones(id);
      const ok =
        zone !== "left" && (!allowed || allowed.length === 0 || allowed.includes(zone));
      if (ok) {
        panels.push(id);
      } else {
        displaced.push(id);
      }
    }
    if (panels.length === 0) return null;
    const previous = node.panels[node.activeIndex ?? 0];
    const index = previous ? panels.indexOf(previous) : -1;
    const activeIndex =
      index >= 0 ? index : Math.min(node.activeIndex ?? 0, panels.length - 1);
    return { ...node, panels, activeIndex };
  }
  const children: DockNode[] = [];
  const sizes: (number | null)[] = [];
  node.children.forEach((child, i) => {
    const kept = pruneByZone(child, zone, allowedZones, displaced);
    if (!kept) return;
    children.push(kept);
    sizes.push(node.sizes?.[i] ?? null);
  });
  if (children.length === 0) return null;
  return { ...node, children, ...(node.sizes ? { sizes } : {}) };
}

function pruneRegionByZone(
  region: DockRegion | null | undefined,
  zone: PanelHostZone | "left",
  allowedZones: AllowedZonesResolver,
  displaced: string[],
): DockRegion | null {
  if (!region) return null;
  const layout = pruneByZone(region.layout, zone, allowedZones, displaced);
  return layout ? { ...region, layout } : null;
}

function insertIntoZone(
  state: { center: DockNode; right: DockRegion | null; bottom: DockRegion | null },
  panelId: string,
  zone: PanelHostZone,
  anchorId?: string | null,
) {
  const fresh: TabsNode = { type: "tabs", panels: [panelId], activeIndex: 0 };
  if (zone === "center") {
    const groups: TabsNode[] = [];
    collectTabs(state.center, groups);
    const target =
      groups.find((g) => anchorId != null && g.panels.includes(anchorId)) ?? groups[0];
    if (target) {
      target.panels.push(panelId);
    } else if (state.center.type === "split") {
      state.center = { ...state.center, children: [fresh] };
    }
    return;
  }
  const region = zone === "right" ? state.right : state.bottom;
  if (region) {
    const groups: TabsNode[] = [];
    collectTabs(region.layout, groups);
    if (groups[0]) {
      groups[0].panels.push(panelId);
      return;
    }
  }
  const made: DockRegion = {
    layout: fresh,
    size: zone === "right" ? RIGHT_DOCK_SIZE : BOTTOM_DOCK_SIZE,
    open: true,
  };
  if (zone === "right") state.right = made;
  else state.bottom = made;
}

/**
 * Validates every panel's current dock region against its `allowedZones` (for example after a user
 * drags a tab across panes or after restoring a saved layout). Disallowed panels are moved back to
 * their first allowed zone. Returns `layout` itself when every panel is already in a legal zone.
 */
export function enforceAllowedZones(
  layout: DockAreaLayout,
  allowedZones: AllowedZonesResolver,
  fallbackZoneFor?: (panelId: string) => PanelHostZone,
): DockAreaLayout {
  const displaced: string[] = [];
  const emptyCenter: DockNode = { type: "split", axis: "horizontal", children: [] };
  const center = pruneByZone(layout.center, "center", allowedZones, displaced) || emptyCenter;
  const right = pruneRegionByZone(layout.right, "right", allowedZones, displaced);
  const bottom = pruneRegionByZone(layout.bottom, "bottom", allowedZones, displaced);
  const left = pruneRegionByZone(layout.left, "left", allowedZones, displaced);

  if (displaced.length === 0) return layout;

  const state = { center, right, bottom };
  for (const panelId of displaced) {
    const allowed = allowedZones(panelId);
    const targetZone: PanelHostZone =
      allowed && allowed.length > 0
        ? allowed[0]!
        : fallbackZoneFor?.(panelId) ?? "center";
    insertIntoZone(state, panelId, targetZone);
  }

  return {
    center: state.center,
    ...(left ? { left } : {}),
    ...(state.right ? { right: state.right } : {}),
    ...(state.bottom ? { bottom: state.bottom } : {}),
  };
}

/** Returns `previous` itself when nothing changed, so callers can compare by identity. */
export function reconcileLayout(
  previous: DockAreaLayout | undefined,
  panels: readonly LayoutPanel[],
  options: ReconcileOptions,
): DockAreaLayout {
  const keep = new Set(panels.map((p) => p.panelId));
  const emptyCenter: DockNode = { type: "split", axis: "horizontal", children: [] };
  let center: DockNode = (previous && prune(previous.center, keep)) || emptyCenter;
  let right = pruneRegion(previous?.right, keep);
  let bottom = pruneRegion(previous?.bottom, keep);
  let left = pruneRegion(previous?.left, keep);

  if (options.allowedZones) {
    const validated = enforceAllowedZones(
      {
        center,
        ...(left ? { left } : {}),
        ...(right ? { right } : {}),
        ...(bottom ? { bottom } : {}),
      },
      options.allowedZones,
      (id) => panels.find((p) => p.panelId === id)?.zone ?? "center",
    );
    center = validated.center;
    left = validated.left ?? null;
    right = validated.right ?? null;
    bottom = validated.bottom ?? null;
  }

  const held = new Set(
    tabGroups({ center, left, right, bottom }).flatMap((group) => group.panels),
  );

  const state = { center, right, bottom };
  for (const panel of panels) {
    if (held.has(panel.panelId)) continue;
    held.add(panel.panelId);
    const allowed = options.allowedZones?.(panel.panelId);
    const zone: PanelHostZone =
      allowed && allowed.length > 0 && !allowed.includes(panel.zone)
        ? allowed[0]!
        : panel.zone;
    insertIntoZone(state, panel.panelId, zone, options.anchorId);
  }
  center = state.center;
  right = state.right;
  bottom = state.bottom;

  if (options.activeId != null) {
    for (const group of tabGroups({ center, left, right, bottom })) {
      const index = group.panels.indexOf(options.activeId);
      if (index >= 0) group.activeIndex = index;
    }
    if (options.reveal) {
      const holds = (region: DockRegion | null) =>
        region != null &&
        tabGroups({ center: region.layout }).some((g) => g.panels.includes(options.activeId!));
      if (right && holds(right)) right = { ...right, open: true };
      if (bottom && holds(bottom)) bottom = { ...bottom, open: true };
    }
  }

  const next: DockAreaLayout = {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };
  return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

/** Focus mode: the docks hide without forgetting whether they were open. */
export function closeDocks(layout: DockAreaLayout): DockAreaLayout {
  return {
    ...layout,
    ...(layout.right ? { right: { ...layout.right, open: false } } : {}),
    ...(layout.bottom ? { bottom: { ...layout.bottom, open: false } } : {}),
  };
}

/** A layout reported while docks were force-closed, with their remembered `open` restored. */
export function keepDockOpenState(
  reported: DockAreaLayout,
  saved: DockAreaLayout | undefined,
): DockAreaLayout {
  return {
    ...reported,
    ...(reported.right
      ? { right: { ...reported.right, open: saved?.right?.open ?? true } }
      : {}),
    ...(reported.bottom
      ? { bottom: { ...reported.bottom, open: saved?.bottom?.open ?? true } }
      : {}),
  };
}

/** A reported layout whose right dock has the width the window forced, with the saved width put back. */
export function keepRequestedDockSize(
  reported: DockAreaLayout,
  shown: DockAreaLayout,
  saved: DockAreaLayout | undefined,
): DockAreaLayout {
  const requested = saved?.right?.size;
  const forced = shown.right?.size;
  const size = reported.right?.size;
  if (!reported.right || requested == null || forced == null || size == null) return reported;
  if (forced === requested || Math.abs(size - forced) >= 1) return reported;
  return { ...reported, right: { ...reported.right, size: requested } };
}

export type PaneDirection = "left" | "right" | "up" | "down";

/** The indices of the children leading to the group that holds `panelId`. */
function pathTo(node: DockNode, panelId: string): number[] | null {
  if (node.type === "tabs") return node.panels.includes(panelId) ? [] : null;
  for (const [index, child] of node.children.entries()) {
    const rest = pathTo(child, panelId);
    if (rest) return [index, ...rest];
  }
  return null;
}

/** The group of the split tree next to the one holding `panelId`, if there is one that way. */
function neighborIn(root: DockNode, panelId: string, direction: PaneDirection): TabsNode | null {
  const path = pathTo(root, panelId);
  if (!path) return null;
  const axis = direction === "left" || direction === "right" ? "horizontal" : "vertical";
  const step = direction === "right" || direction === "down" ? 1 : -1;
  const nodes: DockNode[] = [root];
  for (const index of path) {
    const node = nodes[nodes.length - 1]!;
    if (node.type !== "split") return null;
    nodes.push(node.children[index]!);
  }
  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const node = nodes[depth]!;
    if (node.type !== "split" || node.axis !== axis) continue;
    let sibling = node.children[path[depth]! + step];
    if (!sibling) continue;
    while (sibling.type === "split") {
      const edge = sibling.axis === axis && step < 0 ? sibling.children.length - 1 : 0;
      sibling = sibling.children[edge]!;
    }
    return sibling;
  }
  return null;
}

/** The tab group holding `panelId`. */
export function groupOf(layout: DockAreaLayout, panelId: string): TabsNode | undefined {
  return tabGroups(layout).find((group) => group.panels.includes(panelId));
}

/** The panel a neighboring pane shows. */
export function neighborPanel(
  layout: DockAreaLayout,
  panelId: string,
  direction: PaneDirection,
): string | undefined {
  const group = neighborIn(layout.center, panelId, direction);
  return group?.panels[group.activeIndex ?? 0];
}

/** Moves the tab into the neighboring pane; `layout` itself when there is none that way. */
export function moveTab(layout: DockAreaLayout, panelId: string, direction: PaneDirection): DockAreaLayout {
  const target = neighborIn(layout.center, panelId, direction);
  if (!target) return layout;
  const edit = (node: DockNode): DockNode => {
    if (node === target) {
      const panels = [...target.panels, panelId];
      return { ...target, panels, activeIndex: panels.length - 1 };
    }
    if (node.type === "tabs") {
      const panels = node.panels.filter((id) => id !== panelId);
      return { ...node, panels, activeIndex: Math.min(node.activeIndex ?? 0, Math.max(0, panels.length - 1)) };
    }
    return { ...node, children: node.children.map(edit) };
  };
  const moved = edit(layout.center);
  const keep = new Set(tabGroups({ center: moved }).flatMap((group) => group.panels));
  return { ...layout, center: prune(moved, keep) ?? moved };
}

/** Gives `panelId` a pane of its own beside (or below) the rest of its group. */
export function splitOff(layout: DockAreaLayout, panelId: string, direction: "right" | "down"): DockAreaLayout {
  const axis = direction === "right" ? "horizontal" : "vertical";
  let done = false;
  const edit = (node: DockNode): DockNode => {
    if (node.type === "split") return { ...node, children: node.children.map(edit) };
    if (!node.panels.includes(panelId) || node.panels.length < 2) return node;
    done = true;
    const panels = node.panels.filter((id) => id !== panelId);
    return {
      type: "split",
      axis,
      children: [
        { ...node, panels, activeIndex: Math.min(node.activeIndex ?? 0, panels.length - 1) },
        { type: "tabs", panels: [panelId], activeIndex: 0 },
      ],
    };
  };
  const center = edit(layout.center);
  return done ? { ...layout, center } : layout;
}
