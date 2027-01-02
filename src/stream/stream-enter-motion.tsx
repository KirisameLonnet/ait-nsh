// Native UI-thread entrance, streaming segment reveal, and stable working-dot footer
// for message streams (Items 2 & 4).
//
// Design invariants:
//   - Row & step entrance: subtle slide-up (8pt -> 0) + fade-in (0 -> 1) via `MOTION.standard`
//     on the UI thread. Strictly suppressed on initial open, initial history fetch, `loadOlder`
//     prepend, tab switch / remount of already-seen sessions, and `<List>` cell recycling.
//   - Streaming text: single `<TextView>` preserved (never split), zero layout animation per
//     token; a GPU opacity-only bottom-edge veil pulses softly only when a new Markdown
//     paragraph/block segment starts.
//   - Working dot footer: mounted once inside `<List footer={...}>` so appending rows never
//     remounts or duplicates `<WorkingDot />`, while riding both overflow `followShiftY` and
//     non-overflowing downward layout glide smoothly.
//   - Reduced motion: all transitions settle immediately at rest (`opacity: 1, translateY: 0`).

import type { AnimatedNode, CompositeAnimation, JSX } from "nsh";
import {
  Animated,
  cleanup,
  context,
  createAnimatedValue,
  effect,
  reduceMotion,
  token,
  View,
} from "nsh";

import type { PanelHostZone, WorkspaceTabTarget } from "@/contracts";
import { transparentOf } from "@/theme";
import { layoutSettleDuration, MOTION } from "@/ui";

import { TurnFooter } from "./TurnChangesFooter";
import type { TimelineRow } from "./work-details";

/** Subtle upward travel for entering messages and step rows (points). */
export const STREAM_ROW_ENTER_DISTANCE = 8;

/** Height of the GPU opacity-only bottom veil for soft streaming segment appearance (points). */
const STREAM_REVEAL_VEIL_HEIGHT = 28;
const STREAM_REVEAL_VEIL_START_OPACITY = 0.72;

/** Cap cached session ID sets so long-lived desktop sessions stay bounded in memory. */
const MAX_TRACKED_AGENTS = 64;
const seenIdsByAgent = new Map<string, Set<string>>();

function getOrCreateSeenSet(agentId: string): Set<string> {
  let set = seenIdsByAgent.get(agentId);
  if (!set) {
    if (seenIdsByAgent.size >= MAX_TRACKED_AGENTS) {
      const oldest = seenIdsByAgent.keys().next().value;
      if (oldest !== undefined) seenIdsByAgent.delete(oldest);
    }
    set = new Set<string>();
    seenIdsByAgent.set(agentId, set);
  }
  return set;
}

/** Test-only reset helper for deterministic entrance tracking across test cases. */
export function resetStreamEntranceMemory(agentId?: string): void {
  if (agentId) seenIdsByAgent.delete(agentId);
  else seenIdsByAgent.clear();
}

/**
 * Counts top-level Markdown segments (blank-line paragraphs, headings, fenced code blocks,
 * list items) in `markdown`. Increasing this count signals a new segment boundary — never
 * triggered by individual tokens inside an already-started paragraph.
 */
export function countStreamingSegments(markdown: string): number {
  const trimmed = markdown.trim();
  if (!trimmed) return 0;
  let segments = 1;
  let inFence = false;
  let sawBlank = false;
  const lines = trimmed.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (line.startsWith("```") || line.startsWith("~~~")) {
      if (!inFence && i > 0) segments += 1;
      inFence = !inFence;
      sawBlank = false;
      continue;
    }
    if (inFence) continue;
    if (line.length === 0) {
      sawBlank = true;
      continue;
    }
    if (sawBlank) {
      segments += 1;
      sawBlank = false;
    } else if (i > 0 && (/^#{1,6}\s/.test(line) || /^(?:[-*+]|\d+\.)\s/.test(line))) {
      segments += 1;
    }
  }
  return segments;
}

export interface StreamEntranceTracker {
  /**
   * Reconcile the current timeline rows against previously seen IDs.
   * Marks live tail additions eligible for one-shot entrance while suppressing initial load,
   * tab switches, and `loadOlder` prepends.
   */
  syncRows(
    rows: readonly TimelineRow[],
    opts: { readonly phase?: string; readonly loadingOlder?: boolean },
  ): void;
  /** Suppresses entrance for older rows prepended while `loadOlder` runs. */
  setPrependingOlder(active: boolean): void;
  /** Returns true at most once for a newly arrived row or step item ID. */
  consumeEnter(id: string): boolean;
  /** Synchronously checks whether an ID is still queued to enter (for tests/inspection). */
  isPendingEnter(id: string): boolean;
}

