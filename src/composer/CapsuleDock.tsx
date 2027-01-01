// The capsules above the composer: subagents, queued messages and tasks, in one row that scrolls
// sideways. A capsule's panel opens above the row, one at a time.

import { computed, linkedSignal, Scroll, Text, token, View } from "nsh";

import type { StreamItem } from "@/contracts";
import { createSubagentsDock } from "@/subagents";
import { isMobileLayout } from "@/theme";
import {
  AIT_SPRING_SNAPPY,
  Capsule,
  CheckIcon,
  Icon,
  ListTodoIcon,
  SpringReveal,
} from "@/ui";

import { createQueueDock, type OpenCapsule } from "./QueueDock";

export type TodoItem = Extract<StreamItem, { kind: "todo_list" }>["items"][number];

export function CapsuleDock(props: { agentId: string; todos: readonly TodoItem[] }) {
  // Another agent's panels start closed.
  const open = linkedSignal<OpenCapsule>(() => (props.agentId ? null : null));
  const toggle = (which: OpenCapsule) => open.update((now) => (now === which ? null : which));
  const subagents = createSubagentsDock({
    agentId: () => props.agentId,
    open: () => open() === "subagents",
    toggle: () => toggle("subagents"),
    close: () => open.set(null),
  });
  const queue = createQueueDock({
    agentId: () => props.agentId,
    open,
    toggle: () => toggle("queue"),
  });
  const done = computed(() => props.todos.filter((t) => t.status === "completed").length);

  return (
    <View class="gap-2" style={{ pointerEvents: "box-none" }}>
      {subagents.panel()}
      {queue.panel()}
      <If when={open() === "tasks" && props.todos.length > 0}>
        <SpringReveal from="up" distance={6} spring={AIT_SPRING_SNAPPY}>
          <TodoList items={props.todos} />
        </SpringReveal>
      </If>
      <Scroll horizontal scrollbar={false} fadingEdgeLength={{ start: 12, end: 20 }} contentClass="flex-row items-center gap-2">
        {subagents.capsule()}
        {queue.capsule()}
        <If when={props.todos.length > 0}>
          <Capsule
            label={`${done()}/${props.todos.length} tasks`}
            accessibilityLabel={`${done()} of ${props.todos.length} tasks`}
            leading={
              <Icon
                icon={ListTodoIcon}
                size={isMobileLayout() ? 14 : 12}
                tint={token("muted-foreground")}
              />
            }
            expanded={open() === "tasks"}
            onPress={() => toggle("tasks")}
          />
        </If>
      </Scroll>
    </View>
  );
}

/** The agent's latest todo list. */
function TodoList(props: { readonly items: readonly TodoItem[] }) {
  return (
    <View
      class={
        isMobileLayout()
          ? "gap-2 rounded-2xl bg-ait-card-header px-4 py-3"
          : "gap-1 rounded-xl bg-ait-card-header px-3 py-2"
      }
    >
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
              class={`min-w-0 flex-1 text-xs ${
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
