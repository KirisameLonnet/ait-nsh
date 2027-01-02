import { cleanup, computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";

import { PANE_ROW } from "@/theme";
import {
  Button,
  createScrollEdgeBounds,
  Icon,
  IconButton,
  ScrollEdgeFade,
  Spinner,
  SpringPress,
} from "@/ui";

import type { TaskOperations } from "./actions";
import {
  IconArchive,
  IconCheck,
  IconClose,
  IconMonitor,
  IconOpen,
  IconStop,
  IconSubtasks,
} from "./icons";
import { type BoardTask, taskActions, taskDescendants } from "./model";
import { STATUS_LABELS, statusTextClass, TaskDot, taskPlace, taskTitle } from "./status";
import { TaskApprovals } from "./TaskApprovals";
import type { TaskBoardPort } from "./taskboard-port";
import { TaskRuntimeBadges } from "./TaskCard";

/** How often the latest reply of a running task is read again. */
const REPLY_REFRESH_MS = 15_000;

/**
 * The end of the conversation, read for the selected task only and without marking it read.
 * It is read again when the task changes state, and every 15s while it runs.
 */
function LatestReply(props: {
  readonly port: TaskBoardPort;
  readonly task: BoardTask;
  readonly online: boolean;
}) {
  const reply = signal<string | null>(null);
  const loading = signal(false);
  const failed = signal(false);
  let request = 0;

  const read = async () => {
    const current = ++request;
    loading.set(true);
    try {
      const text = await untracked(() =>
        props.port.latestReply(props.task.serverId, props.task.agentId),
      );
      if (current !== request) return;
      reply.set(text);
      failed.set(false);
    } catch {
      if (current === request) failed.set(true);
    } finally {
      if (current === request) loading.set(false);
    }
  };

  // A new value only when the reply may have changed, so unrelated updates do not re-read it.
  const source = computed(
    () => `${props.task.key}|${props.task.ownState}|${props.online ? "online" : "offline"}`,
  );
  effect(() => {
    void source();
    if (!untracked(() => props.online)) return;
    untracked(() => void read());
    if (untracked(() => props.task.ownState) !== "running") return;
    const timer = setInterval(() => void read(), REPLY_REFRESH_MS);
    cleanup(() => clearInterval(timer));
  });
  cleanup(() => {
    request += 1;
  });

  return (
    <View class="gap-2">
      <Text class="text-sm font-medium text-foreground">Latest reply</Text>
      <If when={loading() && reply() == null && !failed()}>
        <Spinner tint={token("muted-foreground")} size="sm" />
      </If>
      <If when={failed()}>
        <View class="items-start gap-2">
          <Text class="text-xs text-muted-foreground">Could not load the latest reply.</Text>
          <Button size="sm" variant="secondary" disabled={!props.online} onPress={() => void read()}>
            Retry
          </Button>
        </View>
      </If>
      <If when={!failed() && !(loading() && reply() == null)}>
        <Text class="text-sm text-muted-foreground" style={{ userSelect: "text", numberOfLines: 16 }}>
          {reply() || "No recent reply. Open the conversation for the full history."}
        </Text>
      </If>
    </View>
  );
}

export interface TaskDetailProps {
  readonly task: BoardTask;
  readonly parent?: BoardTask;
  readonly port: TaskBoardPort;
  readonly operations: TaskOperations;
  readonly online: boolean;
  /** False inside a sheet, which has its own title and close control. */
  readonly showHeader: boolean;
  readonly now: number;
  readonly onSelect: (key: string) => void;
  readonly onClose: () => void;
  readonly onOpen: (task: BoardTask) => void;
}

/** Everything about the selected task: state, approvals, subtasks, latest reply, actions. */
export function TaskDetail(props: TaskDetailProps) {
  const bounds = createScrollEdgeBounds();
  const descendants = computed(() => taskDescendants(props.task));
  const managedChildren = computed(() => descendants().filter((child) => !child.observed));
  const providerSubagents = computed(() => descendants().filter((child) => child.observed));
  const allowed = computed(() => taskActions(props.task, props.online));
  const busy = () => props.operations.pending(props.task.key) != null;
  const observation = () => {
    const { detail, observed } = props.task;
    if (!observed) return undefined;
    return [
      "Read only",
      detail.observation === "unknown" ? "Awaiting status confirmation" : undefined,
      detail.observationUnavailable ? "Session unavailable" : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  return (
    <View class="min-h-0 flex-1">
      <If when={props.showHeader}>
        <View class="flex-row items-center justify-between px-4 pt-3.5 pb-2">
          <Text class="text-sm font-semibold text-foreground">Task details</Text>
          <IconButton
            size="sm"
            variant="ghost"
            icon={IconClose}
            accessibilityLabel="Close task details"
            onPress={props.onClose}
          />
        </View>
      </If>
      <View class="relative min-h-0 flex-1 overflow-hidden">
        <Scroll
          class="min-h-0 flex-1"
          onScroll={bounds.onScroll}
          onLayout={bounds.onLayout}
        >
          <View class="gap-5 p-4">
            <If when={props.parent}>
              {(parent) => (
                <SpringPress
                  compact
                  class={`flex-row items-center gap-2 self-start rounded-md px-1.5 py-1 ${PANE_ROW.hover}`}
                  accessibilityLabel={`Parent task: ${taskTitle(parent())}`}
                  onPress={() => props.onSelect(parent().key)}
                >
                  <Icon icon={IconSubtasks} size={12} tint={token("muted-foreground")} />
                  <Text class="truncate text-xs text-muted-foreground">{taskTitle(parent())}</Text>
                </SpringPress>
              )}
            </If>

            <View class="gap-2">
              <Text class="text-xs text-muted-foreground">{taskPlace(props.task)}</Text>
              <Text class="text-base font-semibold text-foreground">{taskTitle(props.task)}</Text>
              <View class="flex-row items-center gap-2">
                <TaskDot lane={props.task.ownState} live />
                <Text class={`text-xs font-medium ${statusTextClass(props.task.ownState)}`}>
                  {STATUS_LABELS[props.task.ownState]}
                </Text>
              </View>
              <If when={observation()}>
                {(note) => <Text class="text-xs text-muted-foreground">{note()}</Text>}
              </If>
              <TaskRuntimeBadges task={props.task} />
              <View class="flex-row items-center gap-1.5">
                <Icon
                  icon={IconMonitor}
                  size={12}
                  tint={token(props.online ? "muted-foreground" : "warning")}
                />
                <Text class="text-xs text-muted-foreground">{props.task.hostLabel}</Text>
              </View>
              <If when={!props.online}>
                <Text class="text-xs text-warning">
                  Host disconnected. Reconnect to manage this task.
                </Text>
              </If>
            </View>

            <If when={props.task.detail.lastError}>
              <Text class="text-xs text-destructive" style={{ userSelect: "text" }}>
                {props.task.detail.lastError}
              </Text>
            </If>

            <If when={allowed().approve}>
              <View class="gap-2">
                <If when={props.task.permissions.length > 0}>
                  <Text class="text-sm font-medium text-foreground">Needs your input</Text>
                </If>
                <TaskApprovals
                  port={props.port}
                  serverId={props.task.serverId}
                  agentId={props.task.agentId}
                  onViewSession={() => props.onOpen(props.task)}
                />
              </View>
            </If>

            <If when={managedChildren().length > 0}>
              <View class="gap-1.5">
                <View class="flex-row items-center gap-2">
                  <Icon icon={IconSubtasks} size={14} tint={token("muted-foreground")} />
                  <Text class="text-sm font-medium text-foreground">Subtasks</Text>
                  <Text class="text-xs text-muted-foreground">{`${managedChildren().length}`}</Text>
                </View>
                <Each of={managedChildren()} key={(child) => child.key}>
                  {(child) => (
                    <SpringPress
                      compact
                      class={`flex-row items-center gap-2.5 rounded-lg px-2 py-1.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                      accessibilityLabel={`${taskTitle(child())}, ${STATUS_LABELS[child().state]}`}
                      onPress={() => props.onSelect(child().key)}
                    >
                      <TaskDot lane={child().state} live />
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                        {taskTitle(child())}
                      </Text>
                      <Text class={`shrink-0 text-xs ${statusTextClass(child().state)}`}>
                        {STATUS_LABELS[child().state]}
                      </Text>
                    </SpringPress>
                  )}
                </Each>
              </View>
            </If>

            <If when={providerSubagents().length > 0}>
              <View class="gap-1.5">
                <Text class="text-sm font-medium text-foreground">
                  {`Subagents · ${props.task.providerId}`}
                </Text>
                <Each of={providerSubagents()} key={(child) => child.key}>
                  {(child) => (
                    <SpringPress
                      compact
                      class={`flex-row items-center gap-2.5 rounded-lg px-2 py-1.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                      accessibilityLabel={`${taskTitle(child())}, ${STATUS_LABELS[child().ownState]}`}
                      onPress={() => props.onSelect(child().key)}
                    >
                      <TaskDot lane={child().ownState} live />
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                        {taskTitle(child())}
                      </Text>
                      <Text class={`shrink-0 text-xs ${statusTextClass(child().ownState)}`}>
                        {STATUS_LABELS[child().ownState]}
                      </Text>
                    </SpringPress>
                  )}
                </Each>
              </View>
            </If>

            <LatestReply port={props.port} task={props.task} online={props.online} />
          </View>
        </Scroll>
        <ScrollEdgeFade edge="top" floating active={!bounds.atTop()} />
        <ScrollEdgeFade edge="bottom" floating active={!bounds.atBottom()} />
      </View>

      <View class="gap-2.5 px-4 pt-3 pb-4">
        <If when={props.operations.error(props.task.key)}>
          {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
        </If>
        <Button icon={IconOpen} onPress={() => props.onOpen(props.task)}>
          Open conversation
        </Button>
        <View class="flex-row flex-wrap items-center justify-center gap-2">
          <If when={allowed().stop}>
            <Button
              size="sm"
              variant="secondary"
              icon={IconStop}
              disabled={busy()}
              onPress={() => void props.operations.run(props.task, "stop")}
            >
              Stop
            </Button>
          </If>
          <If when={allowed().markRead}>
            <Button
              size="sm"
              variant="secondary"
              icon={IconCheck}
              disabled={busy()}
              onPress={() => void props.operations.run(props.task, "markRead")}
            >
              Mark as reviewed
            </Button>
          </If>
          <Button
            size="sm"
            variant="ghost"
            icon={IconArchive}
            disabled={busy() || !allowed().archive}
            onPress={() => void props.operations.run(props.task, "archive")}
          >
            Archive
          </Button>
        </View>
      </View>
    </View>
  );
}
