import { cleanup, computed, effect, signal, Text } from "nsh";

import { type BoardTask, formatClock, formatElapsed, formatTaskAge } from "./model";

/**
 * A running turn shows when it started and how long it has taken, ticking once a second.
 * Everything else shows how long ago the task last moved.
 */
export function TaskTime(props: { readonly task: BoardTask; readonly now: number }) {
  const started = computed(() =>
    props.task.ownState === "running" ? props.task.detail.turnStartedAt : undefined,
  );
  const tick = signal(Date.now());

  effect(() => {
    if (started() == null) return;
    tick.set(Date.now());
    const timer = setInterval(() => tick.set(Date.now()), 1000);
    cleanup(() => clearInterval(timer));
  });

  const label = () => {
    const start = started();
    return start == null
      ? formatTaskAge(props.task.activityAt, props.now)
      : `${formatClock(start)} · ${formatElapsed(tick() - start)}`;
  };

  return <Text class="text-xs text-muted-foreground">{label()}</Text>;
}
