import { computed, signal, Text, token, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  ArchiveIcon,
  CheckIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Icon,
  IconButton,
  MessageSquareIcon,
  OverflowText,
  PanelsTopLeftIcon,
  PowerIcon,
  ProjectIcon,
  SpringPress,
} from "@/ui";

import type { TaskOperations } from "./actions";
import {
  IconArchive,
  IconCheck,
  IconOpen,
  IconStop,
  IconSubtasks,
} from "./icons";
import { type BoardTask, taskActions, taskDescendants } from "./model";
import { STATUS_LABELS, TaskDot, taskPlace, taskRuntime, taskTitle } from "./status";
import { TaskApprovals } from "./TaskApprovals";
import type { TaskBoardPort } from "./taskboard-port";
import { TaskTime } from "./TaskTime";

export interface TaskCardProps {
  readonly task: BoardTask;
  readonly port: TaskBoardPort;
  readonly operations: TaskOperations;
  readonly online: boolean;
  readonly selected: boolean;
  readonly showSubtasks: boolean;
  /** For "how long ago"; the board refreshes it. */
  readonly now: number;
  readonly onSelect: (key: string) => void;
  readonly onOpen: (task: BoardTask) => void;
  readonly onOpenWorkspace: (task: BoardTask) => void;
}

/**
 * One root task: a single-line title with its state dot, where it runs, and what can be done to
 * it in one press. Pending approvals are shown whole, never summarized.
 */
