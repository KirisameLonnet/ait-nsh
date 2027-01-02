import type { AgentTimelinePrompt, AgentTimelinePromptIndex, StreamItem } from "@/contracts";

export type ChatOutlinePrompt = AgentTimelinePrompt;
export type ChatOutlinePromptIndex = AgentTimelinePromptIndex;

/** Matches upstream `TIMELINE_FETCH_PAGE_SIZE`. */
export const TIMELINE_JUMP_PAGE_SIZE = 40;

/**
 * Slots further than this from the pointer keep their resting size, so a long rail
 * magnifies a local band instead of swelling the whole column.
 */
export const OUTLINE_MAGNIFY_RADIUS = 3;

export function shouldAcceptPromptIndexEpoch(
  timelineEpoch: string | null,
  indexEpoch: string,
): boolean {
  return timelineEpoch === null || timelineEpoch === indexEpoch;
}

/**
 * Dock-style falloff: 1 under the pointer, easing to 0 at the radius. The raised cosine
 * has no corner at either end, so sweeping the rail reads as one bulge travelling with
 * the pointer rather than a band switching on and off.
 */
export function promptTickMagnification(slotDistance: number): number {
  const distance = Math.abs(slotDistance);
  if (!Number.isFinite(distance) || distance >= OUTLINE_MAGNIFY_RADIUS) {
    return 0;
  }
  return (1 + Math.cos((Math.PI * distance) / OUTLINE_MAGNIFY_RADIUS)) / 2;
}

/**
 * The prompt whose turn the reader is inside: the last indexed prompt at or before the
 * timeline position under the top of the viewport. It reads the complete daemon index,
 * so a prompt outside the loaded window still lights up while its turn is on screen.
 */
export function resolveActivePromptSeq(
  prompts: readonly ChatOutlinePrompt[],
  anchorSeq: number | null,
): number | null {
  if (anchorSeq === null || prompts.length === 0) {
    return null;
  }
  let low = 0;
  let high = prompts.length - 1;
  let activeIndex = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (prompts[mid]!.seq <= anchorSeq) {
      activeIndex = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return activeIndex >= 0 ? prompts[activeIndex]!.seq : null;
}

/** Matches upstream `timeline/timeline-sync-plan.ts`'s `planTimelinePromptJump`. */
export function planTimelinePromptJump(target: { readonly epoch: string; readonly seq: number }) {
  const newerRows = Math.floor(TIMELINE_JUMP_PAGE_SIZE / 2);
  return {
    direction: "before",
    cursor: { epoch: target.epoch, seq: target.seq + newerRows + 1 },
    limit: TIMELINE_JUMP_PAGE_SIZE,
    projection: "projected",
    mergeWindow: true,
  } as const;
}

export interface ActivePromptSource {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getActiveSeq: () => number | null;
}

export interface ActivePromptPublisher extends ActivePromptSource {
  readonly publish: (seq: number | null) => void;
}

/**
 * The transcript reports its reading position as the user scrolls. Keeping the active prompt
 * in a lightweight external publisher lets the rail update only the affected ticks without
 * re-rendering the transcript.
 */
export function createActivePromptPublisher(): ActivePromptPublisher {
  const listeners = new Set<() => void>();
  let activeSeq: number | null = null;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getActiveSeq: () => activeSeq,
    publish(seq) {
      if (seq === activeSeq) {
        return;
      }
      activeSeq = seq;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

/** Collapses whitespace and truncates to 120 UTF-16 code units, matching daemon prompt previews. */
export function formatPromptPreview(text: string, fallback = "Message"): string {
  const collapsed = text.trim().replace(/\s+/g, " ");
  if (!collapsed) return fallback;
  if (collapsed.length <= 120) return collapsed;
  return `${collapsed.slice(0, 119)}…`;
}

/**
 * Fallback prompt index derived from already-loaded stream items for older hosts that do not
 * implement `agent.timeline.list_prompts.request`.
 */
export function fallbackPromptsFromItems(
  items: readonly StreamItem[],
): readonly ChatOutlinePrompt[] {
  const prompts: ChatOutlinePrompt[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind !== "user_message") continue;
    const seq = item.seq ?? i + 1;
    const fallback = item.imageSources?.length ? "Image" : "Message";
    prompts.push({
      seq,
      timestamp: Number.isFinite(item.createdAt) ? new Date(item.createdAt).toISOString() : "",
      preview: formatPromptPreview(item.text, fallback),
    });
  }
  return prompts;
}

/**
 * Computes the vertical top offset (in panel coordinates) for the single floating preview card,
 * centered beside the hovered/focused slot and clamped so top and bottom edges never clip it.
 */
export function computePreviewTop(input: {
  readonly panelHeight: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly promptCount: number;
  readonly attentionIndex: number;
  readonly slotHeight: number;
  readonly previewHeight: number;
  readonly edgeMargin: number;
}): number {
  const count = Math.max(1, input.promptCount);
  const clampedIndex = Math.max(0, Math.min(count - 1, input.attentionIndex));
  const actualSlotHeight =
    input.railHeight > 0 ? Math.min(input.slotHeight, input.railHeight / count) : input.slotHeight;
  const contentHeight = actualSlotHeight * count;
  const firstSlotTop =
    input.railTop + Math.max(0, (input.railHeight - contentHeight) / 2);
  const slotCenterY = firstSlotTop + (clampedIndex + 0.5) * actualSlotHeight;
  const desiredTop = slotCenterY - input.previewHeight / 2;
  if (input.panelHeight <= 0) {
    return Math.max(input.edgeMargin, desiredTop);
  }
  const maxTop = Math.max(
    input.edgeMargin,
    input.panelHeight - input.previewHeight - input.edgeMargin,
  );
  return Math.max(input.edgeMargin, Math.min(maxTop, desiredTop));
}