export function createStreamEntranceTracker(agentId: () => string): StreamEntranceTracker {
  let baselineReady = false;
  let prependingOlder = false;
  let prevFirstRowId: string | null = null;
  let prevRowCount = 0;
  let lastAgentId = "";
  const pendingEnterIds = new Set<string>();

  function ensureAgent(): Set<string> {
    const id = agentId();
    const seen = getOrCreateSeenSet(id);
    if (id !== lastAgentId) {
      lastAgentId = id;
      pendingEnterIds.clear();
      // Switching back to an already-seen session starts with baseline ready and zero replay.
      baselineReady = seen.size > 0;
      prevFirstRowId = null;
      prevRowCount = 0;
    }
    return seen;
  }

  function recordRowIds(row: TimelineRow, seen: Set<string>, markPending: boolean): void {
    const rowWasNew = !seen.has(row.id);
    if (rowWasNew) {
      seen.add(row.id);
      if (markPending) pendingEnterIds.add(row.id);
    }
    if (row.kind === "work_group") {
      // Avoid double-animating initial steps when the parent work_group row itself is entering;
      // only subsequent live steps added to an already-seen work_group enter individually.
      const markStepPending = markPending && !rowWasNew;
      for (const item of row.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          if (markStepPending) pendingEnterIds.add(item.id);
        }
      }
    }
  }

  function syncRows(
    rows: readonly TimelineRow[],
    opts: { readonly phase?: string; readonly loadingOlder?: boolean },
  ): void {
    const seen = ensureAgent();
    const phase = opts.phase;
    const isLoading = phase === "loading" || phase === "catchingUp";
    const suppress = prependingOlder || Boolean(opts.loadingOlder);

    if (rows.length === 0) {
      if (!isLoading) {
        // An empty ready conversation is open; its very first live message may animate in.
        baselineReady = true;
      }
      prevFirstRowId = null;
      prevRowCount = 0;
      return;
    }

    if (!baselineReady) {
      for (const row of rows) recordRowIds(row, seen, false);
      if (!isLoading) baselineReady = true;
      prevFirstRowId = rows[0]!.id;
      prevRowCount = rows.length;
      return;
    }

    // Detect history prepends even if `loadingOlder` cleared before this commit:
    // if the previous first row shifted down to a later index, every row before it was prepended.
    let prependCut = 0;
    if (prevFirstRowId !== null && rows[0]!.id !== prevFirstRowId && rows.length > prevRowCount) {
      const shiftedIdx = rows.findIndex((r) => r.id === prevFirstRowId);
      if (shiftedIdx > 0) prependCut = shiftedIdx;
    }

    for (let i = 0; i < rows.length; i += 1) {
      const isPrepended = suppress || i < prependCut;
      recordRowIds(rows[i]!, seen, !isPrepended);
    }

    prevFirstRowId = rows[0]!.id;
    prevRowCount = rows.length;
  }

  function setPrependingOlder(active: boolean): void {
    prependingOlder = active;
  }

  function consumeEnter(id: string): boolean {
    if (!pendingEnterIds.has(id)) return false;
    pendingEnterIds.delete(id);
    return true;
  }

  function isPendingEnter(id: string): boolean {
    return pendingEnterIds.has(id);
  }

  return {
    syncRows,
    setPrependingOlder,
    consumeEnter,
    isPendingEnter,
  };
}

export interface StreamMotionContextValue {
  readonly entrance: StreamEntranceTracker;
  /** Native UI-thread downward glide offset for the non-overflowing working-dot footer. */
  readonly workingGlideY: AnimatedNode;
  /** Called right when a disclosure begins Phase 2 height collapse so scroll sync shares the exit spring. */
  beginDisclosureCollapse(): void;
  /** True while at least one disclosure is actively collapsing height. */
  isDisclosureCollapsing(): boolean;
  /** Smoothly glides the working-dot footer downward when content grows in a non-overflowing list. */
  nudgeWorkingFooter(dy: number): void;
  /** Snaps the working-dot footer glide back to 0 (e.g. on empty/reset/overflow). */
  resetWorkingFooter(): void;
  /** Reads the live native UI-thread working-footer glide offset (for tests). */
  readWorkingGlideY(): Promise<number>;
}

export const StreamMotionContext = context<StreamMotionContextValue | null>(null);

