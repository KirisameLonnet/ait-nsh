// Virtual-clock test fixture for message-stream motion Items 2, 3, 4 & 5:
//   - Item 2: Row/step entrance & streaming segment reveal (no per-token layout animation)
//   - Item 3: Two-phase disclosure expand/collapse, mid-flight reversal, focus guard,
//             mode-switch snap, and synchronized scroll-follow shrink
//   - Item 4: Single stable WorkingDot footer + smooth downward glide
//   - Item 5: Reduced motion direct settle

import { FollowController } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type Agent,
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

import { ListChevronsDownUpIcon } from "@/ui";

import { AgentStreamView } from "./AgentStreamView";
import {
  createDisclosureMotion,
  type DisclosureMotionState,
} from "./stream-disclosure-motion";
import {
  createStreamMotionCoordinator,
  resetStreamEntranceMemory,
  StreamMotionContext,
  StreamingTextReveal,
  StreamRowEnter,
} from "./stream-enter-motion";
import { createStreamFollowMotion } from "./stream-follow-motion";
import { ToolCallRow, TraceQuietRow } from "./tools";
import { TurnChangesCard } from "./TurnChangesFooter";

initThemeBus(BUILTIN_THEME_PRESETS);
resetStreamEntranceMemory();

// ============================================================================
// Part A: Direct Native AnimationGraph Probes (Items 2, 3, 4)
// ============================================================================

const probeCoord = createStreamMotionCoordinator(() => "probe-agent");
const initRow: StreamItem = {
  kind: "user_message",
  id: "row-init-0",
  createdAt: 1,
  turnId: "t0",
  text: "Initial row",
};
probeCoord.entrance.syncRows([{ kind: "item", id: "row-init-0", turnId: "t0", item: initRow }], {
  phase: "ready",
});

const probeRowIdSig = signal("row-init-0");
const probeStreamingSig = signal(true);
const probeMarkdownSig = signal("First paragraph opening words");

const discDesiredOpenSig = signal(false);
const discModeSig = signal<"standard" | "compact">("standard");

const probeFollow = createStreamFollowMotion();
probeFollow.snap();

let readRowState = async () => ({ opacity: 1, translateY: 0 });
let readVeilOpacity = async () => 0;

const rowReadoutSig = signal("row:1.00:0.00");
const veilReadoutSig = signal("veil:0.00");
const discReadoutSig = signal("disc:0.00:false:false:false:false");
const shrinkReadoutSig = signal("shrink:0.00");
const dotReadoutSig = signal("dot:0.00");
const compactReadoutSig = signal("compact:0.00:false");
const toolCardReadoutSig = signal("toolcard:0.00:false");
const changesReadoutSig = signal("changes:0.00:false");

const compactOpenSig = signal(false);
const toolCardOpenSig = signal(false);

let compactProbe: DisclosureMotionState | null = null;
let toolCardProbe: DisclosureMotionState | null = null;
let changesProbe: DisclosureMotionState | null = null;

const sampleToolItem: Extract<StreamItem, { kind: "tool_call" }> = {
  kind: "tool_call",
  id: "probe-tool-1",
  createdAt: 1000,
  turnId: "probe-t",
  source: "agent",
  toolName: "shell",
  status: "done",
  durationMs: 320,
  summary: "nsh test src/stream",
  detail: { kind: "shell", command: "nsh test src/stream", output: "83 passed" },
};

const sampleChanges = {
  turnId: "probe-t-changes",
  totalAdditions: 18,
  totalDeletions: 3,
  checkpointAvailable: false,
  files: [{ path: "src/stream/ThinkingTrace.tsx", status: "modified" as const, additions: 18, deletions: 3 }],
};

function ProbeHarness() {
  return (
    <StreamMotionContext.Provider value={probeCoord}>
      <ProbeHarnessInner />
    </StreamMotionContext.Provider>
  );
}

