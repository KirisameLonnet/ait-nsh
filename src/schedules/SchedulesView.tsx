import { cleanup, computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type ScheduleEntry,
  type ScheduleRun,
  type ScheduleStatus,
  type ScheduleTemplateId,
} from "@/contracts";
import { HostFilter } from "@/hosts";
import { notify } from "@/notifications";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  createScrollEdgeBounds,
  ReadingCanvas,
  ScrollEdgeFade,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  SpringPress,
} from "@/ui";

import {
  formatScheduleCadence,
  formatTriggerTimestamp,
  SCHEDULE_TEMPLATES,
  ScheduleFormSheet,
} from "./ScheduleFormSheet";

// ============================================================================
// Schedule Filtering, Grouping & Pagination Helpers
// ============================================================================

export type ScheduleListFilter = "active" | "ended";

export const SCHEDULE_PAGE_SIZE = 20;

const ACTIVE_GROUP_ORDER: readonly {
  readonly status: ScheduleStatus;
  readonly label: string;
  readonly dotClass: string;
}[] = [
  { status: "upcoming", label: "Upcoming", dotClass: "bg-success" },
  { status: "paused", label: "Paused", dotClass: "bg-warning" },
];

const ENDED_GROUP_ORDER: readonly {
  readonly status: ScheduleStatus;
  readonly label: string;
  readonly dotClass: string;
}[] = [{ status: "completed", label: "Finished", dotClass: "bg-muted-foreground" }];

export function filterSchedulesByBucket(
  schedules: readonly ScheduleEntry[],
  filter: ScheduleListFilter,
): readonly ScheduleEntry[] {
  return filter === "active"
    ? schedules.filter((s) => s.status !== "completed")
    : schedules.filter((s) => s.status === "completed");
}

export interface SchedulePageResult {
  readonly items: readonly ScheduleEntry[];
  readonly page: number;
  readonly pageCount: number;
  readonly total: number;
}

export function paginateSchedules(
  schedules: readonly ScheduleEntry[],
  page: number,
  pageSize = SCHEDULE_PAGE_SIZE,
): SchedulePageResult {
  const total = schedules.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const start = (current - 1) * pageSize;
  return {
    items: schedules.slice(start, start + pageSize),
    page: current,
    pageCount,
    total,
  };
}

