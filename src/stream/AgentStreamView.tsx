import type { InputRef, JSX, ScrollEvent } from "nsh";
import {
  cleanup,
  computed,
  effect,
  horizontalSizeClass,
  keymap,
  platform,
  Scroll,
  signal,
  Text,
  token,
  View,
} from "nsh";

import { BtwSidePanel, PermissionQueuePanel } from "@/approvals";
import {
  AitStoreContext,
  DaemonClientContext,
  type Agent,
  type AgentComposerSlotProps,
  type PanelHostZone,
  type PanelRegistration,
  type PanelRenderContext,
  type StreamItem,
  type WorkspaceTabTarget,
} from "@/contracts";
import { floatingChromeSurface } from "@/theme";
import {
  AIT_SPRING_SNAPPY,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FloatingChrome,
  IconButton,
  Input,
  MessageScroller,
  MessageScrollerItem,
  MessageScrollerViewport,
  ProgressiveBlur,
  ReadingCanvas,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Spinner,
  SpringPress,
  SpringReveal,
  TextView,
  type IconNode,
  type MessageScrollerRef,
} from "@/ui";

const ICON_CHEVRON_UP: IconNode = [["path", { d: "m18 15-6-6-6 6" }]];
const ICON_CHEVRON_DOWN: IconNode = [["path", { d: "m6 9 6 6 6-6" }]];
const ICON_CLOSE: IconNode = [
  ["path", { d: "M18 6 6 18" }],
  ["path", { d: "m6 6 12 12" }],
];

import {
  findSearchRanges,
  groupStreamItemsToRows,
  MessageTurnRow,
  type TimelineRow,
} from "./MessageTurn";
import { registerAgentStreamController } from "./stream-actions";
import { TimelineExport } from "./TimelineExport";
import { ToolDetailBody } from "./ToolDetailViews";
import { QuotaResumeCard } from "./QuotaResumeCard";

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
}

interface SearchHit {
  readonly rowId: string;
  readonly matchIndexInRow: number;
}

interface OutlineEntry {
  readonly rowId: string;
  readonly turnIndex: number;
  readonly label: string;
}

