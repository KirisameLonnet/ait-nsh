import { batch, cleanup, computed, reduceMotion, signal, type Signal, Text, token, untracked, View } from "nsh";

import { overlayBackdropSurface, withAlpha } from "@/theme";

import { createChatOutlineHoverIntent } from "./hover-intent";
import {
  type ActivePromptSource,
  type ChatOutlinePrompt,
  computePreviewTop,
  OUTLINE_MAGNIFY_RADIUS,
  promptTickMagnification,
} from "./model";

// Hover tracking lives on the rail and the slots, never on the pill inside them:
// magnifying a pill must not move the box the pointer is resting on.
export const RAIL_WIDTH = 36;
export const RAIL_LEFT = 8;
export const SLOT_HEIGHT = 8;
export const MIN_PANEL_WIDTH = 918;
export const RESTING_PILL_HEIGHT = 2;
export const MAGNIFIED_PILL_HEIGHT = 4;
export const RESTING_PILL_WIDTH = 10;
export const ACTIVE_PILL_WIDTH = 18;
export const MAGNIFIED_PILL_WIDTH = 26;
export const PREVIEW_WIDTH = 260;
export const PREVIEW_HEIGHT = 48;
export const PREVIEW_GAP = 4;
export const PREVIEW_EDGE_MARGIN = 8;
export const PILL_TRANSITION_MS = 140;

export interface TickVisualState {
  readonly active: boolean;
  readonly attention: boolean;
  readonly magnification: number;
}

export interface RailVisualStore {
  /** Returns (creating lazily) the isolated signal for one tick's visual state. */
  signalFor(seq: number, index: number): () => TickVisualState;
  unregister(seq: number): void;
  setActiveSeq(nextSeq: number | null): void;
  setAttentionIndex(nextIndex: number | null): void;
  /** Number of individual tick signal updates performed (used by tests to verify O(1) locality). */
  readonly updateCount: () => number;
}

/**
 * Isolated per-tick signal store so scrolling updates at most 2 ticks and pointer movement updates
 * only the ticks within `OUTLINE_MAGNIFY_RADIUS` of the previous and next attention indices.
 */
export function createRailVisualStore(
  prompts: () => readonly ChatOutlinePrompt[],
  initialActiveSeq: number | null = null,
): RailVisualStore {
  let activeSeq: number | null = initialActiveSeq;
  let attentionIndex: number | null = null;
  let updates = 0;
  const ticks = new Map<number, Signal<TickVisualState>>();

  function computeState(seq: number, index: number): TickVisualState {
    const active = seq === activeSeq;
    const attention = attentionIndex !== null && index === attentionIndex;
    const magnification =
      attentionIndex === null ? 0 : promptTickMagnification(index - attentionIndex);
    return { active, attention, magnification };
  }

  function sameState(left: TickVisualState, right: TickVisualState): boolean {
    return (
      left.active === right.active &&
      left.attention === right.attention &&
      left.magnification === right.magnification
    );
  }

  function updateAt(index: number, list: readonly ChatOutlinePrompt[]): void {
    const prompt = list[index];
    if (!prompt) return;
    const sig = ticks.get(prompt.seq);
    if (!sig) return;
    const next = computeState(prompt.seq, index);
    if (sameState(untracked(sig), next)) return;
    updates += 1;
    sig.set(next);
  }

  function updateSeq(seq: number | null, list: readonly ChatOutlinePrompt[]): void {
    if (seq === null) return;
    const sig = ticks.get(seq);
    if (!sig) return;
    const index = list.findIndex((p) => p.seq === seq);
    if (index < 0) return;
    const next = computeState(seq, index);
    if (sameState(untracked(sig), next)) return;
    updates += 1;
    sig.set(next);
  }

  return {
    signalFor(seq, index) {
      let sig = ticks.get(seq);
      if (!sig) {
        sig = signal(computeState(seq, index));
        ticks.set(seq, sig);
      }
      return sig;
    },
    unregister(seq) {
      ticks.delete(seq);
    },
    setActiveSeq(nextSeq) {
      if (nextSeq === activeSeq) return;
      const prevSeq = activeSeq;
      activeSeq = nextSeq;
      const list = untracked(prompts);
      batch(() => {
        updateSeq(prevSeq, list);
        updateSeq(nextSeq, list);
      });
    },
    setAttentionIndex(nextIndex) {
      if (nextIndex === attentionIndex) return;
      const prevIndex = attentionIndex;
      attentionIndex = nextIndex;
      const list = untracked(prompts);
      if (list.length === 0) return;
      const span = OUTLINE_MAGNIFY_RADIUS - 1;
      const affected = new Set<number>();
      for (const center of [prevIndex, nextIndex]) {
        if (center === null) continue;
        const from = Math.max(0, center - span);
        const to = Math.min(list.length - 1, center + span);
        for (let i = from; i <= to; i += 1) {
          affected.add(i);
        }
      }
      batch(() => {
        for (const index of affected) {
          updateAt(index, list);
        }
      });
    },
    updateCount: () => updates,
  };
}

