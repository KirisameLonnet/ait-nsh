// Fixture for ToolCallRow interactive behavior: icons, Ait brand mark, cleaned summaries,
// running shimmer -> completion fade-out, live elapsed time (>3s), and hover icon->chevron swap.

import { mount, signal, type Signal, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import type { ToolCallStreamItem } from "../work-details";
import { ToolCallRow } from "./ToolCallRow";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const daemon = createMockDaemonClient();

const runningStatusSig = signal<ToolCallStreamItem["status"]>("running");
const runningDurationSig = signal<number | undefined>(undefined);
const openMap = new Map<string, Signal<boolean>>();

function openSig(id: string): Signal<boolean> {
  let s = openMap.get(id);
  if (!s) {
    s = signal(false);
    openMap.set(id, s);
  }
  return s;
}

const staticTools: readonly ToolCallStreamItem[] = [
  {
    id: "ait-create",
    turnId: "t1",
    createdAt: 1000,
    kind: "tool_call",
    source: "agent",
    toolName: "mcp__ait__agent_create",
    status: "done",
    durationMs: 420,
    detail: {
      kind: "unknown",
      rawName: "mcp__ait__agent_create",
      fields: {
        input: {
          title: "Theme typography audit",
          provider: "codex",
          initialPrompt: "Review heading scale across settings.",
        },
        output: { agentId: "ag-99", status: "running" },
      },
    },
  },
  {
    id: "shell-clean",
    turnId: "t1",
    createdAt: 1010,
    kind: "tool_call",
    source: "agent",
    toolName: "bash",
    status: "done",
    durationMs: 1200,
    detail: {
      kind: "shell",
      command:
        'cd ~/Developers/ait-nsh/worktrees/outline; export PATH="$HOME/.local/bin:$PATH"; nsh test src/stream/work-details.test.ts',
      exitCode: 0,
      output: "All tests passed.",
    },
  },
  {
    id: "mcp-ext",
    turnId: "t1",
    createdAt: 1020,
    kind: "tool_call",
    source: "agent",
    toolName: "mcp__github__list_pull_requests",
    status: "done",
    durationMs: 650,
    detail: {
      kind: "unknown",
      rawName: "mcp__github__list_pull_requests",
      fields: {
        input: { repo: "acme/workspace", state: "open" },
      },
    },
  },
];

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <View class="flex-1 flex-col gap-3 bg-background p-4">
            <View class="flex-row items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  runningStatusSig.set("done");
                  runningDurationSig.set(4200);
                }}
              >
                Finish running
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  runningDurationSig.set(undefined);
                  runningStatusSig.set("running");
                }}
              >
                Restart running
              </Button>
            </View>
            <View class="flex-col gap-1" style={{ maxWidth: 680 }}>
              <Each of={staticTools} key={(t) => t.id}>
                {(t) => (
                  <ToolCallRow
                    testID={`row-${t().id}`}
                    tool={t()}
                    agentId="s1/a1"
                    dense
                    open={openSig(t().id)()}
                    onOpenChange={(next) => openSig(t().id).set(next)}
                  />
                )}
              </Each>
              <ToolCallRow
                testID="row-live"
                tool={{
                  id: "live-shell",
                  turnId: "t1",
                  createdAt: 1030,
                  kind: "tool_call",
                  source: "agent",
                  toolName: "bash",
                  status: runningStatusSig(),
                  durationMs: runningDurationSig(),
                  detail: {
                    kind: "shell",
                    command: "cd /repo && npm run build -- --target linux",
                    description: "Build desktop client bundle",
                  },
                }}
                agentId="s1/a1"
                dense
                open={openSig("live-shell")()}
                onOpenChange={(next) => openSig("live-shell").set(next)}
              />
            </View>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
