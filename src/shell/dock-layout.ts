// Keeps a `DockArea` layout in step with the store's open panels without losing how the user arranged
// them, and handles WM-style split/move/persistence operations across every region. Pure functions, no signals.

import type { DockAreaLayout, DockNode, DockRegion } from "nsh/base";

import type { PanelHostZone } from "@/contracts";

export interface LayoutPanel {
  readonly panelId: string;
  readonly zone: PanelHostZone;
  readonly replacedFromPanelId?: string;
  readonly replacedFromPanelIds?: readonly string[];
}

export type AllowedZonesResolver = (panelId: string) => readonly PanelHostZone[] | undefined;

/**
 * Resolves the canonical session key for a session tab (`agent` or `draft`), or `null` for
 * non-session tabs (files, diff, terminal, browser, PR, etc.). Used for default-pane relocation
 * and same-tab-bar deduplication.
 */
export type SessionKeyResolver = (panelId: string) => string | null;

/** Default session identity extracted from a panelId (strips optional `#...` copy suffix). */
export function defaultSessionKey(panelId: string): string | null {
  const base = panelId.split("#", 1)[0] ?? panelId;
  if (
    base.startsWith("panel-agent:") ||
    base.startsWith("panel-agent-") ||
    base.startsWith("panel-draft:") ||
    base.startsWith("panel-draft-")
  ) {
    return base.slice("panel-".length);
  }
  return null;
}

export interface ReconcileOptions {
  /** The store's selected panel: displayed in whichever group holds it. */
  readonly activeId: string | null;
  /** New panels whose zone matches the group holding `anchorId` join that exact group. */
  readonly anchorId?: string | null;
  /** Open the dock holding `activeId` (set when the selection has just changed). */
  readonly reveal?: boolean;
  /** Optional zone policy per panel; any panel sitting in a disallowed region is homed back. */
  readonly allowedZones?: AllowedZonesResolver;
  /** Optional session identity resolver for same-tab-bar deduplication. */
  readonly sessionKey?: SessionKeyResolver;
}

export const DOCK_LAYOUT_VERSION = 2;
export const DEFAULT_RIGHT_DOCK_SIZE = 320;
export const DEFAULT_BOTTOM_DOCK_SIZE = 240;

export interface PersistedWorkspaceLayout {
  readonly version: typeof DOCK_LAYOUT_VERSION;
  readonly layout: DockAreaLayout;
  /** Whether the right dock has ever been initialized with default tabs for this workspace. */
  readonly rightInitialized?: boolean;
  /** Whether the user left the right dock open after emptying it. */
  readonly rightEmptyOpen?: boolean;
  /** Last remembered width of the right dock (used even when temporarily empty). */
  readonly rightSize?: number;
}

type TabsNode = Extract<DockNode, { type: "tabs" }>;

function emptyCenterNode(): DockNode {
  return { type: "split", axis: "horizontal", children: [] };
}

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

/** Walks down the first non-empty child at every split to find the top-left tab group. */
function firstNonEmptyGroup(node: DockNode): TabsNode | null {
  if (node.type === "tabs") return node.panels.length > 0 ? node : null;
  for (const child of node.children) {
    const found = firstNonEmptyGroup(child);
    if (found) return found;
  }
  return null;
}

/**
 * Computes the default tab bar dynamically from the layout tree: always the pane occupying the
 * top-left corner (walking first child all the way down in center, falling back to open/non-empty
 * edge docks only when center is empty so a lone pane is always the default pane). Never stored as
 * a fixed id.
 */
export function defaultTabGroup(layout: DockAreaLayout): TabsNode | null {
  const fromCenter = firstNonEmptyGroup(layout.center);
  if (fromCenter) return fromCenter;
  if (layout.right && (layout.right.open ?? true)) {
    const g = firstNonEmptyGroup(layout.right.layout);
    if (g) return g;
  }
  if (layout.bottom && (layout.bottom.open ?? true)) {
    const g = firstNonEmptyGroup(layout.bottom.layout);
    if (g) return g;
  }
  if (layout.right) {
    const g = firstNonEmptyGroup(layout.right.layout);
    if (g) return g;
  }
  if (layout.bottom) {
    const g = firstNonEmptyGroup(layout.bottom.layout);
    if (g) return g;
  }
  return null;
}

/** True when `panelId` sits in the current top-left default tab bar. */
export function isInDefaultTabGroup(layout: DockAreaLayout, panelId: string): boolean {
  return defaultTabGroup(layout)?.panels.includes(panelId) ?? false;
}

/**
 * Deduplicates tabs strictly within one tab bar (`TabsNode`), preserving the existing (first)
 * position for each panel id and each non-null session key. If the active tab was a duplicate,
 * selection moves to the kept existing tab at its existing position.
 */
