// Pure width allocation, narrow-pane toolbar policy, and horizontal scroll edge-fade math for
// desktop tab bars. No signals or platform side effects.

/** Minimum visible width guaranteed for the active tab (icon + title + close + both feet). */
export const MIN_ACTIVE_TAB_VISIBLE_WIDTH = 120;
/** Ideal active tab reservation when deciding how much room the top-left breadcrumb can take. */
export const PREFERRED_ACTIVE_TAB_RESERVE = 160;
/** Pane width below which inline Maximize/Restore folds into the `⋯` menu to give tabs room. */
export const NARROW_PANE_TOOLBAR_THRESHOLD = 360;
/** Pane width below which the wide "Open in editor" split button yields to tab-bar space. */
export const NARROW_PANE_EDITOR_BUTTON_THRESHOLD = 480;
/** Maximum width the top-left breadcrumb may occupy when the window is wide. */
export const STRIP_PATH_MAX_WIDTH = 208;
/** Minimum width required to show the full `project › workspace` breadcrumb. */
export const FULL_PATH_MIN_WIDTH = 140;
/** Minimum width required to show the workspace name alone before hiding the breadcrumb entirely. */
export const WORKSPACE_ONLY_MIN_WIDTH = 72;

export type HeaderPrefixMode = "full" | "workspace" | "hidden";

export interface HeaderPrefixBudgetInput {
  /** Measured width of the leftmost top-row pane (or detail viewport width before measure). */
  readonly paneWidth: number;
  /** Full breadcrumb segments from `pagePath(shell)` (outermost first). */
  readonly fullPath: readonly string[];
  /** Whether the sidebar is collapsed so the leftmost tab bar hosts the toggle + breadcrumb. */
  readonly showPrefix: boolean;
  /** Window traffic-light inset on the left edge (macOS ~78pt, Linux/Windows 0). */
  readonly trafficLightsLeft: number;
  /** Window chrome inset on the right edge (Windows/Linux titlebar buttons when rightmost). */
  readonly trafficLightsRight: number;
  /** Width of the sidebar-toggle button + prefix padding (~44pt). */
  readonly sidebarToggleWidth: number;
  /** Fixed width of the pane's end toolbar (`All tabs` + `+` + `⋯` + `Toggle explorer` + reserve). */
  readonly toolbarWidth: number;
  /** Natural width of the active tab in the leftmost pane. */
  readonly activeTabNaturalWidth: number;
}

export interface HeaderPrefixBudget {
  readonly mode: HeaderPrefixMode;
  readonly path: readonly string[];
  readonly pathMaxWidth: number;
  /** Total width to reserve for the prefix (traffic lights + toggle + breadcrumb). */
  readonly reservedPrefixWidth: number;
}

/**
 * Allocates horizontal space in the leftmost top-row tab bar with strict tab-bar priority:
 * 1. Reserve fixed toolbar (`+`, `⋯`, etc.) and at least `MIN_ACTIVE_TAB_VISIBLE_WIDTH` (120pt,
 *    or the active tab's natural width if smaller) for the tab strip.
 * 2. Give leftover room to the breadcrumb: full `project › workspace` (shrinking workspace name
 *    first) when >= 140pt, workspace name only when 72..139pt, or hidden when < 72pt.
 */
export function allocateHeaderPrefixBudget(input: HeaderPrefixBudgetInput): HeaderPrefixBudget {
  if (!input.showPrefix) {
    return {
      mode: "hidden",
      path: [],
      pathMaxWidth: 0,
      reservedPrefixWidth: input.trafficLightsLeft,
    };
  }
  const basePrefix = input.trafficLightsLeft + input.sidebarToggleWidth;
  if (input.paneWidth <= 0 || input.fullPath.length === 0) {
    return {
      mode: input.fullPath.length > 0 ? "full" : "hidden",
      path: input.fullPath,
      pathMaxWidth: input.fullPath.length > 0 ? STRIP_PATH_MAX_WIDTH : 0,
      reservedPrefixWidth: basePrefix + (input.fullPath.length > 0 ? STRIP_PATH_MAX_WIDTH : 0),
    };
  }

  const natural = Math.max(72, Math.ceil(input.activeTabNaturalWidth));
  const desiredTabReserve =
    natural <= MIN_ACTIVE_TAB_VISIBLE_WIDTH
      ? natural
      : Math.min(natural, PREFERRED_ACTIVE_TAB_RESERVE);

  const leftover = Math.floor(
    input.paneWidth -
      basePrefix -
      input.trafficLightsRight -
      input.toolbarWidth -
      desiredTabReserve,
  );

  // Full path (project › workspace): workspace segment shrinks with fade first.
  if (leftover >= FULL_PATH_MIN_WIDTH) {
    const pathMaxWidth = Math.min(STRIP_PATH_MAX_WIDTH, leftover);
    return {
      mode: "full",
      path: input.fullPath,
      pathMaxWidth,
      reservedPrefixWidth: basePrefix + pathMaxWidth,
    };
  }

  // Narrower: drop project name and show workspace name only.
  if (leftover >= WORKSPACE_ONLY_MIN_WIDTH) {
    const last = input.fullPath[input.fullPath.length - 1]!;
    return {
      mode: "workspace",
      path: [last],
      pathMaxWidth: leftover,
      reservedPrefixWidth: basePrefix + leftover,
    };
  }

  // Too narrow (e.g. 440pt on macOS): hide path completely so the tab bar gets full priority.
  return {
    mode: "hidden",
    path: [],
    pathMaxWidth: 0,
    reservedPrefixWidth: basePrefix,
  };
}

