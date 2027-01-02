// Fixture for interactive Work details UI tests: mode switching, manual expand/collapse retention,
// error/approval visibility invariants, per-session override, and scroll position stability.

import { FollowController } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  type Agent,
  type AgentStreamState,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  InteractionContext,
  type InteractionPort,
  type PermissionRequest,
  type StreamItem,
  WORK_DETAIL_LEVELS,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { TabBarOverflowMenu } from "@/shell/TabMenu";
import { Button } from "@/ui";

import { AgentStreamView } from "./AgentStreamView";
import {
  clearSessionWorkDetailOverrides,
  resolveEffectiveWorkDetailLevel,
  WORK_DETAIL_LABELS,
} from "./work-details";

initThemeBus(BUILTIN_THEME_PRESETS);
clearSessionWorkDetailOverrides();

const AGENT_ID = "s1/a-detail";

const fillerTurns: StreamItem[] = Array.from({ length: 14 }, (_, i) => [
  {
    id: `u-hist-${i}`,
    turnId: `t-hist-${i}`,
    createdAt: i * 100,
    kind: "user_message" as const,
    text: `History prompt ${i}`,
  },
  {
    id: `th-hist-${i}`,
    turnId: `t-hist-${i}`,
    createdAt: i * 100 + 10,
    kind: "thought" as const,
    text: `History thought ${i} first line\nHistory thought ${i} body detail`,
    streaming: false,
    elapsedMs: 500,
  },
  {
    id: `tc-hist-${i}-1`,
    turnId: `t-hist-${i}`,
    createdAt: i * 100 + 20,
    kind: "tool_call" as const,
    source: "agent" as const,
    toolName: "edit",
    status: "done" as const,
    durationMs: 200,
    detail: { kind: "edit" as const, path: `src/hist-${i}.ts` },
  },
  {
    id: `a-hist-${i}`,
    turnId: `t-hist-${i}`,
    createdAt: i * 100 + 50,
    kind: "assistant_message" as const,
    markdown: `History answer ${i}`,
    streaming: false,
    completedAt: i * 100 + 60,
  },
]).flat();

const showcaseTurns: StreamItem[] = [
  // Completed turn with alternating thoughts & tools (should merge into ONE group line)
  {
    id: "u-done",
    turnId: "t-done",
    createdAt: 5000,
    kind: "user_message",
    text: "Refactor authentication and run checks",
  },
  {
    id: "th-done-1",
    turnId: "t-done",
    createdAt: 5010,
    kind: "thought",
    text: "Inspecting auth token refresh flow\nFull completed reasoning body line two",
    streaming: false,
    elapsedMs: 900,
  },
  {
    id: "tc-done-1",
    turnId: "t-done",
    createdAt: 5020,
    kind: "tool_call",
    source: "agent",
    toolName: "edit",
    status: "done",
    durationMs: 300,
    detail: { kind: "edit", path: "src/auth.ts" },
  },
  {
    id: "th-done-2",
    turnId: "t-done",
    createdAt: 5030,
    kind: "thought",
    text: "Updating unit test assertions\nSecond completed thought detail",
    streaming: false,
    elapsedMs: 500,
  },
  {
    id: "tc-done-2",
    turnId: "t-done",
    createdAt: 5040,
    kind: "tool_call",
    source: "agent",
    toolName: "edit",
    status: "done",
    durationMs: 250,
    detail: { kind: "edit", path: "src/auth.test.ts" },
  },
  {
    id: "tc-done-3",
    turnId: "t-done",
    createdAt: 5050,
    kind: "tool_call",
    source: "agent",
    toolName: "bash",
    status: "done",
    durationMs: 1200,
    detail: { kind: "shell", command: "npm run lint" },
  },
  {
    id: "tc-done-4",
    turnId: "t-done",
    createdAt: 5060,
    kind: "tool_call",
    source: "agent",
    toolName: "bash",
    status: "done",
    durationMs: 800,
    detail: { kind: "shell", command: "npm test" },
  },
  {
    id: "a-done",
    turnId: "t-done",
    createdAt: 5100,
    kind: "assistant_message",
    markdown: "Completed auth refactor cleanly.",
    streaming: false,
    completedAt: 5150,
    elapsedMs: 3950,
  },

  // Turn with a failed tool call (error MUST stay visible in every mode)
  {
    id: "u-err",
    turnId: "t-err",
    createdAt: 6000,
    kind: "user_message",
    text: "Run integration suite",
  },
  {
    id: "tc-err-1",
    turnId: "t-err",
    createdAt: 6010,
    kind: "tool_call",
    source: "agent",
    toolName: "read",
    status: "done",
    detail: { kind: "read", path: "src/config.ts", content: "export const port = 3000;" },
  },
  {
    id: "tc-err-2",
    turnId: "t-err",
    createdAt: 6020,
    kind: "tool_call",
    source: "agent",
    toolName: "bash",
    status: "error",
    detail: { kind: "shell", command: "npm run integration", exitCode: 1, output: "ECONNREFUSED" },
  },
  {
    id: "a-err",
    turnId: "t-err",
    createdAt: 6050,
    kind: "assistant_message",
    markdown: "Integration command failed on port check.",
    streaming: false,
    completedAt: 6060,
    outcome: "failed",
  },

  // Active running turn with thought + completed edit + running shell command
  {
    id: "u-live",
    turnId: "t-live",
    createdAt: 7000,
    kind: "user_message",
    text: "Fix port config and re-verify",
  },
  {
    id: "th-live-1",
    turnId: "t-live",
    createdAt: 7010,
    kind: "thought",
    text: "Checking test harness environment\nLive reasoning deep line two",
    streaming: false,
    elapsedMs: 600,
  },
  {
    id: "tc-live-1",
    turnId: "t-live",
    createdAt: 7020,
    kind: "tool_call",
    source: "agent",
    toolName: "edit",
    status: "done",
    durationMs: 200,
    detail: { kind: "edit", path: "src/harness.ts" },
  },
  {
    id: "tc-live-2",
    turnId: "t-live",
    createdAt: 7030,
    kind: "tool_call",
    source: "agent",
    toolName: "bash",
    status: "running",
    detail: { kind: "shell", command: "npm run verify-port" },
  },
];

