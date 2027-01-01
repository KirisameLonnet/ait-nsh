import { mount, Scroll, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  createMockAitStore,
  createMockDaemonClient,
  type StreamItem,
  type TimelineExportProgress,
  type TimelineExportResult,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { MessageTurnRow } from "./MessageTurn";
import { ContextWindowDetails } from "./TimelineExport";

initThemeBus(BUILTIN_THEME_PRESETS);

function StreamExportFixture() {
  const store = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const logSig = signal<string[]>([]);
  const exportModeSig = signal<"ok" | "hold" | "error">("ok");
  const featureOnSig = signal(true);
  const onlineSig = signal(true);

  let releaseHold: (() => void) | undefined;

  const baseHost = store.hosts()[0]!;
  const origSnapshot = store.hostSnapshot;
  const wrappedStore = {
    ...store,
    hostSnapshot: (serverId: string) => {
      const snap = origSnapshot(serverId);
      if (!snap) return snap;
      return {
        ...snap,
        status: onlineSig() ? ("online" as const) : ("offline" as const),
        features: {
          ...snap.features,
          agentTimelineExport: featureOnSig(),
        },
      };
    },
  };

  const daemon = {
    ...baseDaemon,
    forServer: () => daemon,
    async exportTimeline(
      agentId: string,
      options: {
        format: "markdown" | "html";
        scope: "conversation" | "timeline";
        downloadId?: string;
        onProgress?: (progress: TimelineExportProgress) => void;
      },
    ): Promise<TimelineExportResult> {
      logSig.update((l) => [...l, `export:${agentId}:${options.scope}:${options.format}`]);
      options.onProgress?.({ bytesWritten: 50, totalBytes: 100 });
      if (exportModeSig() === "error") {
        throw new Error("Export exceeds the 16 MiB limit. Nothing was truncated.");
      }
      if (exportModeSig() === "hold") {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
      }
      options.onProgress?.({ bytesWritten: 100, totalBytes: 100 });
      return {
        format: options.format,
        scope: options.scope,
        fileName: `chat.${options.format === "html" ? "html" : "md"}`,
        mimeType: options.format === "html" ? "text/html" : "text/markdown",
        content: "",
        path: `/tmp/chat.${options.format === "html" ? "html" : "md"}`,
        size: 100,
        token: "tok-1",
        entries: 4,
      };
    },
    async cancelTimelineExport(agentId: string, token?: string, downloadId?: string) {
      logSig.update((l) => [...l, `cancel:${agentId}:${token ?? ""}:${downloadId ? "dl" : ""}`]);
      releaseHold?.();
    },
    async rewindAgent(agentId: string, turnId: string, scope: string) {
      logSig.update((l) => [...l, `rewind:${agentId}:${turnId}:${scope}`]);
    },
  };

  const userItem: StreamItem = {
    id: "u1",
    turnId: "t1",
    kind: "user_message",
    createdAt: Date.UTC(2026, 0, 1, 10, 0, 0),
    text: "hello world",
    rewindScopes: ["conversation", "files", "both"],
  };

  const assistantItem: StreamItem = {
    id: "a1",
    turnId: "t1",
    kind: "assistant_message",
    createdAt: Date.UTC(2026, 0, 1, 10, 0, 0),
    completedAt: Date.UTC(2026, 0, 1, 10, 0, 5),
    elapsedMs: 5000,
    outcome: "failed",
    streaming: false,
    markdown: "Here is code:\n\n```ts\nconst x = 1;\n```\n",
  };

  const voiceItem: StreamItem = {
    id: "v1",
    turnId: "t1",
    kind: "voice",
    createdAt: Date.UTC(2026, 0, 1, 10, 0, 6),
    direction: "assistant",
    durationMs: 2500,
    transcript: "Done speaking",
    status: "done",
  };

  return (
    <AitStoreContext.Provider value={wrappedStore}>
      <DaemonClientContext.Provider value={daemon}>
        <Scroll class="flex-1 bg-background">
          <View class="flex-col gap-3 p-4 bg-background">
            <View class="flex-row gap-2">
              <Text role="button" onPress={() => featureOnSig.update((v) => !v)}>toggle-feature</Text>
              <Text role="button" onPress={() => onlineSig.update((v) => !v)}>toggle-online</Text>
              <Text role="button" onPress={() => exportModeSig.set("hold")}>mode-hold</Text>
              <Text role="button" onPress={() => exportModeSig.set("error")}>mode-error</Text>
              <Text role="button" onPress={() => exportModeSig.set("ok")}>mode-ok</Text>
            </View>
            <ContextWindowDetails
              serverId={baseHost.id}
              agentId="a1"
              context={{ usedTokens: 1200, maxTokens: 10000, percent: 12 }}
            />
            <MessageTurnRow agentId="a1" row={{ id: "r1", turnId: "t1", kind: "item", item: userItem }} />
            <MessageTurnRow agentId="a1" row={{ id: "r2", turnId: "t1", kind: "item", item: assistantItem }} />
            <MessageTurnRow agentId="a1" row={{ id: "r3", turnId: "t1", kind: "item", item: voiceItem }} />
            <Text accessibilityLabel="log">{logSig().join(",")}</Text>
          </View>
        </Scroll>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <StreamExportFixture />);
