import { View } from "nsh";

import { AlertMark, StatusRing } from "@/ui";

import type { BoardTask, TaskLane, TaskState } from "./model";

export const LANE_LABELS: Record<TaskLane, string> = {
  needs_input: "Needs attention",
  running: "Running",
  review: "To review",
  done: "Done",
};

/** A single task reads "Waiting for input" where its lane reads "Needs attention". */
export const STATUS_LABELS: Record<TaskState, string> = {
  needs_input: "Waiting for input",
  running: "Running",
  failed: "Failed",
  review: "To review",
  done: "Done",
};

const DOT_CLASSES: Record<TaskState, string> = {
  needs_input: "size-2 shrink-0 rounded-full bg-warning",
  running: "size-2 shrink-0 rounded-full bg-info",
  failed: "size-2 shrink-0 rounded-full bg-destructive",
  review: "size-2 shrink-0 rounded-full bg-success",
  done: "size-2 shrink-0 rounded-full bg-muted-foreground opacity-50",
};

export function statusTextClass(state: TaskState): string {
  switch (state) {
    case "needs_input":
      return "text-warning";
    case "failed":
      return "text-destructive";
    case "running":
      return "text-info";
    case "review":
      return "text-success";
    case "done":
      return "text-muted-foreground";
  }
}

/** Static lane dot for headers, or live status glyph (ring for running, alert for input) on rows. */
export function TaskDot(props: { readonly lane: TaskState; readonly live?: boolean }) {
  return (
    <If when={props.live} else={<View class={DOT_CLASSES[props.lane]} />}>
      <View class="size-4 shrink-0 items-center justify-center">
        <If
          when={props.lane === "running"}
          else={
            <If when={props.lane === "needs_input"} else={<View class={DOT_CLASSES[props.lane]} />}>
              <AlertMark />
            </If>
          }
        >
          <StatusRing />
        </If>
      </View>
    </If>
  );
}

export const TITLE_FALLBACK = "New agent";

export function taskTitle(task: BoardTask): string {
  return task.title.trim() || TITLE_FALLBACK;
}

/** `project › workspace`, without saying the same name twice. */
export function taskPlace(task: BoardTask): string {
  return task.workspaceName === task.projectName
    ? task.projectName
    : `${task.projectName} › ${task.workspaceName}`;
}

/** `model · effort · branch`, whichever the task has. */
export function taskRuntime(task: BoardTask): string {
  return [task.modelId || task.providerId, task.thinkingOptionId, task.branch]
    .filter(Boolean)
    .join(" · ");
}
