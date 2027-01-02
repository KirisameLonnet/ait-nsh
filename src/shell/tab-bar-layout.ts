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

/** Width of the horizontal opacity fade at each overflowing end of a tab strip. */
export const TAB_STRIP_FADE_WIDTH = 24;

export interface TabEdgeFade {
  /** Pure-percentage alpha `maskImage` fading overflowing edge(s) to transparent, or null. */
  readonly maskImage: string | null;
  readonly fadeLeft: boolean;
  readonly fadeRight: boolean;
}

export interface TabStripMaskInput {
  readonly tabLeft: number;
  readonly tabWidth: number;
  readonly stripLeft: number;
  readonly stripRight: number;
  /** True when the strip has scrolled content beyond its left edge. */
  readonly hasMoreLeft: boolean;
  /** True when the strip has scrolled content beyond its right edge. */
  readonly hasMoreRight: boolean;
  /**
   * True for the selected tab fused to the opaque pane: do not dissolve its solid body at a strip
   * boundary unless the selected tab itself is clipped past that boundary.
   */
  readonly active?: boolean;
  /** Width in points of the edge fade band. Defaults to `TAB_STRIP_FADE_WIDTH` (24pt). */
  readonly fadePx?: number;
}

/**
 * Projects a continuous strip-wide horizontal opacity mask onto an individual tab `[tabLeft, tabRight]`.
 * - Each end fades over `fadePx` points ONLY while there is more content in that direction
 *   (`hasMoreLeft` / `hasMoreRight`); when scrolled to an end, that end has zero fade.
 * - Uses pure-percentage alpha stops (`rgba(0,0,0,a) p%`, never `calc()`) so nothing paints a
 *   solid base color over a translucent or gradient window backdrop.
 */
export function computeTabStripMask(input: TabStripMaskInput): TabEdgeFade {
  const { tabLeft, tabWidth, stripLeft, stripRight, active } = input;
  const stripSpan = stripRight - stripLeft;
  if (tabWidth <= 0 || stripSpan <= 0 || (!input.hasMoreLeft && !input.hasMoreRight)) {
    return { maskImage: null, fadeLeft: false, fadeRight: false };
  }
  const tabRight = tabLeft + tabWidth;
  if (tabRight <= stripLeft || tabLeft >= stripRight) {
    return { maskImage: null, fadeLeft: false, fadeRight: false };
  }

  // An unclipped active tab is fused solidly to the opaque pane below; only fade an edge of the
  // active tab if the user actually scrolled the active tab itself past that strip boundary.
  const hasMoreLeft = input.hasMoreLeft && (!active || tabLeft < stripLeft - 1);
  const hasMoreRight = input.hasMoreRight && (!active || tabRight > stripRight + 1);
  if (!hasMoreLeft && !hasMoreRight) {
    return { maskImage: null, fadeLeft: false, fadeRight: false };
  }

  const maxFade = Math.max(4, Math.floor(stripSpan * 0.35));
  const fade = Math.min(input.fadePx ?? TAB_STRIP_FADE_WIDTH, maxFade);
  const leftEnd = hasMoreLeft ? stripLeft + fade : stripLeft;
  const rightStart = hasMoreRight ? stripRight - fade : stripRight;

  const overlapsLeft = hasMoreLeft && tabLeft < leftEnd - 0.5;
  const overlapsRight = hasMoreRight && tabRight > rightStart + 0.5;
  if (!overlapsLeft && !overlapsRight) {
    return { maskImage: null, fadeLeft: false, fadeRight: false };
  }

  const alphaAt = (x: number): number => {
    let a = 1;
    if (hasMoreLeft) {
      if (x <= stripLeft) a = 0;
      else if (x < leftEnd) a = Math.min(a, (x - stripLeft) / fade);
    }
    if (hasMoreRight) {
      if (x >= stripRight) a = 0;
      else if (x > rightStart) a = Math.min(a, (stripRight - x) / fade);
    }
    return Math.max(0, Math.min(1, a));
  };

  // Collect all strip ramp breakpoints falling inside [tabLeft, tabRight] plus the tab endpoints.
  const xs = [tabLeft, tabRight];
  for (const bp of [stripLeft, leftEnd, rightStart, stripRight]) {
    if (bp > tabLeft + 0.25 && bp < tabRight - 0.25) xs.push(bp);
  }
  xs.sort((a, b) => a - b);

  const colorFor = (a: number): string => {
    if (a <= 0.001) return "transparent";
    if (a >= 0.999) return "black";
    return `rgba(0, 0, 0, ${Math.round(a * 1000) / 1000})`;
  };
  const pct = (x: number): number =>
    Math.round(Math.max(0, Math.min(100, ((x - tabLeft) / tabWidth) * 100)) * 10) / 10;

  const stops: string[] = [];
  for (const x of xs) {
    const stop = `${colorFor(alphaAt(x))} ${pct(x)}%`;
    if (stops[stops.length - 1] !== stop) stops.push(stop);
  }

  return {
    maskImage: `linear-gradient(to right, ${stops.join(", ")})`,
    fadeLeft: overlapsLeft,
    fadeRight: overlapsRight,
  };
}