function ProbeHarnessInner() {
  const disc = createDisclosureMotion({
    open: () => discDesiredOpenSig(),
    reveal: () => true,
    modeKey: () => discModeSig(),
    protectFocus: () => true,
    onOpenChange: (next) => discDesiredOpenSig.set(next),
  });

  function refreshReadouts() {
    const boxOpen = disc.boxOpen();
    const effectiveOpen = disc.effectiveOpen();
    const heldByFocus = disc.heldByFocus();
    const collapsing = probeCoord.isDisclosureCollapsing();
    void Promise.all([
      readRowState(),
      readVeilOpacity(),
      disc.contentOpacity.getValue(),
      probeCoord.readWorkingGlideY(),
      probeFollow.readShiftY(),
      compactProbe ? compactProbe.contentOpacity.getValue() : Promise.resolve(0),
      toolCardProbe ? toolCardProbe.contentOpacity.getValue() : Promise.resolve(0),
      changesProbe ? changesProbe.contentOpacity.getValue() : Promise.resolve(0),
    ]).then(([r, veil, discOp, dot, shrink, compOp, tcOp, chOp]) => {
      rowReadoutSig.set(`row:${r.opacity.toFixed(2)}:${r.translateY.toFixed(2)}`);
      veilReadoutSig.set(`veil:${veil.toFixed(2)}`);
      discReadoutSig.set(
        `disc:${discOp.toFixed(2)}:${boxOpen}:${effectiveOpen}:${heldByFocus}:${collapsing}`,
      );
      dotReadoutSig.set(`dot:${dot.toFixed(2)}`);
      shrinkReadoutSig.set(`shrink:${shrink.toFixed(2)}`);
      compactReadoutSig.set(`compact:${compOp.toFixed(2)}:${compactProbe?.boxOpen() ?? false}`);
      toolCardReadoutSig.set(`toolcard:${tcOp.toFixed(2)}:${toolCardProbe?.boxOpen() ?? false}`);
      changesReadoutSig.set(`changes:${chOp.toFixed(2)}:${changesProbe?.boxOpen() ?? false}`);
    });
  }

  return (
    <View class="gap-1 p-2">
      <View class="flex-row flex-wrap gap-1">
        <View
          role="button"
          onPress={() => {
            const liveItem: StreamItem = {
              kind: "user_message",
              id: "row-live-1",
              createdAt: 2,
              turnId: "t1",
              text: "Live row",
            };
            probeCoord.entrance.syncRows(
              [
                { kind: "item", id: "row-init-0", turnId: "t0", item: initRow },
                { kind: "item", id: "row-live-1", turnId: "t1", item: liveItem },
              ],
              { phase: "ready" },
            );
            probeRowIdSig.set("row-live-1");
            refreshReadouts();
          }}
        >
          <Text>Row Append Live</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            probeRowIdSig.set("row-init-0");
            refreshReadouts();
          }}
        >
          <Text>Row Recycle Seen</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            probeMarkdownSig.update((s) => `${s} extra token`);
            refreshReadouts();
          }}
        >
          <Text>Stream Token</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            probeMarkdownSig.update((s) => `${s}\n\nSecond paragraph streaming softly.`);
            refreshReadouts();
          }}
        >
          <Text>Stream Paragraph</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            discDesiredOpenSig.set(true);
            refreshReadouts();
          }}
        >
          <Text>Disc Open</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            discDesiredOpenSig.set(false);
            refreshReadouts();
          }}
        >
          <Text>Disc AutoClose</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            disc.handleTriggerChange();
            refreshReadouts();
          }}
        >
          <Text>Disc Trigger</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            disc.handleFocusIn();
            refreshReadouts();
          }}
        >
          <Text>Disc FocusIn</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            disc.handleFocusOut();
            refreshReadouts();
          }}
        >
          <Text>Disc FocusOut</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            discModeSig.update((m) => (m === "standard" ? "compact" : "standard"));
            discDesiredOpenSig.set(false);
            refreshReadouts();
          }}
        >
          <Text>Disc ModeSnap</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            probeFollow.followShrink(120, 880, 600, undefined);
            refreshReadouts();
          }}
        >
          <Text>Shrink Trigger</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            probeCoord.nudgeWorkingFooter(48);
            refreshReadouts();
          }}
        >
          <Text>Dot Nudge</Text>
        </View>
        <View role="button" onPress={refreshReadouts}>
          <Text>Read Probes</Text>
        </View>
      </View>

      <View class="flex-row flex-wrap gap-2">
        <Text>{rowReadoutSig()}</Text>
        <Text>{veilReadoutSig()}</Text>
        <Text>{discReadoutSig()}</Text>
        <Text>{shrinkReadoutSig()}</Text>
        <Text>{dotReadoutSig()}</Text>
        <Text>{compactReadoutSig()}</Text>
        <Text>{toolCardReadoutSig()}</Text>
        <Text>{changesReadoutSig()}</Text>
      </View>

      <StreamRowEnter
        rowId={probeRowIdSig()}
        onDebugProbe={(read) => {
          readRowState = read;
        }}
      >
        <Text>{`RowBody:${probeRowIdSig()}`}</Text>
      </StreamRowEnter>

      <StreamingTextReveal
        streaming={probeStreamingSig()}
        markdown={probeMarkdownSig()}
        onDebugProbe={(read) => {
          readVeilOpacity = read;
        }}
      >
        <Text>{probeMarkdownSig()}</Text>
      </StreamingTextReveal>

      <TraceQuietRow
        testID="probe-compaction"
        icon={ListChevronsDownUpIcon}
        title="Context compacted"
        detail="42K → 12K tokens"
        expandable
        open={compactOpenSig()}
        onOpenChange={(o) => compactOpenSig.set(o)}
        onMotionProbe={(m) => {
          compactProbe = m;
        }}
      >
        <Text>Compacted probe summary body</Text>
      </TraceQuietRow>

      <ToolCallRow
        testID="probe-tool-row"
        tool={sampleToolItem}
        agentId="agent-e2e"
        dense
        open={toolCardOpenSig()}
        onOpenChange={(o) => toolCardOpenSig.set(o)}
        onMotionProbe={(m) => {
          toolCardProbe = m;
        }}
      />

      <View testID="probe-changes-wrap">
        <TurnChangesCard
          agentId="agent-e2e"
          changes={sampleChanges}
          onMotionProbe={(m) => {
            changesProbe = m;
          }}
        />
      </View>
    </View>
  );
}

