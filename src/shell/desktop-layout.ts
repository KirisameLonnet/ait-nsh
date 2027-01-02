// Responsive desktop width constraints mirroring upstream `desktop-sidebar-layout.ts`,
// `explorer-sidebar-layout.ts`, and `workspace-layout-constants.ts` (pure functions, no signals).

import type { DockAreaLayout, DockNode } from "nsh/base";

export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 600;
export const MIN_DESKTOP_CENTER_WIDTH = 400;
export const DEFAULT_EXPLORER_SIDEBAR_WIDTH = 320;
export const MIN_EXPLORER_SIDEBAR_WIDTH = 240;
/** Minimum width of each split column in a desktop multi-pane layout. */
export const MIN_PANE_COLUMN_WIDTH = 240;
export const MIN_SPLIT_SIZE = 0.1;

export function resolveDesktopSidebarWidth(input: {
  readonly requestedWidth: number;
  readonly viewportWidth: number;
}): number {
  const maxVisible =
    input.viewportWidth > 0
      ? Math.max(
          MIN_SIDEBAR_WIDTH,
          Math.min(MAX_SIDEBAR_WIDTH, input.viewportWidth - MIN_DESKTOP_CENTER_WIDTH),
        )
      : MAX_SIDEBAR_WIDTH;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxVisible, input.requestedWidth));
}

export function resolveDesktopAppContentMinimum(input: {
  readonly isSettingsRoute: boolean;
  readonly explorerOpen: boolean;
}): number {
  if (input.isSettingsRoute) return MIN_DESKTOP_CENTER_WIDTH;
  return input.explorerOpen
    ? MIN_DESKTOP_CENTER_WIDTH + MIN_EXPLORER_SIDEBAR_WIDTH
    : MIN_DESKTOP_CENTER_WIDTH;
}

export function canDesktopAppSidebarShare(input: {
  readonly contentMinimumWidth: number;
  readonly requestedSidebarWidth: number;
  readonly viewportWidth: number;
}): boolean {
  if (input.viewportWidth <= 0) return true;
  return (
    input.viewportWidth -
      resolveDesktopSidebarWidth({
        requestedWidth: input.requestedSidebarWidth,
        viewportWidth: input.viewportWidth,
      }) >=
    input.contentMinimumWidth
  );
}

export function shouldYieldExplorerToNavigation(input: {
  readonly isCompact: boolean;
  readonly explorerOpen: boolean;
  readonly requestedSidebarWidth: number;
  readonly viewportWidth: number;
}): boolean {
  return (
    !input.isCompact &&
    input.explorerOpen &&
    !canDesktopAppSidebarShare({
      contentMinimumWidth: resolveDesktopAppContentMinimum({
        isSettingsRoute: false,
        explorerOpen: true,
      }),
      requestedSidebarWidth: input.requestedSidebarWidth,
      viewportWidth: input.viewportWidth,
    })
  );
}

export function resolveExplorerSidebarWidth(input: {
  readonly requestedWidth?: number | null;
  readonly containerWidth: number;
}): number {
  const requested = input.requestedWidth ?? DEFAULT_EXPLORER_SIDEBAR_WIDTH;
  const maxVisible =
    input.containerWidth > 0
      ? Math.max(MIN_EXPLORER_SIDEBAR_WIDTH, input.containerWidth - MIN_DESKTOP_CENTER_WIDTH)
      : requested;
  return Math.max(MIN_EXPLORER_SIDEBAR_WIDTH, Math.min(maxVisible, requested));
}

export function canExplorerDockFit(containerWidth: number): boolean {
  return (
    containerWidth <= 0 ||
    containerWidth >= MIN_DESKTOP_CENTER_WIDTH + MIN_EXPLORER_SIDEBAR_WIDTH
  );
}

