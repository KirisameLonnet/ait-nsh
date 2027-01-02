import {
  cleanup,
  computed,
  effect,
  Scroll,
  signal,
  Text,
  token,
  untracked,
  View,
  windowSize,
} from "nsh";

import { AitStoreContext } from "@/contracts";
import { HostFilter } from "@/hosts";
import { setNewWorkspaceOpen } from "@/sidebar";
import { isMobileLayout, PANE_ROW } from "@/theme";
import {
  ActionCluster,
  Button,
  createScrollEdgeBounds,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Icon,
  IconButton,
  ReadingCanvas,
  ScrollEdgeFade,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Spinner,
  SpringPress,
} from "@/ui";

import { createTaskOperations } from "./actions";
import {
  IconClose,
  IconCollapse,
  IconExpand,
  IconPanel,
  IconPlus,
  IconSliders,
  IconSubtasks,
} from "./icons";
import {
  type BoardTask,
  buildTaskBoard,
  filterTaskBoard,
  TASK_LANES,
  taskKey,
  type TaskLane,
  type TaskSort,
} from "./model";
import { LANE_LABELS, TaskDot } from "./status";
import { TaskCard } from "./TaskCard";
import { TaskDetail } from "./TaskDetail";
import { useTaskBoardPort } from "./taskboard-port";

const COMPACT_WIDTH = 820;
const MIN_LANE_WIDTH = 216;
const COLLAPSED_LANE_WIDTH = 40;
const DETAIL_WIDTH = 348;
const LANE_GAP = 16;
const DONE_LANE_PREVIEW_COUNT = 5;
const CLOCK_MS = 30_000;
const ALL = "all";

const SORT_LABELS: Record<TaskSort, string> = {
  recent: "Recently active",
  oldest: "Oldest activity",
};

export interface TaskBoardViewProps {
  /** Called after the board opened a conversation or workspace, so its host can leave. */
  readonly onNavigate?: () => void;
}

/**
 * Every connected host's root tasks in one place, by what they need: columns on a wide window,
 * one lane at a time on a narrow one.
 */
