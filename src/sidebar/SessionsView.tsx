// History screen: searchable, date-grouped, virtualized list of active and archived agents across hosts.

import { cleanup, computed, effect, List, signal, Text, token, untracked, View, windowSize } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type AgentHistoryEntry,
  type PanelRegistration,
} from "@/contracts";
import { isMobileLayout, PANE_ROW } from "@/theme";
import {
  ArchiveIcon,
  Badge,
  BotIcon,
  Button,
  ChevronRightIcon,
  CloseIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  createScrollEdgeBounds,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  hasProviderIcon,
  Icon,
  IconButton,
  MessageSquareIcon,
  ProviderIcon,
  ReadingCanvas,
  ScrollEdgeFade,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  StatusRing,
} from "@/ui";

import {
  buildHistoryRows,
  findHighlightSegments,
  type HistoryRow,
  minWideHistoryWidth,
} from "./history-model";
import { relativeTime } from "./model";
import { setImportSessionTarget } from "./state";

const ALL_HOSTS = "all";
const PAGE_LIMIT = 100;
const FALLBACK_TITLE = "New session";

interface HostCursorMap {
  [serverId: string]: string | undefined;
}

export interface SessionsViewProps {
  readonly serverId?: string;
  readonly onOpenAgent?: (entry: AgentHistoryEntry) => void;
  readonly onClose?: () => void;
}

function HighlightedText(props: {
  readonly text: string;
  readonly query: string;
  readonly class?: string;
}) {
  const segments = computed(() => findHighlightSegments(props.query, props.text));
  return (
    <Text class={props.class} style={{ numberOfLines: 1 }}>
      <Each of={segments()} key={(seg) => `${seg.start}:${seg.marked ? 1 : 0}`}>
        {(seg) => (
          <If when={seg().marked} else={<Text>{seg().text}</Text>}>
            <Text class="rounded-sm bg-primary/20 font-medium text-foreground">{seg().text}</Text>
          </If>
        )}
      </Each>
    </Text>
  );
}

function WideColumnHeader(props: { readonly showHostColumn: boolean }) {
  return (
    <View class="flex-row items-center gap-3 px-6 pt-1 pb-1.5">
      <View class="min-w-0 flex-1">
        <Text class="truncate text-xs text-muted-foreground/75">Session</Text>
      </View>
      <View class="shrink-0 flex-row items-center gap-4">
        <Text class="truncate text-xs text-muted-foreground/75" style={{ width: 128 }}>
          Project
        </Text>
        <If when={props.showHostColumn}>
          <Text class="truncate text-xs text-muted-foreground/75" style={{ width: 116 }}>
            Host
          </Text>
        </If>
        <Text class="truncate text-xs text-muted-foreground/75" style={{ width: 132 }}>
          Branch
        </Text>
        <Text
          class="truncate text-right text-xs text-muted-foreground/75"
          style={{ width: 68 }}
        >
          Last active
        </Text>
      </View>
    </View>
  );
}