function formatRunDuration(run: ScheduleRun): string | null {
  if (run.endedAt == null) return null;
  const diffMs = Math.max(0, run.endedAt - run.startedAt);
  const secs = Math.round(diffMs / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

// ============================================================================
// ScheduleDetailPanel (Run history, output & open conversation)
// ============================================================================

function ScheduleDetailPanel(props: {
  readonly entry: ScheduleEntry;
  readonly onBack: () => void;
  readonly onEdit: (entry: ScheduleEntry) => void;
  readonly onRunNow: (entry: ScheduleEntry) => Promise<void>;
  readonly onTogglePause: (entry: ScheduleEntry) => Promise<void>;
  readonly onDelete: (entry: ScheduleEntry) => void;
  readonly running: boolean;
}) {
  const store = AitStoreContext();
  const client = DaemonClientContext();

  const detailSig = signal<ScheduleEntry | null>(null);
  const runsSig = signal<readonly ScheduleRun[]>(props.entry.runs ?? []);
  const loadingSig = signal(false);
  const errorSig = signal<string | null>(null);
  const expandedRunIdSig = signal<string | null>(null);

  const loadDetail = async (entry: ScheduleEntry) => {
    loadingSig.set(true);
    errorSig.set(null);
    try {
      const inspected = client.inspectSchedule
        ? await client.inspectSchedule(entry.serverId, entry.id)
        : null;
      if (inspected) {
        detailSig.set(inspected);
        runsSig.set(inspected.runs ?? []);
      } else if (client.getScheduleLogs) {
        const logs = await client.getScheduleLogs(entry.serverId, entry.id);
        runsSig.set(logs);
      } else {
        runsSig.set(entry.runs ?? []);
      }
    } catch (err) {
      errorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      loadingSig.set(false);
    }
  };

  effect(() => {
    const entry = props.entry;
    queueMicrotask(() => {
      detailSig.set(entry);
      runsSig.set(entry.runs ?? []);
      void loadDetail(entry);
    });
  });

  // Poll while a run is actively executing so status and output update automatically.
  effect(() => {
    const hasRunning = runsSig().some((r) => r.status === "running");
    if (!hasRunning) return;
    const entry = props.entry;
    const timer = setInterval(() => {
      void loadDetail(entry);
    }, 1_000);
    cleanup(() => clearInterval(timer));
  });

  const current = computed(() => detailSig() ?? props.entry);
  const sortedRuns = computed(() => [...runsSig()].reverse());
  const finishedCount = computed(() => runsSig().filter((r) => r.status !== "running").length);
  const runLimitLabel = computed(() => {
    const e = current();
    if (e.cadence.kind === "once") return "1";
    return e.maxRuns != null ? String(e.maxRuns) : "unlimited";
  });

  const targetSummary = computed(() => {
    const e = current();
    if (e.targetType === "agent" && e.targetAgentId) {
      const agent = store.agentById(e.targetAgentId, e.serverId);
      return agent?.title?.trim() || "Agent unavailable";
    }
    return e.archiveOnFinish ? "Temporary agent" : "New agent";
  });

  const openAgent = (agentId: string, workspaceId?: string) => {
    const e = current();
    // Without a selected workspace, showing the agent needs its own.
    const own = workspaceId || e.workspaceId || store.agentById(agentId, e.serverId)?.workspaceId;
    if (own) store.selectWorkspace(e.serverId, own);
    store.openWorkspaceTarget({ kind: "agent", agentId }, "center");
  };

  return (
    <View class="gap-5">
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="ghost" onPress={props.onBack}>
          ← Back to schedules
        </Button>
        <Button
          size="sm"
          variant="outline"
          pending={loadingSig()}
          onPress={() => {
            void loadDetail(current());
          }}
        >
          Refresh
        </Button>
      </View>

      <View class="gap-4 rounded-lg bg-muted/50 p-5">
        <View class="flex-row flex-wrap items-start justify-between gap-3">
          <View class="min-w-0 flex-1 gap-1">
            <View class="flex-row flex-wrap items-center gap-2">
              <Text class="text-base font-semibold text-foreground">{current().name}</Text>
              <Badge size="sm" variant="outline">
                {current().status === "completed"
                  ? "Finished"
                  : current().status === "paused"
                    ? "Paused"
                    : "Active"}
              </Badge>
            </View>
            <Text class="text-xs text-muted-foreground">
              {formatScheduleCadence(current().cadence)} · {targetSummary()}
            </Text>
          </View>

          <View class="flex-row flex-wrap items-center gap-1.5">
            <If when={current().status !== "completed"}>
              <Button
                size="sm"
                variant="outline"
                pending={props.running}
                onPress={() => {
                  void props.onRunNow(current()).then(() => loadDetail(current()));
                }}
              >
                Run now
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  void props.onTogglePause(current()).then(() => loadDetail(current()));
                }}
              >
                {current().status === "paused" ? "Resume" : "Pause"}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => props.onEdit(current())}>
                Edit
              </Button>
            </If>
            <Button size="sm" variant="ghost" onPress={() => props.onDelete(current())}>
              Delete
            </Button>
          </View>
        </View>

        <If when={current().targetType === "agent" ? current().targetAgentId : undefined}>
          {(agentId) => (
            <View class="flex-row">
              <Button
                size="sm"
                variant="outline"
                onPress={() => openAgent(agentId(), current().workspaceId)}
              >
                Open target session
              </Button>
            </View>
          )}
        </If>

        <View class="gap-1.5 pt-1">
          <Text class="text-xs font-medium text-muted-foreground">Prompt</Text>
          <Text class="text-sm text-foreground">{current().prompt}</Text>
        </View>

        <Text class="text-xs text-muted-foreground">
          Runs: {finishedCount()} / {runLimitLabel()}
          {current().nextRunAt ? ` · Next trigger: ${formatTriggerTimestamp(current().nextRunAt!)}` : ""}
          {current().expiresAt ? ` · Stop after: ${current().expiresAt}` : ""}
        </Text>
      </View>

      <View class="gap-3">
        <Text class="text-sm font-semibold text-foreground">Run history</Text>

        <If when={errorSig()}>
          {(err) => (
            <View class="flex-row items-center justify-between gap-3 rounded-md border border-destructive bg-card p-3.5">
              <Text class="flex-1 text-xs text-destructive">Unable to load this schedule: {err()}</Text>
              <Button
                size="sm"
                variant="outline"
                onPress={() => {
                  void loadDetail(current());
                }}
              >
                Try again
              </Button>
            </View>
          )}
        </If>

        <If when={loadingSig() && sortedRuns().length === 0}>
          <View class="flex-row items-center gap-2 py-6">
            <Spinner tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">Loading run history…</Text>
          </View>
        </If>

        <If
          when={sortedRuns().length > 0}
          else={
            <If when={!loadingSig() && !errorSig()}>
              <View class="py-6">
                <Text class="text-xs text-muted-foreground">This schedule has not run yet.</Text>
              </View>
            </If>
          }
        >
          <View class="gap-2">
            <Each of={sortedRuns()} key={(r) => r.id}>
              {(run) => {
                const expanded = computed(() => expandedRunIdSig() === run().id);
                const duration = computed(() => formatRunDuration(run()));
                const statusLabel = computed(() =>
                  run().status === "running"
                    ? "Running"
                    : run().status === "failed"
                      ? "Failed"
                      : "Succeeded",
                );
                const statusDot = computed(() =>
                  run().status === "running"
                    ? "bg-warning"
                    : run().status === "failed"
                      ? "bg-destructive"
                      : "bg-success",
                );

                return (
                  <View class="gap-2.5 rounded-lg bg-muted/50 p-4">
                    <SpringPress
                      compact
                      accessibilityLabel={`Toggle run ${run().id} details`}
                      onPress={() =>
                        expandedRunIdSig.set(expanded() ? null : run().id)
                      }
                      class="flex-row items-center justify-between gap-3"
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <View class={`h-2 w-2 rounded-full ${statusDot()}`} />
                        <Text class="text-xs font-semibold text-foreground">{statusLabel()}</Text>
                        <Text class="text-xs text-muted-foreground">
                          {formatTriggerTimestamp(run().startedAt)}
                        </Text>
                        <If when={duration()}>
                          {(d) => (
                            <Text class="text-xs text-muted-foreground">Took {d()}</Text>
                          )}
                        </If>
                      </View>
                      <Text class="text-xs text-muted-foreground">
                        {expanded() ? "Hide" : "Details"}
                      </Text>
                    </SpringPress>

                    <If when={expanded()}>
                      <View class="gap-2.5 pt-1">
                        <Text class="text-xs text-muted-foreground">
                          Scheduled for {formatTriggerTimestamp(run().scheduledFor)}
                        </Text>

                        <If when={run().output}>
                          {(out) => (
                            <View class="gap-1 rounded-md bg-muted p-3">
                              <Text class="text-xs font-medium text-muted-foreground">Output</Text>
                              <Text class="text-xs text-foreground">{out()}</Text>
                            </View>
                          )}
                        </If>

                        <If when={run().error}>
                          {(err) => (
                            <View class="gap-1 rounded-md bg-muted p-3">
                              <Text class="text-xs font-medium text-destructive">Error</Text>
                              <Text class="text-xs text-destructive">{err()}</Text>
                            </View>
                          )}
                        </If>

                        <If when={run().agentId}>
                          {(agentId) => (
                            <View class="flex-row">
                              <Button
                                size="sm"
                                variant="outline"
                                onPress={() => openAgent(agentId(), run().workspaceId)}
                              >
                                Open agent
                              </Button>
                            </View>
                          )}
                        </If>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}

// ============================================================================
// SchedulesView
// ============================================================================

export interface SchedulesViewProps {
  /** Optional workspace scope (when rendered as a workspace `schedule` tab). */
  readonly workspaceId?: string;
  /** Optional initial host filter. */
  readonly initialServerId?: string;
}

/**
 * Global and workspace-scoped recurring agent schedules manager:
 * - Active / Ended filter with pagination
 * - Loading / error / retry / offline states
 * - Run history & detail view with output and open conversation
 * - Full CRUD + Pause/Resume + Run Now
 */
export function SchedulesView(props: SchedulesViewProps) {
  const store = AitStoreContext();
  const client = DaemonClientContext();

  const hostFilterSig = signal<string | "all">(props.initialServerId ?? "all");
  const filterSig = signal<ScheduleListFilter>("active");
  const pageSig = signal(1);
  const formOpenSig = signal(false);
  const editingEntrySig = signal<ScheduleEntry | null>(null);
  const selectedEntryIdSig = signal<string | null>(null);
  const initialTemplateSig = signal<ScheduleTemplateId | null>(null);
  const deleteTargetSig = signal<ScheduleEntry | null>(null);
  const runningIdSig = signal<string | null>(null);
  const actionErrorSig = signal<string | null>(null);

  const effectiveHostIds = computed(() => {
    const filter = hostFilterSig();
    if (filter !== "all") return [filter];
    return store.hosts().map((h) => h.id);
  });

  // A run ends on its own, so the list is read again while it shows (the original: every 5 s).
  const refresh = setInterval(() => {
    for (const id of untracked(effectiveHostIds)) store.reloadResource?.("schedules", id);
  }, 5_000);
  cleanup(() => clearInterval(refresh));

  const loadState = computed(() => {
    const ids = effectiveHostIds();
    if (ids.length === 0) return { status: "ready" as const };
    const states = ids.map((id) => store.resourceState?.("schedules", id));
    const err = states.find((s) => s?.status === "error");
    if (err) return err;
    if (states.every((s) => s?.status === "offline")) return { status: "offline" as const };
    if (states.some((s) => s?.status === "loading")) return { status: "loading" as const };
    return { status: "ready" as const };
  });

  const allHostSchedules = computed(() => {
    const hostId = hostFilterSig();
    const list = store.schedules(hostId === "all" ? undefined : hostId);
    if (props.workspaceId) {
      return list.filter((s) => !s.workspaceId || s.workspaceId === props.workspaceId);
    }
    return list;
  });

  const activeCount = computed(() => filterSchedulesByBucket(allHostSchedules(), "active").length);
  const endedCount = computed(() => filterSchedulesByBucket(allHostSchedules(), "ended").length);

  const filteredSchedules = computed(() =>
    filterSchedulesByBucket(allHostSchedules(), filterSig()),
  );

  const paged = computed(() => paginateSchedules(filteredSchedules(), pageSig(), SCHEDULE_PAGE_SIZE));

  const groupedSchedules = computed(() => {
    const order = filterSig() === "active" ? ACTIVE_GROUP_ORDER : ENDED_GROUP_ORDER;
    return order.map((group) => ({
      ...group,
      entries: paged().items.filter((s) => s.status === group.status),
    }));
  });

  const selectedEntry = computed(() => {
    const id = selectedEntryIdSig();
    if (!id) return null;
    return allHostSchedules().find((s) => s.id === id) ?? null;
  });

  const openNewSchedule = (templateId?: ScheduleTemplateId) => {
    editingEntrySig.set(null);
    initialTemplateSig.set(templateId ?? null);
    formOpenSig.set(true);
  };

  const openEditSchedule = (entry: ScheduleEntry) => {
    editingEntrySig.set(entry);
    initialTemplateSig.set(null);
    formOpenSig.set(true);
  };

  const retryLoad = () => {
    actionErrorSig.set(null);
    for (const id of effectiveHostIds()) {
      store.reloadResource?.("schedules", id);
    }
  };

  const togglePause = async (entry: ScheduleEntry) => {
    actionErrorSig.set(null);
    const pausing = entry.status !== "paused";
    try {
      const saved =
        pausing && client.pauseSchedule
          ? await client.pauseSchedule(entry.serverId, entry.id)
          : !pausing && client.resumeSchedule
            ? await client.resumeSchedule(entry.serverId, entry.id)
            : await client.saveSchedule({ ...entry, status: pausing ? "paused" : "upcoming" });
      if (saved) store.upsertSchedule(saved);
      else store.upsertSchedule({ ...entry, status: pausing ? "paused" : "upcoming" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      actionErrorSig.set(msg);
      notify({
        id: `schedule-action:${entry.id}`,
        source: "schedule",
        level: "error",
        title: `${entry.name || "Schedule"} update failed`,
        body: msg,
        scope: { serverId: entry.serverId, scheduleId: entry.id },
      });
    }
  };

  const runNow = async (entry: ScheduleEntry) => {
    actionErrorSig.set(null);
    runningIdSig.set(entry.id);
    try {
      await client.runScheduleNow(entry.serverId, entry.id);
      store.upsertSchedule({ ...entry, lastRunAt: Date.now() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      actionErrorSig.set(msg);
      notify({
        id: `schedule-action:${entry.id}`,
        source: "schedule",
        level: "error",
        title: `${entry.name || "Schedule"} run failed`,
        body: msg,
        scope: { serverId: entry.serverId, scheduleId: entry.id },
      });
    } finally {
      runningIdSig.set(null);
    }
  };

  const confirmDelete = async (entry: ScheduleEntry) => {
    actionErrorSig.set(null);
    try {
      await client.deleteSchedule(entry.serverId, entry.id);
      store.removeSchedule(entry.id);
      if (selectedEntryIdSig() === entry.id) selectedEntryIdSig.set(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      actionErrorSig.set(msg);
      notify({
        id: `schedule-action:${entry.id}`,
        source: "schedule",
        level: "error",
        title: `Delete ${entry.name || "schedule"} failed`,
        body: msg,
        scope: { serverId: entry.serverId, scheduleId: entry.id },
      });
    }
  };

  const hostNameFor = (serverId: string) =>
    store.hosts().find((h) => h.id === serverId)?.name ?? serverId;

  const workspaceTitleFor = (workspaceId?: string) => {
    if (!workspaceId) return "Any workspace";
    return store.workspaces().find((w) => w.id === workspaceId)?.title ?? workspaceId;
  };
  const scrollBounds = createScrollEdgeBounds();

  return (
    <ReadingCanvas class="relative min-h-0 flex-1">
      <Scroll
        class="flex-1"
        onScroll={scrollBounds.onScroll}
        onLayout={scrollBounds.onLayout}
      >
        <View class="mx-auto w-full max-w-3xl gap-6 p-6">
          <If
            when={selectedEntry()}
            else={
              <View class="gap-6">
                {/* Header */}
                <View class="flex-row flex-wrap items-center justify-between gap-3">
                  <Text class="text-lg font-semibold text-foreground">Schedules</Text>

                  <View class="flex-row items-center gap-2">
                    <View class="w-48">
                      <HostFilter
                        value={hostFilterSig()}
                        onValueChange={(next) => {
                          hostFilterSig.set(next);
                          pageSig.set(1);
                        }}
                      />
                    </View>
                    <Button size="sm" onPress={() => openNewSchedule()}>
                      New schedule
                    </Button>
                  </View>
                </View>

                {/* Built-in Templates Strip */}
                <View class="gap-2.5">
                  <Text class="text-xs font-medium text-muted-foreground">Templates</Text>
                  <View class="flex-row flex-wrap gap-2.5">
                    <Each of={SCHEDULE_TEMPLATES} key={(t) => t.id}>
                      {(tpl) => (
                        <SpringPress
                          compact
                          onPress={() => openNewSchedule(tpl().id)}
                          class="w-48 gap-1 rounded-lg bg-muted/55 p-3.5 hover:bg-ait-hover active:bg-ait-hover"
                        >
                          <Text class="line-clamp-1 text-xs font-semibold text-foreground">
                            {tpl().name}
                          </Text>
                          <Text class="text-xs text-muted-foreground">
                            {formatScheduleCadence(tpl().defaultCadence)}
                          </Text>
                        </SpringPress>
                      )}
                    </Each>
                  </View>
                </View>

                {/* Active / Ended Filter */}
                <View class="flex-row items-center justify-between gap-3 pt-2">
                  <SegmentedControl
                    size="sm"
                    value={filterSig()}
                    onValueChange={(next) => {
                      filterSig.set(next as ScheduleListFilter);
                      pageSig.set(1);
                    }}
                  >
                    <SegmentedControlItem value="active">
                      {`Active (${activeCount()})`}
                    </SegmentedControlItem>
                    <SegmentedControlItem value="ended">
                      {`Ended (${endedCount()})`}
                    </SegmentedControlItem>
                  </SegmentedControl>
                </View>

                <If when={actionErrorSig()}>
                  {(err) => (
                    <View class="rounded-md border border-destructive bg-card p-3">
                      <Text class="text-xs text-destructive">{err()}</Text>
                    </View>
                  )}
                </If>

                {/* Loading / Error / Offline / Empty / List */}
                <If when={loadState().status === "loading" && allHostSchedules().length === 0}>
                  <View class="flex-row items-center justify-center gap-2 py-12">
                    <Spinner tint={token("muted-foreground")} />
                    <Text class="text-sm text-muted-foreground">Loading schedules…</Text>
                  </View>
                </If>

                <If when={loadState().status === "error" && allHostSchedules().length === 0}>
                  <View class="items-center gap-3 py-12">
                    <Text class="text-sm font-medium text-destructive">Unable to load schedules</Text>
                    <If when={loadState().error}>
                      {(msg) => <Text class="text-xs text-muted-foreground">{msg()}</Text>}
                    </If>
                    <Button size="sm" variant="outline" onPress={retryLoad}>
                      Try again
                    </Button>
                  </View>
                </If>

                <If when={loadState().status === "offline" && allHostSchedules().length === 0}>
                  <View class="items-center gap-2 py-12">
                    <Text class="text-sm font-medium text-foreground">Host offline</Text>
                    <Text class="text-xs text-muted-foreground">
                      Connect to this host to view schedules.
                    </Text>
                  </View>
                </If>

                <If
                  when={
                    !(loadState().status === "loading" && allHostSchedules().length === 0) &&
                    !(loadState().status === "error" && allHostSchedules().length === 0) &&
                    !(loadState().status === "offline" && allHostSchedules().length === 0)
                  }
                >
                  <If
                    when={filteredSchedules().length > 0}
                    else={
                      <View class="items-center gap-3 py-12">
                        <Text class="text-sm font-medium text-foreground">
                          {filterSig() === "active" ? "No active schedules" : "No ended schedules"}
                        </Text>
                        <If when={filterSig() === "active"}>
                          <Button size="sm" variant="outline" onPress={() => openNewSchedule()}>
                            New schedule
                          </Button>
                        </If>
                      </View>
                    }
                  >
                    <View class="gap-5">
                      <Each of={groupedSchedules()} key={(g) => g.status}>
                        {(group) => (
                          <If when={group().entries.length > 0}>
                            <View class="gap-2.5">
                              <View class="flex-row items-center gap-2">
                                <View class={`h-2 w-2 rounded-full ${group().dotClass}`} />
                                <Text class="text-xs font-semibold text-muted-foreground">
                                  {group().label} ({group().entries.length})
                                </Text>
                              </View>

                              <View class="gap-2">
                                <Each of={group().entries} key={(s) => s.id}>
                                  {(entry) => (
                                    <View class="gap-3 rounded-lg bg-muted/50 p-5">
                                      <View class="flex-row items-start justify-between gap-3">
                                        <View class="min-w-0 flex-1 gap-1">
                                          <View class="flex-row flex-wrap items-center gap-2">
                                            <Text class="line-clamp-1 text-sm font-semibold text-foreground">
                                              {entry().name}
                                            </Text>
                                            <Badge size="sm" variant="outline">
                                              {formatScheduleCadence(entry().cadence)}
                                            </Badge>
                                            <If when={entry().modelId}>
                                              {(mid) => (
                                                <Badge size="sm" variant="outline">
                                                  {mid()}
                                                </Badge>
                                              )}
                                            </If>
                                          </View>

                                          <Text class="text-xs text-muted-foreground">
                                            {hostNameFor(entry().serverId)} ·{" "}
                                            {workspaceTitleFor(entry().workspaceId)}
                                            {entry().nextRunAt && entry().status === "upcoming"
                                              ? ` · Next ${formatTriggerTimestamp(entry().nextRunAt!)}`
                                              : ""}
                                            {entry().lastRunAt
                                              ? ` · Last ${formatTriggerTimestamp(entry().lastRunAt!)}`
                                              : ""}
                                          </Text>
                                        </View>

                                        <View class="flex-row flex-wrap items-center gap-1.5">
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            onPress={() => selectedEntryIdSig.set(entry().id)}
                                          >
                                            History
                                          </Button>
                                          <If when={entry().status !== "completed"}>
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              pending={runningIdSig() === entry().id}
                                              onPress={() => {
                                                void runNow(entry());
                                              }}
                                            >
                                              Run now
                                            </Button>
                                            <Button
                                              size="sm"
                                              variant="ghost"
                                              onPress={() => {
                                                void togglePause(entry());
                                              }}
                                            >
                                              {entry().status === "paused" ? "Resume" : "Pause"}
                                            </Button>
                                            <Button
                                              size="sm"
                                              variant="ghost"
                                              onPress={() => openEditSchedule(entry())}
                                            >
                                              Edit
                                            </Button>
                                          </If>
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            onPress={() => deleteTargetSig.set(entry())}
                                          >
                                            Delete
                                          </Button>
                                        </View>
                                      </View>

                                      <Text class="text-xs text-foreground">{entry().prompt}</Text>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </View>
                          </If>
                        )}
                      </Each>

                      <If when={paged().pageCount > 1}>
                        <View class="flex-row items-center justify-between gap-3 pt-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={paged().page <= 1}
                            onPress={() => pageSig.set(Math.max(1, paged().page - 1))}
                          >
                            Previous
                          </Button>
                          <Text class="text-xs text-muted-foreground">
                            Page {paged().page} of {paged().pageCount}
                          </Text>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={paged().page >= paged().pageCount}
                            onPress={() =>
                              pageSig.set(Math.min(paged().pageCount, paged().page + 1))
                            }
                          >
                            Next
                          </Button>
                        </View>
                      </If>
                    </View>
                  </If>
                </If>
              </View>
            }
          >
            {(entry) => (
              <ScheduleDetailPanel
                entry={entry()}
                running={runningIdSig() === entry().id}
                onBack={() => selectedEntryIdSig.set(null)}
                onEdit={openEditSchedule}
                onRunNow={runNow}
                onTogglePause={togglePause}
                onDelete={(target) => deleteTargetSig.set(target)}
              />
            )}
          </If>
        </View>
      </Scroll>
      <ScrollEdgeFade edge="top" floating active={!scrollBounds.atTop()} />
      <ScrollEdgeFade edge="bottom" floating active={!scrollBounds.atBottom()} />

      <ScheduleFormSheet
        open={formOpenSig()}
        onOpenChange={(o) => formOpenSig.set(o)}
        initialEntry={editingEntrySig()}
        initialTemplateId={initialTemplateSig()}
        defaultServerId={hostFilterSig() === "all" ? props.initialServerId : hostFilterSig()}
        defaultWorkspaceId={props.workspaceId}
      />

      <AlertDialog
        open={deleteTargetSig() != null}
        onOpenChange={(o) => {
          if (!o) deleteTargetSig.set(null);
        }}
        onAction={(id) => {
          const target = deleteTargetSig();
          if (id === "delete-schedule" && target) {
            void confirmDelete(target);
          }
          deleteTargetSig.set(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete schedule?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTargetSig()
                ? `“${deleteTargetSig()!.name}” will no longer run automatically.`
                : "This schedule will be permanently deleted."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="delete-schedule" role="destructive">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ReadingCanvas>
  );
}

// ============================================================================
// Panel Registration ("schedule")
// ============================================================================

export const schedulePanelRegistration: PanelRegistration<"schedule"> = {
  kind: "schedule",
  allowedZones: ["center", "right", "bottom"],
  singleton: true,
  closable: true,
  title: () => "Schedules",
  render: (ctx) => (
    // Both are empty on the app page, which is not narrowed to a Host or a workspace.
    <SchedulesView initialServerId={ctx.serverId || undefined} workspaceId={ctx.workspaceId || undefined} />
  ),
};
