import type { FollowReason, FollowView } from "ait-client-core";
import type { InputRef, JSX, ListRef, ScrollEvent } from "nsh";
import {
  cleanup,
  computed,
  effect,
  horizontalSizeClass,
  keymap,
  lifecycle,
  linkedSignal,
  List,
  platform,
  reduceMotion,
  safeArea,
  Scroll,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";

import { BtwSidePanel, PermissionQueuePanel } from "@/approvals";
import {
  AitStoreContext,
  DaemonClientContext,
  InteractionContext,
  type Agent,
  type AgentComposerSlotProps,
  type PanelHostZone,
  type PanelRegistration,
  type PanelRenderContext,
  type StreamItem,
  type TerminalProfile,
  type WorkspaceTabTarget,
} from "@/contracts";
import { setImportSessionTarget } from "@/sidebar";
import { COMPACT_BUBBLE, compactHeaderInset, DESKTOP_TOKENS } from "@/theme";
import {
  AIT_SPRING_SNAPPY,
  Badge,
  Button,
  createScrollEdgeBounds,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FileDiffIcon,
  FloatingChrome,
  FolderIcon,
  GlobeIcon,
  Icon,
  IconButton,
  type IconNode,
  ImportIcon,
  Input,
  OverflowText,
  PencilIcon,
  ReadingCanvas,
  ScrollEdgeFade,
  scrollEdgeInset,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Spinner,
  SpringReveal,
  SquarePenIcon,
  SquareTerminalIcon,
  TextView,
  toast,
  ChevronUpIcon,
  ChevronDownIcon,
  XIcon,
} from "@/ui";

import {
  findSearchRanges,
  MessageTurnRow,
  type TimelineRow,
} from "./MessageTurn";
import {
  computeTurnStatesSplit,
  createWorkDetailExpansionStore,
  groupStreamItemsToRowsSplit,
  latestTurnStartedAtSplit,
  resolveEffectiveWorkDetailLevel,
  turnStateFor,
} from "./work-details";
import { registerAgentStreamController } from "./stream-actions";
import { ChatOutlineRail, ChatOutlineSheet, createChatOutline } from "./chat-outline";
import { TimelineExport } from "./TimelineExport";
import { ToolDetailBody } from "./ToolDetailViews";
import { QuotaResumeCard } from "./QuotaResumeCard";
import { SelectionActionBar } from "./SelectionActionBar";
import { createStreamFollowMotion } from "./stream-follow-motion";
import {
  createStreamMotionCoordinator,
  StreamMotionContext,
  StreamRowEnter,
  StreamWorkingFooter,
} from "./stream-enter-motion";
import { createStreamSelectionController, StreamSelectionContext } from "./stream-selection";

// ============================================================================
// Public Slot & Component Props
// ============================================================================

export type { AgentComposerSlotProps };

export interface AgentStreamViewProps {
  readonly agentId: string;
  readonly serverId?: string;
  readonly workspaceId?: string;
  readonly openTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly closeSelf?: () => void;
  /** Optional Composer slot supplied by Shard D / AppShell (zero cross-shard coupling). */
  readonly renderComposer?: (slot: AgentComposerSlotProps) => JSX.Element;
  /** Optional custom Mermaid SVG renderer slot. */
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
  /** Hide the top stream header when outer chrome renders it. */
  readonly hideHeader?: boolean;
  /** A run the provider keeps by itself: the Host's tree need not list it. */
  readonly observed?: boolean;
}

interface SearchHit {
  readonly rowId: string;
  readonly matchIndexInRow: number;
}

function rowReadingSeq(row: TimelineRow, items: readonly StreamItem[]): number | null {
  const firstItem = row.kind === "item" ? row.item : row.items[0];
  if (!firstItem) return null;
  if (firstItem.seq !== undefined) return firstItem.seq;
  const idx = items.indexOf(firstItem);
  return idx >= 0 ? idx + 1 : null;
}

function rowSearchText(row: TimelineRow): string {
  if (row.kind === "work_group") {
    return row.items
      .map((item) => (item.kind === "thought" ? item.text : item.summary ?? item.toolName))
      .join("\n");
  }
  const item = row.item;
  switch (item.kind) {
    case "user_message":
      return item.text;
    case "assistant_message":
      try {
        return TextView.plainText(TextView.parse(item.markdown));
      } catch {
        return item.markdown;
      }
    case "thought":
      return item.text;
    case "tool_call":
      return item.summary ?? item.toolName;
    case "todo_list":
      return item.items.map((t) => t.text).join("\n");
    case "notification":
      return `${item.title}\n${item.body ?? ""}`;
    case "compaction":
      return item.summary ?? "Context compacted";
    case "turn_changes":
      return item.changes.files.map((file) => file.path).join(" ");
    case "voice":
      return item.transcript ?? "";
  }
}

function isTraceRow(row: TimelineRow): boolean {
  return (
    row.kind === "work_group" ||
    (row.kind === "item" && (row.item.kind === "thought" || row.item.kind === "tool_call"))
  );
}

/**
 * Per-row bottom spacing following upstream `vendor/ait/apps/mobile/src/agent-stream/spacing.ts`:
 * keeps consecutive thought/tool rows tight (`4pt`), breathes around task cards (`8-12pt`),
 * and reserves `16pt` between turns.
 */
function gapBelowTimelineRow(row: TimelineRow, next: TimelineRow | undefined): number {
  if (!next) return 0;
  const isTodo = (r: TimelineRow) => r.kind === "item" && r.item.kind === "todo_list";
  const isUser = (r: TimelineRow) => r.kind === "item" && r.item.kind === "user_message";
  const isAssistant = (r: TimelineRow) => r.kind === "item" && r.item.kind === "assistant_message";

  if (isUser(row) && isUser(next)) return 6;
  if (isTraceRow(row) && isTraceRow(next)) return 4;
  if (isTraceRow(row) && isTodo(next)) return 8;
  if (isTodo(row) && isTraceRow(next)) return 8;
  if (isTodo(row) && isAssistant(next)) return 12;
  if (isTraceRow(row) && isAssistant(next)) return 8;
  if (isAssistant(row) && (isTraceRow(next) || isTodo(next))) return 8;
  if (isUser(row) && isAssistant(next)) return 12;
  return 16;
}

const JUMP_BUBBLE_PAD = 3;
const JUMP_BUBBLE_MOBILE = COMPACT_BUBBLE.size;
const JUMP_BUBBLE_MOBILE_INNER = JUMP_BUBBLE_MOBILE - JUMP_BUBBLE_PAD * 2;
const JUMP_BUBBLE_DESKTOP = 36;
const JUMP_BUBBLE_DESKTOP_INNER = JUMP_BUBBLE_DESKTOP - JUMP_BUBBLE_PAD * 2;

function statusTone(status: Agent["status"]): "neutral" | "info" | "warning" | "destructive" {
  switch (status) {
    case "running":
      return "info";
    case "waiting_permission":
      return "warning";
    case "error":
      return "destructive";
    default:
      return "neutral";
  }
}

function statusLabel(status: Agent["status"]): string {
  switch (status) {
    case "running":
      return "Working";
    case "waiting_permission":
      return "Needs input";
    case "error":
      return "Error";
    case "archived":
      return "Archived";
    default:
      return "Idle";
  }
}

// ============================================================================
// AgentStreamView
// ============================================================================

/**
 * Primary agent conversation stream view.
 *
 * Surface & scroll refraction contract:
 * - Apple (`floatingChromeSurface("header").enablesScrollRefraction === true`):
 *   `<MessageScroller>` spans full height with dynamic `paddingTop` / `paddingBottom`
 *   so messages genuinely scroll and refract beneath the floating Liquid Glass header
 *   and bottom composer; reading canvas remains 100% opaque (`ReadingCanvas`).
 * - Non-Apple (`enablesScrollRefraction === false`):
 *   Clean three-part `flex-col` layout with crisp 1px `border-border` dividers and zero blur.
 */
export function AgentStreamView(props: AgentStreamViewProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const interaction = InteractionContext();
  let listRef: ListRef | undefined;
  const bottomHeightSig = signal(0);
  const composerBoxSig = signal(0);
  const viewportSig = signal(0);

  // The core decides whether the list follows its end; this view only reports and obeys.
  // A finger may stop near the end to follow again, a pointer has to reach it.
  const follow = interaction?.follow({ resume: platform.desktop || platform.os === "web" ? 1 : 64 });
  const followMotion = createStreamFollowMotion();
  const streamMotion = createStreamMotionCoordinator(() => props.agentId);
  cleanup(() => {
    followMotion.dispose();
    streamMotion.dispose();
  });
  const showJumpSig = signal(false);
  const followingSig = signal(true);
  const nearStartSig = signal(false);
  const atTopSig = signal(false);
  const atBottomSig = signal(true);
  let served = 0;
  let offsetNow = 0;
  let contentHeight = 0;
  let viewportHeight = 0;
  let hasScrolled = false;
  let placed = false;

  // Floating Mod+F find bar (top-right overlay, zero permanent vertical footprint)
  const findOpenSig = signal(false);
  const findQuerySig = signal("");
  const rawHitIndexSig = signal(0);
  let findInputRef: InputRef | undefined;

  // Mobile turn outline sheet + /btw + export
  const outlineOpenSig = signal(false);
  const btwOpenSig = signal<boolean | null>(null);
  const exportOpenSig = signal(false);

  // Rewind draft refill bridge for Composer slot
  const draftSeedSig = signal<string | null>(null);

  // Older history pagination guard
  const loadingOlderLocalSig = signal(false);

  const isCompact = computed(() => horizontalSizeClass() === "compact");
  const outlineEnabled = computed(() =>
    isCompact() ? outlineOpenSig() : store.settings().chatOutlineEnabled !== false,
  );

  // Preserves manual expand/collapse choices across work-detail mode switches in O(1) per row.
  const expansionStore = createWorkDetailExpansionStore();

  const agent = computed(() => store.agentById(props.agentId));
  const stream = computed(() => store.streamForAgent(props.agentId));
  const pendingPerms = computed(() => store.pendingPermissions(props.agentId));
  const btwSessions = computed(() => store.btwSessions(props.agentId));

  const effectiveDetailLevel = computed(() =>
    resolveEffectiveWorkDetailLevel(props.agentId, store.settings().toolDetailDensity),
  );

  const allItems = computed<readonly StreamItem[]>(() => {
    const s = stream();
    if (s.head.length === 0) return s.tail;
    if (s.tail.length === 0) return s.head;
    return [...s.tail, ...s.head];
  });

  /** At work, and not waiting for the person. */
  const working = () => agent()?.status === "running" && pendingPerms().length === 0;
  const turnStartedAt = computed(() => {
    const s = stream();
    return latestTurnStartedAtSplit(s.tail, s.head) ?? Date.now();
  });
  const turnStates = computed(() => {
    const s = stream();
    return computeTurnStatesSplit(s.tail, s.head, {
      agentStatus: agent()?.status,
      hasPendingPermission: pendingPerms().length > 0,
      runningTurnIds: s.runningTurnIds,
    });
  });

  const rows = computed<readonly TimelineRow[]>(() => {
    const s = stream();
    return groupStreamItemsToRowsSplit(s.tail, s.head);
  });

  // Mark rows present at initial open as seen before `<List>` mounts its first cells, then
  // track live tail arrivals while suppressing history prepends and tab switches.
  streamMotion.entrance.syncRows(untracked(rows), {
    phase: untracked(stream).phase,
    loadingOlder: untracked(stream).loadingOlder || untracked(loadingOlderLocalSig),
  });
  effect(() => {
    const s = stream();
    streamMotion.entrance.syncRows(rows(), {
      phase: s.phase,
      loadingOlder: s.loadingOlder || loadingOlderLocalSig(),
    });
  });

  const selection = createStreamSelectionController({
    rows,
    rowContext: () => ({
      detailLevel: effectiveDetailLevel(),
      autoExpandReasoning: store.settings().autoExpandReasoning,
      turnStates: turnStates(),
      expansionStore,
      pendingPlanIds: new Set(
        pendingPerms()
          .filter((p) => p.kind === "plan")
          .map((p) => p.id),
      ),
    }),
    onAddQuote: (attachment) => store.addComposerAttachment(props.agentId, attachment),
  });

  // Search hits across grouped rows
  const searchHits = computed<readonly SearchHit[]>(() => {
    const q = findQuerySig().trim();
    if (!findOpenSig() || !q) return [];
    const hits: SearchHit[] = [];
    for (const row of rows()) {
      const ranges = findSearchRanges(rowSearchText(row), q);
      for (let i = 0; i < ranges.length; i++) {
        hits.push({ rowId: row.id, matchIndexInRow: i });
      }
    }
    return hits;
  });

  const activeHitIndex = computed(() => {
    const len = searchHits().length;
    if (len === 0) return 0;
    const raw = rawHitIndexSig();
    return raw < 0 || raw >= len ? 0 : raw;
  });

  const activeHit = computed<SearchHit | null>(() => {
    const hits = searchHits();
    if (hits.length === 0) return null;
    return hits[activeHitIndex()] ?? null;
  });

  const btwVisible = computed(() => {
    const explicit = btwOpenSig();
    if (explicit !== null) return explicit;
    return btwSessions().length > 0;
  });

  const openFind = () => {
    findOpenSig.set(true);
    findInputRef?.focus();
  };

  // Register imperative controller for shell `⋯` menus, tab menu, and command palette.
  cleanup(
    registerAgentStreamController(props.agentId, {
      openFind,
      toggleBtw: () => btwOpenSig.set(!btwVisible()),
      isBtwOpen: () => btwVisible(),
      toggleOutline: () => outlineOpenSig.update((v) => !v),
      isOutlineOpen: () => outlineOpenSig(),
      openExport: () => exportOpenSig.set(true),
    }),
  );

  // Keyboard shortcuts: Mod+F to open find bar, Escape to close find bar
  keymap.bind("mod+f", openFind);

  keymap.bind(
    "escape",
    () => {
      if (findOpenSig()) {
        findOpenSig.set(false);
        findQuerySig.set("");
      }
    },
    { passThrough: true },
  );

  function openTarget(target: WorkspaceTabTarget, zone: PanelHostZone = "center") {
    if (props.openTarget) {
      props.openTarget(target, zone);
    } else {
      store.openWorkspaceTarget(target, zone);
    }
  }

  function apply(view: FollowView) {
    showJumpSig.set(view.showJump);
    followingSig.set(view.following);
    if (view.scroll && view.scroll.serial !== served) {
      served = view.scroll.serial;
      const end = viewportHeight > 0 && contentHeight > 0 ? Math.max(0, contentHeight - viewportHeight) : 0;
      if (view.scroll.animated && placed && viewportHeight > 0 && contentHeight > 0) {
        followMotion.jumpToBottom(offsetNow, end, viewportHeight, listRef);
      } else {
        followMotion.noteProgrammatic("end");
        listRef?.scrollToEnd({ animated: false });
        followMotion.snap();
      }
      if (viewportHeight > 0 && contentHeight > 0) {
        offsetNow = end;
        syncEdgeBounds(offsetNow, viewportHeight, contentHeight);
      }
      follow?.resized(viewportHeight, contentHeight);
    }
    if (view.wantsOlder) void handleLoadOlder();
  }

  function goToEnd(reason: FollowReason) {
    if (follow) untracked(() => apply(follow.request(reason)));
  }

  function syncEdgeBounds(offsetY: number, vpHeight: number, totalHeight: number) {
    const canScroll = totalHeight > vpHeight + 2;
    atTopSig.set(!canScroll || offsetY <= 2);
    atBottomSig.set(!canScroll || offsetY + vpHeight >= totalHeight - 2);
  }

  function handleScroll(e: ScrollEvent) {
    const prevOffset = offsetNow;
    const distanceFromEnd = Math.max(0, e.contentSize.height - (e.offset.y + e.size.height));
    const isProgrammatic = followMotion.consumeProgrammatic(e.offset.y, prevOffset, distanceFromEnd);
    hasScrolled = true;
    viewportHeight = e.size.height;
    contentHeight = e.contentSize.height;
    offsetNow = e.offset.y;
    nearStartSig.set(e.offset.y <= 96);
    syncEdgeBounds(offsetNow, viewportHeight, contentHeight);
    if (!isProgrammatic) {
      const upDelta = prevOffset - e.offset.y;
      if (!placed) {
        followMotion.snap();
      } else if (upDelta > 0.5) {
        followMotion.onUserScroll(upDelta);
      } else if (e.offset.y > prevOffset + 0.5) {
        followMotion.onUserScroll(0);
      }
    }
    if (!follow) return;
    apply(
      follow.scrolled({
        offset: e.offset.y,
        viewport: e.size.height,
        content: e.contentSize.height,
        cause: isProgrammatic ? "command" : null,
      }),
    );
  }

  /** Neither change of height reports a scroll; the list itself stays at its end. */
  function resized(next: { content?: number; viewport?: number }) {
    const prevContent = contentHeight;
    const prevViewport = viewportHeight;
    const prevEnd = prevViewport > 0 && prevContent > 0 ? Math.max(0, prevContent - prevViewport) : 0;
    contentHeight = next.content ?? contentHeight;
    viewportHeight = next.viewport ?? viewportHeight;
    viewportSig.set(viewportHeight);
    const viewportChanged = next.viewport !== undefined && Math.abs(next.viewport - prevViewport) > 0.5;
    const newEnd = viewportHeight > 0 && contentHeight > 0 ? Math.max(0, contentHeight - viewportHeight) : 0;
    const isFollowing = !selection.isActive() && (follow ? follow.view().following : followingSig());
    const hasNewer = stream().hasNewer ?? false;

    if (rows().length === 0) {
      placed = false;
      followMotion.snap();
      streamMotion.resetWorkingFooter();
    } else if (!placed && viewportHeight > 0 && contentHeight > 0) {
      placed = true;
      offsetNow = newEnd;
      syncEdgeBounds(offsetNow, viewportHeight, contentHeight);
      goToEnd("initialEntry");
      return;
    } else if (placed && isFollowing && !hasNewer && viewportHeight > 0 && contentHeight > 0) {
      if (followMotion.isSettlingJumpToEnd() && !viewportChanged) {
        // Virtualized rows finishing measurement after `scrollToEnd` adjust `contentHeight`;
        // keep the active jump-to-bottom glide running untouched while aligning physical offset.
        if (Math.abs(newEnd - offsetNow) > 0.5) {
          followMotion.noteProgrammatic("end");
          listRef?.scrollToEnd({ animated: false });
        }
      } else if (!viewportChanged && newEnd > prevEnd + 0.5) {
        streamMotion.resetWorkingFooter();
        followMotion.followGrowth(newEnd - prevEnd, newEnd, viewportHeight, listRef);
      } else if (
        !viewportChanged &&
        newEnd < prevEnd - 0.5 &&
        streamMotion.isDisclosureCollapsing()
      ) {
        followMotion.followShrink(prevEnd - newEnd, newEnd, viewportHeight, listRef);
      } else {
        if (
          !viewportChanged &&
          newEnd <= 0.5 &&
          prevEnd <= 0.5 &&
          prevContent > 0 &&
          contentHeight > prevContent + 0.5
        ) {
          streamMotion.nudgeWorkingFooter(contentHeight - prevContent);
        }
        if (Math.abs(newEnd - offsetNow) > 0.5) {
          followMotion.noteProgrammatic(newEnd);
          listRef?.scrollToOffset({ offset: newEnd, animated: false });
        }
        followMotion.snap();
      }
      offsetNow = newEnd;
      syncEdgeBounds(offsetNow, viewportHeight, contentHeight);
    } else if (viewportHeight > 0 && contentHeight > 0) {
      if (!hasScrolled && isFollowing && contentHeight > viewportHeight) {
        offsetNow = newEnd;
      }
      syncEdgeBounds(offsetNow, viewportHeight, contentHeight);
    }

    if (follow && viewportHeight > 0) apply(follow.resized(viewportHeight, contentHeight));
  }

  async function jumpToBottom() {
    // After a jump into old history the newest rows have to be read first.
    if (stream().hasNewer) await reloadTimeline();
    goToEnd("jumpToBottom");
  }

  /** Leaves the end for one row. Returns true when the row is currently mounted in the list. */
  function showRow(rowId: string, viewPosition: number): boolean {
    const index = untracked(rows).findIndex((row) => row.id === rowId);
    if (index < 0) return false;
    followMotion.onDetach();
    if (follow) apply(follow.release());
    listRef?.scrollToIndex({ index, viewPosition, animated: !reduceMotion() });
    return true;
  }

  const retryingSig = signal(false);
  async function reloadTimeline() {
    if (retryingSig() || !interaction) return;
    retryingSig.set(true);
    try {
      await interaction.session(props.agentId).loadLatest();
    } catch {
      // The timeline's own state says why.
    } finally {
      retryingSig.set(false);
    }
  }

  effect(() => {
    const { hasNewer, hasOlder, loadingOlder } = stream();
    // Outside the effect: obeying the view writes signals and asks the Host.
    if (follow) queueMicrotask(() => apply(follow.setHistory(hasNewer ?? false, hasOlder, loadingOlder ?? false)));
  });

  // Entering a conversation, and coming back to the app, go to its end.
  goToEnd("initialEntry");
  let wasAway = false;
  effect(() => {
    const phase = lifecycle();
    if (phase === "background") wasAway = true;
    else if (phase === "active" && wasAway) {
      wasAway = false;
      goToEnd("resume");
    }
  });

  // ---- How the conversation stands with its Host ----

  const serverId = () => props.serverId ?? agent()?.serverId ?? props.agentId.split("/")[0] ?? "";
  const hostStatus = () => store.hostSnapshot(serverId())?.status;
  const recovering = computed<"reconnecting" | "updating" | null>(() => {
    const status = hostStatus();
    if (status != null && status !== "online") return "reconnecting";
    return stream().phase === "catchingUp" ? "updating" : null;
  });
  // A short loss is not worth a notice.
  const isRecovering = computed(() => recovering() != null);
  const noticeDueSig = linkedSignal(() => {
    isRecovering();
    return false;
  });
  effect(() => {
    if (!isRecovering()) return;
    const timer = setTimeout(() => noticeDueSig.set(true), 2_000);
    cleanup(() => clearTimeout(timer));
  });
  const emptyState = computed<"loading" | "notFound" | "failed" | "empty">(() => {
    const phase = stream().phase;
    const missing = !props.observed && agent() == null && hostStatus() === "online";
    if (phase === "failed") return missing ? "notFound" : "failed";
    if (phase === "loading" || phase === "catchingUp") return "loading";
    return missing ? "notFound" : "empty";
  });
  const syncFailed = () => stream().phase === "failed" && rows().length > 0 && hostStatus() === "online";

  function stepSearch(delta: 1 | -1) {
    const hits = searchHits();
    if (hits.length === 0) return;
    const nextIdx = (activeHitIndex() + delta + hits.length) % hits.length;
    rawHitIndexSig.set(nextIdx);
    const hit = hits[nextIdx];
    if (hit) showRow(hit.rowId, 0.5);
  }

  async function handleLoadOlder() {
    const s = stream();
    if (!s.hasOlder || s.loadingOlder || loadingOlderLocalSig()) return;
    loadingOlderLocalSig.set(true);
    streamMotion.entrance.setPrependingOlder(true);
    const failed = () => toast.error("Couldn't load agent history");
    const first = rows()[0]?.id;
    try {
      await daemon.loadOlderStream(props.agentId);
      // The list holds the reader's place by a row in view; at its very start it has none.
      if (offsetNow <= 1) {
        const index = rows().findIndex((row) => row.id === first);
        const padding = isCompact() ? compactHeaderInset() + 8 : 16;
        if (index > 0) listRef?.scrollToIndex({ index, viewOffset: -padding, animated: false });
      }
      if (stream().phase === "ready" && stream().error) failed();
    } catch {
      failed();
    } finally {
      streamMotion.entrance.setPrependingOlder(false);
      loadingOlderLocalSig.set(false);
    }
  }

  const composerSlotProps: AgentComposerSlotProps = {
    get agentId() {
      return props.agentId;
    },
    get serverId() {
      return props.serverId ?? agent()?.serverId;
    },
    get workspaceId() {
      return props.workspaceId ?? agent()?.workspaceId;
    },
    draftSeed: () => draftSeedSig(),
    clearDraftSeed: () => draftSeedSig.set(null),
    openBtw: () => btwOpenSig.set(true),
    onSent: () => goToEnd("messageSent"),
    onBoxHeight: (height) => composerBoxSig.set(height),
    openTarget,
  };

  const scopedDaemon = () => {
    const sid = serverId();
    return sid && sid !== store.activeServerId() ? daemon.forServer(sid) : daemon;
  };
  const supportsChatOutline = computed(
    () => store.hostSnapshot(serverId())?.features.agentTimelinePromptIndex === true,
  );
  const chatOutline = createChatOutline({
    agentId: () => props.agentId,
    serverId,
    timelineEpoch: () => stream().epoch ?? null,
    tail: () => stream().tail,
    head: () => stream().head,
    enabled: outlineEnabled,
    supportsPromptIndex: supportsChatOutline,
    listPrompts: (id) => {
      const client = scopedDaemon();
      if (!client.listAgentTimelinePrompts) {
        return Promise.reject(Object.assign(new Error("Prompt index unsupported"), { code: "core_unsupported" }));
      }
      return client.listAgentTimelinePrompts(id);
    },
    loadPromptWindow: (target) => {
      const client = scopedDaemon();
      if (!client.jumpToTimelinePrompt) return Promise.resolve(null);
      return client.jumpToTimelinePrompt(props.agentId, target);
    },
    scrollToRow: (rowId) => showRow(rowId, 0),
    onJumpError: () => toast.error("Couldn't load agent history"),
  });

  function renderFloatingFindBar() {
    return (
      <If when={findOpenSig()}>
        <View
          style={{
            position: "absolute",
            top: 10,
            right: isCompact() ? 12 : 16,
            left: isCompact() ? 12 : undefined,
            width: isCompact() ? undefined : 320,
            zIndex: 30,
          }}
        >
          <SpringReveal from="down" distance={6} spring={AIT_SPRING_SNAPPY}>
            <FloatingChrome
              chromeRole="popover"
              class="flex-row items-center gap-1 rounded-xl px-2 py-1.5"
            >
              <View class="min-w-0 flex-1">
                <Input
                  ref={(node) => {
                    findInputRef = node;
                  }}
                  size="sm"
                  class="border-0 bg-transparent"
                  value={findQuerySig()}
                  onValueChange={(v) => {
                    findQuerySig.set(v);
                    rawHitIndexSig.set(0);
                  }}
                  onSubmit={() => stepSearch(1)}
                  placeholder="Find..."
                  accessibilityLabel="Find in conversation"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </View>
              <Text class="px-1 font-mono text-xs text-muted-foreground">
                {findQuerySig().trim().length === 0
                  ? ""
                  : searchHits().length === 0
                    ? "0"
                    : `${activeHitIndex() + 1}/${searchHits().length}`}
              </Text>
              <IconButton
                size="sm"
                variant="ghost"
                icon={ChevronUpIcon}
                disabled={searchHits().length === 0}
                accessibilityLabel="Previous match"
                onPress={() => stepSearch(-1)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={ChevronDownIcon}
                disabled={searchHits().length === 0}
                accessibilityLabel="Next match"
                onPress={() => stepSearch(1)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={XIcon}
                accessibilityLabel="Close find"
                onPress={() => {
                  findOpenSig.set(false);
                  findQuerySig.set("");
                }}
              />
            </FloatingChrome>
          </SpringReveal>
        </View>
      </If>
    );
  }

  function renderOutlineOverlay() {
    return (
      <>
        <If when={!isCompact() && store.settings().chatOutlineEnabled !== false}>
          <ChatOutlineRail
            prompts={chatOutline.prompts}
            activePrompt={chatOutline.activePrompt}
            onJumpToPrompt={chatOutline.jumpToPrompt}
          />
        </If>
        <If when={isCompact()}>
          <ChatOutlineSheet
            open={() => outlineOpenSig()}
            onOpenChange={(open) => outlineOpenSig.set(open)}
            prompts={chatOutline.prompts}
            activePrompt={chatOutline.activePrompt}
            onJumpToPrompt={chatOutline.jumpToPrompt}
          />
        </If>
      </>
    );
  }

  function renderExportModal() {
    const srvId = () => props.serverId ?? agent()?.serverId ?? store.activeServerId() ?? "";
    return (
      <If
        when={isCompact()}
        else={
          <Dialog open={exportOpenSig()} onOpenChange={(open) => exportOpenSig.set(open)}>
            <DialogContent width={420}>
              <DialogHeader>
                <DialogTitle>Export session</DialogTitle>
              </DialogHeader>
              <TimelineExport serverId={srvId()} agentId={props.agentId} />
            </DialogContent>
          </Dialog>
        }
      >
        <Sheet open={exportOpenSig()} onOpenChange={(open) => exportOpenSig.set(open)}>
          <SheetContent side="bottom">
            <SheetHeader>
              <SheetTitle>Export session</SheetTitle>
            </SheetHeader>
            <View class="pb-2">
              <TimelineExport serverId={srvId()} agentId={props.agentId} />
            </View>
          </SheetContent>
        </Sheet>
      </If>
    );
  }

  function renderEmpty() {
    return (
      <If
        when={emptyState() === "loading"}
        else={
          <If
            when={emptyState() === "failed"}
            else={
              <Empty>
                <EmptyHeader>
                  <EmptyDescription>
                    {emptyState() === "notFound" ? "Agent not found" : "Start chatting with this agent..."}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            }
          >
            <View class="items-center gap-2">
              <Text class="text-sm text-destructive">Failed to load agent</Text>
              <Text class="text-xs text-muted-foreground">{stream().error ?? ""}</Text>
              <Button size="sm" variant="secondary" onPress={() => void reloadTimeline()}>
                Retry
              </Button>
            </View>
          </If>
        }
      >
        <Spinner diameter={20} tint={token("muted-foreground")} />
      </If>
    );
  }

  function renderTimelineScroller() {
    const horizontalPad = () => (isCompact() ? 16 : 32);
    // Both desktop and phone let the timeline span the full pane behind floating chrome and
    // reserve top/bottom padding equal to the floating chrome height so ends clear completely.
    const topPad = () => (isCompact() ? compactHeaderInset() + 8 : 16);
    const bottomPad = () => (hasBottomTray() ? bottomHeightSig() + 20 : 16);

    return (
      <View class="relative flex-1 min-w-0 min-h-0">
        <StreamMotionContext.Provider value={streamMotion}>
          <StreamSelectionContext.Provider value={selection}>
            <View
              ref={(node) => selection.setContainerRef(node)}
              selectable
              testID="agent-timeline-selectable"
              class="flex-1 min-w-0 min-h-0 selection:bg-primary/25"
              onSelectionChange={selection.handleSelectionChange}
              onMouseMove={(e) => {
                if (e.pressedButton != null) selection.recordPointerPosition(e.pagePosition);
              }}
              onMouseUp={(e) => {
                selection.recordPointerPosition(e.pagePosition);
              }}
            >
              <List
                testID="agent-timeline"
                class="flex-1"
                each={selection.rowKeys()}
                keyExtractor={(rowId) => rowId}
                initialScrollAtEnd
                // Anchor visible content when older history prepends above; tail growth and
                // jump-to-bottom glide smoothly via `followMotion` without instant `ScrollBy` jumps.
                maintainVisibleContentPosition={{}}
                ref={(node) => {
                  listRef = node;
                }}
                role="group"
                accessibilityLiveRegion="polite"
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                onScroll={handleScroll}
                onScrollDragStart={() => followMotion.onDragStart()}
                onScrollEnd={() => followMotion.onScrollEnd()}
                onViewableItemsChange={(info) => {
                  if (info.viewableItems.length === 0) return;
                  let top = info.viewableItems[0]!;
                  for (let i = 1; i < info.viewableItems.length; i += 1) {
                    if (info.viewableItems[i]!.index < top.index) top = info.viewableItems[i]!;
                  }
                  const topRow = untracked(() => selection.rowById(top.item));
                  if (topRow) {
                    chatOutline.reportReadingPosition(rowReadingSeq(topRow, untracked(allItems)));
                  }
                }}
                onContentSizeChange={(e) => resized({ content: e.size.height })}
                onLayout={(e) => resized({ viewport: e.bounds.size.height })}
                scrollbarInset={{
                  top: isCompact() ? compactHeaderInset() : 0,
                  bottom: hasBottomTray() ? bottomHeightSig() : 0,
                }}
                contentStyle={{
                  paddingTop: topPad(),
                  paddingBottom: bottomPad(),
                  paddingHorizontal: horizontalPad(),
                }}
                empty={<View class="items-center justify-center py-16">{renderEmpty()}</View>}
                footer={
                  <StreamWorkingFooter
                    working={working()}
                    hasRows={rows().length > 0}
                    agentId={props.agentId}
                    turnId={rows()[rows().length - 1]?.turnId ?? ""}
                    startedAt={turnStartedAt()}
                    maxWidth={store.settings().readingMaxWidth || 820}
                    followShiftY={followMotion.shiftY}
                    onOpenTarget={openTarget}
                  />
                }
              >
                {(rowId, index) => {
                  const row = selection.watchRow(rowId);
                  return (
                    <View
                      ref={(node) => selection.setRowRef(rowId(), node)}
                      style={{
                        marginBottom: gapBelowTimelineRow(row(), rows()[index() + 1]),
                        transform: [{ translateY: followMotion.shiftY }],
                      }}
                    >
                      <StreamRowEnter rowId={row().id}>
                        <MessageTurnRow
                          agentId={props.agentId}
                          row={row()}
                          turnState={turnStateFor(turnStates(), row().turnId)}
                          detailLevel={effectiveDetailLevel()}
                          expansionStore={expansionStore}
                          searchQuery={findOpenSig() ? findQuerySig() : undefined}
                          activeSearchMatchIndex={
                            activeHit()?.rowId === row().id ? activeHit()!.matchIndexInRow : null
                          }
                          waitingApproval={pendingPerms().length > 0}
                          onOpenTarget={openTarget}
                          onRestoreDraft={(text) => {
                            draftSeedSig.set(text);
                            goToEnd("rewind");
                          }}
                          renderMermaidSvg={props.renderMermaidSvg}
                        />
                      </StreamRowEnter>
                    </View>
                  );
                }}
              </List>
            </View>
          </StreamSelectionContext.Provider>
        </StreamMotionContext.Provider>

        <If when={selection.barState()}>
          {(bar) => (
            <SelectionActionBar
              text={bar().text}
              bounds={bar().bounds}
              pageBounds={bar().pageBounds}
              anchorRef={bar().anchorRef}
              placement={bar().backward ? "top" : "bottom"}
              align={bar().backward ? "start" : "end"}
              onQuote={(text) => selection.quote(text)}
              onCopy={() => void selection.copy(true)}
              onClear={() => selection.clear()}
              onDismiss={() => selection.dismissBar()}
            />
          )}
        </If>

        {/* Top & bottom pane-edge transition: desktop chat top edge fades only (no blur). */}
        <ScrollEdgeFade
          edge="top"
          floating
          blur={isCompact()}
          inset={isCompact() ? compactHeaderInset() : 0}
          active={!atTopSig()}
        />
        <ScrollEdgeFade
          edge="bottom"
          floating
          blur
          inset={bottomFadeInset()}
          viewport={viewportSig()}
          active={!atBottomSig()}
        />

        {renderFloatingFindBar()}
        {renderOutlineOverlay()}

        {/* Over the list, not a row of it: a header would be what the list holds its place by. */}
        <If when={stream().hasOlder || stream().loadingOlder || loadingOlderLocalSig()}>
          <If when={nearStartSig() || stream().loadingOlder || loadingOlderLocalSig()}>
            <View
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: isCompact() ? compactHeaderInset() + 4 : 4,
                alignItems: "center",
                pointerEvents: "box-none",
                zIndex: 15,
              }}
            >
              <If
                when={stream().loadingOlder || loadingOlderLocalSig()}
                else={
                  <Button size="sm" variant="secondary" onPress={() => void handleLoadOlder()}>
                    Load earlier
                  </Button>
                }
              >
                <Spinner diameter={12} tint={token("muted-foreground")} />
              </If>
            </View>
          </If>
        </If>

        <If when={rows().length > 0 && recovering() != null}>
          <View
            style={{
              position: "absolute",
              top: isCompact() ? compactHeaderInset() + 8 : 8,
              right: 12,
              pointerEvents: "none",
              zIndex: 16,
            }}
          >
            <Text class="text-xs text-muted-foreground">Saved messages · pending update</Text>
          </View>
        </If>
        <If when={noticeDueSig() && recovering()}>
          {(state) => (
            <View
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: isCompact() ? compactHeaderInset() + 8 : 8,
                alignItems: "center",
                pointerEvents: "none",
                zIndex: 16,
              }}
            >
              <View class="flex-row items-center gap-2 rounded-full border border-border bg-popover px-3.5 py-1.5">
                <Spinner diameter={12} tint={token("muted-foreground")} />
                <Text class="text-xs text-foreground">
                  {state() === "reconnecting" ? "Reconnecting to host" : "Updating messages"}
                </Text>
              </View>
            </View>
          )}
        </If>

        {/* Non-blocking /btw side panel overlay */}
        <If when={btwVisible()}>
          <View
            style={{
              position: "absolute",
              top: findOpenSig() ? 58 : 12,
              right: 14,
              zIndex: 25,
            }}
          >
            <BtwSidePanel
              agentId={props.agentId}
              workspaceId={props.workspaceId ?? agent()?.workspaceId}
              open={btwVisible()}
              onClose={() => btwOpenSig.set(false)}
              openTarget={openTarget}
            />
          </View>
        </If>

        {renderExportModal()}
      </View>
    );
  }

  const quotaResumeTarget = computed(() => {
    const current = agent();
    if (!current || current.status !== "error" || !current.quotaFailure) return null;
    const workspaceId = current.workspaceId || props.workspaceId || "";
    const serverId = current.serverId || props.serverId || "";
    if (!workspaceId || !serverId) return null;
    return {
      serverId,
      workspaceId,
      agentId: current.id,
      providerId: current.providerId,
      failure: current.quotaFailure,
    };
  });

  function renderJumpToBottomBubble() {
    const outer = () => (isCompact() ? JUMP_BUBBLE_MOBILE : JUMP_BUBBLE_DESKTOP);
    const inner = () => (isCompact() ? JUMP_BUBBLE_MOBILE_INNER : JUMP_BUBBLE_DESKTOP_INNER);
    return (
      <SpringReveal from="up" distance={6} spring={AIT_SPRING_SNAPPY}>
        <FloatingChrome
          chromeRole="header-bubble"
          interactive
          class="items-center justify-center rounded-full"
          style={{
            width: outer(),
            height: outer(),
            padding: JUMP_BUBBLE_PAD,
            overflow: "hidden",
          }}
        >
          <IconButton
            round
            size={isCompact() ? "md" : "sm"}
            variant="ghost"
            icon={ChevronDownIcon}
            accessibilityLabel="Scroll to bottom"
            style={{
              width: inner(),
              height: inner(),
              minWidth: inner(),
              minHeight: inner(),
              borderRadius: inner() / 2,
            }}
            onPress={() => void jumpToBottom()}
          />
        </FloatingChrome>
      </SpringReveal>
    );
  }

  const isArchived = () => agent()?.status === "archived";

  function renderBottomTray() {
    const maxWidth = () => store.settings().readingMaxWidth || 820;
    return (
      <View
        class="w-full self-center gap-2.5"
        style={{ maxWidth: maxWidth(), pointerEvents: "box-none" }}
      >
        <If when={quotaResumeTarget()}>
          {(target) => (
            <QuotaResumeCard
              serverId={target().serverId}
              workspaceId={target().workspaceId}
              agentId={target().agentId}
              providerId={target().providerId}
              failure={target().failure}
            />
          )}
        </If>
        <If when={syncFailed()}>
          <View class="flex-row items-center justify-between gap-3 rounded-md bg-ait-card-header px-3 py-2">
            <Text class="text-xs text-foreground">Couldn't refresh agent history.</Text>
            <Button size="sm" variant="ghost" pending={retryingSig()} onPress={() => void reloadTimeline()}>
              {retryingSig() ? "Retrying…" : "Retry"}
            </Button>
          </View>
        </If>
        <If when={!isArchived() && pendingPerms().length > 0}>
          <PermissionQueuePanel
            agentId={props.agentId}
            onViewSession={() => void jumpToBottom()}
            renderToolDetail={(detail) => (
              <ToolDetailBody
                detail={detail}
                agentId={props.agentId}
                onOpenTarget={openTarget}
                maxHeight={180}
                hideHeader
              />
            )}
          />
        </If>
        <If
          when={isArchived()}
          else={
            <If when={props.renderComposer != null}>
              {props.renderComposer?.(composerSlotProps)}
            </If>
          }
        >
          <ArchivedAgentCallout serverId={serverId()} agentId={props.agentId} />
        </If>
      </View>
    );
  }

  // The capsules above the message box are solid and narrow: what scrolls beside them stays sharp,
  // and the fade begins at the box. Cards that fill the row count as chrome.
  const bottomFadeInset = () => {
    if (!hasBottomTray()) return 0;
    const cards = isArchived() || pendingPerms().length > 0 || quotaResumeTarget() != null || syncFailed();
    const box = composerBoxSig();
    return scrollEdgeInset(bottomHeightSig(), box > 0 ? box + trayPadding() : 0, cards);
  };
  const trayPadding = () => (isCompact() ? safeArea().bottom + 12 : DESKTOP_TOKENS.composerInset);

  const hasBottomTray = () =>
    isArchived() ||
    pendingPerms().length > 0 ||
    quotaResumeTarget() != null ||
    props.renderComposer != null ||
    syncFailed();

  return (
    <ReadingCanvas variant="canvas" class="relative flex-1 min-h-0">
      {renderTimelineScroller()}

      <If when={hasBottomTray() || showJumpSig()}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            paddingHorizontal: isCompact() ? 16 : DESKTOP_TOKENS.composerInset,
            paddingBottom: trayPadding(),
            zIndex: 20,
            pointerEvents: "box-none",
          }}
        >
          <If when={showJumpSig()}>
            <View
              style={{
                alignItems: "center",
                marginBottom: hasBottomTray() ? 8 : 0,
                pointerEvents: "box-none",
              }}
            >
              {renderJumpToBottomBubble()}
            </View>
          </If>
          <If when={hasBottomTray()}>
            <View
              style={{ pointerEvents: "box-none" }}
              onLayout={(e) => {
                const h = Math.round(e.bounds.size.height) + trayPadding();
                if (h !== bottomHeightSig()) bottomHeightSig.set(h);
              }}
            >
              {renderBottomTray()}
            </View>
          </If>
        </View>
      </If>
    </ReadingCanvas>
  );
}

