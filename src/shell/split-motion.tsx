// Split pane add/remove motion: new splits grow from their edge, removed splits let neighbors
// fill smoothly, and terminal/editor content stays clipped without per-frame re-wrap.

import type { AnimatedValue, CompositeAnimation, ViewRef, ViewStyle } from "nsh";
import { cleanup, createAnimatedValue, effect, linkedSignal, reduceMotion, untracked, View } from "nsh";
import type { DockAreaLayout, DockNode } from "nsh/base";

import { DESKTOP_TOKENS, IS_APPLE_PLATFORM } from "@/theme";
import { animateFade, animateSpring, animateViewLayout, layoutSettleDuration } from "@/ui/motion";

export type SplitEdge = "right" | "left" | "bottom" | "top";

export interface SplitPaneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SplitGroupDescriptor {
  readonly region: "center" | "right" | "bottom";
  readonly panels: readonly string[];
  readonly activeId: string | undefined;
  readonly edge: SplitEdge;
}

export interface SplitDiffResult {
  readonly added: readonly SplitGroupDescriptor[];
  readonly removed: readonly SplitGroupDescriptor[];
}

function collectSplitDescriptors(
  node: DockNode,
  region: "center" | "right" | "bottom",
  inheritedEdge: SplitEdge,
  out: SplitGroupDescriptor[],
): void {
  if (node.type === "tabs") {
    if (node.panels.length > 0) {
      out.push({
        region,
        panels: [...node.panels],
        activeId: node.panels[node.activeIndex ?? 0],
        edge: inheritedEdge,
      });
    }
    return;
  }
  const visibleChildren = node.children;
  for (let i = 0; i < visibleChildren.length; i += 1) {
    const child = visibleChildren[i]!;
    const childEdge: SplitEdge =
      visibleChildren.length > 1
        ? node.axis === "horizontal"
          ? i === 0
            ? "left"
            : "right"
          : i === 0
            ? "top"
            : "bottom"
        : inheritedEdge;
    collectSplitDescriptors(child, region, childEdge, out);
  }
}

function regionDescriptors(layout: DockAreaLayout, region: "center" | "right" | "bottom"): SplitGroupDescriptor[] {
  const out: SplitGroupDescriptor[] = [];
  if (region === "center") {
    collectSplitDescriptors(layout.center, "center", "right", out);
  } else if (region === "right" && layout.right && (layout.right.open ?? true)) {
    collectSplitDescriptors(layout.right.layout, "right", "right", out);
  } else if (region === "bottom" && layout.bottom && (layout.bottom.open ?? true)) {
    collectSplitDescriptors(layout.bottom.layout, "bottom", "bottom", out);
  }
  return out;
}

/**
 * Diffs split pane groups between two layouts within each non-empty region.
 * Whole-dock open/close (0 <-> N groups in right/bottom) is ignored so `dock-motion` owns it.
 * Handle drags (same group count, same members) produce an empty diff for 1:1 tracking.
 */
export function diffSplitGroups(prev: DockAreaLayout, next: DockAreaLayout): SplitDiffResult {
  const added: SplitGroupDescriptor[] = [];
  const removed: SplitGroupDescriptor[] = [];

  for (const region of ["center", "right", "bottom"] as const) {
    const prevGroups = regionDescriptors(prev, region);
    const nextGroups = regionDescriptors(next, region);
    if (prevGroups.length === 0 || nextGroups.length === 0) continue;
    if (prevGroups.length === nextGroups.length) continue;

    // Match surviving groups by shared panelId so moving/splitting a tab out of [A, B] -> [A] | [B]
    // matches [A] to [A, B] and classifies [B] as the newly split pane.
    const matchedPrev = new Set<number>();
    const matchedNext = new Set<number>();

    // First pass: prefer groups sharing the first panel or most panels.
    for (let ni = 0; ni < nextGroups.length; ni += 1) {
      const ng = nextGroups[ni]!;
      const nSet = new Set(ng.panels);
      let bestPi = -1;
      let bestScore = 0;
      for (let pi = 0; pi < prevGroups.length; pi += 1) {
        if (matchedPrev.has(pi)) continue;
        const pg = prevGroups[pi]!;
        let overlap = 0;
        for (const id of pg.panels) {
          if (nSet.has(id)) overlap += 1;
        }
        if (overlap > 0) {
          // Prefer preserving the group whose first panel (index 0) survived.
          const firstBonus = pg.panels[0] === ng.panels[0] ? 0.5 : 0;
          const score = overlap + firstBonus;
          if (score > bestScore) {
            bestScore = score;
            bestPi = pi;
          }
        }
      }
      if (bestPi >= 0) {
        matchedPrev.add(bestPi);
        matchedNext.add(ni);
      }
    }

    if (nextGroups.length > prevGroups.length) {
      for (let ni = 0; ni < nextGroups.length; ni += 1) {
        if (!matchedNext.has(ni)) added.push(nextGroups[ni]!);
      }
    } else {
      for (let pi = 0; pi < prevGroups.length; pi += 1) {
        if (!matchedPrev.has(pi)) removed.push(prevGroups[pi]!);
      }
    }
  }

  return { added, removed };
}

