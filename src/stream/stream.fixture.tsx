// Test entry: one conversation on a mock store whose timeline and Host the test moves.

import { FollowController } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  type AgentStreamState,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type DaemonClientPort,
  InteractionContext,
  type InteractionPort,
  type StreamItem,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Toaster } from "@/ui";

import { AgentStreamView } from "./AgentStreamView";
import { getAgentStreamController } from "./stream-actions";

initThemeBus(BUILTIN_THEME_PRESETS);

const message = (index: number): StreamItem => ({
  kind: "user_message",
  id: `m${index}`,
  createdAt: index,
  turnId: `t${index}`,
  text: `Message ${index}.`,
});
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => message(from + at));

const calls = signal<readonly string[]>([]);
const record = (call: string) => calls.update((all) => [...all, call]);
const ready: AgentStreamState = { tail: range(100, 140), head: [], hasOlder: false, phase: "ready" };
const stream = signal<AgentStreamState>(ready);
const status = signal<"online" | "offline">("online");
let olderFails = false;
let first = 100;
let last = 140;

const base = createMockAitStore();
const store: AitStorePort = {
  ...base,
  streamForAgent: () => stream(),
  pendingPermissions: () => [],
  btwSessions: () => [],
  hostSnapshot: () => ({ serverId: "s1", status: status(), features: {} as never }),
};
const daemon: DaemonClientPort = {
  ...createMockDaemonClient(),
  async loadOlderStream() {
    record("older");
    if (olderFails) {
      stream.update((now) => ({ ...now, error: "lost" }));
      return;
    }
    first -= 20;
    stream.update((now) => ({ ...now, tail: [...range(first, first + 20), ...now.tail] }));
  },
};
const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) => new FollowController(options),
  session: () => ({
    async loadLatest() {
      record("latest");
      stream.set(ready);
    },
  }),
} as unknown as InteractionPort;

const controls: readonly [string, () => void][] = [
  ["add", () => stream.update((now) => ({ ...now, tail: [...now.tail, message(last++)] }))],
  ["has older", () => stream.update((now) => ({ ...now, hasOlder: true }))],
  ["older fails", () => void (olderFails = true)],
  ["loading", () => stream.set({ tail: [], head: [], hasOlder: false, phase: "loading" })],
  ["failed", () => stream.set({ tail: [], head: [], hasOlder: false, phase: "failed", error: "No history" })],
  ["sync failed", () => stream.set({ ...ready, phase: "failed", error: "No history" })],
  ["empty", () => stream.set({ tail: [], head: [], hasOlder: false, phase: "ready" })],
  ["catching up", () => stream.set({ ...ready, phase: "catchingUp" })],
  ["read", () => stream.set(ready)],
  ["offline", () => status.set("offline")],
  ["online", () => status.set("online")],
  ["find", () => getAgentStreamController("s1/a1")?.openFind()],
  ["shrink", () => stream.set({ tail: [message(139)], head: [], hasOlder: false, phase: "ready" })],
];

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <View class="flex-1 flex-col bg-background">
              <View class="flex-row flex-wrap gap-2">
                <Each of={controls} key={([label]) => label}>
                  {(control) => (
                    <View role="button" onPress={() => control()[1]()}>
                      <Text>{control()[0]}</Text>
                    </View>
                  )}
                </Each>
              </View>
              <Text>{`calls ${calls().join(",")}`}</Text>
              <View class="flex-1 min-h-0">
                <AgentStreamView agentId="s1/a1" observed hideHeader />
              </View>
              <Toaster />
            </View>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
