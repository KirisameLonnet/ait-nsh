// Reads and writes of the panel. A read loads again when its key changes and, with `every`, after
// each answer; a failed refresh keeps the last value on screen. A write runs once.

import { batch, cleanup, computed, effect, signal, untracked } from "nsh";

export interface Query<T> {
  /** `undefined` until the first answer for the current key. */
  data(): T | undefined;
  error(): string | undefined;
  loading(): boolean;
  refetch(): void;
  set(value: T): void;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function query<T>(
  key: () => string | null,
  load: (previous: T | undefined) => Promise<T>,
  every?: (data: T | undefined) => number,
): Query<T> {
  // Answers carry the key they were read for: one of another key is never shown.
  const answer = signal<{ key: string; data?: T; error?: string } | null>(null);
  const again = signal(0);
  const current = computed(key);
  const held = () => {
    const found = answer();
    return found && found.key === current() ? found : undefined;
  };

  effect(() => {
    const now = current();
    again();
    if (now === null) return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const before = untracked(held)?.data;
      try {
        const next = await load(before);
        if (stale) return;
        answer.set({ key: now, data: next });
      } catch (failure) {
        if (stale) return;
        answer.set({ key: now, data: untracked(held)?.data, error: errorText(failure) });
      }
      const wait = every?.(untracked(held)?.data);
      if (wait) timer = setTimeout(() => void run(), wait);
    };
    void untracked(run);
    cleanup(() => {
      stale = true;
      clearTimeout(timer);
    });
  });

  return {
    data: () => held()?.data,
    error: () => held()?.error,
    loading: () => current() !== null && held() === undefined,
    refetch: () => again.update((n) => n + 1),
    set: (value) => {
      const now = untracked(current);
      if (now !== null) answer.set({ key: now, data: value });
    },
  };
}

export interface Action {
  pending(): boolean;
  error(): string | undefined;
  /** Runs `work` unless one is running; resolves true when it succeeded. */
  run(work: () => Promise<unknown>): Promise<boolean>;
  reset(): void;
}

export function action(): Action {
  const pending = signal(false);
  const error = signal<string | undefined>(undefined);
  let running = false;
  return {
    pending: () => pending(),
    error: () => error(),
    async run(work) {
      if (running) return false;
      running = true;
      batch(() => {
        pending.set(true);
        error.set(undefined);
      });
      try {
        await work();
        return true;
      } catch (failure) {
        error.set(errorText(failure));
        return false;
      } finally {
        running = false;
        pending.set(false);
      }
    },
    reset: () => error.set(undefined),
  };
}

/** Whether a Bot request failed with the host's `BotConflict` error. */
export function isBotConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "bot_conflict";
}
