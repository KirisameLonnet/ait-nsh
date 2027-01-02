// Entry for `composer.test.tsx`: the whole composer dock over the mock store, with a running turn,
// a queue, subagents and a daemon that records what the UI asks of it.
import { mount, signal, Text, View } from "nsh";

import {
  type Agent,
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  InteractionContext,
  type InteractionPort,
  type QueuedMessageItem,
  type SubagentSummary,
} from "@/contracts";
import {
  defaultNotificationStore,
  dismissNotification,
  NotificationToaster,
} from "@/notifications";
import { initThemeBus } from "@/theme/theme-bus";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";

import type { VoiceControlsPort } from "@/voice";

import { fileAttachment } from "./AttachmentsTray";
import { ComposerBar } from "./ComposerBar";
import { type FakeComposer, fakeComposer } from "./fake-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const log = signal<readonly string[]>([]);
const record = (line: string) => log.update((lines) => [...lines, line]);

const subagent = (id: string, status: SubagentSummary["status"]): SubagentSummary => ({
  id,
  parentAgentId: "agent-foundation",
  kind: "ait",
  title: `Worker ${id}`,
  status,
  updatedAt: 0,
});

const base = createMockAitStore();
const running: Agent = {
  ...base.agentById("agent-foundation")!,
  status: "running",
  subagents: [subagent("a", "running"), subagent("b", "waiting_permission")],
};
const queued: readonly QueuedMessageItem[] = [1, 2].map((n) => ({
  id: `q${n}`,
  agentId: "agent-foundation",
  text: `queued message ${n}`,
  attachments: [],
  source: "host",
  createdAt: n,
}));
const dictation = signal({ active: false, elapsedMs: 0, level: 0, transcript: "" });
const realtime = signal({ active: false, muted: false, speaking: "idle" as const, level: 0 });
const voice: VoiceControlsPort = {
  startDictation: () => dictation.set({ active: true, elapsedMs: 65_000, level: 0.5, transcript: "" }),
  cancelDictation: () => dictation.update((s) => ({ ...s, active: false })),
  async finishDictation() {
    dictation.update((s) => ({ ...s, active: false }));
    return "spoken words";
  },
  startRealtime: () => realtime.update((s) => ({ ...s, active: true })),
  setRealtimeMuted: (muted) => realtime.update((s) => ({ ...s, muted })),
  stopRealtime: () => realtime.update((s) => ({ ...s, active: false })),
};
const other: Agent = { ...running, id: "agent-other", subagents: [] };
const cloud: Agent = { ...other, id: "agent-cloud", modelLocked: true };
const longNamed: Agent = {
  ...running,
  id: "agent-long",
  modelId: "a-custom-model-with-a-name-far-longer-than-the-room",
};
const shownAgent = signal<string | undefined>(running.id);
const shownDraft = signal<string | undefined>(undefined);
const boxWidth = signal<number | undefined>(undefined);
const gone = signal(false);
const store = {
  ...base,
  dictationState: () => dictation(),
  realtimeVoiceState: () => realtime(),
  agentById: (id: string) =>
    [gone() ? { ...running, subagents: [] } : running, other, cloud, longNamed].find((a) => a.id === id) ?? base.agentById(id),
  queuedMessages: (id: string) => (id === running.id ? queued : []),
};
const daemon = {
  ...createMockDaemonClient(),
  async removeQueuedMessage(_id: string, queuedId: string) {
    if (queuedId === "q2") throw new Error("queue locked");
    record(`remove:${queuedId}`);
  },
  async stopSubagent(_parent: string, id: string) {
    record(`stop:${id}`);
  },
  async setAgentMode() {
    throw new Error("mode refused");
  },
  async cancelAgent(id: string) {
    record(`cancel:${id}`);
  },
  async startBtw(_id: string, prompt: string) {
    if (prompt === "while busy") throw new Error("busy");
    record(`btw:${prompt}`);
    return "btw-1";
  },
};