function rowSearchText(row: TimelineRow): string {
  if (row.kind === "thought_group") {
    return row.thoughts.map((t) => t.text).join("\n");
  }
  if (row.kind === "tool_group") {
    return row.tools.map((t) => t.summary ?? t.toolName).join("\n");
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
    case "voice":
      return item.transcript ?? "";
    case "plugin":
      return `${item.title} ${item.subtitle ?? ""}`;
  }
}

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

  const scrollerRefSig = signal<MessageScrollerRef | null>(null);
  const bottomHeightSig = signal(0);

  // Follow / pause scroll state machine
  const followModeSig = signal<"following" | "paused">("following");
  const unseenCountSig = signal(0);
  let lastTotalItems = -1;

  // Floating Mod+F find bar (top-right overlay, zero permanent vertical footprint)
  const findOpenSig = signal(false);
  const findQuerySig = signal("");
  const activeHitIndexSig = signal(0);
  let findInputRef: InputRef | undefined;

  // Faint edge turn outline rail (hover-expand on desktop, sheet on mobile) + /btw + export
  const outlineOpenSig = signal(false);
  const outlineHoverSig = signal(false);
  const activeOutlineRowIdSig = signal<string | null>(null);
  const btwOpenSig = signal<boolean | null>(null);
  const exportOpenSig = signal(false);

  // Rewind draft refill bridge for Composer slot
  const draftSeedSig = signal<string | null>(null);

  // Older history pagination guard
  const loadingOlderLocalSig = signal(false);

  const headerSurface = computed(() => floatingChromeSurface("header"));
  const enablesRefraction = computed(() => headerSurface().enablesScrollRefraction);
  const isCompact = computed(() => horizontalSizeClass() === "compact");
  const canShowOutlineRail = computed(
    () => platform.desktop && !isCompact() && store.settings().chatOutlineEnabled !== false,
  );

  const agent = computed(() => store.agentById(props.agentId));
  const stream = computed(() => store.streamForAgent(props.agentId));
  const pendingPerms = computed(() => store.pendingPermissions(props.agentId));
  const btwSessions = computed(() => store.btwSessions(props.agentId));

  const allItems = computed<readonly StreamItem[]>(() => {
    const s = stream();
    if (s.head.length === 0) return s.tail;
    if (s.tail.length === 0) return s.head;
    return [...s.tail, ...s.head];
  });

  const rows = computed<readonly TimelineRow[]>(() =>
    groupStreamItemsToRows(allItems()),
  );

  // Track incoming messages while paused so the floating jump-to-bottom pill shows arrival count.
  effect(() => {
    const count = allItems().length;
    if (lastTotalItems >= 0 && count > lastTotalItems && followModeSig() === "paused") {
      unseenCountSig.update((n) => n + (count - lastTotalItems));
    }
    lastTotalItems = count;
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

  // Clamp active hit index whenever hits change
  effect(() => {
    const len = searchHits().length;
    if (len === 0) {
      activeHitIndexSig.set(0);
    } else if (activeHitIndexSig() >= len) {
      activeHitIndexSig.set(0);
    }
  });

  const activeHit = computed<SearchHit | null>(() => {
    const hits = searchHits();
    if (hits.length === 0) return null;
    const idx = Math.max(0, Math.min(activeHitIndexSig(), hits.length - 1));
    return hits[idx] ?? null;
  });

  // Outline entries derived from user prompts
  const outlineEntries = computed<readonly OutlineEntry[]>(() => {
    const out: OutlineEntry[] = [];
    let turn = 0;
    for (const row of rows()) {
      if (row.kind === "item" && row.item.kind === "user_message") {
        turn++;
        const firstLine = row.item.text.trim().split("\n")[0] ?? "Message";
        const label =
          firstLine.length > 44 ? `${firstLine.slice(0, 44)}…` : firstLine;
        out.push({ rowId: row.id, turnIndex: turn, label });
      }
    }
    return out;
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

  function handleScroll(e: ScrollEvent) {
    const distFromBottom = e.contentSize.height - e.offset.y - e.size.height;
    if (distFromBottom <= 24) {
      if (followModeSig() !== "following") followModeSig.set("following");
      if (unseenCountSig() !== 0) unseenCountSig.set(0);
    } else if (distFromBottom > 48) {
      if (followModeSig() !== "paused") followModeSig.set("paused");
    }
  }

  function jumpToBottom() {
    scrollerRefSig()?.scrollToEnd({ animated: true });
    followModeSig.set("following");
    unseenCountSig.set(0);
  }

  function stepSearch(delta: 1 | -1) {
    const hits = searchHits();
    if (hits.length === 0) return;
    const nextIdx = (activeHitIndexSig() + delta + hits.length) % hits.length;
    activeHitIndexSig.set(nextIdx);
    const hit = hits[nextIdx];
    if (hit) {
      scrollerRefSig()?.scrollToMessage(hit.rowId, {
        align: "center",
        animated: true,
      });
    }
  }

  async function handleLoadOlder() {
    const s = stream();
    if (!s.hasOlder || s.loadingOlder || loadingOlderLocalSig()) return;
    loadingOlderLocalSig.set(true);
    try {
      await daemon.loadOlderStream(props.agentId);
    } finally {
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
    openTarget,
  };

  function jumpToOutlineEntry(rowId: string) {
    activeOutlineRowIdSig.set(rowId);
    followModeSig.set("paused");
    scrollerRefSig()?.scrollToMessage(rowId, {
      align: "start",
      animated: true,
    });
    if (isCompact()) outlineOpenSig.set(false);
  }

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
                    activeHitIndexSig.set(0);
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
                    : `${activeHitIndexSig() + 1}/${searchHits().length}`}
              </Text>
              <IconButton
                size="sm"
                variant="ghost"
                icon={ICON_CHEVRON_UP}
                disabled={searchHits().length === 0}
                accessibilityLabel="Previous match"
                onPress={() => stepSearch(-1)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={ICON_CHEVRON_DOWN}
                disabled={searchHits().length === 0}
                accessibilityLabel="Next match"
                onPress={() => stepSearch(1)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={ICON_CLOSE}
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
    const desktopExpanded = () => outlineHoverSig() || outlineOpenSig();
    const showDesktopRail = () =>
      canShowOutlineRail() && (outlineEntries().length >= 2 || outlineOpenSig());
    const effectiveActiveRowId = () =>
      activeOutlineRowIdSig() ?? outlineEntries()[outlineEntries().length - 1]?.rowId ?? null;

    return (
      <>
        {/* Desktop: faint edge tick rail that expands smoothly on pointer hover (or explicit toggle). */}
        <If when={showDesktopRail()}>
          <View
            style={{
              position: "absolute",
              top: 12,
              bottom: enablesRefraction() ? bottomHeightSig() + 20 : 12,
              right: 8,
              justifyContent: "center",
              alignItems: "flex-end",
              zIndex: 18,
              pointerEvents: "box-none",
            }}
          >
            <View
              onMouseEnter={() => outlineHoverSig.set(true)}
              onMouseLeave={() => outlineHoverSig.set(false)}
              class="flex-row items-center gap-2"
            >
              <If when={desktopExpanded()}>
                <SpringReveal from="right" distance={6} spring={AIT_SPRING_SNAPPY}>
                  <FloatingChrome
                    chromeRole="popover"
                    class="rounded-xl p-1.5"
                    style={{ width: 224, maxHeight: 360 }}
                  >
                    <View class="flex-row items-center justify-between px-2 py-1">
                      <Text class="text-xs font-medium text-muted-foreground">Turns</Text>
                      <If when={outlineOpenSig()}>
                        <IconButton
                          size="sm"
                          variant="ghost"
                          icon={ICON_CLOSE}
                          accessibilityLabel="Close turn outline"
                          onPress={() => outlineOpenSig.set(false)}
                        />
                      </If>
                    </View>
                    <Scroll style={{ maxHeight: 312 }} contentStyle={{ gap: 2 }}>
                      <If
                        when={outlineEntries().length > 0}
                        else={
                          <Text class="px-2 py-2 text-xs text-muted-foreground">
                            No turns yet
                          </Text>
                        }
                      >
                        <Each of={outlineEntries()} key={(e) => e.rowId}>
                          {(entry) => (
                            <View
                              role="button"
                              onPress={() => jumpToOutlineEntry(entry().rowId)}
                              class={`rounded-lg px-2 py-1.5 hover:bg-ait-hover active:opacity-80 ${
                                effectiveActiveRowId() === entry().rowId ? "bg-ait-selected" : ""
                              }`}
                            >
                              <Text
                                class="text-xs text-foreground"
                                style={{ numberOfLines: 1 }}
                              >
                                {`${entry().turnIndex}. ${entry().label}`}
                              </Text>
                            </View>
                          )}
                        </Each>
                      </If>
                    </Scroll>
                  </FloatingChrome>
                </SpringReveal>
              </If>

              {/* Resting faint edge ticks */}
              <View
                role="tablist"
                accessibilityLabel="Turn outline"
                class={`items-end gap-1.5 py-2 pl-2 pr-0.5 ${desktopExpanded() ? "opacity-100" : "opacity-45"}`}
              >
                <Each of={outlineEntries()} key={(e) => e.rowId}>
                  {(entry) => {
                    const active = () => effectiveActiveRowId() === entry().rowId;
                    return (
                      <View
                        role="button"
                        hitSlop={4}
                        accessibilityLabel={`${entry().turnIndex}. ${entry().label}`}
                        onPress={() => jumpToOutlineEntry(entry().rowId)}
                        class="py-0.5"
                      >
                        <View
                          class={`rounded-full ${
                            active() ? "bg-foreground" : "bg-muted-foreground"
                          }`}
                          style={{
                            width: active() ? 18 : 10,
                            height: active() ? 3 : 2,
                          }}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </View>
        </If>

        {/* Mobile / compact: bottom sheet opened from `⋯` menu */}
        <If when={isCompact()}>
          <Sheet open={outlineOpenSig()} onOpenChange={(open) => outlineOpenSig.set(open)}>
            <SheetContent side="bottom">
              <SheetHeader>
                <SheetTitle>Turns</SheetTitle>
              </SheetHeader>
              <View class="px-5 pb-5">
                <Scroll style={{ maxHeight: 360 }} contentStyle={{ gap: 4 }}>
                  <If
                    when={outlineEntries().length > 0}
                    else={
                      <Text class="py-4 text-sm text-muted-foreground">No turns yet</Text>
                    }
                  >
                    <Each of={outlineEntries()} key={(e) => e.rowId}>
                      {(entry) => (
                        <View
                          role="button"
                          onPress={() => jumpToOutlineEntry(entry().rowId)}
                          class={`min-h-[44px] justify-center rounded-xl px-3.5 py-2.5 active:bg-ait-hover ${
                            effectiveActiveRowId() === entry().rowId ? "bg-ait-selected" : ""
                          }`}
                        >
                          <Text
                            class="text-sm text-foreground"
                            style={{ numberOfLines: 1 }}
                          >
                            {`${entry().turnIndex}. ${entry().label}`}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </If>
                </Scroll>
              </View>
            </SheetContent>
          </Sheet>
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
            <View class="px-5 pb-5">
              <TimelineExport serverId={srvId()} agentId={props.agentId} />
            </View>
          </SheetContent>
        </Sheet>
      </If>
    );
  }

  function renderTimelineScroller() {
    const horizontalPad = () => (isCompact() ? 16 : 32);
    const topPad = () => 16;
    const bottomPad = () =>
      enablesRefraction() ? bottomHeightSig() + 24 : 16;

    return (
      <View class="relative flex-1 min-w-0 min-h-0">
        <MessageScroller
          class="flex-1"
          defaultScrollPosition="end"
          autoScroll={followModeSig() === "following"}
          ref={(r) => scrollerRefSig.set(r)}
        >
          <MessageScrollerViewport
            each={rows()}
            keyExtractor={(row) => row.id}
            onScroll={handleScroll}
            onLoadMoreAtStart={() => {
              void handleLoadOlder();
            }}
            contentStyle={{
              paddingTop: topPad(),
              paddingBottom: bottomPad(),
              paddingHorizontal: horizontalPad(),
              gap: isCompact() ? 20 : 16,
            }}
            header={
              <If when={stream().hasOlder || stream().loadingOlder || loadingOlderLocalSig()}>
                <View class="items-center py-2">
                  <If
                    when={stream().loadingOlder || loadingOlderLocalSig()}
                    else={
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => {
                          void handleLoadOlder();
                        }}
                      >
                        Load earlier
                      </Button>
                    }
                  >
                    <Spinner diameter={12} tint={token("muted-foreground")} />
                  </If>
                </View>
              </If>
            }
            empty={
              <View class="flex-1 items-center justify-center py-16">
                <Empty>
                  <EmptyHeader>
                    <EmptyDescription>
                      Start chatting with this agent...
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </View>
            }
          >
            {(row) => (
              <MessageScrollerItem messageId={() => row().id}>
                <MessageTurnRow
                  agentId={props.agentId}
                  row={row()}
                  searchQuery={findOpenSig() ? findQuerySig() : undefined}
                  activeSearchMatchIndex={
                    activeHit()?.rowId === row().id
                      ? activeHit()!.matchIndexInRow
                      : null
                  }
                  waitingApproval={pendingPerms().length > 0}
                  onOpenTarget={openTarget}
                  onRestoreDraft={(text) => draftSeedSig.set(text)}
                  renderMermaidSvg={props.renderMermaidSvg}
                />
              </MessageScrollerItem>
            )}
          </MessageScrollerViewport>
        </MessageScroller>

        {renderFloatingFindBar()}
        {renderOutlineOverlay()}

        {/* Spring-animated floating jump-to-bottom pill when scrolled up */}
        <If when={followModeSig() === "paused"}>
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: enablesRefraction() ? bottomHeightSig() + 14 : 16,
              alignItems: "center",
              pointerEvents: "box-none",
              zIndex: 15,
            }}
          >
            <SpringReveal from="up" distance={8}>
              <SpringPress
                compact
                hitSlop={isCompact() ? 4 : undefined}
                onPress={jumpToBottom}
              >
                <FloatingChrome
                  chromeRole="dock-pill"
                  interactive
                  class={
                    isCompact()
                      ? "min-h-[40px] flex-row items-center gap-2 rounded-full px-4 py-2"
                      : "flex-row items-center gap-2 rounded-full px-3.5 py-1.5"
                  }
                >
                  <Text class="text-xs font-medium text-foreground">
                    {unseenCountSig() > 0
                      ? `${unseenCountSig()} new · Jump to latest`
                      : "Jump to latest"}
                  </Text>
                </FloatingChrome>
              </SpringPress>
            </SpringReveal>
          </View>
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

  function renderBottomTray() {
    const maxWidth = () => store.settings().readingMaxWidth || 820;
    return (
      <View
        class="w-full self-center gap-2.5"
        style={{ maxWidth: maxWidth() }}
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
        <PermissionQueuePanel
          agentId={props.agentId}
          onViewSession={jumpToBottom}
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
        <If when={props.renderComposer != null}>
          {props.renderComposer?.(composerSlotProps)}
        </If>
      </View>
    );
  }

  return (
    <If
      when={enablesRefraction()}
      else={
        /* Non-Apple (Windows / Linux / Android / Web): clean timeline + bottom composer, zero stream header */
        <ReadingCanvas variant="canvas" class="flex-1 flex-col min-h-0">
          {renderTimelineScroller()}

          <If when={pendingPerms().length > 0 || quotaResumeTarget() != null || props.renderComposer != null}>
            <View
              class={
                isCompact()
                  ? "bg-background px-4 pt-2 pb-3"
                  : "bg-background px-3 pt-1 pb-2.5"
              }
            >
              {renderBottomTray()}
            </View>
          </If>
        </ReadingCanvas>
      }
    >
      {/* Apple (macOS / iOS): Full-height scroll refraction beneath bottom floating composer */}
      <ReadingCanvas variant="canvas" class="relative flex-1 min-h-0">
        {renderTimelineScroller()}

        <If when={pendingPerms().length > 0 || quotaResumeTarget() != null || props.renderComposer != null}>
          <ProgressiveBlur
            edge="bottom"
            style={{ height: Math.max(48, bottomHeightSig() + 16), zIndex: 12 }}
          />
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              paddingHorizontal: isCompact() ? 16 : 20,
              paddingBottom: 12,
              zIndex: 20,
              pointerEvents: "box-none",
            }}
            onLayout={(e) => {
              const h = Math.round(e.bounds.size.height);
              if (h !== bottomHeightSig()) bottomHeightSig.set(h);
            }}
          >
            {renderBottomTray()}
          </View>
        </If>
      </ReadingCanvas>
    </If>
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
          ? "flex-1 flex-col justify-between px-4 pt-6 pb-4"
          : "flex-1 flex-col justify-between p-6"
      }
    >
      <View class="flex-1 items-center justify-center">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>New Agent</EmptyTitle>
            <EmptyDescription>
              Start chatting with this agent...
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </View>

      <View class="w-full max-w-[780px] self-center">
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
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

export function NewTabView(props: NewTabViewProps) {
  const store = AitStoreContext();
  const agents = computed(() => store.agentsForWorkspace(props.workspaceId));

  return (
    <ReadingCanvas variant="canvas" class="flex-1">
      <Scroll
        class="flex-1"
        contentStyle={{ paddingHorizontal: 28, paddingVertical: 36 }}
      >
        <View class="w-full max-w-[640px] self-center gap-6">
          <View class="gap-1">
            <Text class="text-base font-medium text-foreground">New Tab</Text>
            <Text class="text-xs text-muted-foreground">
              Start an agent session or open a workspace tool.
            </Text>
          </View>

          <View class="flex-row flex-wrap gap-2">
            <Button
              variant="default"
              onPress={() =>
                props.openTarget(
                  { kind: "draft", draftId: `draft-${Date.now()}` },
                  "center",
                )
              }
            >
              New Agent
            </Button>
            <Button
              variant="outline"
              onPress={() =>
                props.openTarget(
                  { kind: "terminal", terminalId: `term-${Date.now()}` },
                  "bottom",
                )
              }
            >
              New Terminal
            </Button>
            <Button
              variant="outline"
              onPress={() => props.openTarget({ kind: "working_diff" }, "center")}
            >
              Review Changes
            </Button>
            <Button
              variant="outline"
              onPress={() => props.openTarget({ kind: "files" }, "right")}
            >
              Browse Files
            </Button>
            <Button
              variant="ghost"
              onPress={() =>
                props.openTarget(
                  { kind: "browser", browserId: `browser-${Date.now()}` },
                  "center",
                )
              }
            >
              Browser
            </Button>
            <Button
              variant="ghost"
              onPress={() => props.openTarget({ kind: "schedule" }, "center")}
            >
              Schedules
            </Button>
          </View>

          <If when={agents().length > 0}>
            <View class="gap-2 pt-2">
              <Text class="text-xs font-medium text-muted-foreground">
                Recent Sessions
              </Text>
              <View class="gap-1">
                <Each of={agents()} key={(a) => a.id}>
                  {(a) => (
                    <View
                      role="button"
                      onPress={() =>
                        props.openTarget(
                          { kind: "agent", agentId: a().id },
                          "center",
                        )
                      }
                      class="flex-row items-center justify-between gap-2 rounded-md px-3 py-2 hover:bg-ait-hover active:opacity-80"
                    >
                      <Text
                        class="flex-1 text-sm text-foreground"
                        style={{ numberOfLines: 1 }}
                      >
                        {a().title}
                      </Text>
                      <Badge size="sm" tone={statusTone(a().status)}>
                        {statusLabel(a().status)}
                      </Badge>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>
        </View>
      </Scroll>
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
          <Text
            class="flex-1 text-sm font-medium text-foreground"
            style={{ numberOfLines: 1 }}
          >
            {subSummary()?.title ?? "Sub-agent"}
          </Text>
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
    allowedZones: ["center"],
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
    allowedZones: ["center"],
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
    allowedZones: ["center"],
    closable: true,
    title: () => "New Tab",
    render: (ctx: PanelRenderContext) => (
      <NewTabView
        serverId={ctx.serverId}
        workspaceId={ctx.workspaceId}
        openTarget={ctx.openTarget}
      />
    ),
  };

  const providerSubagentReg: PanelRegistration<"provider_subagent"> = {
    kind: "provider_subagent",
    allowedZones: ["center"],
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
