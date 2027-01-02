import { computed, signal, Text, token, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { isMobileLayout, PANE_ROW } from "@/theme";
import {
  ArchiveIcon,
  Button,
  CheckIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  hasProviderIcon,
  Icon,
  MessageSquareIcon,
  PanelsTopLeftIcon,
  PowerIcon,
  ProjectIcon,
  ProviderIcon,
  SpringPress,
} from "@/ui";

import type { TaskOperations } from "./actions";
import {
  IconBot,
  IconBrain,
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMonitor,
  IconOpen,
  IconStop,
  IconSubtasks,
} from "./icons";
import { type BoardTask, taskActions, taskDescendants } from "./model";
import { STATUS_LABELS, TaskDot, taskPlace, taskTitle } from "./status";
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

/** Provider/model, optional thinking effort, and optional branch on one wrapping metadata row. */
export function TaskRuntimeBadges(props: { readonly task: BoardTask }) {
  const modelLabel = () => props.task.modelId || props.task.providerId;
  return (
    <If when={Boolean(modelLabel() || props.task.branch)}>
      <View class="min-w-0 flex-row flex-wrap items-center gap-1.5">
        <If when={Boolean(modelLabel())}>
          <View class="max-w-full flex-row items-center gap-1 rounded-full bg-foreground/6 px-2 py-0.5">
            <If
              when={hasProviderIcon(props.task.providerId)}
              else={<Icon icon={IconBot} size={12} tint={token("muted-foreground")} />}
            >
              <ProviderIcon
                providerId={props.task.providerId}
                size={12}
                tint={String(token("muted-foreground"))}
              />
            </If>
            <Text class="shrink truncate text-xs text-muted-foreground">{modelLabel()}</Text>
            <If when={props.task.thinkingOptionId}>
              {(effort) => (
                <>
                  <Icon icon={IconBrain} size={11} tint={token("muted-foreground")} />
                  <Text class="text-xs text-muted-foreground">{effort()}</Text>
                </>
              )}
            </If>
          </View>
        </If>
        <If when={props.task.branch}>
          {(branch) => (
            <View class="max-w-full flex-row items-center gap-1 rounded-full bg-info/10 px-2 py-0.5">
              <Icon icon={IconBranch} size={11} tint={token("info")} />
              <Text class="shrink truncate text-xs text-info">{branch()}</Text>
            </View>
          )}
        </If>
      </View>
    </If>
  );
}

/**
 * One root task: project/workspace header, status dot and title, provider/branch metadata,
 * inline approvals and stop/review controls, and expandable subtasks.
 */
export function TaskCard(props: TaskCardProps) {
  const store = AitStoreContext();
  const expanded = signal(false);
  const descendants = computed(() => taskDescendants(props.task));
  const allowed = computed(() => taskActions(props.task, props.online));
  const busy = () => props.operations.pending(props.task.key) != null;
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
    [props.task.hostLabel, props.online ? undefined : "Offline"].filter(Boolean).join(" · ");
  const hasInlineActions = () => allowed().stop || allowed().markRead;
  const hasApprovalRow = () => allowed().approve && props.task.permissions.length > 0;

  const inlineActionButtons = () => (
    <View class="flex-row flex-wrap items-center gap-1.5">
      <If when={allowed().stop}>
        <Button
          size="sm"
          variant="secondary"
          icon={IconStop}
          accessibilityLabel="Stop"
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
          accessibilityLabel="Mark as reviewed"
          disabled={busy()}
          onPress={() => void props.operations.run(props.task, "markRead")}
        >
          Mark as reviewed
        </Button>
      </If>
    </View>
  );

  return (
    <View
      class={
        isMobileLayout()
          ? `gap-3 rounded-[20px] p-4 ${props.selected ? PANE_ROW.selected : `bg-card ${PANE_ROW.hover}`}`
          : `gap-2.5 rounded-xl p-3.5 ${props.selected ? PANE_ROW.selected : `bg-muted/45 ${PANE_ROW.hover}`}`
      }
    >
      <ContextMenu>
        <ContextMenuTrigger
          class="gap-1.5"
          accessibilityLabel={`${taskTitle(props.task)}, ${STATUS_LABELS[props.task.state]}`}
          onPress={() => props.onSelect(props.task.key)}
        >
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
            <If when={props.task.observed}>
              <Text class="shrink-0 text-xs text-muted-foreground">Read-only</Text>
            </If>
          </View>

          <View class="flex-row items-start gap-2">
            <View class="mt-0.5">
              <TaskDot lane={props.task.state} live />
            </View>
            <Text class="min-w-0 flex-1 line-clamp-2 text-sm font-medium text-foreground">
              {taskTitle(props.task)}
            </Text>
          </View>

          <TaskRuntimeBadges task={props.task} />

          <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1 pt-0.5">
            <TaskTime task={props.task} now={props.now} />
            <View class="min-w-0 flex-row items-center gap-1">
              <Icon
                icon={IconMonitor}
                size={12}
                tint={token(props.online ? "muted-foreground" : "warning")}
              />
              <Text
                class="min-w-0 truncate text-xs"
                classList={{ "text-warning": !props.online, "text-muted-foreground": props.online }}
              >
                {hostLine()}
              </Text>
            </View>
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
          leadingActions={hasInlineActions() ? inlineActionButtons() : undefined}
          onViewSession={() => props.onOpen(props.task)}
        />
      </If>

      <If when={hasInlineActions() && !hasApprovalRow()}>{inlineActionButtons()}</If>

      <If when={props.operations.error(props.task.key)}>
        {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
      </If>
      <If when={props.task.ownState === "failed" && props.task.detail.lastError}>
        <Text class="line-clamp-3 text-xs text-destructive">{props.task.detail.lastError}</Text>
      </If>

      <If when={props.showSubtasks && descendants().length > 0}>
        <View class="gap-1 pt-0.5">
          <SpringPress
            compact
            class={`flex-row items-center gap-1.5 self-start rounded-md px-1.5 py-1 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
            accessibilityLabel={`${descendants().length} subtasks`}
            onPress={() => expanded.update((value) => !value)}
          >
            <Icon
              icon={expanded() ? IconChevronDown : IconChevronRight}
              size={12}
              tint={token("muted-foreground")}
            />
            <Icon icon={IconSubtasks} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">{`${descendants().length} subtasks`}</Text>
          </SpringPress>
          <If when={expanded()}>
            <View class="gap-0.5 pl-1">
              <Each of={descendants()} key={(child) => child.key}>
                {(child) => (
                  <SpringPress
                    compact
                    class={`flex-row items-center gap-2 rounded-md px-1.5 py-1.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                    accessibilityLabel={`${taskTitle(child())}, ${STATUS_LABELS[child().ownState]}`}
                    onPress={() => props.onSelect(child().key)}
                  >
                    <TaskDot lane={child().ownState} live />
                    <Text class="min-w-0 flex-1 line-clamp-2 text-xs text-foreground">
                      {taskTitle(child())}
                    </Text>
                    <Icon icon={IconOpen} size={12} tint={token("muted-foreground")} />
                  </SpringPress>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
