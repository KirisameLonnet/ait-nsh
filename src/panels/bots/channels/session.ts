// A Host-side setup session (scan or pairing), polled until it finishes. Leaving a live session
// cancels it, so a later approval on the platform cannot create an account with no channel.

import { cleanup, effect, untracked } from "nsh";

import type { SetupAnswer } from "../port";
import { query } from "../query";

const STATUS_POLL_MS = 3000;

export function useLiveSetup(options: {
  sessionId: () => string | undefined;
  status: (sessionId: string) => Promise<SetupAnswer>;
  cancel: (sessionId: string) => Promise<void>;
  onDone: () => void;
}) {
  const status = query(
    () => options.sessionId() ?? null,
    () => options.status(options.sessionId()!),
    (data) => (data && data.state !== "waiting" ? 0 : STATUS_POLL_MS),
  );
  let live: string | undefined;
  const stop = () => {
    if (live) void options.cancel(live).catch(() => {});
    live = undefined;
  };
  effect(() => {
    live = options.sessionId();
  });
  effect(() => {
    const state = status.data()?.state;
    if (state !== "complete" && state !== "failed") return;
    live = undefined;
    if (state === "complete") untracked(options.onDone);
  });
  cleanup(stop);
  return { status: status.data, error: status.error, retry: status.refetch, stop };
}