/** Clamps split pane fractions so no pane falls below `minFraction` (default `MIN_SPLIT_SIZE`, 0.1). */
export function clampSplitSizes(
  sizes: readonly (number | null)[] | undefined,
  childCount: number,
  minFraction: number = MIN_SPLIT_SIZE,
): (number | null)[] | undefined {
  if (!sizes || sizes.length !== childCount || childCount < 2) return sizes ? [...sizes] : undefined;
  const numeric = sizes.map((v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null));
  if (numeric.some((v) => v === null)) return sizes ? [...sizes] : undefined;
  const values = numeric as number[];
  const total = values.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return [...sizes];
  const minFrac = Math.min(Math.max(MIN_SPLIT_SIZE, minFraction), 1 / childCount);
  const normalized = values.map((v) => v / total);
  if (normalized.every((v) => v >= minFrac - 1e-6)) return [...sizes];

  const clamped = new Array<number>(childCount).fill(0);
  const fixed = new Array<boolean>(childCount).fill(false);
  let remaining = 1;
  let changed = true;
  while (changed) {
    changed = false;
    let freeSum = 0;
    for (let i = 0; i < childCount; i += 1) {
      if (!fixed[i]) freeSum += normalized[i]!;
    }
    for (let i = 0; i < childCount; i += 1) {
      if (fixed[i]) continue;
      const proposed = freeSum > 0 ? (normalized[i]! / freeSum) * remaining : remaining / childCount;
      if (proposed < minFrac) {
        clamped[i] = minFrac;
        fixed[i] = true;
        remaining -= minFrac;
        changed = true;
      }
    }
  }
  let freeSum = 0;
  let freeCount = 0;
  for (let i = 0; i < childCount; i += 1) {
    if (!fixed[i]) {
      freeSum += normalized[i]!;
      freeCount += 1;
    }
  }
  for (let i = 0; i < childCount; i += 1) {
    if (!fixed[i]) {
      clamped[i] = freeSum > 0 ? (normalized[i]! / freeSum) * remaining : remaining / Math.max(1, freeCount);
    }
  }
  return clamped.map((f) => f * total);
}

function clampNodeSplits(node: DockNode, availableWidth: number): DockNode {
  if (node.type === "tabs") return node;
  const minFrac =
    node.axis === "horizontal" && availableWidth > 0 && node.children.length > 1
      ? Math.max(MIN_SPLIT_SIZE, Math.min(1 / node.children.length, MIN_PANE_COLUMN_WIDTH / availableWidth))
      : MIN_SPLIT_SIZE;
  const sizes = clampSplitSizes(node.sizes, node.children.length, minFrac);
  const total =
    sizes && sizes.every((v) => typeof v === "number" && v > 0)
      ? (sizes as number[]).reduce((acc, v) => acc + v, 0)
      : 0;
  const children = node.children.map((child, idx) => {
    let childWidth = availableWidth;
    if (node.axis === "horizontal" && availableWidth > 0) {
      if (sizes && total > 0 && typeof sizes[idx] === "number") {
        childWidth = (sizes[idx]! / total) * availableWidth;
      } else {
        childWidth = availableWidth / Math.max(1, node.children.length);
      }
    }
    return clampNodeSplits(child, childWidth);
  });
  return {
    ...node,
    children,
    ...(sizes ? { sizes } : {}),
  };
}

/**
 * Applies desktop width constraints to a DockArea layout for `detailWidth`:
 * - Collapses the right dock first when the window is too narrow (`detailWidth < 640`).
 * - Clamps right dock width to `>= 240` and leaves center `>= 400`.
 * - Clamps horizontal split columns toward `MIN_PANE_COLUMN_WIDTH` (240pt) and never below `0.1`.
 */
export function applyViewportConstraintsToDockLayout(
  layout: DockAreaLayout,
  detailWidth: number,
): DockAreaLayout {
  let right = layout.right;
  let rightShownWidth = 0;
  if (right && (right.open ?? true)) {
    if (!canExplorerDockFit(detailWidth)) {
      right = { ...right, open: false };
    } else {
      const clampedSize = resolveExplorerSidebarWidth({
        requestedWidth: right.size,
        containerWidth: detailWidth,
      });
      rightShownWidth = clampedSize;
      const clampedLayout = clampNodeSplits(right.layout, clampedSize);
      if (right.size !== clampedSize || clampedLayout !== right.layout) {
        right = { ...right, size: clampedSize, layout: clampedLayout };
      }
    }
  }
  const centerWidth = detailWidth > 0 ? Math.max(0, detailWidth - rightShownWidth) : 0;
  const center = clampNodeSplits(layout.center, centerWidth);
  return {
    ...layout,
    center,
    ...(right !== undefined ? { right } : {}),
  };
}