const composers = new Map<string, FakeComposer>();
const composer = (id: string) => {
  let found = composers.get(id);
  if (!found) {
    found = fakeComposer(record, () => store.settings().defaultSendBehavior);
    composers.set(id, found);
  }
  return found;
};
const interaction = {
  composer,
  draft: (_server: string, draftId: string) => composer(draftId),
  async createFromDraft(_server: string, draftId: string, workspaceId: string, config: { provider: string }) {
    const view = composer(draftId).view();
    record(`create:${workspaceId}:${config.provider}:${view.attachments.map((one) => one.kind).join(",")}`);
    return "agent-from-draft";
  },
  async attachment(one: { kind: string; name?: string }, file?: File) {
    if (one.kind === "file" && file) return { kind: "file" as const, name: file.name, mime: file.type, bytes: new Uint8Array() };
    return { kind: "wire" as const, attachmentKind: "review" as const, label: one.name ?? "Review", attachment: {} };
  },
  session: () => ({ steerQueued: async () => record("steerQueued") }),
} as unknown as InteractionPort;

const control = (label: string, onPress: () => void) => (
  <View role="button" accessibilityLabel={label} onPress={onPress} class="h-4 w-4" />
);

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <InteractionContext.Provider value={interaction}>
        <View class="flex-1 justify-end bg-background p-3">
          <NotificationToaster />
          <Text testID="log" class="text-xs text-muted-foreground">{log().join("|")}</Text>
          <View class="flex-1" />
          {control("Switch agent", () => {
            shownDraft.set(undefined);
            shownAgent.set(other.id);
          })}
          {control("Switch to a locked model", () => {
            shownDraft.set(undefined);
            shownAgent.set(cloud.id);
          })}
          {control("Switch to draft", () => {
            shownAgent.set(undefined);
            shownDraft.set("draft-attach-1");
          })}
          {control("Attach draft file and review", () => {
            const draftId = shownDraft() ?? shownAgent()!;
            const file = new File(["const x = 42;\n"], "spec.ts", { type: "text/plain" });
            store.addComposerAttachment(draftId, fileAttachment(file));
            store.addComposerAttachment(draftId, { id: "rev-draft-1", kind: "review", comments: [] });
          })}
          {control("Fail the upload", () => {
            const target = composer(shownAgent()!);
            target.patch({
              attachments: target.view().attachments.map((one) =>
                one.kind === "file"
                  ? { ...one, state: "failed", progress: null, error: { code: "upload_failed", message: "disk full", retryable: true } }
                  : one,
              ),
            });
          })}
          {control("Lose or regain the subagents", () => gone.update((value) => !value))}
          {control("Set width 320", () => boxWidth.set(320))}
          {control("Long model at width 400", () => {
            shownAgent.set(longNamed.id);
            boxWidth.set(400);
          })}
          {control("Back to the first agent", () => shownAgent.set(running.id))}
          {control("Set width 200", () => boxWidth.set(200))}
          {control("Lose the receipt", () => {
            const target = composer(shownAgent()!);
            target.setText("kept words");
            target.patch({ error: { code: "core_connection_lost", message: "lost", retryable: false } });
          })}
          {control("Fail send immediately", () => {
            const target = composer(shownAgent()!);
            target.setText("retry me");
            target.submit = async () => {
              target.patch({ error: { code: "core_offline", message: "Host offline", retryable: true } });
              throw new Error("Host offline");
            };
          })}
          {control("Dismiss card only", () => {
            dismissNotification(`composer:${shownAgent()!}`);
          })}
          {control("Fail then switch agent", () => {
            const target = composer(shownAgent()!);
            target.patch({ error: { code: "core_offline", message: "Switch race", retryable: true } });
            queueMicrotask(() => shownAgent.set(other.id));
          })}
          {control("Record last notification scope", () => {
            const latest = defaultNotificationStore.records()[0];
            record(
              `scope:${latest?.scope?.serverId ?? ""}/${latest?.scope?.workspaceId ?? ""}/${latest?.scope?.agentId ?? ""}`,
            );
          })}
          <View style={boxWidth() != null ? { width: boxWidth() } : undefined}>
            <ComposerBar
              agentId={shownAgent()}
              draftId={shownDraft()}
              serverId="host-local"
              workspaceId="wks-foundation"
              onAgentCreated={(id) => record(`created:${id}`)}
              voice={voice}
            />
          </View>
        </View>
      </InteractionContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