// ============================================================================
// Archived Agent Callout
// ============================================================================

export function ArchivedAgentCallout(props: {
  readonly serverId: string;
  readonly agentId: string;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const unarchiving = signal(false);
  const error = signal<string | null>(null);

  const isConnected = () => {
    const status = store.hostSnapshot(props.serverId)?.status;
    return status == null || status === "online";
  };

  const handleUnarchive = async () => {
    if (!isConnected() || unarchiving()) return;
    unarchiving.set(true);
    error.set(null);
    try {
      const client =
        props.serverId && props.serverId !== store.activeServerId()
          ? daemon.forServer(props.serverId)
          : daemon;
      await client.reloadAgent(props.agentId);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
      unarchiving.set(false);
    }
  };

  return (
    <View class="gap-2" testID="archived-agent-callout">
      <View class="flex-row items-center justify-center gap-3 rounded-2xl bg-card px-5 py-3.5">
        <Text class="text-sm text-muted-foreground">This agent is archived</Text>
        <Button
          size="sm"
          variant="secondary"
          disabled={!isConnected() || unarchiving()}
          pending={unarchiving()}
          onPress={() => void handleUnarchive()}
        >
          Unarchive
        </Button>
      </View>
      <If when={error()}>
        {(msg) => (
          <Text class="text-center text-xs text-destructive" testID="agent-unarchive-error">
            {msg()}
          </Text>
        )}
      </If>
    </View>
  );
}

// ============================================================================
// Companion Panel Views: Draft, New Tab, Provider Subagent
// ============================================================================

export interface DraftStreamViewProps {
  readonly draftId: string;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly renderComposer?: (slot: AgentComposerSlotProps) => JSX.Element;
}

export function DraftStreamView(props: DraftStreamViewProps) {
  const daemon = DaemonClientContext();
  const store = AitStoreContext();

  const workspace = computed(() => store.workspaceById(props.workspaceId, props.serverId));

  /** The draft's tab becomes the agent's: no "New Agent" stays behind. */
  const becomeAgent = (workspaceId: string, serverId: string, draftId: string, agentId: string) => {
    const target = { kind: "agent", agentId } as const;
    const panel = store
      .openPanels(workspaceId, serverId)
      .find((one) => one.target.kind === "draft" && one.target.draftId === draftId);
    if (panel) store.replaceWorkspacePanel(workspaceId, panel.panelId, target, serverId);
    else props.openTarget(target, "center");
  };
  const promptSig = signal("");
  const submittingSig = signal(false);
  const draftSeedSig = signal<string | null>(null);

  async function handleStartDraft() {
    const text = promptSig().trim();
    if (!text || submittingSig()) return;
    submittingSig.set(true);
    try {
      const created = await daemon.createAgent(props.workspaceId, {
        title: text.length > 48 ? `${text.slice(0, 48)}…` : text,
      });
      await daemon.sendPrompt(created.id, { text, mode: "send" });
      promptSig.set("");
      becomeAgent(props.workspaceId, props.serverId, props.draftId, created.id);
    } finally {
      submittingSig.set(false);
    }
  }

  const slotProps: AgentComposerSlotProps = {
    get draftId() {
      return props.draftId;
    },
    get serverId() {
      return props.serverId;
    },
    get workspaceId() {
      return props.workspaceId;
    },
    draftSeed: () => draftSeedSig(),
    clearDraftSeed: () => draftSeedSig.set(null),
    openBtw: () => {},
    // Read now: the tab may be gone from view when the Host answers.
    get onAgentCreated() {
      const { workspaceId, serverId, draftId } = props;
      return (agentId: string) => becomeAgent(workspaceId, serverId, draftId, agentId);
    },
    openTarget: props.openTarget,
  };

  return (
    <ReadingCanvas
      variant="canvas"
      class={
        horizontalSizeClass() === "compact"
          ? "flex-1 flex-col justify-between px-4 pb-4"
          : "flex-1 flex-col justify-between p-4"
      }
      style={horizontalSizeClass() === "compact" ? { paddingTop: compactHeaderInset() + 8 } : undefined}
    >
      <View class="flex-1" />

      <View class="w-full max-w-[780px] self-center gap-2">
        <If when={!submittingSig() && workspace()?.viewerOnly !== true}>
          <View class="flex-row items-center gap-2 px-1">
            <View
              role="button"
              testID="composer-import-agent-pill"
              accessibilityLabel="Import session"
              onPress={() =>
                setImportSessionTarget({
                  serverId: props.serverId,
                  workspaceId: props.workspaceId,
                  cwd: workspace()?.path,
                })
              }
              class="flex-row items-center gap-1.5 rounded-full bg-card px-3 py-1.5 hover:bg-ait-hover active:bg-ait-selected"
            >
              <Icon icon={ImportIcon} size={14} tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">Import session</Text>
            </View>
          </View>
        </If>

        <If
          when={props.renderComposer != null}
          else={
            <View class="flex-row items-center gap-2">
              <View class="flex-1 min-w-0">
                <Input
                  value={promptSig()}
                  onValueChange={(v) => promptSig.set(v)}
                  onSubmit={() => {
                    void handleStartDraft();
                  }}
                  placeholder="Ask an agent anything..."
                  accessibilityLabel="New agent prompt"
                />
              </View>
              <Button
                variant="default"
                pending={submittingSig()}
                disabled={promptSig().trim().length === 0}
                onPress={() => {
                  void handleStartDraft();
                }}
              >
                Start
              </Button>
            </View>
          }
        >
          {props.renderComposer?.(slotProps)}
        </If>
      </View>
    </ReadingCanvas>
  );
}

export interface NewTabViewProps {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly panelId?: string;
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

export function NewTabView(props: NewTabViewProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const bounds = createScrollEdgeBounds();
  const profiles = computed(() => store.terminalProfiles(props.serverId));

  const launchTarget = (target: WorkspaceTabTarget, zone: PanelHostZone) => {
    if (props.panelId && zone === "center") {
      store.replaceWorkspacePanel(props.workspaceId, props.panelId, target, props.serverId);
    } else {
      props.openTarget(target, zone);
    }
  };

  const launchTerminalProfile = async (profile: TerminalProfile) => {
    try {
      const client =
        props.serverId && props.serverId !== store.activeServerId()
          ? daemon.forServer(props.serverId)
          : daemon;
      const terminalId = await client.terminals(props.workspaceId).create(profile);
      launchTarget({ kind: "terminal", terminalId }, "center");
    } catch {
      launchTarget({ kind: "terminal", terminalId: `term-${Date.now()}` }, "center");
    }
  };

  const primaryItems: readonly {
    readonly id: string;
    readonly label: string;
    readonly icon: IconNode;
    readonly run: () => void;
  }[] = [
    {
      id: "agent",
      label: "Agent",
      icon: SquarePenIcon,
      run: () => launchTarget({ kind: "draft", draftId: `draft-${Date.now()}` }, "center"),
    },
    {
      id: "terminal",
      label: "Terminal",
      icon: SquareTerminalIcon,
      run: () => launchTarget({ kind: "terminal", terminalId: `term-${Date.now()}` }, "center"),
    },
    {
      id: "browser",
      label: "Browser",
      icon: GlobeIcon,
      run: () => launchTarget({ kind: "browser", browserId: `browser-${Date.now()}` }, "center"),
    },
    {
      id: "changes",
      label: "Changes",
      icon: FileDiffIcon,
      run: () => launchTarget({ kind: "working_diff" }, "center"),
    },
    {
      id: "files",
      label: "Files",
      icon: FolderIcon,
      run: () => launchTarget({ kind: "files" }, "right"),
    },
  ];

  return (
    <ReadingCanvas variant="canvas" class="relative flex-1 min-h-0">
      <Scroll
        class="flex-1"
        contentStyle={{
          flexGrow: 1,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
        }}
        onScroll={bounds.onScroll}
        onLayout={bounds.onLayout}
      >
        <View class="w-full max-w-[380px] gap-8" testID="workspace-new-tab-panel">
          <View class="gap-1">
            <Each of={primaryItems} key={(item) => item.id}>
              {(item) => (
                <View
                  role="button"
                  testID={`workspace-new-tab-${item().id}`}
                  accessibilityLabel={item().label}
                  onPress={() => item().run()}
                  class="min-h-[44px] flex-row items-center gap-2.5 rounded-lg bg-card px-3 hover:bg-ait-hover active:bg-ait-selected"
                >
                  <Icon icon={item().icon} size={16} tint={token("muted-foreground")} />
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                    {item().label}
                  </Text>
                </View>
              )}
            </Each>
          </View>

          <If when={profiles().length > 0}>
            <View class="gap-1">
              <View class="mb-1 flex-row items-center justify-between px-0.5">
                <Text class="text-xs text-muted-foreground">Terminal profiles</Text>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={PencilIcon}
                  accessibilityLabel="Edit terminal profiles"
                  onPress={() => store.openSettings("terminals", props.serverId)}
                />
              </View>
              <Each of={profiles()} key={(profile) => profile.id}>
                {(profile) => (
                  <View
                    role="button"
                    testID={`workspace-new-tab-terminal-profile:${profile().id}`}
                    accessibilityLabel={profile().name}
                    onPress={() => void launchTerminalProfile(profile())}
                    class="min-h-[44px] flex-row items-center gap-2.5 rounded-lg bg-card px-3 hover:bg-ait-hover active:bg-ait-selected"
                  >
                    <Icon icon={SquareTerminalIcon} size={16} tint={token("muted-foreground")} />
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                      {profile().name}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </Scroll>
      <ScrollEdgeFade edge="top" floating active={!bounds.atTop()} />
      <ScrollEdgeFade edge="bottom" floating active={!bounds.atBottom()} />
    </ReadingCanvas>
  );
}

export interface ProviderSubagentViewProps {
  readonly parentAgentId: string;
  readonly subagentId: string;
  readonly serverId?: string;
  readonly workspaceId?: string;
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly closeSelf?: () => void;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
}

export function ProviderSubagentView(props: ProviderSubagentViewProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const guideTextSig = signal("");
  const guidingSig = signal(false);

  const parentAgent = computed(() => store.agentById(props.parentAgentId));
  const subSummary = computed(() =>
    parentAgent()?.subagents.find((s) => s.id === props.subagentId),
  );

  async function handleGuide() {
    const text = guideTextSig().trim();
    if (!text || guidingSig()) return;
    guidingSig.set(true);
    try {
      await daemon.guideSubagent(props.parentAgentId, props.subagentId, text);
      guideTextSig.set("");
    } finally {
      guidingSig.set(false);
    }
  }

  return (
    <ReadingCanvas variant="canvas" class="flex-1 flex-col min-h-0">
      <FloatingChrome
        chromeRole="header"
        class="flex-row items-center justify-between gap-2 px-4 py-2"
      >
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              props.openTarget(
                { kind: "agent", agentId: props.parentAgentId },
                "center",
              )
            }
          >
            {parentAgent()?.title ?? "Parent"}
          </Button>
          <Text class="text-xs text-muted-foreground">/</Text>
          <OverflowText
            text={subSummary()?.title ?? "Sub-agent"}
            align="start"
            trigger="hover"
            class="text-sm font-medium text-foreground"
            fadeWidth={16}
            surfaceToken="card"
          />
        </View>
        <View class="flex-row items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              void daemon.detachSubagent(props.parentAgentId, props.subagentId);
            }}
          >
            Detach
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              void daemon.stopSubagent(props.parentAgentId, props.subagentId);
            }}
          >
            Stop
          </Button>
        </View>
      </FloatingChrome>

      <AgentStreamView
        agentId={props.subagentId}
        serverId={props.serverId}
        workspaceId={props.workspaceId}
        openTarget={props.openTarget}
        closeSelf={props.closeSelf}
        hideHeader
        observed
        renderMermaidSvg={props.renderMermaidSvg}
        renderComposer={() => (
          <View class="flex-row items-center gap-2">
            <View class="flex-1 min-w-0">
              <Input
                size="sm"
                value={guideTextSig()}
                onValueChange={(v) => guideTextSig.set(v)}
                onSubmit={() => {
                  void handleGuide();
                }}
                placeholder="Send guidance to sub-agent..."
                accessibilityLabel="Sub-agent guidance"
              />
            </View>
            <Button
              size="sm"
              variant="default"
              pending={guidingSig()}
              disabled={guideTextSig().trim().length === 0}
              onPress={() => {
                void handleGuide();
              }}
            >
              Guide
            </Button>
          </View>
        )}
      />
    </ReadingCanvas>
  );
}