/** True when a pane is narrow enough (< 360pt) that inline Maximize should fold into `⋯`. */
export function isPaneNarrowForInlineMaximize(paneWidth: number | undefined): boolean {
  return paneWidth != null && paneWidth > 0 && paneWidth < NARROW_PANE_TOOLBAR_THRESHOLD;
}

/** True when a pane is narrow enough (< 480pt) that the wide editor split button should yield. */
export function isPaneNarrowForEditorButton(paneWidth: number | undefined): boolean {
  return paneWidth != null && paneWidth > 0 && paneWidth < NARROW_PANE_EDITOR_BUTTON_THRESHOLD;
}

export interface TabEdgeFade {
  /** Pure-percentage alpha `maskImage` fading overflowing edge(s) to transparent, or null. */
  readonly maskImage: string | null;
  readonly fadeLeft: boolean;
  readonly fadeRight: boolean;
  /** Width of the visible clipped edge fade on the left (for non-mask fallback). */
  readonly leftFadeWidth: number;
  /** Width of the visible clipped edge fade on the right (for non-mask fallback). */
  readonly rightFadeWidth: number;
}

/**
 * Computes a horizontal alpha mask (pure percentage stops, no `calc()`) for a tab inside a
 * horizontally scrolling tab strip `[stripLeft, stripRight]`.
 * - Tabs completely inside `[stripLeft, stripRight]` receive no mask (preserving sharp feet).
 * - Only the edge(s) extending past the visible scroll boundary fade smoothly to transparent.
 */
export function computeTabEdgeFade(
  tabLeft: number,
  tabWidth: number,
  stripLeft: number,
  stripRight: number,
  fadePx = 22,
): TabEdgeFade {
  if (tabWidth <= 0 || stripRight <= stripLeft) {
    return { maskImage: null, fadeLeft: false, fadeRight: false, leftFadeWidth: 0, rightFadeWidth: 0 };
  }
  const tabRight = tabLeft + tabWidth;
  const tol = 1;
  const clippedLeft = tabLeft < stripLeft - tol && tabRight > stripLeft + tol;
  const clippedRight = tabRight > stripRight + tol && tabLeft < stripRight - tol;
  if (!clippedLeft && !clippedRight) {
    return { maskImage: null, fadeLeft: false, fadeRight: false, leftFadeWidth: 0, rightFadeWidth: 0 };
  }

  const pct = (px: number) =>
    Math.round(Math.max(0, Math.min(100, (px / tabWidth) * 100)) * 10) / 10;

  const visibleLeft = Math.max(tabLeft, stripLeft);
  const visibleRight = Math.min(tabRight, stripRight);
  const visibleSpan = Math.max(0, visibleRight - visibleLeft);
  const run = Math.min(fadePx, Math.max(6, Math.floor(visibleSpan * 0.45)));

  const stops: string[] = [];
  if (clippedLeft) {
    const startPct = pct(stripLeft - tabLeft);
    const endPct = pct(stripLeft - tabLeft + run);
    stops.push(`transparent 0%`, `transparent ${startPct}%`, `black ${endPct}%`);
  } else {
    stops.push(`black 0%`);
  }

  if (clippedRight) {
    const startPct = pct(stripRight - tabLeft - run);
    const endPct = pct(stripRight - tabLeft);
    stops.push(`black ${startPct}%`, `transparent ${endPct}%`, `transparent 100%`);
  } else {
    stops.push(`black 100%`);
  }

  return {
    maskImage: `linear-gradient(to right, ${stops.join(", ")})`,
    fadeLeft: clippedLeft,
    fadeRight: clippedRight,
    leftFadeWidth: clippedLeft ? run : 0,
    rightFadeWidth: clippedRight ? run : 0,
  };
}