export interface EnteringSplitState {
  readonly id: string;
  readonly panelIds: readonly string[];
  readonly edge: SplitEdge;
  readonly initialOffset: number;
}

export interface ExitingSplitGhost {
  readonly id: string;
  readonly edge: SplitEdge;
  readonly rect: SplitPaneRect;
  readonly headerHeight: number;
  readonly slide: AnimatedValue;
  readonly opacity: AnimatedValue;
}

interface SplitMotionSnapshot {
  readonly entering: readonly EnteringSplitState[];
  readonly exiting: readonly ExitingSplitGhost[];
  readonly layoutDirection: "enter" | "exit" | null;
  readonly seq: number;
}

const EMPTY_SPLIT_SNAPSHOT: SplitMotionSnapshot = {
  entering: [],
  exiting: [],
  layoutDirection: null,
  seq: 0,
};

interface EnterTrack {
  readonly slide: AnimatedValue;
  readonly opacity: AnimatedValue;
  readonly edge: SplitEdge;
  anims: (CompositeAnimation | null)[];
}

export interface SplitMotionController {
  readonly paneStyleFor: (panelId: string) => ViewStyle | undefined;
  readonly exitingGhosts: () => readonly ExitingSplitGhost[];
  readonly recordClipBounds: (rect: SplitPaneRect) => void;
  readonly recordPaneBounds: (panelId: string, pageRect: SplitPaneRect) => void;
}

