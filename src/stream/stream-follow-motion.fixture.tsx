// Virtual-clock test fixture for message-stream follow scroll motion (Item 1).

import { FollowController } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AgentStreamState,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  InteractionContext,
  type InteractionPort,
  type StreamItem,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AgentStreamView } from "./AgentStreamView";
import { createStreamFollowMotion } from "./stream-follow-motion";

initThemeBus(BUILTIN_THEME_PRESETS);

function userRow(index: number, prefix = "Message"): StreamItem {
  return {
    kind: "user_message",
    id: `u-${prefix}-${index}`,
    createdAt: index,
    turnId: `t-${prefix}-${index}`,
    text: `${prefix} ${index}.`,
  };
}

function assistantRow(id: string, turnId: string, markdown: string, streaming = false): StreamItem {
  return {
    kind: "assistant_message",
    id,
    createdAt: 10_000,
    turnId,
    markdown,
    streaming,
  };
}

function makeRange(from: number, to: number, prefix = "Message"): StreamItem[] {
  return Array.from({ length: to - from }, (_, i) => userRow(from + i, prefix));
}

const STREAM_CHUNKS = [
  "First paragraph of the streamed assistant answer explaining the layout pipeline.",
  "\n\nSecond paragraph arrives mid-flight while the spring is already gliding upward toward the bottom edge of the viewport.",
  "\n\nThird paragraph keeps extending the same assistant reply so continuous retargeting preserves velocity without restarting.",
  "\n\nFourth paragraph adds more lines:\n- Line one of details\n- Line two of details\n- Line three of details",
] as const;

let nextMsg = 140;
let chunkStep = 0;

const initialItems: StreamItem[] = [
  ...makeRange(100, 139),
  assistantRow("a-live", "t-live", STREAM_CHUNKS[0]),
];

const streamSig = signal<AgentStreamState>({
  tail: initialItems,
  head: [],
  hasOlder: false,
  phase: "ready",
});

const baseStore = createMockAitStore();
const store: AitStorePort = {
  ...baseStore,
  streamForAgent: () => streamSig(),
  pendingPermissions: () => [],
  btwSessions: () => [],
  hostSnapshot: () => ({ serverId: "s1", status: "online", features: {} as never }),
};

const daemon = createMockDaemonClient();
const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) => new FollowController(options),
  session: () => ({
    async loadLatest() {
      streamSig.set({ tail: initialItems, head: [], hasOlder: false, phase: "ready" });
    },
  }),
} as unknown as InteractionPort;

// Native AnimationGraph probe exercising the exact `createStreamFollowMotion` controller
// under the real virtual clock without adding any scaffolding to `AgentStreamView`.
const probeMotion = createStreamFollowMotion();
probeMotion.snap();
let probeEnd = 1000;
const probeReadout = signal("shift:0.00");

function updateProbeReadout() {
  void probeMotion.readShiftY().then((v) => probeReadout.set(`shift:${v.toFixed(2)}`));
}

function appendStreamChunk() {
  chunkStep += 1;
  const extra =
    chunkStep < STREAM_CHUNKS.length
      ? STREAM_CHUNKS[chunkStep]!
      : `\n\nExtra streaming block ${chunkStep} with enough text to wrap across multiple lines cleanly.`;
  streamSig.update((now) => {
    const next = [...now.tail];
    const lastIdx = next.length - 1;
    const last = next[lastIdx];
    if (last && last.kind === "assistant_message" && last.id === "a-live") {
      next[lastIdx] = { ...last, markdown: `${last.markdown}${extra}` };
    } else {
      next.push(assistantRow(`a-live-${chunkStep}`, `t-live-${chunkStep}`, extra));
    }
    return { ...now, tail: next };
  });
}

function addMessageRow() {
  const idx = nextMsg++;
  streamSig.update((now) => ({
    ...now,
    tail: [...now.tail, userRow(idx)],
  }));
}

function loadLongConversation() {
  const items = makeRange(0, 520, "Row");
  streamSig.set({ tail: items, head: [], hasOlder: false, phase: "ready" });
}

const controls: readonly [string, () => void][] = [
  ["stream-chunk", appendStreamChunk],
  ["add-row", addMessageRow],
  ["load-520", loadLongConversation],
  [
    "probe-grow-80",
    () => {
      probeEnd += 80;
      probeMotion.followGrowth(80, probeEnd, 600, undefined);
      updateProbeReadout();
    },
  ],
  [
    "probe-jump-far",
    () => {
      probeEnd = 15_000;
      probeMotion.jumpToBottom(500, probeEnd, 600, undefined);
      updateProbeReadout();
    },
  ],
  [
    "probe-user-up",
    () => {
      probeMotion.onUserScroll(240);
      updateProbeReadout();
    },
  ],
  ["probe-read", updateProbeReadout],
];

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <View class="flex-1 flex-col bg-background">
              <View class="flex-row flex-wrap items-center gap-2 px-2 py-1">
                <Each of={controls} key={([label]) => label}>
                  {(control) => (
                    <View role="button" onPress={() => control()[1]()}>
                      <Text>{control()[0]}</Text>
                    </View>
                  )}
                </Each>
                <View testID="probe-box" style={{ transform: [{ translateY: probeMotion.shiftY }] }}>
                  <Text testID="probe-readout">{probeReadout()}</Text>
                </View>
              </View>
              <View class="flex-1 min-h-0">
                <AgentStreamView agentId="s1/a1" observed hideHeader />
              </View>
            </View>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
