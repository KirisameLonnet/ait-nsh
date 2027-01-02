// The agents a view reads: their screen and timeline listeners live as long as a reader does.

import type { AgentScreen, AgentSession, TimelinePatch, TimelineSnapshot } from "ait-client-core";
import { cleanup, type Signal, signal, untracked } from "nsh";

import type { AgentStreamState } from "../contracts/stores";
import { applyTimeline } from "./bind";
import { createStreamProjector } from "./convert/stream";
import type { CorePort } from "./host";
import { splitKey } from "./keys";

function minPatchIndex(patch: TimelinePatch): number {
  let min = Number.POSITIVE_INFINITY;
  for (const op of patch.ops) {
    if (op.index < min) min = op.index;
  }
  return min;
}

const LOADING: AgentStreamState = { tail: [], head: [], hasOlder: false, phase: "loading" };

export function createLiveAgents(core: CorePort) {
  interface Live {
    refs: number;
    session?: AgentSession;
    wantsStream: boolean;
    wantsScreen: boolean;
    stopStream?: () => void;
    stopScreen?: () => void;
    readonly stream: Signal<AgentStreamState>;
    readonly screen: Signal<AgentScreen | null>;
  }
  const agents = new Map<string, Live>();

  function dispose(id: string): void {
    const live = agents.get(id);
    if (!live) return;
    agents.delete(id);
    live.stopStream?.();
    live.stopScreen?.();
    live.session?.dispose();
  }

  // Runs in a microtask: the listeners must not belong to whoever happened to read first.
  function open(id: string, live: Live): void {
    if (agents.get(id) !== live) return;
    if (!live.session) {
      const [serverId, agentId] = splitKey(id);
      try {
        live.session = core.host(serverId).agent(agentId);
      } catch (error) {
        live.stream.set({ ...LOADING, phase: "failed", error: String(error) });
        return;
      }
    }
    const session = live.session;
    if (live.wantsStream && !live.stopStream) {
      let snapshot: TimelineSnapshot = session.timeline();
      const project = createStreamProjector();
      live.stopStream = session.onTimeline((patch) => {
        const next = applyTimeline(snapshot, patch);
        const changedFrom = next ? minPatchIndex(patch) : 0;
        snapshot = next ?? session.timeline();
        live.stream.set(project(snapshot, changedFrom));
      });
      live.stream.set(project(snapshot));
    }
    if (live.wantsScreen && !live.stopScreen) {
      live.stopScreen = session.onScreen((screen) => live.screen.set(screen));
      live.screen.set(session.screen());
    }
  }

  function read(id: string, part: "stream" | "screen"): Live {
    let live = agents.get(id);
    if (!live) {
      live = {
        refs: 0,
        wantsStream: false,
        wantsScreen: false,
        stream: signal<AgentStreamState>(LOADING),
        screen: signal<AgentScreen | null>(null),
      };
      agents.set(id, live);
    }
    const held = live;
    const wanted = part === "stream" ? held.wantsStream : held.wantsScreen;
    if (part === "stream") held.wantsStream = true;
    else held.wantsScreen = true;
    if (!wanted) queueMicrotask(() => open(id, held));
    held.refs += 1;
    cleanup(() => {
      held.refs -= 1;
      // A computation that runs again releases and takes it back at once.
      queueMicrotask(() => {
        if (held.refs === 0 && agents.get(id) === held) dispose(id);
      });
    });
    return held;
  }

  return {
    stream: (id: string): AgentStreamState => read(id, "stream").stream(),
    screen: (id: string): AgentScreen | null => read(id, "screen").screen(),
    /** Drops the agents that left the tree. One not listed yet has a reader waiting for it. */
    prune(gone: ReadonlySet<string>): void {
      for (const id of gone) dispose(id);
    },
    size: () => untracked(() => agents.size),
  };
}