/**
 * Convenience wrapper for single-tab clip tests: fades whichever edge(s) of the tab cross
 * `[stripLeft, stripRight]`.
 */
export function computeTabEdgeFade(
  tabLeft: number,
  tabWidth: number,
  stripLeft: number,
  stripRight: number,
  fadePx = TAB_STRIP_FADE_WIDTH,
): TabEdgeFade {
  if (tabWidth <= 0 || stripRight <= stripLeft) {
    return { maskImage: null, fadeLeft: false, fadeRight: false };
  }
  const tabRight = tabLeft + tabWidth;
  const tol = 1;
  const hasMoreLeft = tabLeft < stripLeft - tol && tabRight > stripLeft + tol;
  const hasMoreRight = tabRight > stripRight + tol && tabLeft < stripRight - tol;
  return computeTabStripMask({
    tabLeft,
    tabWidth,
    stripLeft,
    stripRight,
    hasMoreLeft,
    hasMoreRight,
    fadePx,
  });
}

export interface PaneTopCornersInput {
  readonly paneLeft: number;
  readonly paneRight: number;
  /** Left edge of the active tab (including left foot when present). */
  readonly activeTabLeft: number;
  /** Right edge of the active tab (including right foot). */
  readonly activeTabRight: number;
  /** Visible left boundary of the tab strip. */
  readonly stripLeft: number;
  /** Visible right boundary of the tab strip. */
  readonly stripRight: number;
  /** Pane top corner radius (`DESKTOP_TOKENS.windowPaneRadius`, 12pt). */
  readonly cornerRadius: number;
}

export interface PaneTopCorners {
  readonly squareLeft: boolean;
  readonly squareRight: boolean;
}

/**
 * Geometry-driven top corner rounding for a pane beneath a Chrome-style tab strip:
 * a top corner becomes square whenever the visible selected tab's side sits within `cornerRadius`
 * of that edge of the pane, eliminating any see-through notch over a translucent window base.
 */
export function computePaneTopCorners(input: PaneTopCornersInput): PaneTopCorners {
  const { paneLeft, paneRight, activeTabLeft, activeTabRight, stripLeft, stripRight, cornerRadius } =
    input;
  if (paneRight <= paneLeft || cornerRadius <= 0) {
    return { squareLeft: false, squareRight: false };
  }
  const visibleLeft = Math.max(activeTabLeft, stripLeft);
  const visibleRight = Math.min(activeTabRight, stripRight);
  if (visibleRight <= visibleLeft) {
    return { squareLeft: false, squareRight: false };
  }
  return {
    squareLeft: visibleLeft - paneLeft < cornerRadius,
    squareRight: paneRight - visibleRight < cornerRadius,
  };
}

/**
 * Computes the left padding on the collapsed-sidebar prefix `<TitleBar>` (which starts at `x = paneGap`)
 * so the sidebar toggle and breadcrumb stay at the exact same `x = chromeLeft + targetInset` as when
 * the sidebar's own header (at `x = 0`, `paddingLeft = targetInset`) is open.
 */
export function computePrefixTitleBarPaddingLeft(
  chromeLeft: number,
  paneGap: number,
  targetInset = 12,
): number {
  return Math.max(0, chromeLeft + targetInset - Math.max(paneGap, chromeLeft));
}