export function TaskCard(props: TaskCardProps) {
  const store = AitStoreContext();
  const expanded = signal(false);
  const descendants = computed(() => taskDescendants(props.task));
  const allowed = computed(() => taskActions(props.task, props.online));
  const busy = () => props.operations.pending(props.task.key) != null;
  const runtime = () => taskRuntime(props.task);
  const project = computed(() => {
    const ws = store.workspaceById(props.task.workspaceId, props.task.serverId);
    const list = store.projects(props.task.serverId);
    if (ws) {
      const byWs = list.find((p) => p.id === ws.projectId);
      if (byWs && !byWs.superGroup) return byWs;
    }
    const byName = list.find((p) => !p.superGroup && p.name === props.task.projectName);
    return byName ?? null;
  });
  const hostLine = () =>
    [
      props.task.hostLabel,
      props.online ? undefined : "Offline",
      props.task.observed ? "Read-only" : undefined,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <View
      class={
        isMobileLayout()
          ? "gap-3 rounded-[20px] border bg-card p-4"
          : "gap-3 rounded-lg border p-3.5 hover:bg-muted/80"
      }
      classList={{
        "border-primary": props.selected,
        "border-ait-divider": isMobileLayout() && !props.selected,
        "border-transparent": !isMobileLayout() && !props.selected,
        "bg-muted/80": !isMobileLayout() && props.selected,
        "bg-muted/55": !isMobileLayout() && !props.selected,
      }}
    >
      <ContextMenu>
        <ContextMenuTrigger
          class="gap-1.5"
          accessibilityLabel={`${taskTitle(props.task)}, ${STATUS_LABELS[props.task.lane]}`}
          onPress={() => props.onSelect(props.task.key)}
        >
          <View class="flex-row items-center gap-2">
            <TaskDot lane={props.task.lane} />
            <OverflowText
              text={taskTitle(props.task)}
              align="start"
              trigger="hover"
              class="text-sm font-medium text-foreground"
              fadeWidth={16}
              surfaceToken={isMobileLayout() ? "card" : "ait-card-header"}
            />
          </View>
          <View class="min-w-0 flex-row items-center gap-1.5">
            <If when={project()}>
              {(proj) => (
                <ProjectIcon
                  serverId={proj().serverId}
                  projectId={proj().id}
                  name={proj().name}
                  rootPath={proj().rootPath}
                  iconRevision={proj().iconRevision}
                  customIconRevision={proj().customIconRevision}
                  size={14}
                />
              )}
            </If>
            <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {taskPlace(props.task)}
            </Text>
          </View>
          <If when={runtime()}>
            <Text class="truncate text-xs text-muted-foreground">{runtime()}</Text>
          </If>
          <View class="flex-row items-center gap-2">
            <TaskTime task={props.task} now={props.now} />
            <Text
              class="truncate min-w-0 flex-1 text-xs"
              classList={{ "text-warning": !props.online, "text-muted-foreground": props.online }}
            >
              {hostLine()}
            </Text>
          </View>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem icon={MessageSquareIcon} onSelect={() => props.onOpen(props.task)}>
            Open conversation
          </ContextMenuItem>
          <ContextMenuItem
            icon={PanelsTopLeftIcon}
            onSelect={() => props.onOpenWorkspace(props.task)}
          >
            Open workspace
          </ContextMenuItem>
          <If when={allowed().stop || allowed().markRead || allowed().archive}>
            <ContextMenuSeparator />
          </If>
          <If when={allowed().stop}>
            <ContextMenuItem
              icon={PowerIcon}
              destructive
              disabled={busy()}
              onSelect={() => void props.operations.run(props.task, "stop")}
            >
              Stop
            </ContextMenuItem>
          </If>
          <If when={allowed().markRead}>
            <ContextMenuItem
              icon={CheckIcon}
              disabled={busy()}
              onSelect={() => void props.operations.run(props.task, "markRead")}
            >
              Mark as reviewed
            </ContextMenuItem>
          </If>
          <If when={allowed().archive}>
            <ContextMenuItem
              icon={ArchiveIcon}
              disabled={busy()}
              onSelect={() => void props.operations.run(props.task, "archive")}
            >
              Archive
            </ContextMenuItem>
          </If>
        </ContextMenuContent>
      </ContextMenu>

      <If when={allowed().approve}>
        <TaskApprovals
          port={props.port}
          serverId={props.task.serverId}
          agentId={props.task.agentId}
          onViewSession={() => props.onOpen(props.task)}
        />
      </If>

      <If when={props.operations.error(props.task.key)}>
        {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
      </If>
      <If when={props.task.ownLane === "failed" && props.task.detail.lastError}>
        <Text class="line-clamp-3 text-xs text-destructive">{props.task.detail.lastError}</Text>
      </If>

      <View class={isMobileLayout() ? "flex-row items-center gap-2" : "flex-row items-center gap-1"}>
        <If when={props.showSubtasks && descendants().length > 0}>
          <SpringPress
            compact
            class="flex-row items-center gap-1.5 rounded-md px-1.5 py-1"
            accessibilityLabel={`${descendants().length} subtasks`}
            onPress={() => expanded.update((value) => !value)}
          >
            <Icon icon={IconSubtasks} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">{`${descendants().length}`}</Text>
          </SpringPress>
        </If>
        <View class="flex-1" />
        <If when={allowed().stop}>
          <IconButton
            size="sm"
            variant="ghost"
            icon={IconStop}
            accessibilityLabel="Stop"
            disabled={busy()}
            onPress={() => void props.operations.run(props.task, "stop")}
          />
        </If>
        <If when={allowed().markRead}>
          <IconButton
            size="sm"
            variant="ghost"
            icon={IconCheck}
            accessibilityLabel="Mark as reviewed"
            disabled={busy()}
            onPress={() => void props.operations.run(props.task, "markRead")}
          />
        </If>
        <If when={allowed().archive}>
          <IconButton
            size="sm"
            variant="ghost"
            icon={IconArchive}
            accessibilityLabel="Archive"
            disabled={busy()}
            onPress={() => void props.operations.run(props.task, "archive")}
          />
        </If>
        <IconButton
          size="sm"
          variant="ghost"
          icon={IconOpen}
          accessibilityLabel="Open conversation"
          onPress={() => props.onOpen(props.task)}
        />
      </View>

      <If when={props.showSubtasks && expanded() && descendants().length > 0}>
        <View class="gap-1">
          <Each of={descendants()} key={(child) => child.key}>
            {(child) => (
              <SpringPress
                compact
                class="flex-row items-center gap-2 rounded-md py-1.5 pl-2"
                accessibilityLabel={`${taskTitle(child())}, ${STATUS_LABELS[child().ownLane]}`}
                onPress={() => props.onSelect(child().key)}
              >
                <TaskDot lane={child().ownLane} />
                <Text class="truncate min-w-0 flex-1 text-xs text-foreground">
                  {taskTitle(child())}
                </Text>
              </SpringPress>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
