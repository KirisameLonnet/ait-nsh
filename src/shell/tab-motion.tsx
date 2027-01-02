// Tab strip motion: grow/fade on open, shrink/fade + neighbor fill on close, sliding active plate,
// and Chrome-style rapid-close width locking until the pointer leaves the tab bar.

import type { AnimatedNode, AnimatedValue, CompositeAnimation, Point, ViewRef, ViewStyle } from "nsh";
import { Animated, cleanup, computed, createAnimatedValue, effect, linkedSignal, reduceMotion, untracked } from "nsh";
import type { DockAreaLayout, DockNode, DockPanelOptions } from "nsh/base";

import type { OpenWorkspacePanel } from "@/contracts";
import { animateFade, animateViewLayout, MOTION } from "@/ui/motion";

import { FOOT, TAB_MAX_WIDTH, TAB_MIN_WIDTH } from "./ChromeTab";
import { tabGroups } from "./dock-layout";

/** Initial visual width of a newly opened tab before it grows to its target width. */
export const TAB_ENTER_INITIAL_WIDTH = 28;
/** Minimum visual scaleX for entering/exiting tabs. */
const TAB_ENTER_INITIAL_SCALE_X = 0.25;
const TAB_EXIT_END_SCALE_X = 0.2;
const TAB_BAR_HOVER_HYSTERESIS = 6;

