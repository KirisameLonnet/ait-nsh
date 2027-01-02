// Two-phase disclosure animation for message-stream collapsibles (Item 3):
//   - Expand: clipped height spring (`MOTION.layout.spring.enter`) + content fade-in
//     (`MOTION.standard.duration.enter`).
//   - Collapse: fade-out first (`MOTION.quick.duration.exit`), then height collapse after
//     half-fade lead on `MOTION.layout.spring.exit`, notifying `StreamMotionContext` on the
//     exact commit so scroll follow shrinks on the same spring clock (reading row never jumps).
//   - Mid-flight reversal: cancels pending height collapse and reverses opacity smoothly.
//   - Focus protection: automatic collapses (`open: true -> false` not from a manual trigger
//     press) hold open while keyboard focus is inside (`onFocusIn` / `onFocusOut`).
//   - Mode switches (`modeKey` changes) and `reduceMotion()`: snap directly with zero delay.

import type { CompositeAnimation, JSX, StyleProp, ViewStyle } from "nsh";
import {
  Animated,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  linkedSignal,
  reduceMotion,
  signal,
  untracked,
  View,
} from "nsh";
import { Collapsible as BaseCollapsible } from "nsh/base";

import {
  MOTION,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@/ui";

import { StreamMotionContext } from "./stream-enter-motion";

/** Lead time (ms) letting content fade translucent before the box starts collapsing. */
export const COLLAPSE_FADE_LEAD_MS = Math.round(MOTION.quick.duration.exit / 2);

export interface DisclosureMotionState {
  readonly boxOpen: () => boolean;
  readonly effectiveOpen: () => boolean;
  readonly revealEnabled: () => boolean;
  readonly revealSpring: () => typeof MOTION.layout.spring.enter | typeof MOTION.layout.spring.exit;
  readonly contentOpacity: ReturnType<typeof createAnimatedValue>;
  readonly focusWithin: () => boolean;
  readonly heldByFocus: () => boolean;
  readonly handleFocusIn: () => void;
  readonly handleFocusOut: () => void;
  readonly handleTriggerChange: (nextOpen?: boolean) => void;
}

export function createDisclosureMotion(opts: {
  readonly open: () => boolean;
  readonly reveal: () => boolean;
  readonly modeKey?: () => string | number | undefined;
  readonly protectFocus: () => boolean;
  readonly onOpenChange?: (open: boolean) => void;
}): DisclosureMotionState {
  const motionCtx = StreamMotionContext();
  const focusWithinSig = signal(false);
  const overrideVersionSig = signal(0);
  const contentOpacity = createAnimatedValue(opts.open() ? 1 : 0);

  let manualClosedLatch = false;
  let heldOpenByFocusLatch = false;
  let prevDesired = opts.open();
  let prevModeForLatch = opts.modeKey?.();

  const effectiveOpen = computed(() => {
    overrideVersionSig();
    const desired = opts.open();
    const mode = opts.modeKey?.();
    const modeChanged = mode !== prevModeForLatch;
    const becameFalse = !desired && prevDesired;
    const becameTrue = desired && !prevDesired;
    prevDesired = desired;
    prevModeForLatch = mode;

    if (modeChanged || becameTrue) {
      manualClosedLatch = false;
      heldOpenByFocusLatch = false;
    } else if (
      becameFalse &&
      opts.protectFocus() &&
      !manualClosedLatch &&
      untracked(focusWithinSig)
    ) {
      // Automatic collapse while keyboard focus is inside: skip collapsing once and stay open
      // until the user manually toggles or switches display mode.
      heldOpenByFocusLatch = true;
    }

    if (desired) return true;
    if (heldOpenByFocusLatch && !manualClosedLatch) return true;
    return false;
  });

  let prevEffectiveOpen = opts.open();
  let prevMode = opts.modeKey?.();

  // `linkedSignal` computes synchronously without writing signals inside `effect`:
  // transitioning `true -> false` holds the box open during the fade-out lead unless
  // reduced motion is active or a display-mode switch occurred.
  const boxOpenSig = linkedSignal<boolean>(() => {
    const want = effectiveOpen();
    const mode = opts.modeKey?.();
    const modeChanged = mode !== prevMode;
    const wasOpen = prevEffectiveOpen;
    prevEffectiveOpen = want;
    prevMode = mode;

    if (want) return true;
    if (wasOpen && !modeChanged && opts.reveal() && !reduceMotion()) {
      return true;
    }
    return false;
  });

  const revealSpring = computed(() =>
    effectiveOpen() ? MOTION.layout.spring.enter : MOTION.layout.spring.exit,
  );

  const revealEnabled = computed(() => opts.reveal() && !reduceMotion());

  let fadeAnim: CompositeAnimation | null = null;
  let collapseTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEffectOpen = opts.open();
  let lastEffectMode = opts.modeKey?.();

  const clearTimers = () => {
    if (collapseTimer != null) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
    fadeAnim?.stop();
    fadeAnim = null;
  };

  cleanup(clearTimers);

  effect(() => {
    const want = effectiveOpen();
    const mode = opts.modeKey?.();
    const modeChanged = mode !== lastEffectMode;
    const changed = want !== lastEffectOpen;
    lastEffectOpen = want;
    lastEffectMode = mode;

    if (!changed) return;

    clearTimers();

    if (reduceMotion() || modeChanged || !opts.reveal()) {
      contentOpacity.set(want ? 1 : 0);
      return;
    }

    if (want) {
      // Expand: height springs open while content fades in smoothly.
      const anim = Animated.timing(contentOpacity, {
        toValue: 1,
        duration: MOTION.standard.duration.enter,
        easing: MOTION.standard.easing,
      });
      fadeAnim = anim;
      void anim.start(({ finished }) => {
        if (fadeAnim === anim) fadeAnim = null;
        if (finished) contentOpacity.set(1);
      });
      return;
    }

    // Collapse Phase 1: fade content out first.
    const anim = Animated.timing(contentOpacity, {
      toValue: 0,
      duration: MOTION.quick.duration.exit,
      easing: MOTION.quick.easing,
    });
    fadeAnim = anim;
    void anim.start(({ finished }) => {
      if (fadeAnim === anim) fadeAnim = null;
      if (finished) contentOpacity.set(0);
    });

    // Collapse Phase 2: close height on `MOTION.layout.spring.exit` synchronized with scroll follow.
    collapseTimer = setTimeout(() => {
      collapseTimer = null;
      motionCtx?.beginDisclosureCollapse();
      boxOpenSig.set(false);
    }, COLLAPSE_FADE_LEAD_MS);
  });

  function handleTriggerChange(): void {
    // Toggle against `effectiveOpen()` (not `boxOpen()`) so pressing mid-collapse during the
    // fade-out lead cleanly reverses back to open instead of re-sending `false`.
    const next = !effectiveOpen();
    manualClosedLatch = !next;
    heldOpenByFocusLatch = false;
    overrideVersionSig.update((v) => v + 1);
    opts.onOpenChange?.(next);
  }

  return {
    boxOpen: () => boxOpenSig(),
    effectiveOpen,
    revealEnabled,
    revealSpring,
    contentOpacity,
    focusWithin: () => focusWithinSig(),
    heldByFocus: () => heldOpenByFocusLatch,
    handleFocusIn: () => focusWithinSig.set(true),
    handleFocusOut: () => focusWithinSig.set(false),
    handleTriggerChange,
  };
}

export interface StreamTraceDisclosureProps {
  readonly open: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Disable reveal animation when caller suppresses it (defaults to `true`). */
  readonly reveal?: boolean;
  /** Optional display-mode key: changes snap without collapse delay. */
  readonly modeKey?: string | number;
  /** Hold open if keyboard focus is inside when an automatic collapse occurs (default `true`). */
  readonly protectFocus?: boolean;
  /** Hide trigger row (e.g. while a Detailed work group is still flat during an active turn). */
  readonly hideTrigger?: boolean;
  readonly trigger: JSX.Element;
  /** Optional trailing sibling rendered on the same row as the trigger (e.g. open-file icon). */
  readonly triggerRow?: (triggerEl: JSX.Element) => JSX.Element;
  readonly triggerStyle?: StyleProp<ViewStyle>;
  readonly children?: JSX.Element;
}

/**
 * Trace collapsible with two-phase motion (expand: height + fade-in; collapse: fade-out ->
 * height close synchronized with scroll follow), mid-flight reversal, and focus protection.
 */
export function StreamTraceDisclosure(props: StreamTraceDisclosureProps) {
  const state = createDisclosureMotion({
    open: () => props.open,
    reveal: () => props.reveal !== false,
    modeKey: props.modeKey !== undefined ? () => props.modeKey : undefined,
    protectFocus: () => props.protectFocus !== false,
    onOpenChange: (next) => props.onOpenChange?.(next),
  });

  const renderTrigger = () => (
    <TraceCollapsibleTrigger style={props.triggerStyle ?? { maxWidth: "100%" }}>
      {props.trigger}
    </TraceCollapsibleTrigger>
  );

  return (
    <TraceCollapsible
      reveal={state.revealEnabled()}
      revealSpring={state.revealSpring()}
      open={state.boxOpen()}
      onOpenChange={() => state.handleTriggerChange()}
    >
      <If when={!props.hideTrigger}>
        {props.triggerRow ? props.triggerRow(renderTrigger()) : renderTrigger()}
      </If>
      <TraceCollapsibleContent>
        <View
          onFocusIn={state.handleFocusIn}
          onFocusOut={state.handleFocusOut}
          style={{ opacity: state.contentOpacity }}
        >
          {props.children}
        </View>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export interface StreamBoxDisclosureProps {
  readonly open: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly reveal?: boolean;
  readonly modeKey?: string | number;
  readonly protectFocus?: boolean;
  readonly header?: JSX.Element;
  readonly onMotionProbe?: (state: DisclosureMotionState) => void;
  readonly children?: JSX.Element;
}

/**
 * Generic two-phase collapsible built directly on `nsh/base`'s `Collapsible` (used for
 * `TurnChangesCard` and flat-to-grouped `WorkGroup` completion transitions).
 */
export function StreamBoxDisclosure(props: StreamBoxDisclosureProps) {
  const state = createDisclosureMotion({
    open: () => props.open,
    reveal: () => props.reveal !== false,
    modeKey: props.modeKey !== undefined ? () => props.modeKey : undefined,
    protectFocus: () => props.protectFocus !== false,
    onOpenChange: (next) => props.onOpenChange?.(next),
  });
  props.onMotionProbe?.(state);

  return (
    <BaseCollapsible
      open={state.boxOpen()}
      reveal={state.revealEnabled()}
      revealSpring={state.revealSpring()}
      style={{ alignItems: "stretch" }}
      content={
        <View
          onFocusIn={state.handleFocusIn}
          onFocusOut={state.handleFocusOut}
          style={{ opacity: state.contentOpacity }}
        >
          {props.children}
        </View>
      }
    >
      {props.header ?? <View />}
    </BaseCollapsible>
  );
}
