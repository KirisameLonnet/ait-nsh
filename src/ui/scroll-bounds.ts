// Shared scroll edge bound tracker for `ScrollEdgeFade` call sites:
// hides top/bottom edge fades whenever a scroll view fits without scrolling or rests at that edge.

import type { ScrollEvent } from "nsh";
import { signal } from "nsh";

const EDGE_TOLERANCE = 2;

export interface ScrollEdgeState {
  readonly canScroll: boolean;
  readonly atTop: boolean;
  readonly atBottom: boolean;
}

/** Pure calculation of whether a scroll container is at its top or bottom boundary. */
export function computeScrollEdgeState(
  offsetY: number,
  viewportHeight: number,
  contentHeight: number,
): ScrollEdgeState {
  if (
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(contentHeight) ||
    viewportHeight <= 0 ||
    contentHeight <= 0
  ) {
    return { canScroll: false, atTop: true, atBottom: true };
  }
  const canScroll = contentHeight > viewportHeight + EDGE_TOLERANCE;
  if (!canScroll) {
    return { canScroll: false, atTop: true, atBottom: true };
  }
  const y = Number.isFinite(offsetY) ? offsetY : 0;
  return {
    canScroll: true,
    atTop: y <= EDGE_TOLERANCE,
    atBottom: y + viewportHeight >= contentHeight - EDGE_TOLERANCE,
  };
}

export interface ScrollEdgeBounds {
  readonly atTop: () => boolean;
  readonly atBottom: () => boolean;
  readonly canScroll: () => boolean;
  /** Height of the scroll view (points), 0 until it is laid out. */
  readonly height: () => number;
  readonly onScroll: (event: ScrollEvent) => void;
  readonly onLayout: (event: { readonly bounds: { readonly size: { readonly height: number } } }) => void;
  readonly onContentLayout: (event: { readonly bounds: { readonly size: { readonly height: number } } }) => void;
}

/**
 * Tracks a `Scroll` or `List`'s top/bottom boundary state so `ScrollEdgeFade` disables itself
 * (`active={false}`) when the view fits or is scrolled all the way to an edge.
 */
export function createScrollEdgeBounds(options?: {
  readonly initialAtBottom?: boolean;
}): ScrollEdgeBounds {
  const atTopSig = signal(!options?.initialAtBottom);
  const atBottomSig = signal(true);
  const canScrollSig = signal(false);
  const heightSig = signal(0);

  let offsetY = 0;
  let viewportHeight = 0;
  let contentHeight = 0;

  const sync = () => {
    const next = computeScrollEdgeState(offsetY, viewportHeight, contentHeight);
    canScrollSig.set(next.canScroll);
    atTopSig.set(next.atTop);
    atBottomSig.set(next.atBottom);
  };

  return {
    atTop: () => atTopSig(),
    atBottom: () => atBottomSig(),
    canScroll: () => canScrollSig(),
    height: () => heightSig(),
    onScroll: (event) => {
      offsetY = event.offset.y;
      viewportHeight = event.size.height;
      heightSig.set(viewportHeight);
      contentHeight = event.contentSize.height;
      sync();
    },
    onLayout: (event) => {
      viewportHeight = event.bounds.size.height;
      heightSig.set(viewportHeight);
      if (contentHeight > 0) sync();
    },
    onContentLayout: (event) => {
      contentHeight = event.bounds.size.height;
      if (viewportHeight > 0) sync();
    },
  };
}