export function dedupeTabsNode(
  node: TabsNode,
  options?: {
    readonly sessionKey?: SessionKeyResolver;
    readonly preferSelectedKey?: string | null;
  },
): TabsNode {
  const resolveKey = options?.sessionKey ?? defaultSessionKey;
  const seenIds = new Map<string, number>();
  const seenSessions = new Map<string, number>();
  const panels: string[] = [];

  for (const id of node.panels) {
    if (seenIds.has(id)) continue;
    const key = resolveKey(id);
    if (key != null && seenSessions.has(key)) continue;
    const idx = panels.length;
    panels.push(id);
    seenIds.set(id, idx);
    if (key != null) seenSessions.set(key, idx);
  }

  const rawActive = node.activeIndex ?? 0;
  const activePanelId = node.panels[rawActive];
  let activeIndex: number;
  if (options?.preferSelectedKey != null && seenSessions.has(options.preferSelectedKey)) {
    activeIndex = seenSessions.get(options.preferSelectedKey)!;
  } else if (panels.length === 0) {
    activeIndex = 0;
  } else if (activePanelId !== undefined && seenIds.has(activePanelId)) {
    activeIndex = seenIds.get(activePanelId)!;
  } else {
    const activeKey = activePanelId !== undefined ? resolveKey(activePanelId) : null;
    if (activeKey != null && seenSessions.has(activeKey)) {
      activeIndex = seenSessions.get(activeKey)!;
    } else {
      activeIndex = Math.max(0, Math.min(rawActive, panels.length - 1));
    }
  }

  if (
    panels.length === node.panels.length &&
    activeIndex === (node.activeIndex ?? 0) &&
    panels.every((id, i) => id === node.panels[i])
  ) {
    return node;
  }
  return { ...node, panels, activeIndex };
}