export function createSplitMotion(opts: {
  readonly layout: () => DockAreaLayout;
  readonly getInnerRef: () => ViewRef | undefined;
}): SplitMotionController {
  let clipBounds: SplitPaneRect = { x: 0, y: 0, width: 0, height: 0 };
  const panePageRects = new Map<string, SplitPaneRect>();
  const enterTracks = new Map<string, EnterTrack>();
  const exitAnims = new Map<string, (CompositeAnimation | null)[]>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const startedEnter = new Set<string>();
  const startedExit = new Set<string>();

  let initialized = false;
  let prevLayout: DockAreaLayout | null = null;
  let seq = 0;
  let lastHandledSeq = 0;
  let disposed = false;

  const stopAll = () => {
    disposed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const track of enterTracks.values()) {
      for (const a of track.anims) a?.stop();
      track.anims = [];
    }
    for (const list of exitAnims.values()) {
      for (const a of list) a?.stop();
    }
    exitAnims.clear();
  };
  cleanup(stopAll);

  const relativeRectOf = (group: SplitGroupDescriptor): SplitPaneRect => {
    const candidates = [group.activeId, ...group.panels].filter((id): id is string => Boolean(id));
    for (const id of candidates) {
      const page = panePageRects.get(id);
      if (page && page.width > 0 && page.height > 0) {
        return {
          x: Math.max(0, page.x - clipBounds.x),
          y: Math.max(0, page.y - clipBounds.y),
          width: page.width,
          height: page.height,
        };
      }
    }
    // Fallback before first measurement: half of the clip area on the split's edge.
    const w = Math.max(240, Math.round(clipBounds.width / 2));
    const h = Math.max(200, Math.round(clipBounds.height / 2));
    switch (group.edge) {
      case "right":
        return { x: Math.max(0, clipBounds.width - w), y: 0, width: w, height: Math.max(200, clipBounds.height) };
      case "left":
        return { x: 0, y: 0, width: w, height: Math.max(200, clipBounds.height) };
      case "bottom":
        return { x: 0, y: Math.max(0, clipBounds.height - h), width: Math.max(240, clipBounds.width), height: h };
      case "top":
        return { x: 0, y: 0, width: Math.max(240, clipBounds.width), height: h };
    }
  };

  const initialOffsetFor = (group: SplitGroupDescriptor): number => {
    const w = Math.max(240, Math.round((clipBounds.width || 800) / 2));
    const h = Math.max(200, Math.round((clipBounds.height || 600) / 2));
    switch (group.edge) {
      case "right":
        return w;
      case "left":
        return -w;
      case "bottom":
        return h;
      case "top":
        return -h;
    }
  };

  let prevSnap: SplitMotionSnapshot = EMPTY_SPLIT_SNAPSHOT;
  const state = linkedSignal<SplitMotionSnapshot>(() => {
    const nextLayout = opts.layout();
    if (!initialized || !prevLayout) {
      initialized = true;
      prevLayout = nextLayout;
      prevSnap = EMPTY_SPLIT_SNAPSHOT;
      return EMPTY_SPLIT_SNAPSHOT;
    }

    const diff = diffSplitGroups(prevLayout, nextLayout);
    prevLayout = nextLayout;

    if (diff.added.length === 0 && diff.removed.length === 0) {
      return prevSnap;
    }
    if (reduceMotion()) {
      prevSnap = EMPTY_SPLIT_SNAPSHOT;
      return EMPTY_SPLIT_SNAPSHOT;
    }

    seq += 1;
    const entering = [...prevSnap.entering];
    let exiting = [...prevSnap.exiting];

    // If a new split appears while an exit ghost is sliding out, clear stale ghosts cleanly.
    if (diff.added.length > 0) {
      exiting = [];
      for (const group of diff.added) {
        const id = `split-enter-${seq}-${group.panels[0] ?? "pane"}`;
        entering.push({
          id,
          panelIds: group.panels,
          edge: group.edge,
          initialOffset: initialOffsetFor(group),
        });
      }
    }

    if (diff.removed.length > 0) {
      const removedPanelIds = new Set(diff.removed.flatMap((g) => g.panels));
      // Cancel any in-flight enter for a pane being closed mid-enter.
      for (let i = entering.length - 1; i >= 0; i -= 1) {
        if (entering[i]!.panelIds.some((pid) => removedPanelIds.has(pid))) {
          entering.splice(i, 1);
        }
      }
      for (const group of diff.removed) {
        const rect = relativeRectOf(group);
        const id = `split-exit-${seq}-${group.panels[0] ?? "pane"}`;
        exiting.push({
          id,
          edge: group.edge,
          rect,
          headerHeight: group.edge === "bottom" ? 40 : 44,
          slide: createAnimatedValue(0),
          opacity: createAnimatedValue(1),
        });
      }
    }

    const nextSnap: SplitMotionSnapshot = {
      entering,
      exiting,
      layoutDirection: diff.added.length > 0 ? "enter" : "exit",
      seq,
    };
    prevSnap = nextSnap;
    return nextSnap;
  });

  effect(() => {
    const snap = state();
    prevSnap = snap;
    if (reduceMotion()) return;

    untracked(() => {
      if (snap.seq !== lastHandledSeq && snap.layoutDirection != null) {
        lastHandledSeq = snap.seq;
        animateViewLayout(opts.getInnerRef(), "layout", snap.layoutDirection);
      }

      // Start springs for newly added split panes.
      for (const entry of snap.entering) {
        if (startedEnter.has(entry.id)) continue;
        startedEnter.add(entry.id);
        const track =
          enterTracks.get(entry.id) ??
          (() => {
            const created: EnterTrack = {
              slide: createAnimatedValue(entry.initialOffset),
              opacity: createAnimatedValue(0),
              edge: entry.edge,
              anims: [],
            };
            enterTracks.set(entry.id, created);
            return created;
          })();
        for (const a of track.anims) a?.stop();
        track.slide.set(entry.initialOffset);
        track.opacity.set(0);
        track.anims = [
          animateSpring(track.slide, 0, "enter"),
          animateFade(track.opacity, 1, "quick", "enter"),
        ];

        const prevTimer = timers.get(entry.id);
        if (prevTimer != null) clearTimeout(prevTimer);
        timers.set(
          entry.id,
          setTimeout(() => {
            timers.delete(entry.id);
            startedEnter.delete(entry.id);
            enterTracks.delete(entry.id);
            if (disposed) return;
            state.update((cur) => {
              const nextEntering = cur.entering.filter((e) => e.id !== entry.id);
              if (nextEntering.length === cur.entering.length) return cur;
              return { ...cur, entering: nextEntering };
            });
          }, layoutSettleDuration("enter", false)),
        );
      }

      // Start exit springs for removed split pane ghosts.
      for (const ghost of snap.exiting) {
        if (startedExit.has(ghost.id)) continue;
        startedExit.add(ghost.id);
        const target =
          ghost.edge === "right"
            ? ghost.rect.width
            : ghost.edge === "left"
              ? -ghost.rect.width
              : ghost.edge === "bottom"
                ? ghost.rect.height
                : -ghost.rect.height;
        const anims = [
          animateSpring(ghost.slide, target, "exit"),
          animateFade(ghost.opacity, 0, "standard", "exit"),
        ];
        exitAnims.set(ghost.id, anims);

        const prevTimer = timers.get(ghost.id);
        if (prevTimer != null) clearTimeout(prevTimer);
        timers.set(
          ghost.id,
          setTimeout(() => {
            timers.delete(ghost.id);
            startedExit.delete(ghost.id);
            const running = exitAnims.get(ghost.id);
            if (running) for (const a of running) a?.stop();
            exitAnims.delete(ghost.id);
            if (disposed) return;
            state.update((cur) => {
              const nextExiting = cur.exiting.filter((g) => g.id !== ghost.id);
              if (nextExiting.length === cur.exiting.length) return cur;
              return { ...cur, exiting: nextExiting };
            });
          }, layoutSettleDuration("exit", false)),
        );
      }
    });
  });

  return {
    paneStyleFor: (panelId) => {
      const entry = state().entering.find((e) => e.panelIds.includes(panelId));
      if (!entry) return undefined;
      let track = enterTracks.get(entry.id);
      if (!track) {
        track = {
          slide: createAnimatedValue(entry.initialOffset),
          opacity: createAnimatedValue(0),
          edge: entry.edge,
          anims: [],
        };
        enterTracks.set(entry.id, track);
      }
      const isHorizontal = entry.edge === "right" || entry.edge === "left";
      return {
        opacity: track.opacity,
        transform: [isHorizontal ? { translateX: track.slide } : { translateY: track.slide }],
      };
    },
    exitingGhosts: () => state().exiting,
    recordClipBounds: (rect) => {
      if (rect.width > 0 && rect.height > 0) clipBounds = rect;
    },
    recordPaneBounds: (panelId, pageRect) => {
      if (pageRect.width > 0 && pageRect.height > 0) panePageRects.set(panelId, pageRect);
    },
  };
}

/** Clipped exit shells for removed split panes sliding toward their edge while neighbors expand. */
export function SplitExitGhosts(props: { readonly ghosts: readonly ExitingSplitGhost[] }) {
  return (
    <Each of={props.ghosts} key={(g) => g.id}>
      {(ghost) => {
        const g = () => ghost();
        const isHorizontal = () => g().edge === "right" || g().edge === "left";
        return (
          <View
            testID={`split-pane-exit-ghost-${g().id}`}
            accessibilityElementsHidden
            class="overflow-hidden"
            style={{
              position: "absolute",
              left: g().rect.x,
              top: g().rect.y,
              width: g().rect.width,
              height: g().rect.height,
              pointerEvents: "none",
              zIndex: 12,
            }}
          >
            <View
              testID={`split-pane-exit-ghost-body-${g().id}`}
              class="h-full w-full bg-background"
              style={{
                opacity: g().opacity,
                borderRadius: DESKTOP_TOKENS.windowPaneRadius,
                ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
                transform: [isHorizontal() ? { translateX: g().slide } : { translateY: g().slide }],
              }}
            />
          </View>
        );
      }}
    </Each>
  );
}
