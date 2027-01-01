// `BotPort` on the `bot.*` methods. A workspace's key names its Host and its Bot. A write is sent
// once: the core does not repeat it after a lost connection, and nothing here does either.

import type { HostView } from "ait-client-core";
import { signal } from "nsh";

import type { BotPort, PairKind, ScanKind, SetupAnswer } from "../panels/bots/port";
import { type CorePort } from "./host";
import { splitKey } from "./keys";
import { list, obj } from "./wire";

export function createBotPort(core: CorePort): BotPort {
  const hosts = signal<HostView[]>([]);
  let watching = false;
  const views = () => {
    if (!watching) {
      watching = true;
      // A read may come from a computation, which must not write.
      queueMicrotask(() => {
        core.onHosts((next) => hosts.set(next));
        hosts.set(core.hosts());
      });
    }
    return hosts();
  };

  const send = async (serverId: string, method: string, params: Record<string, unknown>) => {
    // `undefined` members are not part of the request.
    const sent = JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
    return obj(await core.host(serverId).request(method, sent));
  };
  const call = (ws: string, method: string, params: Record<string, unknown> = {}) => {
    const [serverId, workspaceId] = splitKey(ws);
    return send(serverId, method, { workspaceId, ...params });
  };
  /** One field of the answer, as the protocol names it. */
  const field = async <T>(ws: string, name: string, method: string, params: Record<string, unknown> = {}) =>
    (await call(ws, method, params))[name] as T;
  const setup = async (ws: string, method: string, params: Record<string, unknown>) =>
    (await call(ws, method, params)) as SetupAnswer;
  const bot = <T>(ws: string, method: string, params: Record<string, unknown> = {}) =>
    field<T>(ws, "bot", method, params);

  const scan = (kind: ScanKind, step: string) => `bot.channel.${kind}.scan.${step}.request`;
  const pair = (kind: PairKind, step: string) => `bot.channel.${kind}.pair.${step}.request`;

  return {
    host(serverId) {
      const view = views().find((one) => one.serverId === serverId);
      return {
        online: view?.status === "online",
        canManage: view !== undefined && view.sharePermission == null,
        features: view?.features ?? [],
      };
    },
    onProviders(serverId, listener) {
      return core.host(serverId).onEvent("provider.snapshot.update", listener);
    },
    async providers(ws, cwd) {
      const [serverId] = splitKey(ws);
      return list((await send(serverId, "provider.snapshot.get.request", { cwd })).entries) as never;
    },
    async providerFeatures(ws, draft) {
      const [serverId] = splitKey(ws);
      const answer = await send(serverId, "provider.features.list.request", { draftConfig: draft });
      if (typeof answer.error === "string" && answer.error) throw new Error(answer.error);
      return list(answer.features) as never;
    },

    async picture(ws, path) {
      const [serverId] = splitKey(ws);
      const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
      const file = await core
        .host(serverId)
        .readFile({ cwd: path.slice(0, at) || "/", path: path.slice(at + 1), mode: "file", acceptBinary: true });
      return { bytes: file.bytes, mime: file.mime };
    },

    get: (ws) => bot(ws, "bot.get.request"),
    setup: (ws, input) => bot(ws, "bot.setup.request", { ...input }),
    update: (ws, input) => bot(ws, "bot.update.request", { ...input }),
    setPermissions: (ws, permissions) => bot(ws, "bot.permissions.update.request", { permissions }),
    pause: (ws) => bot(ws, "bot.pause.request"),
    resume: (ws) => bot(ws, "bot.resume.request"),
    async remove(ws) {
      await call(ws, "bot.remove.request");
    },
    async memory(ws) {
      const answer = await call(ws, "bot.memory.get.request");
      return { text: String(answer.text ?? ""), revision: String(answer.revision ?? "") };
    },
    saveMemory: (ws, text, expected) => field(ws, "revision", "bot.memory.update.request", { text, expected }),
    notifications: (ws, limit) => field(ws, "notifications", "bot.notifications.list.request", { limit }),

    conversations: (ws) => field(ws, "conversations", "bot.conversation.list.request"),
    openConversation: (ws) => field(ws, "conversation", "bot.conversation.open.request"),
    resetConversation: (ws, conversationId) =>
      field(ws, "conversation", "bot.conversation.reset.request", { conversationId }),
    resetContext: (ws) => field(ws, "conversation", "bot.context.reset.request"),
    send: (ws, message) => field(ws, "turn", "bot.message.send.request", { ...message }),
    async history(ws, conversationId, afterSequence) {
      const answer = await call(ws, "bot.history.get.request", { conversationId, afterSequence, limit: 50 });
      return { turns: list(answer.turns) as never, nextSequence: (answer.nextSequence ?? null) as number | null };
    },
    turn: (ws, turnId) => field(ws, "turn", "bot.turn.get.request", { turnId }),
    async cancelTurn(ws, turnId) {
      await call(ws, "bot.turn.cancel.request", { turnId });
    },

    tickets: (ws, includeClosed) =>
      field(ws, "tickets", "bot.ticket.list.request", includeClosed ? { includeClosed, limit: 64 } : { limit: 50 }),
    ticket: (ws, ticketId) => field(ws, "ticket", "bot.ticket.get.request", { ticketId }),
    updateTicket: (ws, ticketId, status, outcome) =>
      field(ws, "ticket", "bot.ticket.update.request", { ticketId, status, outcome }),
    async answerTicket(ws, ticketId, agentId, answer) {
      const result = await call(ws, "bot.ticket.answer.request", { ticketId, agentId, answer });
      return { ticket: result.ticket as never, delivered: result.delivered === true };
    },

    channels: (ws) => field(ws, "channels", "bot.channel.list.request"),
    async channelTypes(ws) {
      const [serverId] = splitKey(ws);
      return list((await send(serverId, "bot.channel.types.request", {})).supported).map(String);
    },
    channelStatus: (ws, channelId) => field(ws, "connection", "bot.channel.status.request", { channelId }),
    async createChannel(ws, channelId, config, enabled) {
      await call(ws, "bot.channel.create.request", { channelId, config, enabled });
    },
    async updateChannel(ws, channelId, change) {
      await call(ws, "bot.channel.update.request", { channelId, ...change });
    },
    async deleteChannel(ws, channelId) {
      await call(ws, "bot.channel.delete.request", { channelId });
    },
    chats: (ws) => field(ws, "chats", "bot.chat.list.request"),
    updateChat: (ws, chat) => field(ws, "chat", "bot.chat.update.request", { ...chat }),

    scanStart: (ws, kind, allowGroups) => setup(ws, scan(kind, "start"), { allowGroups }),
    scanStatus: (ws, kind, scanId) => setup(ws, scan(kind, "status"), { scanId }),
    async scanCancel(ws, kind, scanId) {
      await call(ws, scan(kind, "cancel"), { scanId });
    },
    telegramPairStart: (ws, token, allowGroups) => setup(ws, pair("telegram", "start"), { token, allowGroups }),
    imessagePairStart: (ws, input) => setup(ws, pair("imessage", "start"), { ...input }),
    pairStatus: (ws, kind, pairingId) => setup(ws, pair(kind, "status"), { pairingId }),
    async pairCancel(ws, kind, pairingId) {
      await call(ws, pair(kind, "cancel"), { pairingId });
    },
    async connectApp(ws, kind, input) {
      // Only the Feishu and Lark methods take a sender list.
      const senders = kind === "qq" ? {} : { allowedSenders: [] };
      await call(ws, `bot.channel.${kind}.connect.request`, { ...input, ...senders });
    },
    webhookCreate: (ws) => setup(ws, "bot.channel.webhook.create.request", {}),
    webhookRotate: (ws, channelId) => setup(ws, "bot.channel.webhook.rotate.request", { channelId }),
    githubCreate: (ws, channelId, config, enabled) =>
      setup(ws, "bot.channel.github.create.request", { channelId, config, enabled }),
    githubConfigure: (ws, input) => setup(ws, "bot.channel.github.configure.request", { ...input }),
  };
}
