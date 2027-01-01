// What the Bot panel needs from the app: one call per `bot.*` method and the few reads around them.
// `ws` is the workspace's key. A write is sent once: a lost connection never sends it again.

import { context } from "nsh";

import type * as T from "./types";

export interface BotHostState {
  readonly online: boolean;
  /** False for a guest of a shared Host: background tasks are the owner's (ADR-309). */
  readonly canManage: boolean;
  readonly features: readonly string[];
}

/** A `state`/`reason` answer of the setup methods. */
export interface SetupAnswer {
  state?: string;
  reason?: string;
  channel?: T.BotChannel;
  secret?: string;
  url?: string;
  pairingId?: string;
  scanId?: string;
  botUsername?: string;
  phoneNumber?: string;
  code?: string;
  expiresInSeconds?: number;
}

export type ScanKind = "feishu" | "weixin" | "qq";
export type PairKind = "telegram" | "imessage";

export interface BotPort {
  host(serverId: string): BotHostState;
  /** Calls `listener` when the Host reports a change of its providers. */
  onProviders(serverId: string, listener: () => void): () => void;
  providers(ws: string, cwd: string): Promise<T.BotProvider[]>;
  providerFeatures(
    ws: string,
    draft: { provider: string; cwd: string; model: string; modeId: string; thinkingOptionId?: string },
  ): Promise<T.BotFeature[]>;

  get(ws: string): Promise<T.BotView | null>;
  setup(
    ws: string,
    input: { execution: T.BotExecution; permissions?: T.BotPermissions; wakeScope?: T.BotWakeScope; clearMemory?: boolean },
  ): Promise<T.BotView>;
  update(ws: string, input: { execution?: T.BotExecution; wakeScope?: T.BotWakeScope }): Promise<T.BotView>;
  setPermissions(ws: string, permissions: T.BotPermissions): Promise<T.BotView>;
  pause(ws: string): Promise<T.BotView>;
  resume(ws: string): Promise<T.BotView>;
  remove(ws: string): Promise<void>;
  memory(ws: string): Promise<{ text: string; revision: string }>;
  saveMemory(ws: string, text: string, expected: string): Promise<string>;
  notifications(ws: string, limit: number): Promise<T.BotLoggedNotification[]>;

  conversations(ws: string): Promise<T.BotConversation[]>;
  openConversation(ws: string): Promise<T.BotConversation>;
  resetConversation(ws: string, conversationId: string): Promise<T.BotConversation>;
  resetContext(ws: string): Promise<T.BotConversation>;
  send(
    ws: string,
    message: { conversationId: string; messageId: string; text: string; images?: T.BotImage[] },
  ): Promise<T.BotTurn>;
  /** The bytes of a picture a turn names, an absolute path on the Host. */
  picture(ws: string, path: string): Promise<{ bytes: Uint8Array; mime: string }>;
  history(ws: string, conversationId: string, afterSequence: number): Promise<{ turns: T.BotTurn[]; nextSequence: number | null }>;
  turn(ws: string, turnId: string): Promise<T.BotTurn>;
  cancelTurn(ws: string, turnId: string): Promise<void>;

  tickets(ws: string, includeClosed: boolean): Promise<T.BotTicketSummary[]>;
  ticket(ws: string, ticketId: string): Promise<T.BotTicket>;
  updateTicket(ws: string, ticketId: string, status: "open" | "done" | "failed" | "cancelled", outcome?: string): Promise<T.BotTicket>;
  answerTicket(ws: string, ticketId: string, agentId: string, answer: string): Promise<{ ticket: T.BotTicket; delivered: boolean }>;

  channels(ws: string): Promise<T.BotChannel[]>;
  channelTypes(ws: string): Promise<string[]>;
  channelStatus(ws: string, channelId: string): Promise<unknown>;
  createChannel(ws: string, channelId: string, config: T.BotChannelConfig, enabled: boolean): Promise<void>;
  updateChannel(
    ws: string,
    channelId: string,
    change: { enabled: boolean; access?: T.BotChannelAccess; config?: T.BotChannelConfig },
  ): Promise<void>;
  deleteChannel(ws: string, channelId: string): Promise<void>;
  chats(ws: string): Promise<T.BotChat[]>;
  updateChat(ws: string, chat: { channelId: string; peer: string; enabled: boolean; listenAllMessages: boolean }): Promise<T.BotChat>;

  scanStart(ws: string, kind: ScanKind, allowGroups: boolean): Promise<SetupAnswer>;
  scanStatus(ws: string, kind: ScanKind, scanId: string): Promise<SetupAnswer>;
  scanCancel(ws: string, kind: ScanKind, scanId: string): Promise<void>;
  telegramPairStart(ws: string, token: string, allowGroups: boolean): Promise<SetupAnswer>;
  imessagePairStart(ws: string, input: { projectId: string; apiKey: string; handle: string }): Promise<SetupAnswer>;
  pairStatus(ws: string, kind: PairKind, pairingId: string): Promise<SetupAnswer>;
  pairCancel(ws: string, kind: PairKind, pairingId: string): Promise<void>;
  connectApp(
    ws: string,
    kind: "feishu" | "lark" | "qq",
    input: { channelId: string; appId: string; appSecret: string; allowGroups: boolean },
  ): Promise<void>;
  webhookCreate(ws: string): Promise<SetupAnswer>;
  webhookRotate(ws: string, channelId: string): Promise<SetupAnswer>;
  githubCreate(ws: string, channelId: string, config: T.BotChannelConfig, enabled: boolean): Promise<SetupAnswer>;
  githubConfigure(
    ws: string,
    input: {
      channelId: string;
      clientId: string;
      privateKey?: string;
      mention?: string;
      repositories: T.GithubRepositoryBinding[];
      statusLanguage?: "en" | "zh-cn";
      editing: boolean;
      enabled: boolean;
    },
  ): Promise<SetupAnswer>;
}

export const BotPortContext = context<BotPort | undefined>(undefined);

export function useBotPort(): BotPort {
  const port = BotPortContext();
  if (!port) throw new Error("BotPortContext is not provided");
  return port;
}
