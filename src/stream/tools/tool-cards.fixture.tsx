// Fixture for Items 3 & 4 + vertical rail alignment tests:
// - agent_create card with live store status updates, Markdown prompt, Show more, Raw toggle, and Open action
// - agent_list card with clickable agent rows
// - browser_screenshot card with inline image preview
// - generic third-party MCP card with decomposed nested fields
// - Thought, Compaction, Collapsed Summary, and ToolCallRow aligned on one vertical rail

import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type Agent,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type WorkspaceTabTarget,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { BrainIcon, Button, ListChevronsDownUpIcon } from "@/ui";

import type { ToolCallStreamItem } from "../work-details";
import { ToolCallRow } from "./ToolCallRow";
import { TraceQuietRow } from "./TraceQuietRow";

initThemeBus(BUILTIN_THEME_PRESETS);

const TARGET_AGENT_ID = "s1/ag-sub-1";
const OWNER_AGENT_ID = "s1/ag-owner";

const targetStatusSig = signal<Agent["status"]>("running");
const openedTargetSig = signal<string>("none");

const ownerAgent: Agent = {
  id: OWNER_AGENT_ID,
  serverId: "s1",
  workspaceId: "w1",
  title: "Coordinator",
  status: "running",
  providerId: "claude",
  modelId: "claude-sonnet-4-6",
  modeId: "auto",
  unread: false,
  subagents: [],
  createdAt: 1000,
  updatedAt: 2000,
};

const makeTargetAgent = (): Agent => ({
  id: TARGET_AGENT_ID,
  serverId: "s1",
  workspaceId: "w1",
  parentAgentId: OWNER_AGENT_ID,
  title: "Typography Audit",
  status: targetStatusSig(),
  providerId: "antigravity",
  modelId: "gemini-4-neon",
  modeId: "auto",
  unread: false,
  subagents: [],
  createdAt: 1100,
  updatedAt: 2100,
});

const secondAgent: Agent = {
  id: "s1/ag-sub-2",
  serverId: "s1",
  workspaceId: "w1",
  parentAgentId: OWNER_AGENT_ID,
  title: "Diff Review",
  status: "idle",
  providerId: "codex",
  modelId: "gpt-5.3-codex",
  modeId: "auto",
  unread: false,
  subagents: [],
  createdAt: 1200,
  updatedAt: 2200,
};

const base = createMockAitStore();
const store: AitStorePort = {
  ...base,
  agentById: (id) => {
    if (id === OWNER_AGENT_ID) return ownerAgent;
    if (id === TARGET_AGENT_ID || id === "ag-sub-1") return makeTargetAgent();
    if (id === secondAgent.id || id === "ag-sub-2") return secondAgent;
    return base.agentById(id);
  },
  agentsForWorkspace: (wsId) =>
    wsId === "w1" ? [ownerAgent, makeTargetAgent(), secondAgent] : base.agentsForWorkspace(wsId),
};
const daemon = createMockDaemonClient();

const longPrompt = Array.from(
  { length: 14 },
  (_, i) => `- Step ${i + 1}: verify typography spacing and borderless card contrast.`,
).join("\n");

// 1x1 PNG data URI for screenshot preview verification
const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const agentCreateTool: ToolCallStreamItem = {
  id: "tc-create",
  turnId: "t1",
  createdAt: 1000,
  kind: "tool_call",
  source: "agent",
  toolName: "mcp__ait__agent_create",
  status: "done",
  durationMs: 320,
  detail: {
    kind: "unknown",
    rawName: "mcp__ait__agent_create",
    fields: {
      input: {
        title: "Typography Audit",
        provider: "antigravity/gemini-4-neon",
        cwd: "/workspace/demo-app",
        settings: { modeId: "auto", thinkingOptionId: "high" },
        initialPrompt: longPrompt,
      },
      output: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              agentId: "ag-sub-1",
              agent: { id: "ag-sub-1", title: "Typography Audit", status: "running" },
            }),
          },
        ],
      },
    },
  },
};

const agentListTool: ToolCallStreamItem = {
  id: "tc-list",
  turnId: "t1",
  createdAt: 1010,
  kind: "tool_call",
  source: "agent",
  toolName: "mcp__ait__agent_list",
  status: "done",
  detail: {
    kind: "unknown",
    rawName: "mcp__ait__agent_list",
    fields: {
      input: { limit: 10 },
      output: {
        agents: [
          { id: "ag-sub-1", title: "Typography Audit", provider: "antigravity", status: "running" },
          { id: "ag-sub-2", title: "Diff Review", provider: "codex", status: "idle" },
        ],
      },
    },
  },
};