export function TaskBoardView(props: TaskBoardViewProps) {
  const store = AitStoreContext();
  const port = useTaskBoardPort();
  const operations = createTaskOperations(port);

  const width = signal(0);
  const search = signal("");
  const hostId = signal(ALL);
  const projectKey = signal(ALL);
  const sort = signal<TaskSort>("recent");
  const selectedKey = signal<string | null>(null);
  const mobileLane = signal<TaskLane>("needs_input");
  const collapsed = signal<readonly TaskLane[]>([]);
  const filtersOpen = signal(false);
  const showSubtasks = signal(true);
  const doneExpanded = signal(false);
  const now = signal(Date.now());

  effect(() => {
    const timer = setInterval(() => now.set(Date.now()), CLOCK_MS);
    cleanup(() => clearInterval(timer));
  });

  const model = computed(() => buildTaskBoard(port.hosts()));
  const selected = computed(() => {
    const key = selectedKey();
    return key == null ? undefined : model().byKey.get(key);
  });
  const parent = computed(() => {
    const task = selected();
    return task?.parentAgentId
      ? model().byKey.get(taskKey(task.serverId, task.parentAgentId))
      : undefined;
  });

  const selectHost = (id: string) => {
    hostId.set(id);
    projectKey.set(ALL);
  };
  // A host or task that left the board takes its filter or selection with it.
  effect(() => {
    const hosts = port.hosts();
    const current = untracked(() => hostId());
    if (current !== ALL && !hosts.some((host) => host.serverId === current)) selectHost(ALL);
  });
  effect(() => {
    const byKey = model().byKey;
    const key = untracked(() => selectedKey());
    if (key != null && !byKey.has(key)) selectedKey.set(null);
  });

  const projects = computed(() => {
    const options = new Map<string, { key: string; label: string }>();
    const many = port.hosts().length > 1;
    for (const task of model().byKey.values()) {
      if (hostId() !== ALL && task.serverId !== hostId()) continue;
      options.set(task.projectKey, {
        key: task.projectKey,
        label: many ? `${task.projectName} · ${task.hostLabel}` : task.projectName,
      });
    }
    return [...options.values()].sort((a, b) => a.label.localeCompare(b.label));
  });
  const project = computed(() => projects().find((option) => option.key === projectKey()));

  const visible = computed(() =>
    filterTaskBoard(model().roots, {
      hostId: hostId() === ALL ? null : hostId(),
      projectKey: project()?.key ?? null,
      search: search(),
      sort: sort(),
    }),
  );
  const lanes = computed(() => {
    const result: Record<TaskLane, BoardTask[]> = {
      needs_input: [],
      running: [],
      review: [],
      done: [],
    };
    for (const task of visible()) result[task.lane].push(task);
    return result;
  });

  const scope = () =>
    [
      port.hosts().find((host) => host.serverId === hostId())?.label,
      project()?.label,
    ]
      .filter(Boolean)
      .join(" / ");
  const scopeTitle = () => {
    const count = visible().length;
    const noun = count === 1 ? "task" : "tasks";
    return scope() ? `${scope()} ${count} ${noun}` : `Total ${count} ${noun}`;
  };
  const filtered = () => scope() !== "" || sort() !== "recent";

  const offlineHosts = () =>
    port
      .hosts()
      .filter(
        (host) =>
          (hostId() === ALL || host.serverId === hostId()) &&
          !port.online(host.serverId) &&
          !port.connecting(host.serverId),
      );
  const offlineNotice = () =>
    `Unavailable hosts: ${offlineHosts()
      .map((host) => host.label)
      .join(", ")}. Showing last known state.`;
  const allOffline = () =>
    offlineHosts().length > 0 && offlineHosts().length === port.hosts().length;
  const showOfflineBanner = () =>
    offlineHosts().length > 0 && !(model().roots.length === 0 && allOffline());
  const loading = () =>
    model().roots.length === 0 && port.hosts().some((host) => port.connecting(host.serverId));

  // Before the first layout the window is the best guess.
  const boardWidth = () => width() || windowSize().width;
  const compact = () => boardWidth() < COMPACT_WIDTH;
  const expandedCount = () => TASK_LANES.length - collapsed().length;
  const fixedWidth = () =>
    collapsed().length * COLLAPSED_LANE_WIDTH + (TASK_LANES.length + 1) * LANE_GAP;
  const inlineDetail = () =>
    !compact() &&
    boardWidth() >= expandedCount() * MIN_LANE_WIDTH + fixedWidth() + DETAIL_WIDTH;
  const laneWidth = () => {
    const available = boardWidth() - fixedWidth() - (inlineDetail() && selected() ? DETAIL_WIDTH : 0);
    return Math.max(MIN_LANE_WIDTH, Math.floor(available / Math.max(1, expandedCount())));
  };
  const isCollapsed = (lane: TaskLane) => collapsed().includes(lane);
  const toggleLane = (lane: TaskLane) =>
    collapsed.update((current) =>
      current.includes(lane) ? current.filter((item) => item !== lane) : [...current, lane],
    );

  const openConversation = (task: BoardTask) => {
    store.selectWorkspace(task.serverId, task.workspaceId);
    // A provider-native child has no session of its own: it opens through its parent.
    store.openWorkspaceTarget(
      task.observed && task.parentAgentId
        ? {
            kind: "provider_subagent",
            parentAgentId: task.parentAgentId,
            subagentId: task.agentId,
          }
        : { kind: "agent", agentId: task.agentId },
    );
    selectedKey.set(null);
    props.onNavigate?.();
  };
  const openWorkspace = (task: BoardTask) => {
    store.selectWorkspace(task.serverId, task.workspaceId);
    props.onNavigate?.();
  };
  const newTask = () => {
    setNewWorkspaceOpen(true);
    props.onNavigate?.();
  };
  const resetFilters = () => {
    selectHost(ALL);
    sort.set("recent");
    search.set("");
  };

  const searchField = () => (
    <View class="min-w-0 flex-1 flex-row items-center gap-1">
      <View class="min-w-0 flex-1">
        <SearchInput
          size={compact() ? "sm" : "md"}
          accessibilityLabel="Search tasks"
          placeholder="Search tasks, projects or models…"
          value={search()}
          onValueChange={(value) => search.set(value)}
        />
      </View>
      <If when={search() !== ""}>
        <IconButton
          size="sm"
          variant="ghost"
          icon={IconClose}
          accessibilityLabel="Clear search"
          onPress={() => search.set("")}
        />
      </If>
    </View>
  );

  const filterControls = () => (
    <View class="gap-4">
      <If when={port.hosts().length > 1}>
        <HostFilter value={hostId()} onValueChange={selectHost} />
      </If>
      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Project</Text>
        <Select value={projectKey()} onValueChange={(value) => projectKey.set(value ?? ALL)}>
          <SelectTrigger accessibilityLabel="Project">
            <SelectValue placeholder="All projects" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All projects</SelectItem>
            <Each of={projects()} key={(option) => option.key}>
              {(option) => <SelectItem value={option().key}>{option().label}</SelectItem>}
            </Each>
          </SelectContent>
        </Select>
      </View>
      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Sort by</Text>
        <Select value={sort()} onValueChange={(value) => sort.set(value === "oldest" ? "oldest" : "recent")}>
          <SelectTrigger accessibilityLabel="Sort by">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="recent">{SORT_LABELS.recent}</SelectItem>
            <SelectItem value="oldest">{SORT_LABELS.oldest}</SelectItem>
          </SelectContent>
        </Select>
      </View>
      <Button size="sm" variant="ghost" onPress={resetFilters}>
        Reset filters
      </Button>
      <Button onPress={() => filtersOpen.set(false)}>
        {`Show ${visible().length} ${visible().length === 1 ? "task" : "tasks"}`}
      </Button>
    </View>
  );

  const card = (task: () => BoardTask) => (
    <TaskCard
      task={task()}
      port={port}
      operations={operations}
      online={port.online(task().serverId)}
      selected={selectedKey() === task().key}
      showSubtasks={showSubtasks()}
      now={now()}
      onSelect={(key) => selectedKey.set(key)}
      onOpen={openConversation}
      onOpenWorkspace={openWorkspace}
    />
  );

  const laneList = (lane: () => TaskLane) => (
    <LaneScrollList
      lane={lane()}
      compact={compact()}
      tasks={
        lane() === "done" && !doneExpanded()
          ? lanes().done.slice(0, DONE_LANE_PREVIEW_COUNT)
          : lanes()[lane()]
      }
      totalInLane={lanes()[lane()].length}
      hasAnyVisible={visible().length > 0}
      doneExpanded={doneExpanded()}
      onToggleDone={() => doneExpanded.update((open) => !open)}
      renderCard={card}
    />
  );

  const detail = (task: () => BoardTask, showHeader: boolean) => (
    <TaskDetail
      task={task()}
      parent={parent()}
      port={port}
      operations={operations}
      online={port.online(task().serverId)}
      showHeader={showHeader}
      now={now()}
      onSelect={(key) => selectedKey.set(key)}
      onClose={() => selectedKey.set(null)}
      onOpen={openConversation}
    />
  );

  return (
    <ReadingCanvas class="min-h-0 flex-1">
      <View
        class="min-h-0 flex-1 flex-row overflow-hidden"
        onLayout={({ bounds }) => width.set(bounds.size.width)}
      >
        <View class="min-h-0 min-w-0 flex-1 overflow-hidden">
          <View class={isMobileLayout() ? "gap-3 px-4 py-3" : "gap-3 px-5 pt-4 pb-3"}>
            <Text class="text-lg font-semibold text-foreground">Task overview</Text>
            <View class="flex-row items-center gap-2">
              <SpringPress
                compact
                class={`min-w-0 max-w-[220px] flex-row items-center gap-1.5 rounded-md px-2 py-1.5 -ml-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                accessibilityLabel={`${scopeTitle()}, Filters`}
                onPress={() => filtersOpen.set(true)}
              >
                <Text class="truncate text-sm font-medium text-foreground">{scopeTitle()}</Text>
                <Icon
                  icon={IconSliders}
                  size={14}
                  tint={token(filtered() ? "primary" : "muted-foreground")}
                />
              </SpringPress>
              <View class="min-w-0 flex-1 flex-row">
                <If when={!compact()}>{searchField()}</If>
              </View>
              <ActionCluster class="shrink-0">
                <IconButton
                  size={compact() ? "sm" : "md"}
                  variant={showSubtasks() ? "secondary" : "ghost"}
                  icon={IconSubtasks}
                  accessibilityLabel="Show subtasks"
                  onPress={() => showSubtasks.update((value) => !value)}
                />
                <IconButton
                  size={compact() ? "sm" : "md"}
                  variant={selected() ? "secondary" : "ghost"}
                  icon={IconPanel}
                  accessibilityLabel="Task details"
                  disabled={visible().length === 0}
                  onPress={() =>
                    selectedKey.set(selectedKey() != null ? null : (visible()[0]?.key ?? null))
                  }
                />
                <IconButton
                  size={compact() ? "sm" : "md"}
                  variant="ghost"
                  icon={IconPlus}
                  accessibilityLabel="New task"
                  onPress={newTask}
                />
              </ActionCluster>
            </View>
            <If when={compact()}>
              <View class="flex-row">{searchField()}</View>
            </If>
          </View>

          <If when={showOfflineBanner()}>
            <View class="flex-row items-center gap-2 px-5 pb-2">
              <Text class="min-w-0 flex-1 text-xs text-warning">{offlineNotice()}</Text>
              <Button size="sm" variant="ghost" onPress={() => port.refresh()}>
                Retry
              </Button>
            </View>
          </If>

          <If when={loading()}>
            <View class="flex-1 items-center justify-center gap-3 p-6">
              <Spinner tint={token("muted-foreground")} />
              <Text class="text-sm text-muted-foreground">Loading tasks…</Text>
            </View>
          </If>
          <If when={!loading() && model().roots.length === 0}>
            <View class="flex-1 items-center justify-center gap-3 p-6">
              <If
                when={allOffline()}
                else={
                  <>
                    <Text class="text-base font-semibold text-foreground">
                      Your tasks, in one place
                    </Text>
                    <Text class="text-center text-sm text-muted-foreground">
                      Create a task to track progress and respond when an agent needs you.
                    </Text>
                    <Button variant="secondary" icon={IconPlus} onPress={newTask}>
                      New task
                    </Button>
                  </>
                }
              >
                <Text class="text-center text-sm text-warning">{offlineNotice()}</Text>
                <Button variant="secondary" onPress={() => port.refresh()}>
                  Retry
                </Button>
              </If>
            </View>
          </If>

          <If when={model().roots.length > 0}>
            <View class="min-h-0 flex-1 overflow-hidden">
              <If
                when={compact()}
                else={
                  <Scroll horizontal class="min-h-0 flex-1" contentClass="h-full flex-row gap-4 px-5 pt-2 pb-4">
                    <Each of={TASK_LANES} key={(lane) => lane}>
                      {(lane) => (
                        <View
                          class="h-full"
                          style={{
                            width: isCollapsed(lane()) ? COLLAPSED_LANE_WIDTH : laneWidth(),
                          }}
                        >
                          <If
                            when={!isCollapsed(lane())}
                            else={
                              <SpringPress
                                compact
                                class={`relative h-full w-full items-center gap-2 rounded-xl bg-muted/30 pt-3 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                                accessibilityLabel={`Expand ${LANE_LABELS[lane()]}`}
                                onPress={() => toggleLane(lane())}
                              >
                                <TaskDot lane={lane()} />
                                <Icon
                                  icon={IconExpand}
                                  size={14}
                                  tint={token("muted-foreground")}
                                />
                                <Text
                                  class="text-xs font-medium text-muted-foreground"
                                  style={{
                                    position: "absolute",
                                    top: 112,
                                    left: -50,
                                    width: 140,
                                    textAlign: "center",
                                    rotate: "90deg",
                                  }}
                                >
                                  {`${LANE_LABELS[lane()]} ${lanes()[lane()].length}`}
                                </Text>
                              </SpringPress>
                            }
                          >
                            <View class="flex-row items-center gap-2 px-0.5 pt-1 pb-2.5">
                              <TaskDot lane={lane()} />
                              <Text class="text-sm font-semibold text-foreground">
                                {LANE_LABELS[lane()]}
                              </Text>
                              <Text class="flex-1 text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                                {`${lanes()[lane()].length}`}
                              </Text>
                              <IconButton
                                size="sm"
                                variant="ghost"
                                icon={IconCollapse}
                                accessibilityLabel={`Collapse ${LANE_LABELS[lane()]}`}
                                onPress={() => toggleLane(lane())}
                              />
                            </View>
                            {laneList(lane)}
                          </If>
                        </View>
                      )}
                    </Each>
                  </Scroll>
                }
              >
                <View class="min-h-0 flex-1">
                  <Scroll
                    horizontal
                    scrollbar={false}
                    contentClass={
                      isMobileLayout()
                        ? "flex-row gap-2 px-4 py-2"
                        : "flex-row gap-1.5 px-5 pt-0.5 pb-2"
                    }
                  >
                    <Each of={TASK_LANES} key={(lane) => lane}>
                      {(lane) => (
                        <SpringPress
                          compact
                          hitSlop={isMobileLayout() ? 2 : undefined}
                          class={
                            isMobileLayout()
                              ? `min-h-[40px] flex-row items-center gap-2 rounded-full px-3.5 py-2 ${mobileLane() === lane() ? PANE_ROW.selected : PANE_ROW.hover}`
                              : `flex-row items-center gap-1.5 rounded-md px-3 py-2 ${mobileLane() === lane() ? PANE_ROW.selected : PANE_ROW.hover}`
                          }
                          accessibilityLabel={`${LANE_LABELS[lane()]} ${lanes()[lane()].length}`}
                          onPress={() => mobileLane.set(lane())}
                        >
                          <TaskDot lane={lane()} />
                          <Text class="text-xs font-medium text-foreground">
                            {`${LANE_LABELS[lane()]} ${lanes()[lane()].length}`}
                          </Text>
                        </SpringPress>
                      )}
                    </Each>
                  </Scroll>
                  {laneList(mobileLane)}
                </View>
              </If>
            </View>
          </If>
        </View>

        <If when={inlineDetail() && selected()}>
          <View class="relative z-10 bg-muted/35" style={{ width: DETAIL_WIDTH }}>
            <If when={selected()}>{(task) => detail(task, true)}</If>
          </View>
        </If>
      </View>

      <If
        when={compact()}
        else={
          <Dialog open={filtersOpen()} onOpenChange={(open) => filtersOpen.set(open)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Filters</DialogTitle>
              </DialogHeader>
              {filterControls()}
            </DialogContent>
          </Dialog>
        }
      >
        <Sheet open={filtersOpen()} onOpenChange={(open) => filtersOpen.set(open)}>
          <SheetContent side="bottom" scroll>
            <SheetHeader>
              <SheetTitle>Filters</SheetTitle>
            </SheetHeader>
            <View class="px-5 pb-6">{filterControls()}</View>
          </SheetContent>
        </Sheet>
      </If>

      <Sheet
        open={!inlineDetail() && selected() != null}
        onOpenChange={(open) => {
          if (!open) selectedKey.set(null);
        }}
      >
        <SheetContent side={compact() ? "bottom" : "right"}>
          <SheetHeader>
            <SheetTitle>Task details</SheetTitle>
          </SheetHeader>
          <If when={selected()}>{(task) => detail(task, false)}</If>
        </SheetContent>
      </Sheet>
    </ReadingCanvas>
  );
}

