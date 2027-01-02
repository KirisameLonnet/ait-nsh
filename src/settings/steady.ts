// A connection that drops and comes back within a few seconds is not news. What a page says about
// it changes only once the drop has lasted.

import { cleanup, computed, effect, type Accessor, signal } from "nsh";

export const GRACE_MS = 15_000;

export type Link = "up" | "down" | "unknown";

/** `connected`, except that a drop shows after `GRACE_MS`. `subject` starts over when it changes. */
export function steadyLink(connected: () => boolean, subject: () => unknown = () => null): Accessor<Link> {
  const link = signal<Link>("unknown");
  // By value: a poll that reads the same again must not start the wait over.
  const isUp = computed(connected);
  const about = computed(() => String(subject()));
  let last: unknown;
  effect(() => {
    const next = about();
    const up = isUp();
    const changed = next !== last;
    last = next;
    if (changed) queueMicrotask(() => link.set(up ? "up" : "unknown"));
    else if (up) queueMicrotask(() => link.set("up"));
    if (up) return;
    const timer = setTimeout(() => link.set("down"), GRACE_MS);
    cleanup(() => clearTimeout(timer));
  });
  return link;
}