// ============================================================================
// Part B: End-to-End Real AgentStreamView (Detailed active -> completed,
//         TurnChangesCard, live rows, loadOlder, WorkingDot footer)
// ============================================================================

const e2eAgentStatusSig = signal<Agent["status"]>("running");
let liveSeq = 1;

const initialE2eItems: StreamItem[] = [
  {
    kind: "user_message",
    id: "e2e-u0",
    createdAt: 1000,
    turnId: "e2e-t0",
    text: "Refactor the parser and run tests.",
  },
  {
    kind: "assistant_message",
    id: "e2e-a0",
    createdAt: 1200,
    turnId: "e2e-t0",
    markdown: "Completed the initial parser cleanup.",
    streaming: false,
    elapsedMs: 1400,
    completedAt: 2600,
    outcome: "completed",
    changes: {
      turnId: "e2e-t0",
      totalAdditions: 12,
      totalDeletions: 4,
      checkpointAvailable: false,
      files: [{ path: "src/parser.ts", status: "modified", additions: 12, deletions: 4 }],
    },
  },
  {
    kind: "user_message",
    id: "e2e-u1",
    createdAt: 3000,
    turnId: "e2e-t1",
    text: "Now verify the build pipeline.",
  },
  {
    kind: "thought",
    id: "e2e-th1",
    createdAt: 3100,
    turnId: "e2e-t1",
    text: "Checking build steps carefully.\nSecond line of active reasoning.",
    streaming: true,
    elapsedMs: 800,
  },
  {
    kind: "tool_call",
    id: "e2e-tc1",
    createdAt: 3200,
    turnId: "e2e-t1",
    source: "agent",
    toolName: "shell",
    status: "running",
    summary: "Ran npm run check",
    detail: { kind: "shell", command: "npm run check", output: "All checks passed." },
  },
];

const e2eStreamSig = signal<AgentStreamState>({
  tail: initialE2eItems,
  head: [],
  hasOlder: true,
  phase: "ready",
  runningTurnIds: ["e2e-t1"],
});

const baseStore = createMockAitStore();
const store: AitStorePort = {
  ...baseStore,
  settings: () => ({
    ...baseStore.settings(),
    toolDetailDensity: "detailed",
  }),
  agentById: (id) =>
    id === "agent-e2e"
      ? {
          id: "agent-e2e",
          serverId: "s1",
          workspaceId: "w1",
          title: "Stream Motion Test",
          providerId: "claude",
          modelId: "claude-sonnet",
          modeId: "default",
          unread: false,
          subagents: [],
          status: e2eAgentStatusSig(),
          createdAt: 1000,
          updatedAt: 3200,
        }
      : baseStore.agentById(id),
  streamForAgent: () => e2eStreamSig(),
  pendingPermissions: () => [],
  btwSessions: () => [],
  hostSnapshot: () => ({ serverId: "s1", status: "online", features: {} as never }),
};

const baseDaemon = createMockDaemonClient();
const daemon = {
  ...baseDaemon,
  loadOlderStream: async (_agentId: string) => {
    const older: StreamItem[] = [
      {
        kind: "user_message",
        id: "e2e-old-1",
        createdAt: 100,
        turnId: "e2e-told",
        text: "Earlier history prompt.",
      },
      {
        kind: "assistant_message",
        id: "e2e-old-2",
        createdAt: 200,
        turnId: "e2e-told",
        markdown: "Earlier history reply.",
        streaming: false,
      },
    ];
    e2eStreamSig.update((s) => ({
      ...s,
      tail: [...older, ...s.tail],
      hasOlder: false,
    }));
  },
};

const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) => new FollowController(options),
  session: () => ({
    async loadLatest() {
      e2eStreamSig.set({
        tail: initialE2eItems,
        head: [],
        hasOlder: true,
        phase: "ready",
        runningTurnIds: ["e2e-t1"],
      });
    },
  }),
} as unknown as InteractionPort;