const useLongFixtureSig = signal(false);
const showPermSig = signal(true);

const streamSig = signal<AgentStreamState>({
  tail: showcaseTurns,
  head: [],
  hasOlder: false,
  phase: "ready",
});

const pendingPermsSig = signal<readonly PermissionRequest[]>([
  {
    id: "perm-1",
    agentId: AGENT_ID,
    kind: "commandExecution",
    title: "Run database seed",
    reason: "Needs approval before modifying test fixtures",
    createdAt: 7040,
    toolDetail: { kind: "shell", command: "npm run seed-db" },
    options: [
      { id: "allow", label: "Allow once", emphasis: "primary", payload: {} },
      { id: "deny", label: "Deny", emphasis: "destructive", payload: {} },
    ],
    phase: "open",
  },
]);

const agent: Agent = {
  id: AGENT_ID,
  serverId: "s1",
  workspaceId: "w1",
  title: "Auth Refactor",
  status: "running",
  providerId: "anthropic",
  modelId: "claude-sonnet-4-6",
  modeId: "review",
  unread: false,
  subagents: [],
  createdAt: 1000,
  updatedAt: 7040,
};

const base = createMockAitStore();
const store: AitStorePort = {
  ...base,
  agentById: (id) => (id === AGENT_ID ? agent : base.agentById(id)),
  streamForAgent: (id) =>
    id === AGENT_ID
      ? {
          ...streamSig(),
          tail: useLongFixtureSig() ? [...fillerTurns, ...showcaseTurns] : showcaseTurns,
        }
      : base.streamForAgent(id),
  pendingPermissions: (id) =>
    id === AGENT_ID && showPermSig() ? pendingPermsSig() : [],
  btwSessions: () => [],
};

const daemon = createMockDaemonClient();
const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) =>
    new FollowController(options),
  session: () => ({ async loadLatest() {} }),
} as unknown as InteractionPort;

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <View class="flex-1 flex-col bg-background">
              <View class="flex-row flex-wrap items-center gap-2 px-3 py-2">
                <Each of={WORK_DETAIL_LEVELS} key={(lvl) => lvl}>
                  {(lvl) => (
                    <Button
                      size="sm"
                      variant={
                        store.settings().toolDetailDensity === lvl() ? "secondary" : "ghost"
                      }
                      onPress={() => store.updateSettings({ toolDetailDensity: lvl() })}
                    >
                      {`Global ${WORK_DETAIL_LABELS[lvl()]}`}
                    </Button>
                  )}
                </Each>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => useLongFixtureSig.update((v) => !v)}
                >
                  Toggle Long
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => showPermSig.update((v) => !v)}
                >
                  Toggle Perm
                </Button>
                <TabBarOverflowMenu
                  agentId={AGENT_ID}
                  onSplitRight={() => {}}
                  onSplitDown={() => {}}
                />
                <Text testID="effective-level">
                  {`effective:${resolveEffectiveWorkDetailLevel(AGENT_ID, store.settings().toolDetailDensity)} global:${store.settings().toolDetailDensity}`}
                </Text>
              </View>
              <View class="min-h-0 flex-1">
                <AgentStreamView agentId={AGENT_ID} observed hideHeader />
              </View>
            </View>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
