// Temporary screenshot fixture for 200-message chat outline rail visual inspection.

import { FollowController } from "ait-client-core";
import { mount, signal } from "nsh";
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

import { AgentStreamView } from "../AgentStreamView";

initThemeBus(BUILTIN_THEME_PRESETS);

const TOTAL_TURNS = 200;
const TOPICS = [
  "Audit timeline rail magnification curve and verify 140ms ease-out transitions across dense sessions",
  "Investigate detached window scrolling behavior when jumping to early turns in a 200-message thread",
  "Verify overlay backdrop surface rendering and edge clamping near the top and bottom viewport bounds",
  "Check reduced motion behavior so hovered previews stay readable without pill magnification",
  "Confirm backward pagination refreshes the prompt index while streaming assistant deltas do not",
] as const;

function promptText(turn: number): string {
  const topic = TOPICS[(turn - 1) % TOPICS.length]!;
  return `Turn ${turn}: ${topic}`;
}

function makeTurnItems(fromTurn: number, toTurn: number): StreamItem[] {
  const items: StreamItem[] = [];
  for (let turn = fromTurn; turn <= toTurn; turn += 1) {
    const userSeq = turn * 2 - 1;
    const assistantSeq = turn * 2;
    items.push({
      id: `u-${userSeq}`,
      turnId: `t-${turn}`,
      createdAt: 1_760_000_000_000 + userSeq * 60_000,
      seq: userSeq,
      kind: "user_message",
      text: promptText(turn),
    });
    items.push({
      id: `a-${assistantSeq}`,
      turnId: `t-${turn}`,
      createdAt: 1_760_000_000_000 + assistantSeq * 60_000,
      seq: assistantSeq,
      kind: "assistant_message",
      markdown:
        `Completed review for **Turn ${turn}**:\n\n` +
        "- Indexed all 200 prompts from the daemon prompt list without hydrating unloaded windows.\n" +
        "- Kept per-tick signal updates isolated to the active tick and local magnification radius.",
      streaming: false,
      elapsedMs: 1200 + (turn % 5) * 200,
      completedAt: 1_760_000_000_000 + assistantSeq * 60_000 + 1400,
    });
  }
  return items;
}

const ALL_PROMPTS: readonly AgentTimelinePrompt[] = Array.from({ length: TOTAL_TURNS }, (_, i) => {
  const turn = i + 1;
  const seq = turn * 2 - 1;
  return {
    seq,
    timestamp: new Date(1_760_000_000_000 + seq * 60_000).toISOString(),
    preview: promptText(turn),
  };
});

const streamSig = signal<AgentStreamState>({
  tail: makeTurnItems(181, 200),
  head: [],
  epoch: "epoch-shots",
  hasOlder: true,
  hasNewer: false,
  phase: "ready",
});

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
    return { epoch: "epoch-shots", prompts: ALL_PROMPTS };
  },
};

const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) => new FollowController(options),
  session: () => ({ async loadLatest() {} }),
} as unknown as InteractionPort;

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <AgentStreamView agentId="s1/a1" serverId="s1" observed hideHeader />
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