export function createStreamMotionCoordinator(agentId: () => string): StreamMotionContextValue & {
  dispose(): void;
} {
  const entrance = createStreamEntranceTracker(agentId);
  // Translation-invariant pair: `workingGlideY = current - target` stays <= 0 while gliding
  // downward toward 0 and preserves live native spring velocity across rapid retargets.
  const workingCurrentVal = createAnimatedValue(0);
  const workingTargetVal = createAnimatedValue(0);
  const workingGlideY = Animated.subtract(workingCurrentVal, workingTargetVal);
  let workingTarget = 0;
  let activeCollapses = 0;
  let workingGlideAnim: CompositeAnimation | null = null;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function beginDisclosureCollapse(): void {
    if (reduceMotion()) return;
    activeCollapses += 1;
    const ms = layoutSettleDuration("exit", false);
    const timer = setTimeout(() => {
      timers.delete(timer);
      activeCollapses = Math.max(0, activeCollapses - 1);
    }, ms);
    timers.add(timer);
  }

  function isDisclosureCollapsing(): boolean {
    return activeCollapses > 0;
  }

  function nudgeWorkingFooter(dy: number): void {
    if (reduceMotion() || dy <= 0.5) return;
    const clamped = Math.min(dy, 240);
    workingTarget += clamped;
    workingTargetVal.set(workingTarget);
    const goal = workingTarget;
    const anim = Animated.spring(workingCurrentVal, {
      ...MOTION.layout.spring.enter,
      toValue: goal,
    });
    workingGlideAnim = anim;
    void anim.start(({ finished }) => {
      if (workingGlideAnim === anim) workingGlideAnim = null;
      if (finished && workingTarget === goal) {
        workingTarget = 0;
        workingCurrentVal.set(0);
        workingTargetVal.set(0);
      }
    });
  }

  function resetWorkingFooter(): void {
    workingGlideAnim?.stop();
    workingGlideAnim = null;
    workingTarget = 0;
    workingCurrentVal.set(0);
    workingTargetVal.set(0);
  }

  function readWorkingGlideY(): Promise<number> {
    return Promise.all([workingCurrentVal.getValue(), workingTargetVal.getValue()]).then(
      ([current, target]) => current - target,
    );
  }

  function dispose(): void {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    activeCollapses = 0;
    resetWorkingFooter();
  }

  return {
    entrance,
    workingGlideY,
    beginDisclosureCollapse,
    isDisclosureCollapsing,
    nudgeWorkingFooter,
    resetWorkingFooter,
    readWorkingGlideY,
    dispose,
  };
}

export interface StreamRowEnterProps {
  readonly rowId: string;
  readonly children?: JSX.Element;
  /** Optional test probe exposing the live native `opacity` and `translateY` values. */
  readonly onDebugProbe?: (read: () => Promise<{ opacity: number; translateY: number }>) => void;
}

/**
 * Plays a one-shot UI-thread entrance (`translateY: 8 -> 0`, `opacity: 0 -> 1`) ONLY when
 * `StreamMotionContext.entrance.consumeEnter(rowId)` reports a live new row/step.
 * Handles `<List>` cell recycling cleanly by snapping immediately to rest for already-seen rows.
 */
export function StreamRowEnter(props: StreamRowEnterProps) {
  const motionCtx = StreamMotionContext();
  const opacity = createAnimatedValue(1);
  const translateY = createAnimatedValue(0);
  let activeAnim: CompositeAnimation | null = null;
  let lastRowId: string | null = null;

  props.onDebugProbe?.(() =>
    Promise.all([opacity.getValue(), translateY.getValue()]).then(([op, ty]) => ({
      opacity: op,
      translateY: ty,
    })),
  );

  cleanup(() => {
    activeAnim?.stop();
    activeAnim = null;
  });

  effect(() => {
    const id = props.rowId;
    if (id === lastRowId) return;
    lastRowId = id;

    activeAnim?.stop();
    activeAnim = null;

    const shouldEnter = motionCtx?.entrance.consumeEnter(id) ?? false;
    if (!shouldEnter || reduceMotion()) {
      opacity.set(1);
      translateY.set(0);
      return;
    }

    opacity.set(0);
    translateY.set(STREAM_ROW_ENTER_DISTANCE);
    const anim = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: MOTION.standard.duration.enter,
        easing: MOTION.standard.easing,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: MOTION.standard.duration.enter,
        easing: MOTION.standard.easing,
      }),
    ]);
    activeAnim = anim;
    void anim.start(({ finished }) => {
      if (activeAnim === anim) activeAnim = null;
      if (finished) {
        opacity.set(1);
        translateY.set(0);
      }
    });
  });

  return (
    <View style={{ opacity, transform: [{ translateY }] }}>
      {props.children}
    </View>
  );
}

export interface StreamingTextRevealProps {
  readonly streaming: boolean;
  readonly markdown: string;
  readonly children?: JSX.Element;
  /** Optional test probe exposing the live native segment-veil opacity. */
  readonly onDebugProbe?: (read: () => Promise<number>) => void;
}