export function SessionsView(props: SessionsViewProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const widthSig = signal(0);
  const selectedHostSig = signal(props.serverId ?? ALL_HOSTS);
  const searchSig = signal("");
  const entriesSig = signal<readonly AgentHistoryEntry[]>([]);
  const cursorsSig = signal<HostCursorMap>({});
  const hasMoreSig = signal(false);
  const truncatedSig = signal(false);
  const loadingSig = signal(false);
  const loadingMoreSig = signal(false);
  const errorSig = signal<string | null>(null);
  const actionErrorSig = signal<string | null>(null);
  const archivingIdSig = signal<string | null>(null);
  const confirmArchiveSig = signal<AgentHistoryEntry | null>(null);
  const nowSig = signal(Date.now());
  let generation = 0;

  const clock = setInterval(() => nowSig.set(Date.now()), 60_000);
  cleanup(() => {
    clearInterval(clock);
    generation += 1;
  });

  const onlineHosts = computed(() =>
    store.hosts().filter((host) => {
      if (selectedHostSig() !== ALL_HOSTS && host.id !== selectedHostSig()) return false;
      return store.hostSnapshot(host.id)?.status === "online";
    }),
  );

  const hostLabelOf = (serverId: string) =>
    store.hosts().find((h) => h.id === serverId)?.name ?? serverId;

  const hostOnline = (serverId: string) =>
    store.hostSnapshot(serverId)?.status === "online";

  const branchOf = (entry: AgentHistoryEntry) =>
    entry.branch ??
    (entry.workspaceId ? store.workspaceById(entry.workspaceId, entry.serverId)?.branch : undefined) ??
    "";

  const projectOf = (entry: AgentHistoryEntry) =>
    entry.projectName ??
    (entry.workspaceId ? store.workspaceById(entry.workspaceId, entry.serverId)?.projectName : undefined) ??
    "";

  const pendingCountOf = (entry: AgentHistoryEntry) =>
    entry.pendingPermissionCount ?? store.pendingPermissions(entry.id).length;

  async function fetchBatch(append: boolean) {
    const reqGen = ++generation;
    const targets = onlineHosts();
    const query = searchSig().trim();
    if (targets.length === 0) {
      if (!append) {
        entriesSig.set([]);
        cursorsSig.set({});
        hasMoreSig.set(false);
        truncatedSig.set(false);
        errorSig.set(null);
      }
      return;
    }

    const prevCursors = append ? cursorsSig() : {};
    const activeTargets = append
      ? targets.filter((h) => Boolean(prevCursors[h.id]))
      : targets;
    if (append && activeTargets.length === 0) return;

    if (append) loadingMoreSig.set(true);
    else {
      loadingSig.set(true);
      errorSig.set(null);
    }

    try {
      const settled = await Promise.allSettled(
        activeTargets.map(async (host) => {
          const client =
            host.id !== store.activeServerId() ? daemon.forServer(host.id) : daemon;
          if (!client.listAgentHistory) {
            return { serverId: host.id, page: { entries: [] as AgentHistoryEntry[], hasMore: false } };
          }
          const page = await client.listAgentHistory({
            serverId: host.id,
            search: query || undefined,
            cursor: append ? prevCursors[host.id] : undefined,
            limit: PAGE_LIMIT,
          });
          return { serverId: host.id, page };
        }),
      );
      if (reqGen !== generation) return;

      const nextCursors: HostCursorMap = append ? { ...prevCursors } : {};
      const collected: AgentHistoryEntry[] = [];
      let truncated = false;
      let anySuccess = false;
      let firstError: string | null = null;

      for (const result of settled) {
        if (result.status === "fulfilled") {
          anySuccess = true;
          const { serverId, page } = result.value;
          collected.push(...page.entries);
          nextCursors[serverId] = page.hasMore ? page.nextCursor : undefined;
          if (page.searchTruncated) truncated = true;
        } else if (!firstError) {
          firstError = result.reason instanceof Error ? result.reason.message : String(result.reason);
        }
      }

      if (!anySuccess && firstError) {
        errorSig.set(firstError);
        if (!append) entriesSig.set([]);
        return;
      }

      const merged = append ? [...entriesSig(), ...collected] : collected;
      const byId = new Map<string, AgentHistoryEntry>();
      for (const entry of merged) byId.set(entry.id, entry);
      const sorted = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);

      entriesSig.set(sorted);
      cursorsSig.set(nextCursors);
      hasMoreSig.set(Object.values(nextCursors).some(Boolean));
      truncatedSig.set(truncated);
      errorSig.set(null);
    } finally {
      if (reqGen === generation) {
        loadingSig.set(false);
        loadingMoreSig.set(false);
      }
    }
  }

  effect(() => {
    void selectedHostSig();
    void searchSig();
    void onlineHosts().map((h) => h.id).join(",");
    untracked(() => void fetchBatch(false));
  });

  function openEntry(entry: AgentHistoryEntry) {
    if (props.onOpenAgent) {
      props.onOpenAgent(entry);
      return;
    }
    if (!store.agentById(entry.id, entry.serverId)) {
      store.upsertAgent({
        id: entry.id,
        serverId: entry.serverId,
        workspaceId: entry.workspaceId,
        title: entry.title,
        status: entry.status,
        providerId: entry.providerId,
        modelId: entry.modelId,
        modeId: "",
        unread: false,
        subagents: [],
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
    }
    if (entry.workspaceId) {
      store.selectWorkspace(entry.serverId, entry.workspaceId);
    }
    store.openWorkspaceTarget({ kind: "agent", agentId: entry.id });
    props.onClose?.();
  }

  async function performArchive(entry: AgentHistoryEntry) {
    if (archivingIdSig() === entry.id) return;
    archivingIdSig.set(entry.id);
    actionErrorSig.set(null);
    try {
      const client =
        entry.serverId !== store.activeServerId() ? daemon.forServer(entry.serverId) : daemon;
      await client.archiveAgent(entry.id);
      const archivedAt = Date.now();
      entriesSig.update((list) =>
        list.map((item) =>
          item.id === entry.id
            ? { ...item, status: "archived", archivedAt }
            : item,
        ),
      );
    } catch (cause) {
      actionErrorSig.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (archivingIdSig() === entry.id) archivingIdSig.set(null);
    }
  }

  function requestArchive(entry: AgentHistoryEntry) {
    if (entry.archivedAt != null || !hostOnline(entry.serverId)) return;
    if (entry.status === "running") {
      confirmArchiveSig.set(entry);
      return;
    }
    void performArchive(entry);
  }

  const hostOptions = computed(() => store.hosts());
  const showHostFilter = computed(() => hostOptions().length > 1);
  const showHostColumn = true;
  const listWidth = () => widthSig() || windowSize().width;
  const stacked = computed(() => isMobileLayout() || listWidth() < minWideHistoryWidth(showHostColumn));
  const rows = computed(() => buildHistoryRows(entriesSig(), nowSig()));
  const trimmedSearch = computed(() => searchSig().trim());
  const scrollBounds = createScrollEdgeBounds();
  const emptyText = computed(() => {
    if (onlineHosts().length === 0) return "No online hosts.";
    if (trimmedSearch().length > 0) return "No sessions match";
    return selectedHostSig() === ALL_HOSTS
      ? "No sessions yet"
      : "No sessions for this host";
  });

  const renderEntryRow = (entry: () => AgentHistoryEntry) => {
    const titleText = () => entry().title.trim() || FALLBACK_TITLE;
    const projectText = () => projectOf(entry());
    const workspaceText = () => entry().workspaceName || projectText() || titleText();
    const branchText = () => branchOf(entry());
    const hostText = () => hostLabelOf(entry().serverId);
    const timeText = () => relativeTime(entry().updatedAt, nowSig());
    const pendingCount = () => pendingCountOf(entry());
    const canArchive = () =>
      entry().archivedAt == null && hostOnline(entry().serverId) && archivingIdSig() !== entry().id;

    return (
      <ContextMenu>
        <ContextMenuTrigger
          accessibilityLabel={`${titleText()}${entry().archivedAt != null ? ", archived" : ""}`}
          onPress={() => openEntry(entry())}
          class={
            stacked()
              ? `mx-3 rounded-lg px-3 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
              : `mx-3 flex-row items-center gap-3 rounded-lg px-3 py-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
          }
        >
          <If
            when={stacked()}
            else={
              <>
                <View class="min-w-0 flex-1 flex-row items-center gap-2 overflow-hidden">
                  <View class="shrink-0" style={{ maxWidth: 220 }}>
                    <HighlightedText
                      text={workspaceText()}
                      query={trimmedSearch()}
                      class="truncate text-sm font-medium text-foreground"
                    />
                  </View>
                  <Icon icon={ChevronRightIcon} size={12} tint={token("muted-foreground")} />
                  <View class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden">
                    <View class="shrink-0">
                      <If
                        when={hasProviderIcon(entry().providerId)}
                        else={<Icon icon={BotIcon} size={13} tint={token("muted-foreground")} />}
                      >
                        <ProviderIcon
                          providerId={entry().providerId}
                          size={13}
                          tint={String(token("muted-foreground"))}
                        />
                      </If>
                    </View>
                    <View class="min-w-0 flex-1">
                      <HighlightedText
                        text={titleText()}
                        query={trimmedSearch()}
                        class="truncate text-sm text-muted-foreground"
                      />
                    </View>
                  </View>
                  <If when={entry().status === "running"}>
                    <StatusRing />
                  </If>
                  <If when={entry().archivedAt != null}>
                    <Badge size="sm" tone="neutral">
                      Archived
                    </Badge>
                  </If>
                  <If when={pendingCount() > 0}>
                    <Badge size="sm" tone="warning">
                      {`${pendingCount()} pending`}
                    </Badge>
                  </If>
                </View>

                <View class="shrink-0 flex-row items-center gap-4">
                  <View style={{ width: 128 }}>
                    <HighlightedText
                      text={projectText()}
                      query={trimmedSearch()}
                      class="truncate text-xs text-muted-foreground"
                    />
                  </View>
                  <If when={showHostColumn}>
                    <Text
                      class="truncate text-xs text-muted-foreground"
                      style={{ width: 116 }}
                    >
                      {hostText()}
                    </Text>
                  </If>
                  <View style={{ width: 132 }}>
                    <HighlightedText
                      text={branchText()}
                      query={trimmedSearch()}
                      class="truncate text-xs text-muted-foreground"
                    />
                  </View>
                  <Text
                    class="truncate text-right text-xs text-muted-foreground"
                    style={{ width: 68, fontVariant: ["tabular-nums"] }}
                  >
                    {timeText()}
                  </Text>
                </View>
              </>
            }
          >
            <View class="min-w-0 gap-1">
              <View class="min-w-0 flex-row items-center gap-2">
                <View class="min-w-0 flex-1">
                  <HighlightedText
                    text={workspaceText()}
                    query={trimmedSearch()}
                    class="truncate text-sm font-medium text-foreground"
                  />
                </View>
                <If when={entry().status === "running"}>
                  <StatusRing />
                </If>
                <If when={entry().archivedAt != null}>
                  <Badge size="sm" tone="neutral">
                    Archived
                  </Badge>
                </If>
                <If when={pendingCount() > 0}>
                  <Badge size="sm" tone="warning">
                    {`${pendingCount()} pending`}
                  </Badge>
                </If>
              </View>

              <View class="min-w-0 flex-row items-center gap-1.5">
                <View class="shrink-0">
                  <If
                    when={hasProviderIcon(entry().providerId)}
                    else={<Icon icon={BotIcon} size={13} tint={token("muted-foreground")} />}
                  >
                    <ProviderIcon
                      providerId={entry().providerId}
                      size={13}
                      tint={String(token("muted-foreground"))}
                    />
                  </If>
                </View>
                <View class="min-w-0 flex-1">
                  <HighlightedText
                    text={titleText()}
                    query={trimmedSearch()}
                    class="truncate text-sm text-muted-foreground"
                  />
                </View>
              </View>

              <View class="flex-row flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <If when={projectText().length > 0}>
                  <HighlightedText
                    text={projectText()}
                    query={trimmedSearch()}
                    class="text-xs text-muted-foreground"
                  />
                  <Text class="text-xs text-muted-foreground/60">·</Text>
                </If>
                <If when={branchText().length > 0}>
                  <HighlightedText
                    text={branchText()}
                    query={trimmedSearch()}
                    class="text-xs text-muted-foreground"
                  />
                  <Text class="text-xs text-muted-foreground/60">·</Text>
                </If>
                <Text
                  class="text-xs text-muted-foreground"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {timeText()}
                </Text>
                <If when={showHostColumn && hostText().length > 0}>
                  <Text class="text-xs text-muted-foreground/60">·</Text>
                  <Text class="text-xs text-muted-foreground">{hostText()}</Text>
                </If>
              </View>
            </View>
          </If>
        </ContextMenuTrigger>

        <ContextMenuContent>
          <ContextMenuItem icon={MessageSquareIcon} onSelect={() => openEntry(entry())}>
            Open session
          </ContextMenuItem>
          <If when={entry().archivedAt == null}>
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={ArchiveIcon}
              disabled={!canArchive()}
              onSelect={() => requestArchive(entry())}
            >
              Archive
            </ContextMenuItem>
          </If>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <ReadingCanvas class="min-h-0 flex-1 flex-col bg-background">
      <View
        class="min-h-0 flex-1 flex-col"
        onLayout={({ bounds }) => widthSig.set(bounds.size.width)}
      >
        <View class={isMobileLayout() ? "gap-3 px-4 py-3" : "gap-3 px-5 pt-4 pb-3"}>
          <Text class="text-lg font-semibold text-foreground">History</Text>
          <View class="flex-row items-center gap-2">
            <View class="min-w-0 flex-1 flex-row items-center gap-1">
              <View class="min-w-0 flex-1">
                <SearchInput
                  size="sm"
                  value={searchSig()}
                  onValueChange={(value) => searchSig.set(value)}
                  placeholder="Search history"
                  accessibilityLabel="Search sessions"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </View>
              <If when={trimmedSearch().length > 0}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={CloseIcon}
                  accessibilityLabel="Clear search"
                  onPress={() => searchSig.set("")}
                />
              </If>
            </View>
            <If when={showHostFilter()}>
              <View class="shrink-0" style={{ width: 168 }}>
                <Select
                  value={selectedHostSig()}
                  onValueChange={(value) => selectedHostSig.set(value ?? ALL_HOSTS)}
                >
                  <SelectTrigger accessibilityLabel="Filter by host">
                    <SelectValue placeholder="All hosts" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_HOSTS}>All hosts</SelectItem>
                    <Each of={hostOptions()} key={(h) => h.id}>
                      {(host) => <SelectItem value={host().id}>{host().name}</SelectItem>}
                    </Each>
                  </SelectContent>
                </Select>
              </View>
            </If>
          </View>
        </View>

        <If when={actionErrorSig()}>
          {(err) => (
            <View class="flex-row items-center gap-2 px-5 pb-2">
              <Text class="min-w-0 flex-1 text-xs text-destructive">{err()}</Text>
              <Button size="sm" variant="ghost" onPress={() => actionErrorSig.set(null)}>
                Dismiss
              </Button>
            </View>
          )}
        </If>

        <If
          when={loadingSig() && entriesSig().length === 0}
          else={
            <If
              when={errorSig()}
              else={
                <View class="relative min-h-0 flex-1">
                  <If when={!stacked() && entriesSig().length > 0}>
                    <WideColumnHeader showHostColumn={showHostColumn} />
                  </If>
                  <List
                    class="min-h-0 flex-1"
                    each={rows()}
                    keyExtractor={(row: HistoryRow) => row.key}
                    contentStyle={{ paddingTop: 2, paddingBottom: 24 }}
                    onScroll={scrollBounds.onScroll}
                    onLayout={scrollBounds.onLayout}
                    empty={
                      <View class="flex-1 items-center justify-center gap-3 px-6 py-12">
                        <Text class="text-sm text-muted-foreground">{emptyText()}</Text>
                        <View class="flex-row flex-wrap items-center justify-center gap-2">
                          <If when={trimmedSearch().length > 0}>
                            <Button size="sm" variant="secondary" onPress={() => searchSig.set("")}>
                              Clear search
                            </Button>
                          </If>
                          <Button
                            size="sm"
                            variant="ghost"
                            onPress={() =>
                              setImportSessionTarget({ serverId: store.activeServerId() ?? undefined })
                            }
                          >
                            Import session
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => void fetchBatch(false)}
                          >
                            Refresh
                          </Button>
                        </View>
                      </View>
                    }
                    footer={
                      <View class="items-center py-3">
                        <If when={truncatedSig()}>
                          <Text class="text-xs text-muted-foreground">
                            Too many matches — narrow your search
                          </Text>
                        </If>
                        <If when={!truncatedSig() && hasMoreSig()}>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={loadingMoreSig()}
                            onPress={() => void fetchBatch(true)}
                          >
                            {loadingMoreSig() ? "Loading..." : "Load more"}
                          </Button>
                        </If>
                      </View>
                    }
                  >
                    {(row: () => HistoryRow) => (
                      <If
                        when={row().type === "header"}
                        else={renderEntryRow(() => {
                          const current = row();
                          return current.type === "entry" ? current.entry : entriesSig()[0]!;
                        })}
                      >
                        <View class="px-6 pt-4 pb-1.5">
                          <Text class="text-xs font-medium text-muted-foreground">
                            {row().type === "header" ? (row() as Extract<HistoryRow, { type: "header" }>).label : ""}
                          </Text>
                        </View>
                      </If>
                    )}
                  </List>
                  <If
                    when={isMobileLayout()}
                    else={
                      <>
                        <ScrollEdgeFade edge="top" floating active={!scrollBounds.atTop()} />
                        <ScrollEdgeFade edge="bottom" floating active={!scrollBounds.atBottom()} />
                      </>
                    }
                  >
                    <ScrollEdgeFade edge="top" />
                    <ScrollEdgeFade edge="bottom" />
                  </If>
                </View>
              }
            >
              {(err) => (
                <View class="flex-1 items-center justify-center gap-3 px-6 py-12">
                  <Text class="text-sm text-destructive">{err()}</Text>
                  <Button size="sm" variant="secondary" onPress={() => void fetchBatch(false)}>
                    Retry
                  </Button>
                </View>
              )}
            </If>
          }
        >
          <View class="flex-1 items-center justify-center gap-2 p-8">
            <Spinner tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">Loading history…</Text>
          </View>
        </If>
      </View>

      <Dialog
        open={confirmArchiveSig() != null}
        onOpenChange={(open) => {
          if (!open) confirmArchiveSig.set(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive running session</DialogTitle>
            <DialogDescription>
              This agent is still running. Archiving it will stop the agent.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onPress={() => confirmArchiveSig.set(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onPress={() => {
                const target = confirmArchiveSig();
                confirmArchiveSig.set(null);
                if (target) void performArchive(target);
              }}
            >
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ReadingCanvas>
  );
}

export const sessionsPanelRegistration: PanelRegistration<"sessions"> = {
  kind: "sessions",
  allowedZones: ["center", "right", "bottom"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "History",
  render: (ctx) => (
    <SessionsView serverId={ctx.target.kind === "sessions" ? ctx.target.serverId : undefined} />
  ),
};
