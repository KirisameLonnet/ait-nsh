// Loading and saving as the pages share it: a read has its loading and error states, and a write
// that got no answer is reported as unknown, never sent again.

import { batch, cleanup, computed, effect, signal, untracked } from "nsh";

import { type DaemonConfig, type DaemonConfigPatch, type HostSettingsPort, HostSettingsPortContext } from "@/contracts/host-settings";

export function useHostSettingsPort(): HostSettingsPort {
  const port = HostSettingsPortContext();
  if (!port) throw new Error("HostSettingsPort is not provided");
  return port;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The request may have reached the Host: its result is not known. */
const unanswered = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "core_connection_lost" || code === "core_timeout";
};

export interface Problem {
  readonly title: string;
  readonly message: string;
  /** Whether the Host may have applied the change. */
  readonly unknown: boolean;
}

export const UNKNOWN_RESULT =
  "The connection was lost before the Host answered, so the change may or may not have been applied. Reload to see the current value.";

export interface Writer {
  busy(): boolean;
  problem(): Problem | null;
  clear(): void;
  /** Runs one write; `false` when it did not succeed. A second one waits for the first. */
  run(title: string, write: () => Promise<void>): Promise<boolean>;
}

export function createWriter(): Writer {
  const busy = signal(false);
  const problem = signal<Problem | null>(null);
  return {
    busy: () => busy(),
    problem: () => problem(),
    clear: () => problem.set(null),
    async run(title, write) {
      if (untracked(busy)) return false;
      batch(() => {
        busy.set(true);
        problem.set(null);
      });
      try {
        await write();
        return true;
      } catch (error) {
        const unknown = unanswered(error);
        problem.set({ title, message: unknown ? UNKNOWN_RESULT : message(error), unknown });
        return false;
      } finally {
        busy.set(false);
      }
    },
  };
}

export interface HostData<T> {
  value(): T | undefined;
  set(next: T): void;
  error(): string | null;
  loading(): boolean;
  reload(): Promise<void>;
}

/** Call inside a component. Reads while the Host is online; keeps the last value across a reconnect. */
export function createHostData<T>(
  online: () => boolean,
  load: () => Promise<T>,
): HostData<T> {
  const value = signal<{ at: T } | null>(null);
  const error = signal<string | null>(null);
  const loading = signal(false);
  let latest = 0;
  const reload = async () => {
    const turn = ++latest;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const next = await load();
      if (turn === latest) value.set({ at: next });
    } catch (cause) {
      if (turn === latest) error.set(message(cause));
    } finally {
      if (turn === latest) loading.set(false);
    }
  };
  // The host list changes with every latency sample: read again only when the Host comes back.
  const up = computed(online);
  effect(() => {
    if (up()) untracked(() => void reload());
  });
  cleanup(() => {
    latest += 1;
  });
  return {
    value: () => value()?.at,
    set: (next) => {
      latest += 1;
      batch(() => {
        value.set({ at: next });
        loading.set(false);
        error.set(null);
      });
    },
    error: () => error(),
    loading: () => loading(),
    reload,
  };
}

/** Call inside a component: the Host's configuration and one write at a time on it. */
export function useDaemonConfig(serverId: string) {
  const port = useHostSettingsPort();
  const online = () => port.host(serverId).online;
  const data = createHostData(online, () => port.config(serverId));
  const writer = createWriter();
  const up = computed(online);
  effect(() => {
    if (!up()) return;
    const stop = port.onConfigChanged(serverId, () => void data.reload());
    cleanup(stop);
  });
  return {
    port,
    online,
    config: () => data.value(),
    loading: () => data.loading(),
    error: () => data.error(),
    reload: () => {
      writer.clear();
      return data.reload();
    },
    writer,
    patch: (title: string, patch: DaemonConfigPatch) =>
      writer.run(title, async () => data.set(await port.patchConfig(serverId, patch))),
  };
}

export type HostConfig = ReturnType<typeof useDaemonConfig>;
export type { DaemonConfig };
