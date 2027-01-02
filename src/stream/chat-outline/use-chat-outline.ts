import { cleanup, computed, effect, linkedSignal, signal, untracked } from "nsh";

import type { StreamItem } from "@/contracts";

import {
  type ActivePromptSource,
  type ChatOutlinePrompt,
  type ChatOutlinePromptIndex,
  createActivePromptPublisher,
  fallbackPromptsFromItems,
  resolveActivePromptSeq,
  shouldAcceptPromptIndexEpoch,
} from "./model";

const NO_PROMPTS: readonly ChatOutlinePrompt[] = [];
const NO_STREAM_ITEMS: readonly StreamItem[] = [];

interface PendingPromptJump {
  readonly requestId: number;
  readonly seq: number;
  readonly rowId: string | null;
}

export interface CreateChatOutlineInput {
  readonly agentId: () => string;
  readonly serverId: () => string;
  readonly timelineEpoch: () => string | null;
  readonly tail: () => readonly StreamItem[];
  readonly head: () => readonly StreamItem[];
  readonly enabled: () => boolean;
  /** Whether the connected host advertises `agentTimelinePromptIndex`. */
  readonly supportsPromptIndex: () => boolean;
  readonly listPrompts?: (agentId: string) => Promise<ChatOutlinePromptIndex>;
  readonly loadPromptWindow?: (target: {
    readonly epoch: string;
    readonly seq: number;
  }) => Promise<string | null>;
  /** Scrolls the timeline to `rowId`, returning true if the row is currently present. */
  readonly scrollToRow: (rowId: string) => boolean;
  readonly onJumpError: () => void;
}

export interface ChatOutlineController {
  readonly prompts: () => readonly ChatOutlinePrompt[];
  readonly activePrompt: ActivePromptSource;
  readonly jumpToPrompt: (seq: number) => void;
  readonly reportReadingPosition: (seq: number | null) => void;
}

function promptBoundsIn(items: readonly StreamItem[]) {
  let earliest = Number.POSITIVE_INFINITY;
  let latest = -1;
  for (const item of items) {
    if (item.kind === "user_message" && item.seq !== undefined) {
      if (item.seq < earliest) earliest = item.seq;
      if (item.seq > latest) latest = item.seq;
    }
  }
  return { earliest, latest };
}

function findLoadedPrompt(
  tail: readonly StreamItem[],
  head: readonly StreamItem[],
  seq: number,
  fallbackMode: boolean,
): StreamItem | undefined {
  for (const item of tail) {
    if (item.seq === seq) return item;
  }
  for (const item of head) {
    if (item.seq === seq) return item;
  }
  if (!fallbackMode) return undefined;
  const all = head.length === 0 ? tail : tail.length === 0 ? head : [...tail, ...head];
  for (let i = 0; i < all.length; i += 1) {
    const item = all[i]!;
    if (item.kind === "user_message" && (item.seq ?? i + 1) === seq) {
      return item;
    }
  }
  return undefined;
}

function isUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && /unsupported|not_implemented|unknown_method/i.test(code)) {
    return true;
  }
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && /unsupported|not implemented|unknown method/i.test(message);
}

/**
 * Signal-based chat outline controller matching upstream `useChatOutline`:
 * - Fetches the complete daemon prompt index (`listAgentTimelinePrompts`) once an epoch exists
 * - Refreshes on new user messages and backward pagination, ignoring assistant streaming deltas
 * - Discards out-of-order and epoch-mismatched responses
 * - Falls back to loaded user messages on hosts without `agentTimelinePromptIndex`
 * - Jumps directly to loaded rows or loads a centered window for unloaded rows (last click wins)
 */