function dedupeNode(node: DockNode, sessionKey: SessionKeyResolver): DockNode {
  if (node.type === "tabs") return dedupeTabsNode(node, { sessionKey });
  let changed = false;
  const children = node.children.map((child) => {
    const next = dedupeNode(child, sessionKey);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

/**
 * Deduplicates tabs within every individual tab bar of `layout`, leaving cross-pane duplicates
 * completely untouched. Returns `layout` by identity when nothing changed.
 */
export function dedupeLayoutGroups(
  layout: DockAreaLayout,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockAreaLayout {
  const center = dedupeNode(layout.center, sessionKey);
  const left = layout.left
    ? (() => {
        const next = dedupeNode(layout.left!.layout, sessionKey);
        return next === layout.left!.layout ? layout.left : { ...layout.left, layout: next };
      })()
    : undefined;
  const right = layout.right
    ? (() => {
        const next = dedupeNode(layout.right!.layout, sessionKey);
        return next === layout.right!.layout ? layout.right : { ...layout.right, layout: next };
      })()
    : undefined;
  const bottom = layout.bottom
    ? (() => {
        const next = dedupeNode(layout.bottom!.layout, sessionKey);
        return next === layout.bottom!.layout ? layout.bottom : { ...layout.bottom, layout: next };
      })()
    : undefined;
  if (
    center === layout.center &&
    left === layout.left &&
    right === layout.right &&
    bottom === layout.bottom
  ) {
    return layout;
  }
  return {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };
}

/** Returns which region currently holds `panelId`, or null when absent. */
export function regionOfPanel(
  layout: DockAreaLayout,
  panelId: string,
): PanelHostZone | "left" | null {
  const has = (node: DockNode): boolean =>
    node.type === "tabs"
      ? node.panels.includes(panelId)
      : node.children.some(has);
  if (has(layout.center)) return "center";
  if (layout.right && has(layout.right.layout)) return "right";
  if (layout.bottom && has(layout.bottom.layout)) return "bottom";
  if (layout.left && has(layout.left.layout)) return "left";
  return null;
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

/** Removes any panel ids outside `allowedPanelIds`, enforcing strict workspace isolation. */
export function filterLayoutToPanels(
  layout: DockAreaLayout,
  allowedPanelIds: ReadonlySet<string>,
): DockAreaLayout {
  const center = prune(layout.center, allowedPanelIds) || emptyCenterNode();
  const left = pruneRegion(layout.left, allowedPanelIds);
  const right = pruneRegion(layout.right, allowedPanelIds);
  const bottom = pruneRegion(layout.bottom, allowedPanelIds);
  const next: DockAreaLayout = {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };
  return JSON.stringify(layout) === JSON.stringify(next) ? layout : next;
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

function cloneNode(node: DockNode): DockNode {
  if (node.type === "tabs") {
    return { ...node, panels: [...node.panels] };
  }
  return {
    ...node,
    children: node.children.map(cloneNode),
    ...(node.sizes ? { sizes: [...node.sizes] } : {}),
  };
}

function appendUniqueToGroup(
  target: TabsNode,
  panelId: string,
  sessionKey: SessionKeyResolver,
): { readonly index: number; readonly existed: boolean } {
  const exactIdx = target.panels.indexOf(panelId);
  if (exactIdx >= 0) return { index: exactIdx, existed: true };
  const key = sessionKey(panelId);
  if (key != null) {
    const dupIdx = target.panels.findIndex((id) => sessionKey(id) === key);
    if (dupIdx >= 0) return { index: dupIdx, existed: true };
  }
  target.panels.push(panelId);
  return { index: target.panels.length - 1, existed: false };
}

function insertIntoZone(
  state: { center: DockNode; right: DockRegion | null; bottom: DockRegion | null },
  panelId: string,
  zone: PanelHostZone,
  anchorId?: string | null,
  preferredRightSize?: number,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): { readonly group: TabsNode; readonly index: number; readonly existed: boolean } {
  const fresh: TabsNode = { type: "tabs", panels: [panelId], activeIndex: 0 };
  if (zone === "center") {
    const groups: TabsNode[] = [];
    collectTabs(state.center, groups);
    const target =
      groups.find((g) => anchorId != null && g.panels.includes(anchorId)) ?? groups[0];
    if (target) {
      const res = appendUniqueToGroup(target, panelId, sessionKey);
      return { group: target, ...res };
    } else if (state.center.type === "split") {
      state.center = { ...state.center, children: [fresh] };
    } else {
      state.center = { type: "split", axis: "horizontal", children: [fresh] };
    }
    return { group: fresh, index: 0, existed: false };
  }
  const region = zone === "right" ? state.right : state.bottom;
  if (region) {
    const groups: TabsNode[] = [];
    collectTabs(region.layout, groups);
    const target =
      groups.find((g) => anchorId != null && g.panels.includes(anchorId)) ?? groups[0];
    if (target) {
      const res = appendUniqueToGroup(target, panelId, sessionKey);
      return { group: target, ...res };
    }
  }
  const made: DockRegion = {
    layout: fresh,
    size: zone === "right" ? (preferredRightSize ?? DEFAULT_RIGHT_DOCK_SIZE) : DEFAULT_BOTTOM_DOCK_SIZE,
    open: true,
  };
  if (zone === "right") state.right = made;
  else state.bottom = made;
  return { group: fresh, index: 0, existed: false };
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
  const center = pruneByZone(layout.center, "center", allowedZones, displaced) || emptyCenterNode();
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

function hasPanelInLayout(layout: DockAreaLayout, panelId: string): boolean {
  return tabGroups(layout).some((group) => group.panels.includes(panelId));
}

function renameInNode(node: DockNode, fromId: string, toId: string): DockNode {
  if (node.type === "tabs") {
    if (!node.panels.includes(fromId)) return node;
    const activeId = node.panels[node.activeIndex ?? 0];
    const panels = node.panels.includes(toId)
      ? node.panels.filter((id) => id !== fromId)
      : node.panels.map((id) => (id === fromId ? toId : id));
    const resolvedActive = activeId === fromId ? toId : activeId;
    const nextIdx = resolvedActive ? panels.indexOf(resolvedActive) : -1;
    const activeIndex = nextIdx >= 0 ? nextIdx : Math.min(node.activeIndex ?? 0, panels.length - 1);
    return { ...node, panels, activeIndex };
  }
  let changed = false;
  const children = node.children.map((child) => {
    const next = renameInNode(child, fromId, toId);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

/**
 * Renames `fromPanelId` to `toPanelId` in place across all regions of `layout`, keeping the exact
 * same group, tab position, and selection (`activeIndex`). An existing target in the same tab bar
 * keeps its position. Other tab bars retain their own copies of the target.
 */
export function renamePanelInLayout(
  layout: DockAreaLayout,
  fromPanelId: string,
  toPanelId: string,
): DockAreaLayout {
  if (!fromPanelId || fromPanelId === toPanelId) return layout;
  if (!hasPanelInLayout(layout, fromPanelId)) return layout;
  const center = renameInNode(layout.center, fromPanelId, toPanelId);
  const left = layout.left
    ? (() => {
        const next = renameInNode(layout.left!.layout, fromPanelId, toPanelId);
        return next === layout.left!.layout ? layout.left : { ...layout.left, layout: next };
      })()
    : undefined;
  const right = layout.right
    ? (() => {
        const next = renameInNode(layout.right!.layout, fromPanelId, toPanelId);
        return next === layout.right!.layout ? layout.right : { ...layout.right, layout: next };
      })()
    : undefined;
  const bottom = layout.bottom
    ? (() => {
        const next = renameInNode(layout.bottom!.layout, fromPanelId, toPanelId);
        return next === layout.bottom!.layout ? layout.bottom : { ...layout.bottom, layout: next };
      })()
    : undefined;
  if (
    center === layout.center &&
    left === layout.left &&
    right === layout.right &&
    bottom === layout.bottom
  ) {
    return layout;
  }
  return {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };
}

/** Returns `previous` itself when nothing changed, so callers can compare by identity. */
export function reconcileLayout(
  previous: DockAreaLayout | undefined,
  panels: readonly LayoutPanel[],
  options: ReconcileOptions,
): DockAreaLayout {
  const keep = new Set(panels.map((p) => p.panelId));
  let base = previous;
  if (base) {
    for (const panel of panels) {
      const chain = panel.replacedFromPanelIds?.length
        ? panel.replacedFromPanelIds
        : panel.replacedFromPanelId
          ? [panel.replacedFromPanelId]
          : [];
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        const fromId = chain[i]!;
        if (fromId === panel.panelId || keep.has(fromId)) continue;
        if (!hasPanelInLayout(base, fromId)) continue;
        base = renamePanelInLayout(base, fromId, panel.panelId);
        break;
      }
    }
  }
  let center: DockNode = (base && prune(base.center, keep)) || emptyCenterNode();
  let right = pruneRegion(base?.right, keep);
  let bottom = pruneRegion(base?.bottom, keep);
  let left = pruneRegion(base?.left, keep);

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

  const sessionKey = options.sessionKey ?? defaultSessionKey;
  const deduped = dedupeLayoutGroups(
    {
      center,
      ...(left ? { left } : {}),
      ...(right ? { right } : {}),
      ...(bottom ? { bottom } : {}),
    },
    sessionKey,
  );
  center = cloneNode(deduped.center);
  left = deduped.left ? { ...deduped.left, layout: cloneNode(deduped.left.layout) } : null;
  right = deduped.right ? { ...deduped.right, layout: cloneNode(deduped.right.layout) } : null;
  bottom = deduped.bottom ? { ...deduped.bottom, layout: cloneNode(deduped.bottom.layout) } : null;

  const held = new Set(
    tabGroups({ center, left, right, bottom }).flatMap((group) => group.panels),
  );

  const state = { center, right, bottom };
  let redirectedActiveId: string | null = null;
  for (const panel of panels) {
    if (held.has(panel.panelId)) continue;
    held.add(panel.panelId);
    const allowed = options.allowedZones?.(panel.panelId);
    const zone: PanelHostZone =
      allowed && allowed.length > 0 && !allowed.includes(panel.zone)
        ? allowed[0]!
        : panel.zone;
    const placed = insertIntoZone(state, panel.panelId, zone, options.anchorId, undefined, sessionKey);
    if (placed.existed && panel.panelId === options.activeId) {
      redirectedActiveId = placed.group.panels[placed.index] ?? null;
    }
  }
  center = state.center;
  right = state.right;
  bottom = state.bottom;

  const effectiveActiveId = redirectedActiveId ?? options.activeId;
  if (effectiveActiveId != null) {
    for (const group of tabGroups({ center, left, right, bottom })) {
      const index = group.panels.indexOf(effectiveActiveId);
      if (index >= 0) group.activeIndex = index;
    }
    if (options.reveal) {
      const holds = (region: DockRegion | null) =>
        region != null &&
        tabGroups({ center: region.layout }).some((g) => g.panels.includes(effectiveActiveId));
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

function pruneEmptyNodes(node: DockNode, unwrapSingle = false): DockNode | null {
  if (node.type === "tabs") return node.panels.length > 0 ? node : null;
  const children: DockNode[] = [];
  const sizes: (number | null)[] = [];
  node.children.forEach((child, i) => {
    const kept = pruneEmptyNodes(child, true);
    if (!kept) return;
    children.push(kept);
    sizes.push(node.sizes?.[i] ?? null);
  });
  if (children.length === 0) return null;
  if (unwrapSingle && children.length === 1) return children[0]!;
  return { ...node, children, ...(node.sizes ? { sizes } : {}) };
}

function pruneEmptyRegion(region: DockRegion | null | undefined): DockRegion | null {
  if (!region) return null;
  const layout = pruneEmptyNodes(region.layout);
  return layout ? { ...region, layout } : null;
}

/** Removes `panelId` from one specific tab group (not other panes holding cross-pane copies). */
function removeFromSingleGroup(
  layout: DockAreaLayout,
  panelId: string,
  avoidGroup?: TabsNode,
): DockAreaLayout {
  const cloned: DockAreaLayout = {
    center: cloneNode(layout.center),
    ...(layout.left ? { left: { ...layout.left, layout: cloneNode(layout.left.layout) } } : {}),
    ...(layout.right ? { right: { ...layout.right, layout: cloneNode(layout.right.layout) } } : {}),
    ...(layout.bottom ? { bottom: { ...layout.bottom, layout: cloneNode(layout.bottom.layout) } } : {}),
  };
  const origGroups = tabGroups(layout);
  const clonedGroups = tabGroups(cloned);
  const avoidIdx = avoidGroup ? origGroups.indexOf(avoidGroup) : -1;
  for (let i = 0; i < clonedGroups.length; i += 1) {
    if (i === avoidIdx) continue;
    const g = clonedGroups[i]!;
    const idx = g.panels.indexOf(panelId);
    if (idx < 0) continue;
    const activeId = g.panels[g.activeIndex ?? 0];
    g.panels = g.panels.filter((id) => id !== panelId);
    if (g.panels.length > 0) {
      const nextActive = activeId ? g.panels.indexOf(activeId) : -1;
      g.activeIndex = nextActive >= 0 ? nextActive : Math.min(g.activeIndex ?? 0, g.panels.length - 1);
    } else {
      g.activeIndex = 0;
    }
    break;
  }
  const center = pruneEmptyNodes(cloned.center) || emptyCenterNode();
  const left = pruneEmptyRegion(cloned.left);
  const right = pruneEmptyRegion(cloned.right);
  const bottom = pruneEmptyRegion(cloned.bottom);
  return {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };
}

/** Moves `panelId` from wherever it sits in `layout` into `targetZone` (creating/opening the dock as needed). */
export function movePanelToZone(
  layout: DockAreaLayout,
  panelId: string,
  targetZone: PanelHostZone,
  preferredRightSize?: number,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockAreaLayout {
  const removed = removeFromSingleGroup(layout, panelId);
  const state = {
    center: cloneNode(removed.center),
    right: removed.right ? { ...removed.right, layout: cloneNode(removed.right.layout) } : null,
    bottom: removed.bottom ? { ...removed.bottom, layout: cloneNode(removed.bottom.layout) } : null,
  };
  const placed = insertIntoZone(
    state,
    panelId,
    targetZone,
    undefined,
    preferredRightSize ?? layout.right?.size ?? DEFAULT_RIGHT_DOCK_SIZE,
    sessionKey,
  );
  placed.group.activeIndex = placed.index;
  if (targetZone === "right" && state.right) {
    state.right = { ...state.right, open: true };
  }
  if (targetZone === "bottom" && state.bottom) {
    state.bottom = { ...state.bottom, open: true };
  }
  return {
    center: state.center,
    ...(removed.left ? { left: removed.left } : {}),
    ...(state.right ? { right: state.right } : {}),
    ...(state.bottom ? { bottom: state.bottom } : {}),
  };
}

/**
 * Moves `panelId` into the tab group that holds `anchorId` (in any region: center, right, or bottom),
 * activating it and opening the target dock if closed. If the target group already holds the same
 * session, preserves its existing position and selects it without duplicating.
 */
export function movePanelToGroup(
  layout: DockAreaLayout,
  panelId: string,
  anchorId: string,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockAreaLayout {
  const anchorRegion = regionOfPanel(layout, anchorId);
  if (!anchorRegion || anchorRegion === "left") return layout;
  const targetGroup = groupOf(layout, anchorId);
  if (targetGroup && targetGroup.panels.includes(panelId)) {
    const idx = targetGroup.panels.indexOf(panelId);
    if ((targetGroup.activeIndex ?? 0) === idx) return layout;
    const next: DockAreaLayout = {
      center: cloneNode(layout.center),
      ...(layout.left ? { left: { ...layout.left, layout: cloneNode(layout.left.layout) } } : {}),
      ...(layout.right ? { right: { ...layout.right, layout: cloneNode(layout.right.layout) } } : {}),
      ...(layout.bottom ? { bottom: { ...layout.bottom, layout: cloneNode(layout.bottom.layout) } } : {}),
    };
    const clonedTarget = groupOf(next, anchorId);
    if (clonedTarget) clonedTarget.activeIndex = clonedTarget.panels.indexOf(panelId);
    if (anchorRegion === "right" && next.right) next.right = { ...next.right, open: true };
    if (anchorRegion === "bottom" && next.bottom) next.bottom = { ...next.bottom, open: true };
    return next;
  }
  const removed = removeFromSingleGroup(layout, panelId, targetGroup);
  const state = {
    center: cloneNode(removed.center),
    right: removed.right ? { ...removed.right, layout: cloneNode(removed.right.layout) } : null,
    bottom: removed.bottom ? { ...removed.bottom, layout: cloneNode(removed.bottom.layout) } : null,
  };
  const placed = insertIntoZone(state, panelId, anchorRegion, anchorId, undefined, sessionKey);
  placed.group.activeIndex = placed.index;
  if (anchorRegion === "right" && state.right) {
    state.right = { ...state.right, open: true };
  }
  if (anchorRegion === "bottom" && state.bottom) {
    state.bottom = { ...state.bottom, open: true };
  }
  return {
    center: state.center,
    ...(removed.left ? { left: removed.left } : {}),
    ...(state.right ? { right: state.right } : {}),
    ...(state.bottom ? { bottom: state.bottom } : {}),
  };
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

function firstGroup(node: DockNode): TabsNode | null {
  const groups: TabsNode[] = [];
  collectTabs(node, groups);
  return groups[0] ?? null;
}

function lastGroup(node: DockNode): TabsNode | null {
  const groups: TabsNode[] = [];
  collectTabs(node, groups);
  return groups.at(-1) ?? null;
}

/** The tab group holding `panelId`. */
export function groupOf(layout: DockAreaLayout, panelId: string): TabsNode | undefined {
  return tabGroups(layout).find((group) => group.panels.includes(panelId));
}

/** The panel a neighboring pane shows, across center, right, and bottom panes. */
export function neighborPanel(
  layout: DockAreaLayout,
  panelId: string,
  direction: PaneDirection,
): string | undefined {
  const region = regionOfPanel(layout, panelId);
  if (!region || region === "left") return undefined;
  const root =
    region === "center"
      ? layout.center
      : region === "right"
        ? layout.right!.layout
        : layout.bottom!.layout;
  const local = neighborIn(root, panelId, direction);
  if (local) return local.panels[local.activeIndex ?? 0];
  const rightOpen = layout.right != null && (layout.right.open ?? true);
  const bottomOpen = layout.bottom != null && (layout.bottom.open ?? true);
  if (region === "center" && direction === "right" && rightOpen) {
    const g = firstGroup(layout.right!.layout);
    return g?.panels[g.activeIndex ?? 0];
  }
  if (region === "right" && direction === "left") {
    const g = lastGroup(layout.center);
    return g?.panels[g.activeIndex ?? 0];
  }
  if (region === "center" && direction === "down" && bottomOpen) {
    const g = firstGroup(layout.bottom!.layout);
    return g?.panels[g.activeIndex ?? 0];
  }
  if (region === "bottom" && direction === "up") {
    const g = lastGroup(layout.center);
    return g?.panels[g.activeIndex ?? 0];
  }
  return undefined;
}

function moveTabInNode(
  root: DockNode,
  panelId: string,
  direction: PaneDirection,
  sessionKey: SessionKeyResolver,
): DockNode | null {
  const target = neighborIn(root, panelId, direction);
  if (!target) return null;
  let removed = false;
  const edit = (node: DockNode): DockNode => {
    if (node === target) {
      const cloned: TabsNode = { ...target, panels: [...target.panels] };
      const res = appendUniqueToGroup(cloned, panelId, sessionKey);
      return { ...cloned, activeIndex: res.index };
    }
    if (node.type === "tabs") {
      if (!removed && node.panels.includes(panelId)) {
        removed = true;
        const panels = node.panels.filter((id) => id !== panelId);
        return {
          ...node,
          panels,
          activeIndex: Math.min(node.activeIndex ?? 0, Math.max(0, panels.length - 1)),
        };
      }
      return node;
    }
    return { ...node, children: node.children.map(edit) };
  };
  const moved = edit(root);
  return pruneEmptyNodes(moved) ?? moved;
}

/** Moves the tab into the neighboring pane (within any region, or across center/right/bottom). */
export function moveTab(
  layout: DockAreaLayout,
  panelId: string,
  direction: PaneDirection,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockAreaLayout {
  const region = regionOfPanel(layout, panelId);
  if (!region || region === "left") return layout;
  if (region === "center") {
    const moved = moveTabInNode(layout.center, panelId, direction, sessionKey);
    if (moved) return { ...layout, center: moved };
    if (direction === "right" && layout.right && (layout.right.open ?? true)) {
      return movePanelToZone(layout, panelId, "right", undefined, sessionKey);
    }
    if (direction === "down" && layout.bottom && (layout.bottom.open ?? true)) {
      return movePanelToZone(layout, panelId, "bottom", undefined, sessionKey);
    }
    return layout;
  }
  if (region === "right" && layout.right) {
    const moved = moveTabInNode(layout.right.layout, panelId, direction, sessionKey);
    if (moved) return { ...layout, right: { ...layout.right, layout: moved } };
    if (direction === "left") return movePanelToZone(layout, panelId, "center", undefined, sessionKey);
    return layout;
  }
  if (region === "bottom" && layout.bottom) {
    const moved = moveTabInNode(layout.bottom.layout, panelId, direction, sessionKey);
    if (moved) return { ...layout, bottom: { ...layout.bottom, layout: moved } };
    if (direction === "up") return movePanelToZone(layout, panelId, "center", undefined, sessionKey);
    return layout;
  }
  return layout;
}

export interface CloseInLayoutOptions {
  /** Session identity resolver (returns non-null for agent & draft sessions, null for non-sessions). */
  readonly sessionKey?: SessionKeyResolver;
  /** True for empty draft tabs (no text or attachments), which close directly even outside the default pane. */
  readonly isEmptyDraft?: (panelId: string) => boolean;
  /** Optional index in `tabGroups(layout)` restricting close to that specific pane. */
  readonly sourceGroupIndex?: number;
}

export interface CloseInLayoutResult {
  readonly layout: DockAreaLayout;
  /** Panel ids truly closed and no longer present in any pane (should be closed/archived/killed). */
  readonly closedPanelIds: readonly string[];
  /** Session panel ids relocated from a non-default pane back to the end of the default tab bar. */
  readonly relocatedPanelIds: readonly string[];
  /** Session panel ids dropped because the default tab bar already holds the same session. */
  readonly dedupedPanelIds: readonly string[];
  /** True when a non-default pane became empty and collapsed so focus should land on the default pane. */
  readonly focusDefaultPane: boolean;
  /** Active panel id of the default pane after the operation (if any). */
  readonly defaultActivePanelId: string | null;
  /** Remaining active panel id of the last modified source pane if it did not collapse. */
  readonly sourceActivePanelId: string | null;
}

/**
 * Applies the WM close/relocation/dedupe rules to `closingPanelIds`:
 * - Default pane (top-left, dynamically computed via `defaultTabGroup`, including lone pane): closes directly.
 * - Non-default pane + non-session or empty draft: closes directly.
 * - Non-default pane + session (agent or non-empty draft): moves to the end of the default tab bar
 *   without changing the default pane's active tab, or deduplicates cleanly if the default tab bar
 *   already holds that session (preserving its existing position).
 * - When a non-default pane empties, it collapses and focus falls onto the default pane.
 */
export function closeTabsInLayout(
  layout: DockAreaLayout,
  closingPanelIds: readonly string[],
  options?: CloseInLayoutOptions,
): CloseInLayoutResult {
  const resolveKey = options?.sessionKey ?? defaultSessionKey;
  if (closingPanelIds.length === 0) {
    const def = defaultTabGroup(layout);
    return {
      layout,
      closedPanelIds: [],
      relocatedPanelIds: [],
      dedupedPanelIds: [],
      focusDefaultPane: false,
      defaultActivePanelId: def ? (def.panels[def.activeIndex ?? 0] ?? null) : null,
      sourceActivePanelId: null,
    };
  }

  const cloned: DockAreaLayout = {
    center: cloneNode(layout.center),
    ...(layout.left ? { left: { ...layout.left, layout: cloneNode(layout.left.layout) } } : {}),
    ...(layout.right ? { right: { ...layout.right, layout: cloneNode(layout.right.layout) } } : {}),
    ...(layout.bottom ? { bottom: { ...layout.bottom, layout: cloneNode(layout.bottom.layout) } } : {}),
  };

  const groups = tabGroups(cloned);
  const defGroup = defaultTabGroup(cloned);
  const closingSet = new Set(closingPanelIds);

  const defIds = new Set(defGroup?.panels ?? []);
  const defSessionKeys = new Set<string>();
  for (const id of defGroup?.panels ?? []) {
    const key = resolveKey(id);
    if (key != null) defSessionKeys.add(key);
  }

  const directClosed: string[] = [];
  const relocatedPanelIds: string[] = [];
  const dedupedPanelIds: string[] = [];
  let collapsedNonDefault = false;
  let sourceActivePanelId: string | null = null;

  for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
    if (options?.sourceGroupIndex != null && gIdx !== options.sourceGroupIndex) continue;
    const group = groups[gIdx]!;
    if (!group.panels.some((id) => closingSet.has(id))) continue;

    const isDefault = group === defGroup;
    const prevActiveId = group.panels[group.activeIndex ?? 0];
    const remaining: string[] = [];

    for (const id of group.panels) {
      if (!closingSet.has(id)) {
        remaining.push(id);
        continue;
      }
      if (isDefault) {
        directClosed.push(id);
        continue;
      }
      const key = resolveKey(id);
      if (key == null || options?.isEmptyDraft?.(id)) {
        directClosed.push(id);
        continue;
      }
      // Session in a non-default pane: relocate to the end of the default tab bar (deduped in-bar).
      if (defGroup && (defIds.has(id) || defSessionKeys.has(key))) {
        dedupedPanelIds.push(id);
      } else if (defGroup) {
        defGroup.panels.push(id);
        defIds.add(id);
        defSessionKeys.add(key);
        relocatedPanelIds.push(id);
      } else {
        directClosed.push(id);
      }
    }

    group.panels = remaining;
    if (remaining.length === 0) {
      group.activeIndex = 0;
      if (!isDefault) collapsedNonDefault = true;
    } else {
      const keepIdx = prevActiveId !== undefined ? remaining.indexOf(prevActiveId) : -1;
      group.activeIndex =
        keepIdx >= 0 ? keepIdx : Math.min(group.activeIndex ?? 0, remaining.length - 1);
      sourceActivePanelId = remaining[group.activeIndex] ?? null;
    }
  }

  const center = pruneEmptyNodes(cloned.center) || emptyCenterNode();
  const left = pruneEmptyRegion(cloned.left);
  const right = pruneEmptyRegion(cloned.right);
  const bottom = pruneEmptyRegion(cloned.bottom);
  const nextLayout: DockAreaLayout = {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };

  const stillInLayout = new Set(tabGroups(nextLayout).flatMap((g) => g.panels));
  const closedPanelIds = [...new Set(directClosed.filter((id) => !stillInLayout.has(id)))];
  const dedupedOrphans = [...new Set(dedupedPanelIds.filter((id) => !stillInLayout.has(id)))];

  const nextDefault = defaultTabGroup(nextLayout);
  const defaultActivePanelId = nextDefault
    ? (nextDefault.panels[nextDefault.activeIndex ?? 0] ?? null)
    : null;

  return {
    layout: nextLayout,
    closedPanelIds,
    relocatedPanelIds,
    dedupedPanelIds: dedupedOrphans,
    focusDefaultPane: collapsedNonDefault && nextDefault != null,
    defaultActivePanelId,
    sourceActivePanelId,
  };
}

/** Closes an entire pane (by index in `tabGroups(layout)`), applying all session relocation rules. */
export function closePaneInLayout(
  layout: DockAreaLayout,
  groupIndex: number,
  options?: Omit<CloseInLayoutOptions, "sourceGroupIndex">,
): CloseInLayoutResult {
  const group = tabGroups(layout)[groupIndex];
  if (!group) return closeTabsInLayout(layout, [], options);
  return closeTabsInLayout(layout, [...group.panels], {
    ...options,
    sourceGroupIndex: groupIndex,
  });
}

function splitOffInNode(
  root: DockNode,
  panelId: string,
  direction: "right" | "down",
): { readonly node: DockNode; readonly done: boolean } {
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
  return { node: edit(root), done };
}

/** Gives `panelId` a pane of its own beside (or below) the rest of its group, in any region. */
export function splitOff(
  layout: DockAreaLayout,
  panelId: string,
  direction: "right" | "down",
): DockAreaLayout {
  const region = regionOfPanel(layout, panelId);
  if (!region || region === "left") return layout;
  if (region === "center") {
    const res = splitOffInNode(layout.center, panelId, direction);
    return res.done ? { ...layout, center: res.node } : layout;
  }
  if (region === "right" && layout.right) {
    const res = splitOffInNode(layout.right.layout, panelId, direction);
    return res.done ? { ...layout, right: { ...layout.right, layout: res.node } } : layout;
  }
  if (region === "bottom" && layout.bottom) {
    const res = splitOffInNode(layout.bottom.layout, panelId, direction);
    return res.done ? { ...layout, bottom: { ...layout.bottom, layout: res.node } } : layout;
  }
  return layout;
}

// --- Persistence, validation, and legacy format migration ---

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function sanitizeDockNode(
  value: unknown,
  depth = 0,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockNode | null {
  if (depth > 32 || !value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "number" && Number.isFinite(raw.id) ? raw.id : undefined;
  if (raw.type === "tabs") {
    if (!Array.isArray(raw.panels)) return null;
    const rawPanels: string[] = [];
    for (const item of raw.panels) {
      if (typeof item !== "string" || item.length === 0) return null;
      rawPanels.push(item);
    }
    const rawActive =
      typeof raw.activeIndex === "number" && Number.isInteger(raw.activeIndex)
        ? raw.activeIndex
        : 0;
    const base: TabsNode = {
      type: "tabs",
      ...(id !== undefined ? { id } : {}),
      panels: rawPanels,
      activeIndex: rawPanels.length === 0 ? 0 : Math.max(0, Math.min(rawActive, rawPanels.length - 1)),
    };
    return dedupeTabsNode(base, { sessionKey });
  }
  if (raw.type === "split") {
    if (raw.axis !== "horizontal" && raw.axis !== "vertical") return null;
    if (!Array.isArray(raw.children)) return null;
    const children: DockNode[] = [];
    for (const child of raw.children) {
      const clean = sanitizeDockNode(child, depth + 1, sessionKey);
      if (!clean) return null;
      children.push(clean);
    }
    let sizes: (number | null)[] | undefined;
    if (Array.isArray(raw.sizes) && raw.sizes.length === children.length) {
      const ok = raw.sizes.every((s) => s === null || isFinitePositive(s));
      if (ok) sizes = raw.sizes as (number | null)[];
    }
    return {
      type: "split",
      ...(id !== undefined ? { id } : {}),
      axis: raw.axis,
      children,
      ...(sizes ? { sizes } : {}),
    };
  }
  return null;
}

function sanitizeDockRegion(
  value: unknown,
  defaultSize: number,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockRegion | null {
  if (value == null) return null;
  if (typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const layout = sanitizeDockNode(raw.layout, 0, sessionKey);
  if (!layout) return null;
  const size = isFinitePositive(raw.size) ? Math.max(100, Math.round(raw.size)) : defaultSize;
  const open = typeof raw.open === "boolean" ? raw.open : true;
  const collapsible = typeof raw.collapsible === "boolean" ? raw.collapsible : undefined;
  return {
    layout,
    size,
    open,
    ...(collapsible !== undefined ? { collapsible } : {}),
  };
}

/** Validates and normalizes a raw `DockAreaLayout` (also upgrades a bare `DockNode` root and dedupes within each tab bar). */
export function sanitizeDockLayout(
  value: unknown,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): DockAreaLayout | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  // Legacy bare DockNode format: upgrade into a full DockAreaLayout.
  if (raw.type === "tabs" || raw.type === "split") {
    const node = sanitizeDockNode(raw, 0, sessionKey);
    if (!node) return null;
    const center: DockNode =
      node.type === "split" ? node : { type: "split", axis: "horizontal", children: [node] };
    return { center };
  }
  const rawCenter = sanitizeDockNode(raw.center, 0, sessionKey);
  if (!rawCenter) return null;
  const center: DockNode =
    rawCenter.type === "split"
      ? rawCenter
      : { type: "split", axis: "horizontal", children: [rawCenter] };
  const left =
    raw.left !== undefined && raw.left !== null
      ? sanitizeDockRegion(raw.left, DEFAULT_RIGHT_DOCK_SIZE, sessionKey)
      : null;
  const right =
    raw.right !== undefined && raw.right !== null
      ? sanitizeDockRegion(raw.right, DEFAULT_RIGHT_DOCK_SIZE, sessionKey)
      : null;
  const bottom =
    raw.bottom !== undefined && raw.bottom !== null
      ? sanitizeDockRegion(raw.bottom, DEFAULT_BOTTOM_DOCK_SIZE, sessionKey)
      : null;
  // Reject malformed non-null region payloads rather than silently half-restoring corrupt data.
  if (raw.left != null && !left) return null;
  if (raw.right != null && !right) return null;
  if (raw.bottom != null && !bottom) return null;
  return {
    center,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(bottom ? { bottom } : {}),
  };
}

/** Serializes a workspace layout envelope for Storage. */
export function serializeWorkspaceLayout(state: PersistedWorkspaceLayout): string {
  return JSON.stringify(state);
}

/**
 * Parses persisted layout JSON: accepts v2 envelopes, migrates legacy v1 envelopes and bare
 * `DockAreaLayout` / `DockNode` payloads without losing layout, cleans up duplicate sessions within
 * each tab bar (while preserving cross-pane duplicates), and returns `null` on corrupt data.
 */
export function parsePersistedWorkspaceLayout(
  raw: string | null | undefined,
  sessionKey: SessionKeyResolver = defaultSessionKey,
): PersistedWorkspaceLayout | null {
  if (!raw || typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  // Versioned envelope (v2 current or v1 wrapped).
  if ("version" in obj && "layout" in obj) {
    if (obj.version !== 1 && obj.version !== DOCK_LAYOUT_VERSION) return null;
    const layout = sanitizeDockLayout(obj.layout, sessionKey);
    if (!layout) return null;
    const rightSize = isFinitePositive(obj.rightSize)
      ? Math.max(100, Math.round(obj.rightSize))
      : layout.right?.size ?? undefined;
    return {
      version: DOCK_LAYOUT_VERSION,
      layout,
      rightInitialized:
        typeof obj.rightInitialized === "boolean" ? obj.rightInitialized : Boolean(layout.right),
      rightEmptyOpen: typeof obj.rightEmptyOpen === "boolean" ? obj.rightEmptyOpen : false,
      ...(rightSize !== undefined ? { rightSize } : {}),
    };
  }

  // Legacy bare DockAreaLayout or DockNode (ait.shell.dockLayout.v1).
  const layout = sanitizeDockLayout(obj, sessionKey);
  if (!layout) return null;
  const rightSize = layout.right?.size ?? undefined;
  return {
    version: DOCK_LAYOUT_VERSION,
    layout,
    rightInitialized: Boolean(layout.right),
    rightEmptyOpen: false,
    ...(rightSize !== undefined ? { rightSize } : {}),
  };
}
