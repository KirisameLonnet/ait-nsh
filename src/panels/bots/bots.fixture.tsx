// Test harness: `BotPanel` over an in-memory `BotPort`. Buttons on top choose the scenario; every
// write is recorded in the log line.

import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
} from "@/contracts";
import { Button } from "@/ui";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import { BotPanel } from "./BotPanel";
import { BotDirectory } from "./directory-page";
import { type BotHostState, type BotPort, BotPortContext } from "./port";
import type { BotChannel, BotChat, BotTicket, BotTurn, BotView } from "./types";

initThemeBus(BUILTIN_THEME_PRESETS);

const FEATURES = [
  "workspaceBots",
  "workspaceBotPermissions",
  "workspaceBotPermissionGroups",
  "workspaceBotManageScope",
  "workspaceBotNotifications",
  "workspaceBotTickets",
  "workspaceBotTicketAnswers",
  "workspaceBotSharedContext",
  "workspaceBotImages",
  "workspaceBotChatReception",
  "workspaceBotChannelAccess",
  "workspaceBotTelegramSetup",
  "workspaceBotFeishuSetup",
  "workspaceBotLarkSetup",
  "workspaceBotWeixinSetup",
  "workspaceBotQqSetup",
  "workspaceBotImessageSetup",
  "workspaceBotWebhookSetup",
  "workspaceBotGithubSetup",
];

const logSig = signal<readonly string[]>([]);
const record = (name: string, ...parts: unknown[]) =>
  logSig.update((lines) => [...lines, [name, ...parts.map((part) => JSON.stringify(part))].join(" ")]);

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const view = (state: BotView["state"] = { kind: "active" }): BotView => ({
  workspaceId: "wks-foundation",
  execution: { provider: "claude", model: null, modeId: null, thinking: null },
  builtinChannelId: ID(1),
  state,
  permissions: { groups: ["observe", "create_agents", "manage_agents", "stop", "schedules"], modes: {}, manageScope: "bot" },
  wakeScope: "own",
  createdAt: "2027-01-01T00:00:00Z",
});

const world = {
  host: { online: true, canManage: true, features: FEATURES } as BotHostState,
  bot: null as BotView | null,
  memory: { text: "likes tea", revision: "r1" },
  turns: [] as BotTurn[],
  channels: [] as BotChannel[],
  chats: [] as BotChat[],
  ticket: null as BotTicket | null,
  types: ["builtin", "telegram", "feishu"],
  pairing: "waiting" as "waiting" | "complete" | "failed",
  failSend: false,
  holdTurn: false,
};

const conversation = {
  id: ID(2),
  channelId: ID(1),
  peer: "owner",
  sender: "owner",
  thread: null,
  generation: 0,
  nextSequence: 1,
  sessionAgentId: "session-1",
  channelKind: "builtin",
};
const set = (state: BotView["state"]) => {
  world.bot = world.bot ? { ...world.bot, state } : view(state);
  return world.bot;
};

