// Test fixture for cross-message selection, Markdown copy, quoting, 500-row virtualized list
// selection, streaming preservation, and disconnected Files panel side-by-side visual capture.

import { FollowController } from "ait-client-core";
import { cleanup, effect, mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type Agent,
  type AgentStreamState,
  type AitStorePort,
  type ComposerAttachment,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type DaemonClientPort,
  type FileNodeEntry,
  InteractionContext,
  type InteractionPort,
  type StreamItem,
} from "@/contracts";
import { FileTreePanel } from "@/panels/files";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Toaster } from "@/ui";

import { AgentStreamView } from "./AgentStreamView";

initThemeBus(BUILTIN_THEME_PRESETS);

const AGENT_ID = "s1/a1";
const WORKSPACE_ID = "w1";
const SERVER_ID = "s1";

const RICH_ITEMS: readonly StreamItem[] = [
  {
    id: "u1",
    turnId: "t1",
    kind: "user_message",
    createdAt: Date.UTC(2026, 4, 14, 10, 15, 0),
    text: "Please check the build script and summarize the steps.",
  },
  {
    id: "tool1",
    turnId: "t1",
    kind: "tool_call",
    source: "agent",
    createdAt: Date.UTC(2026, 4, 14, 10, 15, 1),
    toolName: "edit",
    status: "done",
    durationMs: 1200,
    summary: "Edited src/build.ts",
    detail: { kind: "edit", path: "src/build.ts", additions: 4, deletions: 1 },
  },
  {
    id: "a1",
    turnId: "t1",
    kind: "assistant_message",
    createdAt: Date.UTC(2026, 4, 14, 10, 15, 2),
    completedAt: Date.UTC(2026, 4, 14, 10, 15, 5),
    elapsedMs: 3200,
    streaming: false,
    markdown: [
      "First summary paragraph explaining the fix.",
      "",
      "- Step alpha item",
      "- Step beta item",
      "",
      "```ts",
      "const target = 42;",
      "export const ready = target > 0;",
      "```",
      "",
      "| Stage | Status |",
      "| --- | --- |",
      "| Lint | Pass |",
      "| Test | Pass |",
    ].join("\n"),
  },
  {
    id: "u2",
    turnId: "t2",
    kind: "user_message",
    createdAt: Date.UTC(2026, 4, 14, 10, 16, 0),
    text: "Great, what comes after that?",
  },
  {
    id: "a2",
    turnId: "t2",
    kind: "assistant_message",
    createdAt: Date.UTC(2026, 4, 14, 10, 16, 1),
    completedAt: Date.UTC(2026, 4, 14, 10, 16, 3),
    elapsedMs: 1800,
    streaming: false,
    markdown: "Final closing answer paragraph ready to ship.",
  },
];

function buildLongConversation(count: number): readonly StreamItem[] {
  const items: StreamItem[] = [];
  for (let i = 0; i < count; i++) {
    const turnId = `t${i}`;
    if (i % 3 === 0) {
      items.push({
        id: `row-${i}`,
        turnId,
        kind: "user_message",
        createdAt: Date.UTC(2026, 4, 14, 10, 0, 0) + i * 1000,
        text: `User prompt line ${i}.`,
      });
    } else if (i % 3 === 1) {
      items.push({
        id: `row-${i}`,
        turnId,
        kind: "tool_call",
        source: "agent",
        createdAt: Date.UTC(2026, 4, 14, 10, 0, 0) + i * 1000,
        toolName: "read",
        status: "done",
        durationMs: 420,
        detail: { kind: "read", path: `src/module-${i}.ts`, content: `// module ${i}` },
      });
    } else {
      items.push({
        id: `row-${i}`,
        turnId,
        kind: "assistant_message",
        createdAt: Date.UTC(2026, 4, 14, 10, 0, 0) + i * 1000,
        completedAt: Date.UTC(2026, 4, 14, 10, 0, 2) + i * 1000,
        elapsedMs: 1500,
        streaming: false,
        markdown: `Assistant reply ${i} with detail.`,
      });
    }
  }
  return items;
}