export interface ChatOutlineRailProps {
  readonly prompts: () => readonly ChatOutlinePrompt[];
  readonly activePrompt: ActivePromptSource;
  readonly onJumpToPrompt: (seq: number) => void;
}

export function ChatOutlineRail(props: ChatOutlineRailProps) {
  const isPanelNarrowSig = signal(true);
  const panelHeightSig = signal(0);
  const railTopSig = signal(0);
  const railHeightSig = signal(0);
  const hoveredIndexSig = signal<number | null>(null);
  const focusedIndexSig = signal<number | null>(null);

  const visual = createRailVisualStore(props.prompts, props.activePrompt.getActiveSeq());

  const syncAttention = () => {
    const next = untracked(hoveredIndexSig) ?? untracked(focusedIndexSig);
    visual.setAttentionIndex(next);
  };

  const setHovered = (index: number | null) => {
    if (untracked(hoveredIndexSig) === index) return;
    hoveredIndexSig.set(index);
    syncAttention();
  };

  const setFocused = (index: number, focused: boolean) => {
    const current = untracked(focusedIndexSig);
    const next = focused ? index : current === index ? null : current;
    if (next === current) return;
    focusedIndexSig.set(next);
    syncAttention();
  };

  const hoverIntent = createChatOutlineHoverIntent<ReturnType<typeof setTimeout>>({
    activate: setHovered,
    schedule: (callback, delayMs) => setTimeout(callback, delayMs),
    cancel: (timerId) => clearTimeout(timerId),
  });

  cleanup(() => hoverIntent.dispose());
  cleanup(
    props.activePrompt.subscribe(() => {
      visual.setActiveSeq(props.activePrompt.getActiveSeq());
    }),
  );

  // The pointer owns the magnified band while on the rail; keyboard focus drives the
  // same band and the same preview once the pointer leaves.
  const attentionEntry = computed(() => {
    if (isPanelNarrowSig()) return null;
    const list = props.prompts();
    if (list.length < 2) return null;
    const index = hoveredIndexSig() ?? focusedIndexSig();
    if (index === null || index < 0 || index >= list.length) return null;
    const prompt = list[index];
    return prompt ? { index, prompt } : null;
  });

  const showRail = computed(() => !isPanelNarrowSig() && props.prompts().length >= 2);
  const surface = computed(() => overlayBackdropSurface());

  return (
    <View
      testID="chat-outline-measure"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        pointerEvents: "box-none",
        zIndex: 18,
      }}
      onLayout={(e) => {
        const width = e.bounds.size.width;
        const height = e.bounds.size.height;
        if (width > 0) {
          const nextNarrow = width < MIN_PANEL_WIDTH;
          if (nextNarrow !== untracked(isPanelNarrowSig)) {
            isPanelNarrowSig.set(nextNarrow);
            if (nextNarrow) hoverIntent.leave();
          }
        }
        if (height > 0 && height !== untracked(panelHeightSig)) {
          panelHeightSig.set(height);
        }
      }}
    >
      <If when={showRail()}>
        <View
          testID="chat-outline-rail"
          role="navigation"
          accessibilityLabel="Chat outline"
          style={{
            position: "absolute",
            left: RAIL_LEFT,
            top: "10%",
            bottom: "10%",
            width: RAIL_WIDTH,
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 18,
          }}
          onLayout={(e) => {
            railTopSig.set(e.bounds.origin.y);
            railHeightSig.set(e.bounds.size.height);
          }}
          onMouseEnter={(e) => {
            hoverIntent.enter({ x: e.pagePosition.x, y: e.pagePosition.y });
          }}
          onMouseMove={(e) => {
            hoverIntent.move({ x: e.pagePosition.x, y: e.pagePosition.y });
          }}
          onMouseLeave={() => hoverIntent.leave()}
        >
          <Each of={props.prompts()} key={(p) => p.seq}>
            {(prompt, index) => {
              const seq = prompt().seq;
              const tickState = visual.signalFor(seq, index());
              cleanup(() => visual.unregister(seq));

              const magnification = () => (reduceMotion() ? 0 : tickState().magnification);
              const pillWidth = () => {
                const state = tickState();
                const resting = state.active ? ACTIVE_PILL_WIDTH : RESTING_PILL_WIDTH;
                return resting + magnification() * (MAGNIFIED_PILL_WIDTH - resting);
              };
              const pillHeight = () =>
                RESTING_PILL_HEIGHT +
                magnification() * (MAGNIFIED_PILL_HEIGHT - RESTING_PILL_HEIGHT);
              const pillColor = () => {
                const state = tickState();
                if (state.attention) return token("foreground");
                if (state.active) return withAlpha(token("muted-foreground"), 0.85);
                return withAlpha(token("muted-foreground"), 0.36);
              };

              return (
                <View
                  style={{
                    width: RAIL_WIDTH,
                    flexBasis: SLOT_HEIGHT,
                    flexShrink: 1,
                    minHeight: 0,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  onMouseEnter={() => hoverIntent.pointAt(index())}
                >
                  <View
                    role="button"
                    focusable
                    testID={`chat-outline-tick-${seq}`}
                    accessibilityState={{
                      selected: tickState().active,
                      current: tickState().active ? "location" : undefined,
                    }}
                    accessibilityLabel={`${index() + 1} of ${props.prompts().length}: ${prompt().preview}`}
                    onPress={() => {
                      props.onJumpToPrompt(seq);
                      setFocused(index(), false);
                    }}
                    onFocus={() => setFocused(index(), true)}
                    onBlur={() => setFocused(index(), false)}
                    style={{
                      width: "100%",
                      height: "100%",
                      alignItems: "flex-start",
                      justifyContent: "center",
                      paddingLeft: 4,
                      borderRadius: 4,
                      cursor: "pointer",
                    }}
                  >
                    <View
                      testID={`chat-outline-pill-${seq}`}
                      style={{
                        width: pillWidth(),
                        height: pillHeight(),
                        borderRadius: 999,
                        backgroundColor: pillColor(),
                        transitionProperty: reduceMotion() ? "none" : "all",
                        transitionDuration: reduceMotion() ? 0 : PILL_TRANSITION_MS,
                        transitionTimingFunction: "ease-out",
                        pointerEvents: "none",
                      }}
                    />
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      <If when={attentionEntry()}>
        {(entry) => {
          const previewTop = () =>
            computePreviewTop({
              panelHeight: panelHeightSig(),
              railTop: railTopSig(),
              railHeight: railHeightSig(),
              promptCount: props.prompts().length,
              attentionIndex: entry().index,
              slotHeight: SLOT_HEIGHT,
              previewHeight: PREVIEW_HEIGHT,
              edgeMargin: PREVIEW_EDGE_MARGIN,
            });
          return (
            <View
              testID="chat-outline-preview"
              accessibilityElementsHidden
              macos={surface().popupMacos}
              ios={surface().ios}
              class="justify-center rounded-xl px-3 py-1.5 shadow-md"
              style={[
                surface().style,
                {
                  position: "absolute",
                  left: RAIL_LEFT + RAIL_WIDTH + PREVIEW_GAP,
                  top: previewTop(),
                  width: PREVIEW_WIDTH,
                  height: PREVIEW_HEIGHT,
                  borderWidth: 0,
                  pointerEvents: "none",
                  zIndex: 24,
                },
              ]}
            >
              <Text class="line-clamp-2 text-xs text-foreground">
                {entry().prompt.preview}
              </Text>
            </View>
          );
        }}
      </If>
    </View>
  );
}
