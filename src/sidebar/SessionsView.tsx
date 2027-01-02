// History screen: searchable, paginated list of active and archived agents across hosts.

import { cleanup, computed, effect, List, signal, Text, token, untracked, View } from "nsh";

import { isMobileLayout } from "@/theme";
import {
  AitStoreContext,
  DaemonClientContext,
  type AgentHistoryEntry,
  type PanelRegistration,
} from "@/contracts";
import {
  Badge,
  Button,
  createScrollEdgeBounds,
  OverflowText,
  ReadingCanvas,
  ScrollEdgeFade,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@/ui";

import { relativeTime } from "./model";
import { setImportSessionTarget } from "./state";

const ALL_HOSTS = "all";
const PAGE_LIMIT = 100;

interface HostCursorMap {
  [serverId: string]: string | undefined;
}

export interface SessionsViewProps {
  readonly serverId?: string;
  readonly onOpenAgent?: (entry: AgentHistoryEntry) => void;
  readonly onClose?: () => void;
}

function statusDotClass(status: AgentHistoryEntry["status"]): string {
  switch (status) {
    case "running":
      return "bg-info";
    case "waiting_permission":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/50";
  }
}

export function SessionsView(props: SessionsViewProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const selectedHostSig = signal(props.serverId ?? ALL_HOSTS);
  const searchSig = signal("");
  const entriesSig = signal<readonly AgentHistoryEntry[]>([]);
  const cursorsSig = signal<HostCursorMap>({});
  const hasMoreSig = signal(false);
  const truncatedSig = signal(false);
  const loadingSig = signal(false);
  const loadingMoreSig = signal(false);
  const errorSig = signal<string | null>(null);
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

  const hostOptions = computed(() => store.hosts());
  const showHostFilter = computed(() => hostOptions().length > 1);
  const scrollBounds = createScrollEdgeBounds();
  const emptyText = computed(() => {
    if (onlineHosts().length === 0) return "No online hosts.";
    if (searchSig().trim().length > 0) return "No sessions match your search.";
    return selectedHostSig() === ALL_HOSTS
      ? "No session history yet."
      : "No session history on this host.";
  });

  return (
    <ReadingCanvas class="min-h-0 flex-1 flex-col bg-background">
      <View class="gap-3 px-5 pt-4 pb-3">
        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-base font-semibold text-foreground">History</Text>
          <Button
            size="sm"
            variant="ghost"
            disabled={loadingSig()}
            onPress={() => void fetchBatch(false)}
          >
            Refresh
          </Button>
        </View>
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <SearchInput
              size="sm"
              value={searchSig()}
              onValueChange={(value) => searchSig.set(value)}
              placeholder="Search sessions..."
              accessibilityLabel="Search sessions"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
          <If when={searchSig().trim().length > 0}>
            <Button size="sm" variant="ghost" onPress={() => searchSig.set("")}>
              Clear
            </Button>
          </If>
          <If when={showHostFilter()}>
            <View style={{ width: 180 }}>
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

      <If
        when={loadingSig() && entriesSig().length === 0}
        else={
          <If
            when={errorSig()}
            else={
              <View class="relative min-h-0 flex-1">
                <List
                  class="min-h-0 flex-1"
                  each={entriesSig()}
                  keyExtractor={(entry: AgentHistoryEntry) => entry.id}
                  contentStyle={{ paddingTop: 4, paddingBottom: 24 }}
                  onScroll={scrollBounds.onScroll}
                  onLayout={scrollBounds.onLayout}
                empty={
                  <View class="flex-1 items-center justify-center gap-3 px-6 py-12">
                    <Text class="text-sm text-muted-foreground">{emptyText()}</Text>
                    <View class="flex-row flex-wrap items-center justify-center gap-2">
                      <If when={searchSig().trim().length > 0}>
                        <Button size="sm" variant="outline" onPress={() => searchSig.set("")}>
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
                        Too many matches. Narrow your search to see more.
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
                {(entry: () => AgentHistoryEntry) => (
                  <View
                    role="button"
                    accessibilityLabel={`${entry().title}${entry().archivedAt != null ? ", archived" : ""}`}
                    onPress={() => openEntry(entry())}
                    class={
                      isMobileLayout()
                        ? "flex-row items-center gap-3 px-5 py-3 hover:bg-muted/60 active:opacity-80"
                        : "mx-2 flex-row items-center gap-3 rounded-lg px-3 py-3 hover:bg-foreground/6 active:opacity-80"
                    }
                  >
                    <View class={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(entry().status)}`} />
                    <View class="min-w-0 flex-1 gap-0.5">
                      <View class="flex-row items-center gap-2">
                        <OverflowText
                          text={entry().title}
                          align="start"
                          trigger="hover"
                          class="text-sm font-medium text-foreground"
                          surfaceToken="background"
                        />
                        <If when={entry().archivedAt != null}>
                          <Badge size="sm" tone="neutral">
                            Archived
                          </Badge>
                        </If>
                      </View>
                      <Text class="truncate text-xs text-muted-foreground">
                        {[
                          entry().workspaceName ?? entry().projectName,
                          entry().providerId,
                          hostLabelOf(entry().serverId),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                    <Text class="shrink-0 text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                      {relativeTime(entry().updatedAt, nowSig())}
                    </Text>
                  </View>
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
                <Button size="sm" variant="outline" onPress={() => void fetchBatch(false)}>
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