const STREAMING_BASE: readonly StreamItem[] = [
  {
    id: "su0",
    turnId: "st0",
    kind: "user_message",
    createdAt: Date.UTC(2026, 4, 14, 10, 59, 0),
    text: "Completed user prompt before streaming.",
  },
  {
    id: "sa0",
    turnId: "st0",
    kind: "assistant_message",
    createdAt: Date.UTC(2026, 4, 14, 10, 59, 1),
    completedAt: Date.UTC(2026, 4, 14, 10, 59, 3),
    elapsedMs: 2000,
    streaming: false,
    markdown: "Completed assistant answer that must keep selection.",
  },
  {
    id: "su1",
    turnId: "st1",
    kind: "user_message",
    createdAt: Date.UTC(2026, 4, 14, 11, 0, 0),
    text: "Explain streaming selection stability.",
  },
  {
    id: "sa1",
    turnId: "st1",
    kind: "assistant_message",
    createdAt: Date.UTC(2026, 4, 14, 11, 0, 1),
    streaming: true,
    markdown: "Opening stable paragraph that stays highlighted.\n\nSecond streaming paragraph starting",
  },
];

const FILES: readonly FileNodeEntry[] = [
  { path: "apps", name: "apps", isDir: true },
  { path: "crates", name: "crates", isDir: true },
  { path: "docs", name: "docs", isDir: true },
  { path: "src", name: "src", isDir: true },
  { path: "Cargo.toml", name: "Cargo.toml", isDir: false, size: 1240 },
  { path: "nsh.json", name: "nsh.json", isDir: false, size: 840 },
  { path: "README.md", name: "README.md", isDir: false, size: 2100 },
];

const modeSig = signal<"rich" | "long" | "streaming" | "shot">("rich");
const streamSig = signal<AgentStreamState>({
  tail: RICH_ITEMS,
  head: [],
  hasOlder: false,
  phase: "ready",
});
const agentStatusSig = signal<Agent["status"]>("idle");
const quotesSig = signal<readonly string[]>([]);
const filesDisconnectedSig = signal(false);
let streamChunk = 0;

void Storage.getItem("selectAcross.mode").then((raw) => {
  if (raw === "long") {
    modeSig.set("long");
    streamSig.set({
      tail: buildLongConversation(500),
      head: [],
      hasOlder: false,
      phase: "ready",
    });
  } else if (raw === "streaming") {
    modeSig.set("streaming");
    agentStatusSig.set("running");
    streamSig.set({
      tail: STREAMING_BASE,
      head: [],
      hasOlder: false,
      phase: "ready",
      runningTurnIds: ["st1"],
    });
  } else if (raw === "shot") {
    modeSig.set("shot");
    filesDisconnectedSig.set(true);
    streamSig.set({
      tail: RICH_ITEMS,
      head: [],
      hasOlder: false,
      phase: "ready",
    });
  }
});

const base = createMockAitStore();
const baseWorkspace = base.workspaces()[0]!;
const store: AitStorePort = {
  ...base,
  agentById: (id) =>
    id === AGENT_ID
      ? {
          id: AGENT_ID,
          serverId: SERVER_ID,
          workspaceId: WORKSPACE_ID,
          title: "Selection Demo",
          providerId: "demo",
          modelId: "demo-model",
          modeId: "default",
          status: agentStatusSig(),
          unread: false,
          createdAt: Date.UTC(2026, 4, 14, 10, 0, 0),
          updatedAt: Date.UTC(2026, 4, 14, 10, 16, 0),
          subagents: [],
        }
      : undefined,
  workspaces: () => [
    {
      ...baseWorkspace,
      id: WORKSPACE_ID,
      serverId: SERVER_ID,
      projectId: "p1",
      title: "demo-workspace",
      path: "/workspace/demo",
      branch: "main",
      archived: false,
    },
  ],
  streamForAgent: () => streamSig(),
  pendingPermissions: () => [],
  btwSessions: () => [],
  hostSnapshot: () => ({
    serverId: SERVER_ID,
    status: "online",
    features: {} as never,
  }),
  addComposerAttachment: (_agentId: string, attachment: ComposerAttachment) => {
    if (attachment.kind === "quote") {
      quotesSig.update((all) => [...all, attachment.text]);
    }
  },
};