const port: BotPort = {
  host: () => world.host,
  onProviders: () => () => {},
  providers: async () => [
    {
      provider: "claude",
      label: "Claude",
      status: "ready",
      enabled: true,
      models: [{ id: "opus", label: "Opus", isDefault: true, thinkingOptions: [{ id: "high", label: "High" }] }],
      modes: [{ id: "default", label: "Ask" }],
    },
  ],
  providerFeatures: async () => [],
  get: async () => world.bot,
  setup: async (_, input) => {
    record("setup", input);
    world.bot = { ...view(), execution: input.execution, permissions: input.permissions };
    return world.bot;
  },
  update: async (_, input) => {
    record("update", input);
    world.bot = { ...world.bot!, ...input };
    return world.bot;
  },
  setPermissions: async (_, permissions) => {
    record("permissions", permissions);
    world.bot = { ...world.bot!, permissions };
    return world.bot;
  },
  pause: async () => (record("pause"), set({ kind: "paused", reason: "user" })),
  resume: async () => (record("resume"), set({ kind: "active" })),
  remove: async () => {
    record("remove");
    world.bot = null;
  },
  memory: async () => world.memory,
  saveMemory: async (_, text, expected) => {
    record("memory", text, expected);
    if (expected !== world.memory.revision) throw Object.assign(new Error("conflict"), { code: "bot_conflict" });
    world.memory = { text, revision: "r2" };
    return "r2";
  },
  notifications: async () => [
    {
      sequence: 1,
      admittedAt: "2027-01-01T00:00:00Z",
      notification: { id: "n1", workspaceId: "wks-foundation", kind: "agent_finished", title: "Worker done", at: "2027-01-01T00:00:00Z" },
      wake: { state: "skipped", reason: "over_budget" },
    },
  ],
  conversations: async () => [
    conversation,
    { ...conversation, id: ID(3), channelId: ID(4), peer: "alice", sender: "alice", channelKind: "telegram" },
  ],
  openConversation: async () => conversation,
  resetConversation: async () => conversation,
  resetContext: async () => {
    record("reset");
    world.turns = [];
    return { ...conversation, generation: 1, sessionAgentId: "session-2" };
  },
  send: async (_, message) => {
    record("send", message.text, message.messageId.length > 0);
    if (world.failSend) {
      world.failSend = false;
      record("sendId", message.messageId);
      throw new Error("Connection lost");
    }
    record("sendId", message.messageId);
    const turn: BotTurn = {
      id: ID(5),
      conversationId: conversation.id,
      messageId: message.messageId,
      sequence: 1,
      generation: 0,
      text: message.text,
      reply: world.holdTurn ? null : "Hello from the Bot",
      status: world.holdTurn ? "running" : "completed",
      error: null,
      createdAt: "2027-01-01T00:00:00Z",
    };
    world.turns = [turn];
    return turn;
  },
  picture: async (_, path) => (record("picture", path), { bytes: new Uint8Array([1]), mime: "image/png" }),
  history: async (_, id) => ({ turns: id === conversation.id ? world.turns : [], nextSequence: null }),
  turn: async () => world.turns[0]!,
  cancelTurn: async (_, id) => {
    record("cancel", id);
    world.turns = world.turns.map((turn) => ({ ...turn, status: "cancelled" }));
  },
  tickets: async () => (world.ticket ? [world.ticket] : []),
  ticket: async () => world.ticket!,
  updateTicket: async (_, __, status, outcome) => {
    record("ticket", status, outcome ?? null);
    world.ticket = { ...world.ticket!, status, outcome };
    return world.ticket;
  },
  answerTicket: async (_, __, agentId, answer) => {
    record("answer", agentId, answer);
    world.ticket = { ...world.ticket!, status: "open", waiting: null };
    return { ticket: world.ticket, delivered: false };
  },
  channels: async () => world.channels,
  channelTypes: async () => world.types,
  channelStatus: async () => ({ state: "connected" }),
  createChannel: async (_, channelId, config, enabled) => {
    record("createChannel", config, enabled);
    world.channels = [...world.channels, { id: channelId, config, enabled }];
  },
  updateChannel: async (_, id, change) => {
    record("updateChannel", change);
    world.channels = world.channels.map((one) => (one.id === id ? { ...one, ...change } : one));
  },
  deleteChannel: async (_, id) => {
    record("deleteChannel", id);
    world.channels = world.channels.filter((one) => one.id !== id);
  },
  chats: async () => world.chats,
  updateChat: async (_, chat) => {
    record("chat", chat);
    world.chats = world.chats.map((one) => ({ ...one, ...chat }));
    return world.chats[0]!;
  },
  scanStart: async (_, kind) => {
    record("scanStart", kind);
    return { scanId: ID(6), url: "https://example.invalid/scan" };
  },
  scanStatus: async () => ({ state: world.pairing, reason: "expired" }),
  scanCancel: async (_, kind) => record("scanCancel", kind),
  telegramPairStart: async (_, token) => {
    record("telegramStart", token.length);
    return { state: "waiting", pairingId: ID(7), url: "https://t.me/x", botUsername: "ait_bot" };
  },
  imessagePairStart: async () => ({ state: "failed", reason: "invalidKey" }),
  pairStatus: async () => ({ state: world.pairing, reason: "expired" }),
  pairCancel: async (_, kind) => record("pairCancel", kind),
  connectApp: async (_, kind, input) => record("connect", kind, input.appId, input.appSecret.length),
  webhookCreate: async () => {
    record("webhookCreate");
    world.channels = [{ id: ID(8), enabled: true, config: { kind: "webhook", endpointId: "e", url: "https://hub.invalid/w" } }];
    return { state: "created", secret: "s3cret", channel: world.channels[0] };
  },
  webhookRotate: async () => (record("rotate"), { state: "rotated", secret: "n3w" }),
  githubCreate: async (_, __, config) => (record("githubCreate", config), { state: "created", url: "u", secret: "s" }),
  githubConfigure: async () => ({ state: "updated" }),
};

