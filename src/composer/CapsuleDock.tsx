// The capsules above the composer: subagents, queued messages and tasks, in one row that scrolls
// sideways. The panels of subagents and tasks float over the conversation; one is open at a time.

import { computed, linkedSignal, Scroll, Text, token, View } from "nsh";

import { AitStoreContext, type StreamItem } from "@/contracts";
import { createSubagentsDock, flattenSubagents } from "@/subagents";
import { isMobileLayout } from "@/theme";
import {
  CheckIcon,
  Icon,
  ListTodoIcon,
  TrackPill,
} from "@/ui";

import { createQueueDock, type OpenCapsule } from "./QueueDock";

export type TodoItem = Extract<StreamItem, { kind: "todo_list" }>["items"][number];

export function CapsuleDock(props: { agentId: string; todos: readonly TodoItem[] }) {
  const store = AitStoreContext();
  const hasTodos = computed(() => props.todos.length > 0);
  const hasSubagents = computed(
    () => flattenSubagents(store.agentById(props.agentId)?.subagents ?? []).length > 0,
  );
  // Another agent's panels start closed, and a panel whose pill went away does not come back open.
  const open = linkedSignal<OpenCapsule>(() => {
    void props.agentId;
    void hasTodos();
    void hasSubagents();
    return null;
  });
  const toggle = (which: OpenCapsule) => open.update((now) => (now === which ? null : which));
  const subagents = createSubagentsDock({
    agentId: () => props.agentId,
    open: () => open() === "subagents",
    setOpen: (next) => open.set(next ? "subagents" : null),
  });
  const queue = createQueueDock({
    agentId: () => props.agentId,
    open,
    toggle: () => toggle("queue"),
  });
  const done = computed(() => props.todos.filter((t) => t.status === "completed").length);

  return (
    <View class="gap-2" style={{ pointerEvents: "box-none" }}>
      {queue.panel()}
      <Scroll horizontal scrollbar={false} fadingEdgeLength={{ start: 12, end: 20 }} contentClass="flex-row items-center gap-2">
        {subagents.capsule()}
        {queue.capsule()}
        <If when={props.todos.length > 0}>
          <TrackPill
            title="Tasks"
            segments={[{ text: `${done()}/${props.todos.length} tasks` }]}
            accessibilityLabel={`${done()} of ${props.todos.length} tasks`}
            leading={
              <Icon
                icon={ListTodoIcon}
                size={isMobileLayout() ? 14 : 12}
                tint={token("muted-foreground")}
              />
            }
            open={open() === "tasks"}
            onOpenChange={(next) => open.set(next ? "tasks" : null)}
          >
            <TodoList items={props.todos} />
          </TrackPill>
        </If>
      </Scroll>
    </View>
  );
}

/** The agent's latest todo list. */
function TodoList(props: { readonly items: readonly TodoItem[] }) {
  return (
    <View class={isMobileLayout() ? "gap-2 px-1" : "gap-1 px-2 py-1"}>
      <Each of={props.items} key={(item) => item.id}>
        {(item) => (
          <View class="flex-row items-center gap-2 py-0.5">
            <If
              when={item().status === "completed"}
              else={
                <View
                  class={`size-1.5 rounded-full ${
                    item().status === "in_progress" ? "bg-primary" : "bg-muted-foreground/40"
                  }`}
                />
              }
            >
              <Icon icon={CheckIcon} size={12} tint={token("success")} />
            </If>
            <Text
              class={`min-w-0 shrink grow text-xs ${
                item().status === "completed"
                  ? "text-muted-foreground line-through"
                  : "text-foreground"
              }`}
            >
              {item().text}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}