// ============================================================================
// Panel Registrations (Default + Customizable Factory for Wave 2 Wiring)
// ============================================================================

export interface StreamPanelFactoryOptions {
  readonly renderComposer?: (slot: AgentComposerSlotProps) => JSX.Element;
  readonly renderMermaidSvg?: (code: string) => JSX.Element;
}

export function createStreamPanelRegistrations(
  options?: StreamPanelFactoryOptions,
): {
  readonly agentPanelRegistration: PanelRegistration<"agent">;
  readonly draftPanelRegistration: PanelRegistration<"draft">;
  readonly newTabPanelRegistration: PanelRegistration<"new_tab">;
  readonly providerSubagentPanelRegistration: PanelRegistration<"provider_subagent">;
} {
  const agentReg: PanelRegistration<"agent"> = {
    kind: "agent",
    allowedZones: ["center", "right", "bottom"],
    closable: true,
    compactSheet: { openAsTab: true },
    title: (ctx: PanelRenderContext) => {
      if (ctx.target.kind !== "agent") return "Agent";
      const store = AitStoreContext();
      return store.agentById(ctx.target.agentId)?.title ?? "Agent";
    },
    render: (ctx: PanelRenderContext) => {
      const agentId = ctx.target.kind === "agent" ? ctx.target.agentId : "";
      return (
        <AgentStreamView
          agentId={agentId}
          serverId={ctx.serverId}
          workspaceId={ctx.workspaceId}
          openTarget={ctx.openTarget}
          closeSelf={ctx.closeSelf}
          renderComposer={options?.renderComposer}
          renderMermaidSvg={options?.renderMermaidSvg}
        />
      );
    },
  };

  const draftReg: PanelRegistration<"draft"> = {
    kind: "draft",
    allowedZones: ["center", "right", "bottom"],
    closable: true,
    title: () => "New Agent",
    render: (ctx: PanelRenderContext) => {
      const draftId = ctx.target.kind === "draft" ? ctx.target.draftId : "draft";
      return (
        <DraftStreamView
          draftId={draftId}
          serverId={ctx.serverId}
          workspaceId={ctx.workspaceId}
          openTarget={ctx.openTarget}
          renderComposer={options?.renderComposer}
        />
      );
    },
  };

  const newTabReg: PanelRegistration<"new_tab"> = {
    kind: "new_tab",
    allowedZones: ["center", "right", "bottom"],
    closable: true,
    title: () => "New Tab",
    render: (ctx: PanelRenderContext) => (
      <NewTabView
        serverId={ctx.serverId}
        workspaceId={ctx.workspaceId}
        panelId={ctx.panelId}
        openTarget={ctx.openTarget}
      />
    ),
  };

  const providerSubagentReg: PanelRegistration<"provider_subagent"> = {
    kind: "provider_subagent",
    allowedZones: ["center", "right", "bottom"],
    closable: true,
    compactSheet: { openAsTab: true },
    title: (ctx: PanelRenderContext) => {
      if (ctx.target.kind !== "provider_subagent") return "Sub-agent";
      const store = AitStoreContext();
      const parent = store.agentById(ctx.target.parentAgentId);
      const sub = parent?.subagents.find(
        (s) => s.id === (ctx.target.kind === "provider_subagent" ? ctx.target.subagentId : ""),
      );
      return sub?.title ?? "Sub-agent";
    },
    render: (ctx: PanelRenderContext) => {
      const parentAgentId =
        ctx.target.kind === "provider_subagent" ? ctx.target.parentAgentId : "";
      const subagentId =
        ctx.target.kind === "provider_subagent" ? ctx.target.subagentId : "";
      return (
        <ProviderSubagentView
          parentAgentId={parentAgentId}
          subagentId={subagentId}
          serverId={ctx.serverId}
          workspaceId={ctx.workspaceId}
          openTarget={ctx.openTarget}
          closeSelf={ctx.closeSelf}
          renderMermaidSvg={options?.renderMermaidSvg}
        />
      );
    },
  };

  return {
    agentPanelRegistration: agentReg,
    draftPanelRegistration: draftReg,
    newTabPanelRegistration: newTabReg,
    providerSubagentPanelRegistration: providerSubagentReg,
  };
}

const defaultRegistrations = createStreamPanelRegistrations();

export const agentPanelRegistration: PanelRegistration<"agent"> =
  defaultRegistrations.agentPanelRegistration;
export const draftPanelRegistration: PanelRegistration<"draft"> =
  defaultRegistrations.draftPanelRegistration;
export const newTabPanelRegistration: PanelRegistration<"new_tab"> =
  defaultRegistrations.newTabPanelRegistration;
export const providerSubagentPanelRegistration: PanelRegistration<"provider_subagent"> =
  defaultRegistrations.providerSubagentPanelRegistration;
