// Host data the core does not push: loaded on first read, again after a change or a reconnect.
// "Not loaded yet", "offline" and "failed" are states of their own, apart from an empty value.

import { signal } from "nsh";

import type { LoadState } from "../contracts/stores";

export interface Loaded<T> {
  value(): T;
  state(): LoadState;
  reload(): Promise<void>;
}

/** The original app's query rules for a read that may not settle at once. */
export interface LoadPolicy<T> {
  /** Tries again after a failed load: 3 times, 1, 2 and 4 seconds apart. */
  readonly retry?: boolean;
  /** Loads again a second later while the answer says the Host is still working on it. */
  readonly pollWhile?: (value: T) => boolean;
}

export type Later = (milliseconds: number, run: () => void) => () => void;

const timer: Later = (milliseconds, run) => {
  const id = setTimeout(run, milliseconds);
  return () => clearTimeout(id);
};

interface Entry extends Loaded<unknown> {
  readonly serverId: string;
  readonly name: string;
}

export function createResources(online: (serverId: string) => boolean, later: Later = timer) {
  const entries = new Map<string, Entry>();
  const registryVersion = signal(0);

  function entry<T>(
    serverId: string,
    name: string,
    empty: T,
    load: () => Promise<T>,
    policy: LoadPolicy<T> = {},
  ): Loaded<T> {
    const id = `${serverId}\n${name}`;
    const found = entries.get(id);
    if (found) return found as unknown as Loaded<T>;
    const value = signal<T>(empty);
    const state = signal<LoadState>({ status: "loading" });
    let running: Promise<void> | undefined;
    let again = false;
    let started = false;
    let failures = 0;
    let cancel: (() => void) | undefined;
    const schedule = (milliseconds: number) => {
      cancel = later(milliseconds, () => void made.reload());
    };
    const run = async (): Promise<void> => {
      do {
        again = false;
        cancel?.();
        if (!online(serverId)) {
          state.set({ status: "offline" });
          return;
        }
        try {
          const next = await load();
          value.set(next);
          state.set({ status: "ready" });
          failures = 0;
          if (policy.pollWhile?.(next)) schedule(1_000);
        } catch (error) {
          state.set({ status: "error", error: error instanceof Error ? error.message : String(error) });
          if (policy.retry && failures < 3) schedule(1_000 * 2 ** failures++);
        }
      } while (again);
    };
    const made: Entry & Loaded<T> = {
      serverId,
      name,
      value: () => value(),
      state: () => state(),
      reload() {
        started = true;
        if (running) {
          again = true;
          return running;
        }
        running = run().finally(() => {
          running = undefined;
        });
        return running;
      },
    };
    entries.set(id, made as unknown as Entry);
    // A read may come from a computation, which must not write.
    queueMicrotask(() => {
      registryVersion.update((v) => v + 1);
      if (!started) void made.reload();
    });
    return made;
  }

  return {
    entry,
    /** Loads again what was read of a Host; `name` limits it to the entries starting with it. */
    reload(serverId: string, name = ""): Promise<void> {
      const pending: Promise<void>[] = [];
      for (const one of entries.values()) {
        if (one.serverId === serverId && one.name.startsWith(name)) pending.push(one.reload());
      }
      return Promise.all(pending).then(() => {});
    },
    /** Loads again a single entry by exact `(serverId, name)`. */
    reloadExact(serverId: string, name: string): Promise<void> {
      const one = entries.get(`${serverId}\n${name}`);
      return one ? one.reload() : Promise.resolve();
    },
    state(serverId: string, name: string): LoadState | undefined {
      registryVersion();
      return entries.get(`${serverId}\n${name}`)?.state();
    },
  };
}