export interface TabStripBounds {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface TabBodyRect {
  readonly left: number;
  readonly width: number;
}

export interface ExitingTabEntry {
  readonly panelId: string;
  /** Panel id used to anchor back into the surviving tab group. */
  readonly groupAnchorId: string;
  /** Panel id that immediately preceded this tab before close (null when it was index 0). */
  readonly afterPanelId: string | null;
  readonly startWidth: number;
  readonly panel: OpenWorkspacePanel;
  readonly startedAt: number;
}

export interface EnteringTabEntry {
  readonly panelId: string;
  readonly phase: "start" | "grow";
  readonly startedAt: number;
}

export interface PlateSlideTrigger {
  readonly id: number;
  readonly groupKey: string;
  readonly targetPanelId: string;
  readonly from: TabBodyRect;
  readonly to: TabBodyRect;
}

export interface TabMotionSnapshot {
  readonly entering: ReadonlyMap<string, EnteringTabEntry>;
  readonly exiting: readonly ExitingTabEntry[];
  readonly lockedGroups: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly latestSlide: PlateSlideTrigger | null;
}

const EMPTY_SNAPSHOT: TabMotionSnapshot = {
  entering: new Map(),
  exiting: [],
  lockedGroups: new Map(),
  latestSlide: null,
};

function clampTabWidth(width: number): number {
  return Math.max(TAB_MIN_WIDTH, Math.min(TAB_MAX_WIDTH, Math.round(width)));
}

/** Evaluates NSH's `Easing.out(Easing.cubic)` at normalized progress `t` in `[0, 1]`. */
function cubicOut(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
}

/**
 * Computes Chrome-style locked tab widths when closing one or more tabs from `prevIds`.
 * - Closing the rightmost tab releases any lock (`null`) so remaining tabs redistribute at once.
 * - Closing any non-rightmost tab freezes widths to the left, gives the tab sliding into the
 *   closed slot the closed tab's exact width (keeping its `×` under a stationary cursor), and
 *   holds tabs further right at their pre-close widths until the pointer leaves the tab bar.
 */
export function computeLockedTabWidthsOnClose(input: {
  readonly prevIds: readonly string[];
  readonly nextIds: readonly string[];
  readonly prevWidths: ReadonlyMap<string, number>;
  readonly existingLock?: ReadonlyMap<string, number> | null;
}): ReadonlyMap<string, number> | null {
  const { prevIds, nextIds, prevWidths, existingLock } = input;
  if (nextIds.length === 0 || nextIds.length >= prevIds.length) return null;

  const nextSet = new Set(nextIds);
  const removedIndices: number[] = [];
  for (let i = 0; i < prevIds.length; i += 1) {
    if (!nextSet.has(prevIds[i]!)) removedIndices.push(i);
  }
  if (removedIndices.length === 0) return existingLock ?? null;

  // Closing the rightmost tab (with nothing sliding in from the right) releases the lock.
  const firstRemoved = removedIndices[0]!;
  const lastRemoved = removedIndices[removedIndices.length - 1]!;
  if (lastRemoved >= prevIds.length - 1) return null;

  const widthOf = (id: string) =>
    clampTabWidth(existingLock?.get(id) ?? prevWidths.get(id) ?? TAB_MIN_WIDTH);

  const closedSlotWidth = widthOf(prevIds[firstRemoved]!);
  const locked = new Map<string, number>();

  for (let nextIdx = 0; nextIdx < nextIds.length; nextIdx += 1) {
    const id = nextIds[nextIdx]!;
    if (nextIdx === firstRemoved) {
      // Successor sliding into the closed slot adopts the closed tab's width so its close button
      // lands directly under the pointer for rapid consecutive clicks.
      locked.set(id, closedSlotWidth);
    } else {
      locked.set(id, widthOf(id));
    }
  }
  return locked;
}

/**
 * Computes each tab's horizontal body rect `[left, width]` inside its tab strip row synchronously
 * from the rendered tab widths (accounting for `-ml-1.5` = `-FOOT` overlap and flush-left rule).
 */
export function computeTabBodyRects(
  panelIds: readonly string[],
  widths: readonly number[],
  showPrefix: boolean,
): ReadonlyMap<string, TabBodyRect> {
  const rects = new Map<string, TabBodyRect>();
  let x = 0;
  for (let i = 0; i < panelIds.length; i += 1) {
    const id = panelIds[i]!;
    const w = Math.max(FOOT * 2, widths[i] ?? TAB_MIN_WIDTH);
    const tabLeft = i === 0 ? 0 : x - FOOT;
    const flushLeft = i === 0 && !showPrefix;
    const leftInset = flushLeft ? 0 : FOOT;
    rects.set(id, {
      left: tabLeft + leftInset,
      width: Math.max(1, w - leftInset - FOOT),
    });
    x = tabLeft + w;
  }
  return rects;
}

/** True when `point` falls outside `bounds` (with a small hysteresis margin around the tab bar). */
export function isPointerOutsideTabBar(
  point: Point,
  bounds: TabStripBounds,
  margin = TAB_BAR_HOVER_HYSTERESIS,
): boolean {
  return (
    point.x < bounds.left - margin ||
    point.x > bounds.right + margin ||
    point.y < bounds.top - margin ||
    point.y > bounds.bottom + margin
  );
}

function injectIntoNode(node: DockNode, exiting: readonly ExitingTabEntry[]): DockNode {
  if (node.type === "split") {
    let changed = false;
    const children = node.children.map((child) => {
      const next = injectIntoNode(child, exiting);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  }
  if (node.panels.length === 0) return node;
  const memberSet = new Set(node.panels);
  const matching = exiting.filter(
    (entry) =>
      !memberSet.has(entry.panelId) &&
      (memberSet.has(entry.groupAnchorId) ||
        (entry.afterPanelId != null && memberSet.has(entry.afterPanelId))),
  );
  if (matching.length === 0) return node;

  const activeId = node.panels[node.activeIndex ?? 0];
  const merged = [...node.panels];
  // Re-insert oldest-first so consecutive rapid closes stay in their original left-to-right order.
  for (const entry of matching) {
    if (merged.includes(entry.panelId)) continue;
    if (entry.afterPanelId == null) {
      merged.unshift(entry.panelId);
    } else {
      const afterIdx = merged.indexOf(entry.afterPanelId);
      if (afterIdx >= 0) merged.splice(afterIdx + 1, 0, entry.panelId);
      else merged.push(entry.panelId);
    }
  }
  const activeIndex = activeId ? Math.max(0, merged.indexOf(activeId)) : 0;
  return { ...node, panels: merged, activeIndex };
}

/** Projects exiting ghost tabs back into their surviving groups while keeping logical active tabs. */
export function injectExitingTabs(
  layout: DockAreaLayout,
  exiting: readonly ExitingTabEntry[],
): DockAreaLayout {
  if (exiting.length === 0) return layout;
  const center = injectIntoNode(layout.center, exiting);
  const left = layout.left
    ? (() => {
        const next = injectIntoNode(layout.left!.layout, exiting);
        return next === layout.left!.layout ? layout.left : { ...layout.left, layout: next };
      })()
    : undefined;
  const right = layout.right
    ? (() => {
        const next = injectIntoNode(layout.right!.layout, exiting);
        return next === layout.right!.layout ? layout.right : { ...layout.right, layout: next };
      })()
    : undefined;
  const bottom = layout.bottom
    ? (() => {
        const next = injectIntoNode(layout.bottom!.layout, exiting);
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

interface TabTrack {
  readonly opacity: AnimatedValue;
  readonly scaleX: AnimatedValue;
  anims: CompositeAnimation[];
}

interface PlateTrack {
  readonly tx: AnimatedValue;
  readonly sx: AnimatedValue;
  readonly opacity: AnimatedValue;
  readonly footOpacity: AnimatedValue;
  from: TabBodyRect;
  to: TabBodyRect;
  startedAt: number;
  duration: number;
  anims: CompositeAnimation[];
}

export interface TabMotionController {
  readonly effectiveLayout: () => DockAreaLayout;
  readonly effectivePanelOptions: (base: readonly DockPanelOptions[]) => DockPanelOptions[];
  readonly resolvePanel: (panelId: string) => OpenWorkspacePanel | undefined;
  readonly isExiting: (panelId: string) => boolean;
  readonly isEntering: (panelId: string) => boolean;
  readonly isGroupWidthLocked: (groupKey: string) => boolean;
  readonly lockedWidthFor: (groupKey: string, panelId: string) => number | undefined;
  readonly renderedTabWidth: (panelId: string, baseWidth: number) => number;
  readonly contentWidthFor: (panelId: string, baseWidth: number) => number | undefined;
  readonly tabSlotStyle: (panelId: string) => ViewStyle | undefined;
  readonly activePlateStyle: (groupKey: string, panelId: string, active: boolean) => ViewStyle | undefined;
  readonly footOpacityFor: (groupKey: string, active: boolean) => AnimatedNode | number;
  readonly registerTabRef: (panelId: string, node: ViewRef | undefined) => void;
  readonly recordTabWidth: (panelId: string, width: number) => void;
  readonly recordGroupStripBounds: (groupKey: string, bounds: TabStripBounds) => void;
  readonly onWorkspaceMouseMove: (pagePosition: Point) => void;
  readonly onWorkspaceMouseLeave: () => void;
  readonly unlockGroup: (groupKey: string) => void;
}

export function createTabMotion(opts: {
  readonly layout: () => DockAreaLayout;
  readonly panels: () => readonly OpenWorkspacePanel[];
  readonly showPrefixForGroup: (firstPanelId: string) => boolean;
  readonly baseWidthFor: (panelId: string, active: boolean) => number;
}): TabMotionController {
  const snapshots = new Map<string, OpenWorkspacePanel>();
  const lastWidths = new Map<string, number>();
  const tabRefs = new Map<string, ViewRef>();
  const stripBounds = new Map<string, TabStripBounds>();
  const tabTracks = new Map<string, TabTrack>();
  const plateTracks = new Map<string, PlateTrack>();
  const knownPanelIds = new Set<string>();
  const exitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const enterTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const enterRafs = new Map<string, number>();
  const startedEnterIds = new Set<string>();
  const startedExitIds = new Set<string>();

  interface GroupSnapshot {
    readonly key: string;
    readonly panels: readonly string[];
    readonly activeId: string | undefined;
    readonly showPrefix: boolean;
    readonly rects: ReadonlyMap<string, TabBodyRect>;
  }

  let initialized = false;
  let prevGroups: readonly GroupSnapshot[] = [];
  let slideSeq = 0;
  let lastHandledSlideId = 0;
  let disposed = false;

  const clearAllTimers = () => {
    disposed = true;
    for (const timer of exitTimers.values()) clearTimeout(timer);
    exitTimers.clear();
    for (const timer of enterTimers.values()) clearTimeout(timer);
    enterTimers.clear();
    for (const raf of enterRafs.values()) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
    }
    enterRafs.clear();
    for (const track of tabTracks.values()) {
      for (const a of track.anims) a.stop();
      track.anims = [];
    }
    for (const track of plateTracks.values()) {
      for (const a of track.anims) a.stop();
      track.anims = [];
    }
  };
  cleanup(clearAllTimers);

  const getTabTrack = (panelId: string, initOpacity: number, initScaleX: number): TabTrack => {
    const existing = tabTracks.get(panelId);
    if (existing) return existing;
    const created: TabTrack = {
      opacity: createAnimatedValue(initOpacity),
      scaleX: createAnimatedValue(initScaleX),
      anims: [],
    };
    tabTracks.set(panelId, created);
    return created;
  };

  const getPlateTrack = (groupKey: string): PlateTrack => {
    const existing = plateTracks.get(groupKey);
    if (existing) return existing;
    const created: PlateTrack = {
      tx: createAnimatedValue(0),
      sx: createAnimatedValue(1),
      opacity: createAnimatedValue(1),
      footOpacity: createAnimatedValue(1),
      from: { left: 0, width: TAB_MIN_WIDTH },
      to: { left: 0, width: TAB_MIN_WIDTH },
      startedAt: 0,
      duration: 0,
      anims: [],
    };
    plateTracks.set(groupKey, created);
    return created;
  };

  const snapshotGroups = (
    layout: DockAreaLayout,
    lockedGroups: ReadonlyMap<string, ReadonlyMap<string, number>>,
  ): GroupSnapshot[] =>
    tabGroups(layout)
      .filter((g) => g.panels.length > 0)
      .map((g) => {
        const key = g.panels[0]!;
        const activeId = g.panels[g.activeIndex ?? 0];
        const showPrefix = opts.showPrefixForGroup(key);
        const lock = lockedGroups.get(key);
        const widths = g.panels.map((id) => {
          const w =
            lock?.get(id) ??
            lastWidths.get(id) ??
            opts.baseWidthFor(id, id === activeId);
          return w;
        });
        return {
          key,
          panels: [...g.panels],
          activeId,
          showPrefix,
          rects: computeTabBodyRects(g.panels, widths, showPrefix),
        };
      });

  // Derive enter/exit/width-lock/slide transitions purely on layout changes (zero signal writes in effects).
  let prevState: TabMotionSnapshot = EMPTY_SNAPSHOT;
  const state = linkedSignal<TabMotionSnapshot>(() => {
    const nextLayout = opts.layout();
    const livePanels = untracked(opts.panels);
    for (const p of livePanels) snapshots.set(p.panelId, p);

    const reduced = reduceMotion();

    if (!initialized) {
      initialized = true;
      for (const g of tabGroups(nextLayout)) {
        for (const id of g.panels) knownPanelIds.add(id);
      }
      prevGroups = snapshotGroups(nextLayout, EMPTY_SNAPSHOT.lockedGroups);
      prevState = EMPTY_SNAPSHOT;
      return EMPTY_SNAPSHOT;
    }

    const now = Date.now();
    const liveIdSet = new Set(tabGroups(nextLayout).flatMap((g) => g.panels));
    const entering = new Map(prevState.entering);
    const exiting = prevState.exiting.filter((e) => !liveIdSet.has(e.panelId));
    const lockedGroups = new Map<string, ReadonlyMap<string, number>>();
    let latestSlide: PlateSlideTrigger | null = prevState.latestSlide;

    // 1. Entering tabs: genuinely new panelIds in nextLayout that have never been seen in this workspace.
    const newlyEnteredIds = new Set<string>();
    for (const id of liveIdSet) {
      if (!knownPanelIds.has(id)) {
        knownPanelIds.add(id);
        newlyEnteredIds.add(id);
        if (!reduced) {
          entering.set(id, { panelId: id, phase: "start", startedAt: now });
        }
      }
    }
    // Prune any entering entries that were immediately closed.
    for (const id of [...entering.keys()]) {
      if (!liveIdSet.has(id)) entering.delete(id);
    }

    // 2. Match surviving groups between prevGroups and nextLayout to detect closes, locks & tab switches.
    const rawNextGroups = tabGroups(nextLayout).filter((g) => g.panels.length > 0);
    const matchedPrev = new Set<GroupSnapshot>();

    for (const ng of rawNextGroups) {
      const nextKey = ng.panels[0]!;
      const nextSet = new Set(ng.panels);
      const pg = prevGroups.find(
        (cand) => !matchedPrev.has(cand) && cand.panels.some((id) => nextSet.has(id)),
      );
      if (!pg) continue;
      matchedPrev.add(pg);

      const existingLock = prevState.lockedGroups.get(pg.key) ?? null;
      const removedHere = pg.panels.filter((id) => !nextSet.has(id));
      const addedHere = ng.panels.filter((id) => !pg.panels.includes(id));

      // Tabs truly closed from this group (not moved to another pane in nextLayout).
      const trulyClosedHere = removedHere.filter((id) => !liveIdSet.has(id));

      if (trulyClosedHere.length > 0 && addedHere.length === 0) {
        const nextLock = computeLockedTabWidthsOnClose({
          prevIds: pg.panels,
          nextIds: ng.panels,
          prevWidths: lastWidths,
          existingLock,
        });
        if (nextLock) lockedGroups.set(nextKey, nextLock);

        if (!reduced) {
          const anchorId = ng.panels[0]!;
          for (const closedId of trulyClosedHere) {
            const snap = snapshots.get(closedId);
            if (!snap) continue;
            const prevIdx = pg.panels.indexOf(closedId);
            // Walk left to find the nearest surviving or already-exiting predecessor.
            let afterPanelId: string | null = null;
            for (let i = prevIdx - 1; i >= 0; i -= 1) {
              const cand = pg.panels[i]!;
              if (nextSet.has(cand) || exiting.some((e) => e.panelId === cand)) {
                afterPanelId = cand;
                break;
              }
            }
            const startWidth =
              existingLock?.get(closedId) ??
              lastWidths.get(closedId) ??
              opts.baseWidthFor(closedId, closedId === pg.activeId);
            if (!exiting.some((e) => e.panelId === closedId)) {
              exiting.push({
                panelId: closedId,
                groupAnchorId: anchorId,
                afterPanelId,
                startWidth,
                panel: snap,
                startedAt: now,
              });
            }
          }
        }
      } else if (existingLock && removedHere.length === 0 && addedHere.length === 0) {
        // Same members: keep lock if order did not change (a reorder drag unlocks so widths reflow).
        const sameOrder =
          pg.panels.length === ng.panels.length &&
          pg.panels.every((id, i) => id === ng.panels[i]);
        if (sameOrder) lockedGroups.set(nextKey, existingLock);
      }

      // 3. Active tab switch within the same group (only between already-present tabs, not brand-new opens).
      const nextActiveId = ng.panels[ng.activeIndex ?? 0];
      if (
        pg.activeId &&
        nextActiveId &&
        pg.activeId !== nextActiveId &&
        nextSet.has(pg.activeId) &&
        !newlyEnteredIds.has(nextActiveId) &&
        trulyClosedHere.length === 0
      ) {
        const showPrefix = opts.showPrefixForGroup(nextKey);
        const lock = lockedGroups.get(nextKey);
        const nextWidths = ng.panels.map(
          (id) => lock?.get(id) ?? lastWidths.get(id) ?? opts.baseWidthFor(id, id === nextActiveId),
        );
        const nextRects = computeTabBodyRects(ng.panels, nextWidths, showPrefix);
        const fromRect = pg.rects.get(pg.activeId);
        const toRect = nextRects.get(nextActiveId);
        if (fromRect && toRect && (Math.abs(fromRect.left - toRect.left) > 0.5 || Math.abs(fromRect.width - toRect.width) > 0.5)) {
          slideSeq += 1;
          latestSlide = {
            id: slideSeq,
            groupKey: nextKey,
            targetPanelId: nextActiveId,
            from: fromRect,
            to: toRect,
          };
        }
      }
    }

    // Drop exiting entries whose anchor group no longer exists in nextLayout.
    const validExiting = exiting.filter((entry) => liveIdSet.has(entry.groupAnchorId));

    // Re-snapshot groups using the updated lock map.
    prevGroups = snapshotGroups(nextLayout, lockedGroups);
    const nextSnapshot: TabMotionSnapshot = {
      entering,
      exiting: validExiting,
      lockedGroups,
      latestSlide,
    };
    prevState = nextSnapshot;
    return nextSnapshot;
  });

  // Side-effect-only animation driver: starts native Animated/LayoutAnimation & schedules async cleanup timers.
  effect(() => {
    const snap = state();
    prevState = snap;
    const reduced = reduceMotion();

    untracked(() => {
      // 1. Start enter animations for newly added tabs.
      for (const [id, entry] of snap.entering) {
        if (startedEnterIds.has(id)) continue;
        startedEnterIds.add(id);
        const track = getTabTrack(id, 0, TAB_ENTER_INITIAL_SCALE_X);
        for (const a of track.anims) a.stop();
        track.opacity.set(0);
        track.scaleX.set(TAB_ENTER_INITIAL_SCALE_X);

        const advanceToGrow = () => {
          enterRafs.delete(id);
          if (disposed) return;
          const node = tabRefs.get(id);
          animateViewLayout(node, "standard", "enter");
          track.anims = [
            animateFade(track.opacity, 1, "standard", "enter"),
            (() => {
              const a = Animated.timing(track.scaleX, {
                toValue: 1,
                duration: MOTION.standard.duration.enter,
                easing: MOTION.standard.easing,
              });
              void a.start();
              return a;
            })(),
          ];
          state.update((cur) => {
            const existing = cur.entering.get(id);
            if (!existing || existing.phase === "grow") return cur;
            const nextEntering = new Map(cur.entering);
            nextEntering.set(id, { ...existing, phase: "grow" });
            return { ...cur, entering: nextEntering };
          });
        };

        if (typeof requestAnimationFrame === "function") {
          const raf = requestAnimationFrame(advanceToGrow);
          enterRafs.set(id, raf);
        } else {
          setTimeout(advanceToGrow, 0);
        }

        const prevTimer = enterTimers.get(id);
        if (prevTimer != null) clearTimeout(prevTimer);
        enterTimers.set(
          id,
          setTimeout(() => {
            enterTimers.delete(id);
            startedEnterIds.delete(id);
            tabTracks.delete(id);
            if (disposed) return;
            state.update((cur) => {
              if (!cur.entering.has(id)) return cur;
              const nextEntering = new Map(cur.entering);
              nextEntering.delete(id);
              return { ...cur, entering: nextEntering };
            });
          }, MOTION.standard.duration.enter + 32),
        );
      }

      // 2. Start exit animations for newly closing tabs.
      for (const entry of snap.exiting) {
        const id = entry.panelId;
        if (startedExitIds.has(id)) continue;
        startedExitIds.add(id);
        const track = getTabTrack(id, 1, 1);
        for (const a of track.anims) a.stop();
        track.opacity.set(1);
        track.scaleX.set(1);

        animateViewLayout(tabRefs.get(id), "standard", "exit");
        track.anims = [
          animateFade(track.opacity, 0, "standard", "exit"),
          (() => {
            const a = Animated.timing(track.scaleX, {
              toValue: TAB_EXIT_END_SCALE_X,
              duration: MOTION.standard.duration.exit,
              easing: MOTION.standard.easing,
            });
            void a.start();
            return a;
          })(),
        ];

        const prevTimer = exitTimers.get(id);
        if (prevTimer != null) clearTimeout(prevTimer);
        exitTimers.set(
          id,
          setTimeout(() => {
            exitTimers.delete(id);
            startedExitIds.delete(id);
            tabTracks.delete(id);
            if (disposed) return;
            state.update((cur) => {
              const nextExiting = cur.exiting.filter((e) => e.panelId !== id);
              if (nextExiting.length === cur.exiting.length) return cur;
              return { ...cur, exiting: nextExiting };
            });
          }, MOTION.standard.duration.exit + 20),
        );
      }

      // 3. Start sliding active tab plate on tab switch.
      const slide = snap.latestSlide;
      if (slide && slide.id !== lastHandledSlideId) {
        lastHandledSlideId = slide.id;
        const track = getPlateTrack(slide.groupKey);
        for (const a of track.anims) a.stop();
        track.anims = [];

        if (reduced) {
          track.tx.set(0);
          track.sx.set(1);
          track.footOpacity.set(1);
          track.opacity.set(0.5);
          track.duration = 0;
          track.anims = [animateFade(track.opacity, 1, "quick", "enter")];
        } else {
          const now = Date.now();
          let startLeft = slide.from.left;
          let startWidth = slide.from.width;
          // Mid-flight reversal: pick up from the plate's current visual position instead of snapping back.
          if (track.duration > 0 && now - track.startedAt < track.duration) {
            const p = cubicOut((now - track.startedAt) / track.duration);
            startLeft = track.from.left + (track.to.left - track.from.left) * p;
            startWidth = track.from.width + (track.to.width - track.from.width) * p;
          }
          const startDx = startLeft - slide.to.left;
          const startSx = slide.to.width > 0 ? Math.max(0.2, startWidth / slide.to.width) : 1;
          track.from = { left: startLeft, width: startWidth };
          track.to = slide.to;
          track.startedAt = now;
          track.duration = MOTION.standard.duration.enter;

          track.tx.set(startDx);
          track.sx.set(startSx);
          track.opacity.set(1);
          track.footOpacity.set(0);

          const txAnim = Animated.timing(track.tx, {
            toValue: 0,
            duration: MOTION.standard.duration.enter,
            easing: MOTION.standard.easing,
          });
          const sxAnim = Animated.timing(track.sx, {
            toValue: 1,
            duration: MOTION.standard.duration.enter,
            easing: MOTION.standard.easing,
          });
          void txAnim.start();
          void sxAnim.start();
          const footAnim = animateFade(track.footOpacity, 1, "quick", "enter");
          track.anims = [txAnim, sxAnim, footAnim];
        }
      }
    });
  });

  const effectiveLayout = computed<DockAreaLayout>(() =>
    injectExitingTabs(opts.layout(), state().exiting),
  );

  const exitingMap = computed(() => {
    const map = new Map<string, ExitingTabEntry>();
    for (const e of state().exiting) map.set(e.panelId, e);
    return map;
  });

  const unlockGroup = (groupKey: string) => {
    const cur = untracked(state);
    if (!cur.lockedGroups.has(groupKey)) return;
    // Animate remaining tabs in this group smoothly to their redistributed widths.
    const groups = tabGroups(untracked(opts.layout));
    const target = groups.find((g) => g.panels[0] === groupKey);
    if (target) {
      for (const id of target.panels) animateViewLayout(tabRefs.get(id), "standard", "enter");
    }
    state.update((prev) => {
      if (!prev.lockedGroups.has(groupKey)) return prev;
      const nextLocks = new Map(prev.lockedGroups);
      nextLocks.delete(groupKey);
      return { ...prev, lockedGroups: nextLocks };
    });
  };

  const unlockAllGroups = () => {
    const cur = untracked(state);
    if (cur.lockedGroups.size === 0) return;
    for (const key of cur.lockedGroups.keys()) unlockGroup(key);
  };

  return {
    effectiveLayout,
    effectivePanelOptions: (base) => {
      const exiting = state().exiting;
      if (exiting.length === 0) return [...base];
      const baseIds = new Set(base.map((b) => b.id));
      const extras: DockPanelOptions[] = [];
      for (const e of exiting) {
        if (!baseIds.has(e.panelId)) extras.push({ id: e.panelId, closable: false });
      }
      return extras.length > 0 ? [...base, ...extras] : [...base];
    },
    resolvePanel: (panelId) => {
      const live = untracked(opts.panels).find((p) => p.panelId === panelId);
      if (live) return live;
      return exitingMap().get(panelId)?.panel ?? snapshots.get(panelId);
    },
    isExiting: (panelId) => exitingMap().has(panelId),
    isEntering: (panelId) => state().entering.has(panelId),
    isGroupWidthLocked: (groupKey) => state().lockedGroups.has(groupKey),
    lockedWidthFor: (groupKey, panelId) => state().lockedGroups.get(groupKey)?.get(panelId),
    renderedTabWidth: (panelId, baseWidth) => {
      const exiting = exitingMap().get(panelId);
      if (exiting) return FOOT; // Compensates for `-ml-1.5` (-FOOT) so right neighbor lands pixel-exact!
      const entering = state().entering.get(panelId);
      if (entering?.phase === "start") return Math.min(TAB_ENTER_INITIAL_WIDTH, baseWidth);
      return baseWidth;
    },
    contentWidthFor: (panelId, baseWidth) => {
      const exiting = exitingMap().get(panelId);
      if (exiting) return exiting.startWidth;
      if (state().entering.has(panelId)) return baseWidth;
      return undefined;
    },
    tabSlotStyle: (panelId) => {
      const exiting = exitingMap().get(panelId);
      const entering = state().entering.get(panelId);
      if (!exiting && !entering) return undefined;
      const track = getTabTrack(
        panelId,
        entering ? 0 : 1,
        entering ? TAB_ENTER_INITIAL_SCALE_X : 1,
      );
      return {
        opacity: track.opacity,
        transformOrigin: "0% 50%",
        transform: [{ scaleX: track.scaleX }],
        ...(exiting ? { pointerEvents: "none" } : {}),
      };
    },
    activePlateStyle: (groupKey, _panelId, active) => {
      if (!active) return undefined;
      const track = getPlateTrack(groupKey);
      return {
        opacity: track.opacity,
        transformOrigin: "0% 50%",
        transform: [{ translateX: track.tx }, { scaleX: track.sx }],
      };
    },
    footOpacityFor: (groupKey, active) => {
      if (!active) return 0;
      return getPlateTrack(groupKey).footOpacity;
    },
    registerTabRef: (panelId, node) => {
      if (node) tabRefs.set(panelId, node);
      else tabRefs.delete(panelId);
    },
    recordTabWidth: (panelId, width) => {
      if (width > 0 && !untracked(exitingMap).has(panelId)) {
        lastWidths.set(panelId, width);
      }
    },
    recordGroupStripBounds: (groupKey, bounds) => {
      stripBounds.set(groupKey, bounds);
    },
    onWorkspaceMouseMove: (pagePosition) => {
      const locked = untracked(state).lockedGroups;
      if (locked.size === 0) return;
      for (const groupKey of [...locked.keys()]) {
        const bounds = stripBounds.get(groupKey);
        if (bounds && isPointerOutsideTabBar(pagePosition, bounds)) {
          unlockGroup(groupKey);
        }
      }
    },
    onWorkspaceMouseLeave: unlockAllGroups,
    unlockGroup,
  };
}