function LaneScrollList(props: {
  readonly lane: TaskLane;
  readonly compact: boolean;
  readonly tasks: readonly BoardTask[];
  readonly totalInLane: number;
  readonly hasAnyVisible: boolean;
  readonly doneExpanded: boolean;
  readonly onToggleDone: () => void;
  readonly renderCard: (task: () => BoardTask) => unknown;
}) {
  const bounds = createScrollEdgeBounds();
  return (
    <View class="relative min-h-0 flex-1 overflow-hidden">
      <Scroll
        class="min-h-0 flex-1"
        contentClass={
          isMobileLayout()
            ? "gap-2.5 px-4 pt-1 pb-4"
            : props.compact
              ? "gap-2.5 px-5 pt-1 pb-4"
              : "gap-2.5 py-1"
        }
        onScroll={bounds.onScroll}
        onLayout={bounds.onLayout}
      >
        <Each of={props.tasks} key={(task) => task.key}>
          {(task) => props.renderCard(task) as ReturnType<typeof TaskCard>}
        </Each>
        <If when={props.totalInLane === 0}>
          <View class="items-center p-6">
            <Text class="text-xs text-muted-foreground">
              {props.hasAnyVisible ? "No tasks here" : "No matching tasks"}
            </Text>
          </View>
        </If>
        <If when={props.lane === "done" && props.totalInLane > DONE_LANE_PREVIEW_COUNT}>
          <Button size="sm" variant="ghost" onPress={props.onToggleDone}>
            {props.doneExpanded ? "Show fewer" : `Show all ${props.totalInLane}`}
          </Button>
        </If>
      </Scroll>
      <ScrollEdgeFade edge="top" floating active={!bounds.atTop()} />
      <ScrollEdgeFade edge="bottom" floating active={!bounds.atBottom()} />
    </View>
  );
}