export function createChatOutline(input: CreateChatOutlineInput): ChatOutlineController {
  const activePrompt = createActivePromptPublisher();
  let readingSeq: number | null = null;
  let nextIndexRequestId = 0;
  let nextJumpRequestId = 0;
  let pendingJump: PendingPromptJump | null = null;
  const pendingJumpRevisionSig = signal(0);

  // Automatically clears cached index whenever conversation identity, epoch, or enabled state changes.
  const indexSig = linkedSignal<ChatOutlinePromptIndex | null>(() => {
    input.agentId();
    input.serverId();
    input.enabled();
    input.timelineEpoch();
    return null;
  });

  // Tracks hosts whose RPC rejected as unsupported so we degrade cleanly to loaded messages.
  const unsupportedSig = linkedSignal<boolean>(() => {
    input.serverId();
    input.agentId();
    return false;
  });

  const usingRemoteIndex = computed(
    () =>
      input.enabled() &&
      input.supportsPromptIndex() &&
      !unsupportedSig() &&
      input.listPrompts != null,
  );

  // Only scan tail when tail changes; head deltas never rescan tail.
  const tailBounds = computed(() =>
    usingRemoteIndex() ? promptBoundsIn(input.tail()) : { earliest: Number.POSITIVE_INFINITY, latest: -1 },
  );
  const headBounds = computed(() =>
    usingRemoteIndex() ? promptBoundsIn(input.head()) : { earliest: Number.POSITIVE_INFINITY, latest: -1 },
  );
  const earliestPromptSeq = computed(() => Math.min(tailBounds().earliest, headBounds().earliest));
  const latestPromptSeq = computed(() => Math.max(tailBounds().latest, headBounds().latest));

  const fallbackPrompts = computed<readonly ChatOutlinePrompt[]>(() => {
    if (!input.enabled() || usingRemoteIndex()) return NO_PROMPTS;
    const tail = input.tail();
    const head = input.head();
    if (tail.length === 0 && head.length === 0) return NO_PROMPTS;
    const all = head.length === 0 ? tail : tail.length === 0 ? head : [...tail, ...head];
    return fallbackPromptsFromItems(all);
  });

  const prompts = computed<readonly ChatOutlinePrompt[]>(() => {
    if (!input.enabled()) return NO_PROMPTS;
    if (usingRemoteIndex()) {
      return indexSig()?.prompts ?? NO_PROMPTS;
    }
    return fallbackPrompts();
  });

  // Fetch daemon prompt index when epoch exists and prompt bounds change.
  effect(() => {
    const enabled = usingRemoteIndex();
    const agentId = input.agentId();
    input.serverId();
    const epoch = input.timelineEpoch();
    // Subscribe to earliest/latest user-message seqs so new prompts and backward paging refresh.
    earliestPromptSeq();
    latestPromptSeq();

    if (!enabled || epoch === null || !input.listPrompts) {
      return;
    }

    let active = true;
    const requestId = ++nextIndexRequestId;
    const expectedEpoch = epoch;

    void input
      .listPrompts(agentId)
      .then((payload) => {
        if (
          active &&
          requestId === nextIndexRequestId &&
          shouldAcceptPromptIndexEpoch(expectedEpoch, payload.epoch)
        ) {
          indexSig.set(payload);
        }
      })
      .catch((error: unknown) => {
        if (!active || requestId !== nextIndexRequestId) return;
        if (isUnsupportedError(error)) {
          unsupportedSig.set(true);
        }
      });

    cleanup(() => {
      active = false;
    });
  });

  // Reset jump/reading state when conversation or epoch changes.
  effect(() => {
    input.agentId();
    input.timelineEpoch();
    nextJumpRequestId += 1;
    pendingJump = null;
    readingSeq = null;
    queueMicrotask(() => activePrompt.publish(null));
  });

  // Publish active prompt whenever the index updates (e.g., arrives after initial scroll report).
  effect(() => {
    const list = prompts();
    queueMicrotask(() => activePrompt.publish(resolveActivePromptSeq(list, readingSeq)));
  });

  // Complete a pending unloaded jump as soon as the fetched row appears in the stream.
  effect(() => {
    pendingJumpRevisionSig();
    const tail = input.enabled() ? input.tail() : NO_STREAM_ITEMS;
    const head = input.enabled() ? input.head() : NO_STREAM_ITEMS;
    const jump = pendingJump;
    if (!jump) return;
    const targetRowId =
      jump.rowId ??
      findLoadedPrompt(tail, head, jump.seq, !untracked(usingRemoteIndex))?.id ??
      null;
    if (!targetRowId) return;
    const found = tail.some((item) => item.id === targetRowId) || head.some((item) => item.id === targetRowId);
    if (!found) return;
    const requestId = jump.requestId;
    pendingJump = null;
    queueMicrotask(() => {
      if (requestId !== nextJumpRequestId) return;
      input.scrollToRow(targetRowId);
    });
  });

  function reportReadingPosition(seq: number | null): void {
    readingSeq = seq;
    activePrompt.publish(resolveActivePromptSeq(untracked(prompts), readingSeq));
  }

  function jumpToPrompt(seq: number): void {
    const requestId = ++nextJumpRequestId;
    pendingJump = null;

    const tail = untracked(input.tail);
    const head = untracked(input.head);
    const fallbackMode = !untracked(usingRemoteIndex);
    const loaded = findLoadedPrompt(tail, head, seq, fallbackMode);
    if (loaded) {
      input.scrollToRow(loaded.id);
      return;
    }

    const epoch = untracked(indexSig)?.epoch ?? untracked(input.timelineEpoch);
    if (!epoch || !input.loadPromptWindow) {
      return;
    }

    pendingJump = { requestId, seq, rowId: null };
    void input
      .loadPromptWindow({ epoch, seq })
      .then((rowId) => {
        if (requestId !== nextJumpRequestId) return;
        const resolvedId =
          rowId ??
          findLoadedPrompt(untracked(input.tail), untracked(input.head), seq, false)?.id ??
          null;
        if (resolvedId && input.scrollToRow(resolvedId)) {
          pendingJump = null;
          return;
        }
        pendingJump = { requestId, seq, rowId: resolvedId };
        pendingJumpRevisionSig.update((n) => n + 1);
      })
      .catch(() => {
        if (requestId !== nextJumpRequestId) return;
        pendingJump = null;
        input.onJumpError();
      });
  }

  return {
    prompts,
    activePrompt,
    jumpToPrompt,
    reportReadingPosition,
  };
}