/**
 * Wraps a single unified `<TextView>` without splitting Markdown or running per-token layout
 * animations. Whenever a new top-level Markdown segment starts during streaming, pulses a
 * GPU opacity-only bottom-edge veil (`0.72 -> 0`, `MOTION.standard.duration.enter`) so new
 * paragraphs materialize softly. Disabled under `reduceMotion()`.
 */
export function StreamingTextReveal(props: StreamingTextRevealProps) {
  const veilOpacity = createAnimatedValue(0);
  let activeAnim: CompositeAnimation | null = null;
  let lastSegments = countStreamingSegments(props.markdown);
  let wasStreaming = props.streaming;

  props.onDebugProbe?.(() => veilOpacity.getValue());

  cleanup(() => {
    activeAnim?.stop();
    activeAnim = null;
  });

  effect(() => {
    const streaming = props.streaming;
    const segments = countStreamingSegments(props.markdown);

    if (!streaming || reduceMotion()) {
      activeAnim?.stop();
      activeAnim = null;
      veilOpacity.set(0);
      lastSegments = segments;
      wasStreaming = streaming;
      return;
    }

    const segmentAdded = wasStreaming && segments > lastSegments;
    lastSegments = segments;
    wasStreaming = streaming;

    if (!segmentAdded) return;

    activeAnim?.stop();
    veilOpacity.set(STREAM_REVEAL_VEIL_START_OPACITY);
    const anim = Animated.timing(veilOpacity, {
      toValue: 0,
      duration: MOTION.standard.duration.enter,
      easing: MOTION.standard.easing,
    });
    activeAnim = anim;
    void anim.start(({ finished }) => {
      if (activeAnim === anim) activeAnim = null;
      if (finished) veilOpacity.set(0);
    });
  });

  return (
    <View class="relative">
      {props.children}
      <If when={props.streaming && !reduceMotion()}>
        <View
          testID="stream-segment-veil"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: STREAM_REVEAL_VEIL_HEIGHT,
            opacity: veilOpacity,
            pointerEvents: "none",
            backgroundImage: `linear-gradient(to top, ${String(token("background"))} 0%, ${transparentOf(String(token("background")))} 100%)`,
          }}
        />
      </If>
    </View>
  );
}

export interface StreamWorkingFooterProps {
  readonly working: boolean;
  readonly hasRows: boolean;
  readonly agentId: string;
  readonly turnId: string;
  readonly startedAt: number;
  readonly maxWidth: number;
  readonly followShiftY: AnimatedNode;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

/**
 * Single stable `<List footer>` slot for the conversation's breathing `<WorkingDot />`.
 * Never unmounts/remounts when new rows arrive above it (zero flicker or duplicate dots),
 * rides `followShiftY` smoothly when overflowing, and smoothly glides downward via native
 * `Animated.spring` when pushed down in a non-overflowing timeline.
 */
export function StreamWorkingFooter(props: StreamWorkingFooterProps) {
  const motionCtx = StreamMotionContext();
  const opacity = createAnimatedValue(1);
  const fallbackGlideY = createAnimatedValue(0);
  const glideY = motionCtx ? motionCtx.workingGlideY : fallbackGlideY;
  const combinedY = Animated.add(props.followShiftY, glideY);
  let fadeAnim: CompositeAnimation | null = null;
  let wasVisible = false;

  cleanup(() => {
    fadeAnim?.stop();
  });

  effect(() => {
    const visible = props.working && props.hasRows;
    if (visible === wasVisible) return;
    wasVisible = visible;
    fadeAnim?.stop();
    fadeAnim = null;
    if (!visible) {
      motionCtx?.resetWorkingFooter();
      return;
    }
    if (reduceMotion()) {
      opacity.set(1);
      return;
    }
    opacity.set(0);
    const anim = Animated.timing(opacity, {
      toValue: 1,
      duration: MOTION.quick.duration.enter,
      easing: MOTION.quick.easing,
    });
    fadeAnim = anim;
    void anim.start(({ finished }) => {
      if (fadeAnim === anim) fadeAnim = null;
      if (finished) opacity.set(1);
    });
  });

  return (
    <If when={props.working && props.hasRows}>
      <View
        testID="stream-working"
        class="w-full self-center pt-3"
        style={{
          maxWidth: props.maxWidth,
          opacity,
          transform: [{ translateY: combinedY }],
        }}
      >
        <TurnFooter
          agentId={props.agentId}
          turnId={props.turnId}
          markdown=""
          streaming
          startedAt={props.startedAt}
          onOpenTarget={props.onOpenTarget}
        />
      </View>
    </If>
  );
}