function App() {
  return (
    <Window id="main" title="Stream Motion Items 2-4 Test">
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <View class="flex-1 bg-background">
              <ProbeHarness />
              <View class="flex-row gap-2 px-2 py-1">
                <View
                  role="button"
                  onPress={() => {
                    const n = liveSeq++;
                    e2eStreamSig.update((s) => ({
                      ...s,
                      tail: [
                        ...s.tail,
                        {
                          kind: "tool_call",
                          id: `e2e-tc-live-${n}`,
                          createdAt: 3300 + n * 50,
                          turnId: "e2e-t1",
                          source: "agent",
                          toolName: "edit",
                          status: "done",
                          summary: `Edited file-${n}.ts`,
                          detail: { kind: "edit", path: `src/file-${n}.ts` },
                        },
                      ],
                    }));
                  }}
                >
                  <Text>E2E Append Step</Text>
                </View>
                <View
                  role="button"
                  onPress={() => {
                    const n = liveSeq++;
                    e2eStreamSig.update((s) => ({
                      ...s,
                      tail: [
                        ...s.tail,
                        {
                          kind: "assistant_message",
                          id: `e2e-msg-live-${n}`,
                          createdAt: 3500 + n * 50,
                          turnId: "e2e-t1",
                          markdown: `Live assistant update #${n}`,
                          streaming: true,
                        },
                      ],
                    }));
                  }}
                >
                  <Text>E2E Append Row</Text>
                </View>
                <View
                  role="button"
                  onPress={() => {
                    e2eAgentStatusSig.set("idle");
                    e2eStreamSig.update((s) => ({
                      ...s,
                      runningTurnIds: [],
                      tail: s.tail.map((item) => {
                        if (item.kind === "thought") return { ...item, streaming: false };
                        if (item.kind === "tool_call") return { ...item, status: "done" };
                        if (item.kind === "assistant_message") {
                          return {
                            ...item,
                            streaming: false,
                            elapsedMs: 1800,
                            completedAt: 4800,
                            outcome: "completed",
                          };
                        }
                        return item;
                      }),
                    }));
                  }}
                >
                  <Text>E2E Finish Turn</Text>
                </View>
                <View
                  role="button"
                  onPress={() => {
                    // User interjects while turn `e2e-t1` is still running: `e2e-t1` commands
                    // must remain flat and NOT auto-collapse until the turn truly finishes.
                    e2eStreamSig.update((s) => ({
                      ...s,
                      runningTurnIds: ["e2e-t1", "e2e-t2"],
                      tail: [
                        ...s.tail,
                        {
                          kind: "user_message",
                          id: "e2e-steer-u2",
                          createdAt: 3600,
                          turnId: "e2e-t2",
                          text: "Also check the dark theme contrast.",
                        },
                        {
                          kind: "tool_call",
                          id: "e2e-tc-steer-2",
                          createdAt: 3650,
                          turnId: "e2e-t2",
                          source: "agent",
                          toolName: "shell",
                          status: "running",
                          summary: "nsh test src/stream/tools",
                          detail: { kind: "shell", command: "nsh test src/stream/tools", output: "" },
                        },
                      ],
                    }));
                  }}
                >
                  <Text>E2E Steer User</Text>
                </View>
                <View
                  role="button"
                  onPress={() => {
                    e2eStreamSig.update((s) => ({
                      ...s,
                      tail: [
                        ...s.tail,
                        {
                          kind: "compaction",
                          id: "e2e-comp-live",
                          createdAt: 3700,
                          turnId: "e2e-t1",
                          status: "completed",
                          trigger: "auto",
                          tokensBefore: 64_000,
                          tokensAfter: 18_000,
                          summary: "Compacted earlier turns cleanly.",
                        },
                        {
                          kind: "turn_changes",
                          id: "e2e-changes-live",
                          createdAt: 3750,
                          turnId: "e2e-t1",
                          changes: {
                            turnId: "e2e-t1",
                            totalAdditions: 24,
                            totalDeletions: 6,
                            checkpointAvailable: false,
                            files: [
                              {
                                path: "src/stream/stream-disclosure-motion.tsx",
                                status: "modified",
                                additions: 24,
                                deletions: 6,
                              },
                            ],
                          },
                        },
                      ],
                    }));
                  }}
                >
                  <Text>E2E Append Cards</Text>
                </View>
                <View
                  role="button"
                  onPress={() => {
                    void daemon.loadOlderStream("agent-e2e");
                  }}
                >
                  <Text>E2E Load Older</Text>
                </View>
              </View>
              <View class="flex-1 min-h-0">
                <AgentStreamView agentId="agent-e2e" hideHeader />
              </View>
            </View>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    </Window>
  );
}

mount(App);