const WEBHOOK: BotChannel = { id: ID(8), enabled: true, config: { kind: "webhook", endpointId: "e", url: "https://hub.invalid/w" } };
const FEISHU: BotChannel = {
  id: ID(9),
  enabled: true,
  config: { kind: "feishu", appId: "cli_1", secretRef: "env:X", allowedSenders: [], allowGroups: false },
};
const TICKET: BotTicket = {
  id: ID(5),
  title: "Fix the build",
  status: "waiting",
  waiting: { reason: "blocked", agentId: "agent-1", since: "2027-01-01T00:00:00Z", question: "Which branch?" },
  createdAt: "2027-01-01T00:00:00Z",
  updatedAt: "2027-01-01T00:00:00Z",
  assignments: [],
  request: "Please fix the build",
};

const SCENARIOS: Record<string, () => void> = {
  setup: () => {},
  active: () => {
    world.bot = view();
  },
  channels: () => {
    world.bot = view();
    world.channels = [WEBHOOK, FEISHU];
    world.chats = [{ channelId: ID(9), peer: "team", group: true, enabled: true, listenAllMessages: false }];
  },
  tickets: () => {
    world.bot = view();
    world.ticket = TICKET;
  },
  running: () => {
    world.bot = view();
    world.holdTurn = true;
  },
  flaky: () => {
    world.bot = view();
    world.failSend = true;
  },
  pictured: () => {
    world.bot = view();
    world.turns = [
      {
        id: ID(5),
        conversationId: conversation.id,
        messageId: "m0",
        sequence: 1,
        generation: 0,
        text: "look",
        images: [{ path: "/home/u/.ait/pictures/a.png", mimeType: "image/png" }],
        reply: "Seen",
        status: "completed",
        error: null,
        createdAt: "2027-01-01T00:00:00Z",
      },
    ];
  },
  directory: () => {
    world.bot = view();
    directory.set(true);
  },
  offline: () => {
    world.host = { ...world.host, online: false };
  },
  old: () => {
    world.host = { ...world.host, features: [] };
  },
};

const scenario = signal<string | null>(null);
const directory = signal(false);
const store = createMockAitStore();
store.selectWorkspace("host-local", "host-local/wks-foundation");
const daemon = createMockDaemonClient();

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <BotPortContext.Provider value={port}>
        <View class="flex-1 bg-background">
          <Text accessibilityLabel="log" class="text-xs text-muted-foreground">
            {logSig().join("\n")}
          </Text>
          <Button onPress={() => (world.pairing = "complete")}>approve pairing</Button>
          <Text accessibilityLabel="panels" class="text-xs text-muted-foreground">
            {`tabs: ${store
              .openPanels("host-local/wks-foundation", "host-local")
              .flatMap((panel) => (panel.target.kind === "agent" ? [panel.target.agentId] : []))
              .join(",")}`}
          </Text>
          <If when={scenario() === null}>
            <Each of={Object.keys(SCENARIOS)} key={(one) => one}>
              {(one) => (
                <Button
                  onPress={() => {
                    SCENARIOS[one()]!();
                    scenario.set(one());
                  }}
                >
                  {`scenario ${one()}`}
                </Button>
              )}
            </Each>
          </If>
          <If when={scenario() !== null}>
            <If
              when={directory()}
              else={<BotPanel serverId="host-local" workspaceId="host-local/wks-foundation" />}
            >
              <Text accessibilityLabel="opened" class="text-xs text-muted-foreground">
                {`opened: ${store
                  .openPanels(store.activeWorkspaceId() ?? "", "host-local")
                  .map((panel) => panel.target.kind)
                  .join(",")}`}
              </Text>
              <BotDirectory />
            </If>
          </If>
        </View>
      </BotPortContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
