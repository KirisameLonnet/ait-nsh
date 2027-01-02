// Headless test fixture for ChatOutlineRail inside AgentStreamView with 200 indexed turns,
// unloaded prompt window jumping, reading position updates, and dynamic width/count toggles.

import { FollowController } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AgentStreamState,
  type AgentTimelinePrompt,
  type AitStorePort,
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

import { AgentStreamView } from "../AgentStreamView";

initThemeBus(BUILTIN_THEME_PRESETS);

const TOTAL_TURNS = 200;

function makeTurnItems(fromTurn: number, toTurn: number): StreamItem[] {
  const items: StreamItem[] = [];
  for (let turn = fromTurn; turn <= toTurn; turn += 1) {
    const userSeq = turn * 2 - 1;
    const assistantSeq = turn * 2;
    items.push({
      id: `u-${userSeq}`,
      turnId: `t-${turn}`,
      createdAt: 1_700_000_000_000 + userSeq * 1000,
      seq: userSeq,
      kind: "user_message",
      text: `Prompt #${turn}: Review timeline rail behavior and edge clamping for long sessions`,
    });
    items.push({
      id: `a-${assistantSeq}`,
      turnId: `t-${turn}`,
      createdAt: 1_700_000_000_000 + assistantSeq * 1000,
      seq: assistantSeq,
      kind: "assistant_message",
      markdown: `Response #${turn}: Verified tick magnification, preview card, and detached jump scrolling.`,
      streaming: false,
    });
  }
  return items;
}

const ALL_PROMPTS: readonly AgentTimelinePrompt[] = Array.from({ length: TOTAL_TURNS }, (_, i) => {
  const turn = i + 1;
  const seq = turn * 2 - 1;
  return {
    seq,
    timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    preview: `Prompt #${turn}: Review timeline rail behavior and edge clamping for long sessions`,
  };
});

const tailReady: AgentStreamState = {
  tail: makeTurnItems(181, 200),
  head: [],
  epoch: "epoch-1",
  hasOlder: true,
  hasNewer: false,
  phase: "ready",
};

const streamSig = signal<AgentStreamState>(tailReady);
const promptsCountSig = signal(TOTAL_TURNS);
const jumpFailsSig = signal(false);
const eventsSig = signal<readonly string[]>([]);
const record = (ev: string) => eventsSig.update((all) => [...all, ev]);

const base = createMockAitStore();
const store: AitStorePort = {
  ...base,
  activeServerId: () => "s1",
  streamForAgent: () => streamSig(),
  pendingPermissions: () => [],
  btwSessions: () => [],
  hostSnapshot: () => ({
    serverId: "s1",
    status: "online",
    features: {
      workspaceNotepad: false,
      hostQueue: false,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: false,
      terminalProfiles: false,
      scripts: false,
      agentTimelinePromptIndex: true,
    },
  }),
};

const daemon: DaemonClientPort = {
  ...createMockDaemonClient(),
  forServer: () => daemon,
  async listAgentTimelinePrompts() {
    queueMicrotask(() => record("list"));
    return {
      epoch: streamSig().epoch ?? "epoch-1",
      prompts: ALL_PROMPTS.slice(0, promptsCountSig()),
    };
  },
  async jumpToTimelinePrompt(_agentId, target) {
    record(`jump:${target.seq}`);
    if (jumpFailsSig()) {
      throw new Error("network error");
    }
    const turn = Math.max(1, Math.min(TOTAL_TURNS, Math.ceil(target.seq / 2)));
    const from = Math.max(1, turn - 10);
    const to = Math.min(TOTAL_TURNS, turn + 10);
    streamSig.set({
      tail: makeTurnItems(from, to),
      head: [],
      epoch: target.epoch,
      hasOlder: from > 1,
      hasNewer: to < TOTAL_TURNS,
      phase: "ready",
    });
    return `u-${target.seq}`;
  },
};

const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) => new FollowController(options),
  session: () => ({
    async loadLatest() {
      record("latest");
      streamSig.set(tailReady);
    },
  }),
} as unknown as InteractionPort;

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <View class="flex-1 flex-col bg-background">
              <View class="flex-row flex-wrap gap-2 px-2 py-1">
                <View
                  role="button"
                  onPress={() => {
                    promptsCountSig.set(1);
                    streamSig.set({
                      tail: makeTurnItems(1, 1),
                      head: [],
                      epoch: "epoch-one",
                      hasOlder: false,
                      hasNewer: false,
                      phase: "ready",
                    });
                  }}
                >
                  <Text>one prompt</Text>
                </View>
                <View
                  role="button"
                  onPress={() => {
                    promptsCountSig.set(TOTAL_TURNS);
                    streamSig.set(tailReady);
                  }}
                >
                  <Text>200 prompts</Text>
                </View>
                <View role="button" onPress={() => store.updateSettings({ chatOutlineEnabled: false })}>
                  <Text>disable outline</Text>
                </View>
                <View role="button" onPress={() => store.updateSettings({ chatOutlineEnabled: true })}>
                  <Text>enable outline</Text>
                </View>
                <View role="button" onPress={() => jumpFailsSig.set(true)}>
                  <Text>fail jump</Text>
                </View>
                <Text testID="outline-events">{eventsSig().join(",")}</Text>
              </View>
              <View class="flex-1 min-h-0">
                <AgentStreamView agentId="s1/a1" serverId="s1" observed hideHeader />
              </View>
              <Toaster />
            </View>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
