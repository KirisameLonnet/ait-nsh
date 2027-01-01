import { View } from "nsh";

import type { BoardTask, TaskLane } from "./model";

export const LANE_LABELS: Record<TaskLane, string> = {
  needs_input: "Needs input",
  running: "Running",
  failed: "Failed",
  review: "To review",
  done: "Done",
};

/** A single task reads "Waiting for input" where its lane reads "Needs input". */
export const STATUS_LABELS: Record<TaskLane, string> = {
  ...LANE_LABELS,
  needs_input: "Waiting for input",
};

const DOT_CLASSES: Record<TaskLane, string> = {
  needs_input: "size-2 rounded-full bg-warning",
  running: "size-2 rounded-full bg-info",
  failed: "size-2 rounded-full bg-destructive",
  review: "size-2 rounded-full bg-success",
  done: "size-2 rounded-full bg-muted-foreground",
};

export function TaskDot(props: { readonly lane: TaskLane }) {
  return <View class={DOT_CLASSES[props.lane]} />;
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