const screenshotTool: ToolCallStreamItem = {
  id: "tc-shot",
  turnId: "t1",
  createdAt: 1020,
  kind: "tool_call",
  source: "agent",
  toolName: "mcp__ait__browser_screenshot",
  status: "done",
  detail: {
    kind: "unknown",
    rawName: "mcp__ait__browser_screenshot",
    fields: {
      input: { url: "https://example.test/app" },
      output: { content: [{ type: "image", mimeType: "image/png", data: TINY_PNG }] },
    },
  },
};

const shellOkTool: ToolCallStreamItem = {
  id: "tc-shell-ok",
  turnId: "t1",
  createdAt: 1030,
  kind: "tool_call",
  source: "agent",
  toolName: "bash",
  status: "done",
  detail: {
    kind: "shell",
    command: "npm run check",
    exitCode: 0,
    output: "All checks passed cleanly.",
  },
};

const shellFailTool: ToolCallStreamItem = {
  id: "tc-shell-fail",
  turnId: "t1",
  createdAt: 1040,
  kind: "tool_call",
  source: "agent",
  toolName: "bash",
  status: "error",
  detail: {
    kind: "shell",
    command: "npm run lint",
    exitCode: 2,
    output: "Found 1 lint issue.",
  },
};

const readTool: ToolCallStreamItem = {
  id: "tc-read",
  turnId: "t1",
  createdAt: 1050,
  kind: "tool_call",
  source: "agent",
  toolName: "read",
  status: "done",
  detail: {
    kind: "read",
    path: "src/stream/tools/registry.ts",
    lineStart: 1,
    lineEnd: 12,
    content: "export const TOOL_COUNT = 10;\n",
  },
};

const writeTool: ToolCallStreamItem = {
  id: "tc-write",
  turnId: "t1",
  createdAt: 1060,
  kind: "tool_call",
  source: "agent",
  toolName: "write",
  status: "done",
  detail: {
    kind: "write",
    path: "src/stream/tools/new-helper.ts",
    content: "export function hello() {\n  return 'ok';\n}\n",
  },
};

const createOpen = signal(true);
const listOpen = signal(true);
const shotOpen = signal(true);
const shellOkOpen = signal(true);
const shellFailOpen = signal(true);
const readOpen = signal(true);
const writeOpen = signal(true);

const handleOpen = (target: WorkspaceTabTarget) => {
  if (target.kind === "agent") {
    openedTargetSig.set(`agent:${target.agentId}`);
  }
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <View class="flex-1 flex-col gap-3 bg-background p-4">
            <View class="flex-row items-center gap-2">
              <Button size="sm" variant="secondary" onPress={() => targetStatusSig.set("idle")}>
                Set agent idle
              </Button>
              <Text testID="opened-target">{`opened:${openedTargetSig()}`}</Text>
            </View>

            {/* Vertical alignment check rail */}
            <Scroll class="min-h-0 flex-1">
              <View class="flex-col gap-1" style={{ maxWidth: 680 }}>
              <TraceQuietRow
                testID="align-thought"
                icon={BrainIcon}
                title="Thought for 1.2s"
                expandable
                open={false}
                onOpenChange={() => {}}
              />
              <TraceQuietRow
                testID="align-compaction"
                icon={ListChevronsDownUpIcon}
                title="Context compacted"
                detail="48K → 12K tokens"
              />
              <TraceQuietRow
                testID="align-summary"
                alwaysChevron
                title="Ran 2 commands"
                expandable
                open={false}
                onOpenChange={() => {}}
              />
              <ToolCallRow
                testID="row-create"
                tool={agentCreateTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={createOpen()}
                onOpenChange={(v) => createOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              <ToolCallRow
                testID="row-list"
                tool={agentListTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={listOpen()}
                onOpenChange={(v) => listOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              <ToolCallRow
                testID="row-shot"
                tool={screenshotTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={shotOpen()}
                onOpenChange={(v) => shotOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              <ToolCallRow
                testID="row-shell-ok"
                tool={shellOkTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={shellOkOpen()}
                onOpenChange={(v) => shellOkOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              <ToolCallRow
                testID="row-shell-fail"
                tool={shellFailTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={shellFailOpen()}
                onOpenChange={(v) => shellFailOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              <ToolCallRow
                testID="row-read"
                tool={readTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={readOpen()}
                onOpenChange={(v) => readOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              <ToolCallRow
                testID="row-write"
                tool={writeTool}
                agentId={OWNER_AGENT_ID}
                dense
                open={writeOpen()}
                onOpenChange={(v) => writeOpen.set(v)}
                onOpenTarget={handleOpen}
              />
              </View>
            </Scroll>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