let filesListCalls = 0;
const daemon: DaemonClientPort = {
  ...createMockDaemonClient(),
  async listDirectory(_workspaceId, dirPath) {
    filesListCalls++;
    // First load populates the tree; subsequent disconnect error keeps content visible.
    if (filesDisconnectedSig() && filesListCalls > 1) {
      throw Object.assign(
        new Error("Daemon connection closed (1006): Hub session closed (1006)."),
        { code: "core_connection_lost" },
      );
    }
    return dirPath === "" ? FILES : [];
  },
};

const interaction = {
  follow: (options: ConstructorParameters<typeof FollowController>[0]) =>
    new FollowController(options),
  session: () => ({
    async loadLatest() {},
  }),
} as unknown as InteractionPort;

function pushStreamingChunk() {
  streamChunk += 1;
  streamSig.update((now) => {
    const tail = [...now.tail];
    const lastIdx = tail.length - 1;
    const last = tail[lastIdx];
    if (last && last.kind === "assistant_message") {
      tail[lastIdx] = {
        ...last,
        markdown: `${last.markdown}\n\nStreamed chunk ${streamChunk} arriving cleanly.`,
      };
    }
    return { ...now, tail };
  });
}

function appendStreamingRow() {
  streamChunk += 1;
  streamSig.update((now) => ({
    ...now,
    tail: [
      ...now.tail,
      {
        id: `extra-${streamChunk}`,
        turnId: "st1",
        kind: "assistant_message",
        createdAt: Date.UTC(2026, 4, 14, 11, 1, streamChunk),
        streaming: true,
        markdown: `Appended streaming reply ${streamChunk}.`,
      },
    ],
  }));
}

function StreamTimerDriver() {
  effect(() => {
    if (modeSig() !== "streaming") return;
    const timer = setInterval(() => {
      if (streamChunk < 6) {
        pushStreamingChunk();
      } else if (streamChunk === 6) {
        appendStreamingRow();
      }
    }, 500);
    cleanup(() => clearInterval(timer));
  });
  return null;
}

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <StreamTimerDriver />
            <View class="flex-1 flex-col bg-background">
              <If when={modeSig() !== "shot"}>
                <View class="flex-row items-center gap-2 px-3 py-1" style={{ userSelect: "none" }}>
                  <View role="button" testID="btn-stream-chunk" onPress={pushStreamingChunk}>
                    <Text class="text-xs text-muted-foreground">stream-chunk</Text>
                  </View>
                  <View role="button" testID="btn-stream-row" onPress={appendStreamingRow}>
                    <Text class="text-xs text-muted-foreground">stream-row</Text>
                  </View>
                  <Text testID="quoted-log" class="text-xs text-muted-foreground">
                    {quotesSig().join("||")}
                  </Text>
                </View>
              </If>
              <View class="flex-1 min-h-0 flex-row">
                <View class="flex-1 min-w-0 min-h-0">
                  <AgentStreamView
                    agentId={AGENT_ID}
                    serverId={SERVER_ID}
                    workspaceId={WORKSPACE_ID}
                    observed
                    hideHeader
                  />
                </View>
                <If when={modeSig() === "shot"}>
                  <View class="w-72 min-h-0 bg-card" testID="shot-files-pane">
                    <FileTreePanel
                      ctx={{
                        serverId: SERVER_ID,
                        workspaceId: WORKSPACE_ID,
                        panelId: "files-1",
                        target: { kind: "files" },
                        openTarget: () => {},
                        closeSelf: () => {},
                      }}
                    />
                  </View>
                </If>
              </View>
              <Toaster />
            </View>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
