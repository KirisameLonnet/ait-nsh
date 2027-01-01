// One connected channel: status, enabled, access, its own details, chats and removal.

import { Text, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, Choice, ErrorText, Hint, Loading, Segments, Toggle } from "../common";
import { copy, fill } from "../copy";
import { action, query, type Query } from "../query";
import type { BotScope } from "../scope";
import type { BotChannel, BotChannelAccess, BotChat } from "../types";
import { KIND_LABELS, type ExternalKind } from "./add";
import { WebhookDetails } from "./webhook";

function connectionSummary(connection: unknown, fallback: string): string {
  if (connection && typeof connection === "object") {
    const { error, state } = connection as { error?: unknown; state?: unknown };
    if (typeof error === "string" && error) return error;
    if (typeof state === "string" && state) return state;
  }
  return fallback;
}

export interface ChatList {
  chats: Query<BotChat[]>;
}

/** How one platform chat is received. */
function ChatPolicy(props: {
  scope: BotScope;
  chat: BotChat;
  platform: string;
  disabled: boolean;
  onChanged: (chat: BotChat) => void;
}) {
  const update = action();
  const mode = () =>
    !props.chat.enabled ? "off" : !props.chat.group ? "direct" : props.chat.listenAllMessages ? "all" : "mentions";
  const options = () => [
    { id: "off", label: copy.receptionOff },
    ...(props.chat.group
      ? [
          { id: "mentions", label: copy.receptionMentions },
          { id: "all", label: copy.receptionAll },
        ]
      : [{ id: "direct", label: copy.receptionDirect }]),
  ];
  return (
    <View class="gap-1">
      <Choice
        label={`${props.chat.group ? copy.groupChat : copy.directChat} · ${props.chat.peer}`}
        value={mode()}
        options={options()}
        disabled={props.disabled || update.pending()}
        onChange={(next) =>
          void update.run(async () =>
            props.onChanged(
              await props.scope.port.updateChat(props.scope.ws, {
                channelId: props.chat.channelId,
                peer: props.chat.peer,
                enabled: next !== "off",
                listenAllMessages: next === "off" ? props.chat.listenAllMessages : next === "all",
              }),
            ),
          )
        }
      />
      <Hint text={mode() === "all" ? fill(copy.listenAllPermissions, { platform: props.platform }) : undefined} />
      <ErrorText text={update.error()} />
    </View>
  );
}

export function ChannelRow(props: {
  scope: BotScope;
  channel: BotChannel;
  active: boolean;
  /** Present for platforms whose chats have their own reception settings. */
  chats?: Query<BotChat[]>;
  onChanged: () => void;
  onEdit: () => void;
}) {
  const { port, ws } = props.scope;
  const readOnly = () => !props.scope.canManage();
  const status = query(
    () => `${props.channel.id}:${props.channel.enabled}`,
    () => port.channelStatus(ws, props.channel.id),
    () => 15_000,
  );
  const toggle = action();
  const access = action();
  const remove = action();
  const busy = () => toggle.pending() || access.pending() || remove.pending();
  const kind = () => (props.channel.config.kind === "builtin" ? "" : KIND_LABELS[props.channel.config.kind as ExternalKind]);
  const title = () => ("appId" in props.channel.config ? `${kind()} · ${props.channel.config.appId}` : kind());
  const connection = () =>
    status.data() === undefined
      ? undefined
      : connectionSummary(status.data(), props.channel.enabled ? copy.channelConnected : copy.channelIdle);
  const change = (value: { enabled: boolean; access?: BotChannelAccess }) => async () => {
    await port.updateChannel(ws, props.channel.id, value);
    props.onChanged();
  };
  const removeChannel = async () => {
    const yes = await props.scope.confirm({
      title: copy.deleteChannel,
      message: copy.deleteChannelConfirm,
      confirm: copy.deleteChannel,
      destructive: true,
    });
    if (!yes) return;
    await remove.run(async () => {
      await port.deleteChannel(ws, props.channel.id);
      props.onChanged();
    });
  };
  const github = () => (props.channel.config.kind === "github" ? props.channel.config : undefined);
  const webhook = () => (props.channel.config.kind === "webhook" ? props.channel.config : undefined);
  const chats = () => props.chats?.data()?.filter((chat) => chat.channelId === props.channel.id);
  const currentAccess = () => props.channel.access ?? "same";
  return (
    <View class="gap-2 rounded-(--radius) bg-card p-4">
      <Text class="line-clamp-1 text-sm font-medium text-foreground">{title()}</Text>
      <Toggle
        label={copy.channelEnabled}
        hint={connection()}
        checked={props.channel.enabled}
        disabled={readOnly() || !props.active || busy()}
        onChange={(enabled) => void toggle.run(change({ enabled }))}
      />
      <ErrorText text={status.error() ?? toggle.error() ?? remove.error()} />
      <If when={props.scope.has("workspaceBotChannelAccess") && !readOnly() && !github()}>
        <Hint text={copy.channelAccess.title} />
        <Segments
          options={(["same", "observe", "chat"] as const).map((id) => ({ id, label: copy.channelAccess.option[id] }))}
          value={currentAccess()}
          disabled={!props.active || busy()}
          onChange={(next) => {
            if (next !== currentAccess()) {
              void access.run(change({ enabled: props.channel.enabled, access: next as BotChannelAccess }));
            }
          }}
        />
        <Hint text={copy.channelAccess.summary[currentAccess()]} />
        <ErrorText text={access.error()} />
      </If>
      <If when={webhook() && !readOnly()}>
        <WebhookDetails scope={props.scope} channelId={props.channel.id} url={webhook()!.url} disabled={busy()} />
      </If>
      <If when={github()}>
        <Hint
          text={fill(copy.githubChannel.summary, {
            mention: github()!.mention,
            count: github()!.repositories.length,
          })}
        />
      </If>
      <If when={props.chats}>
        <Hint text={copy.chatReceptionHint} />
        <If when={props.chats?.loading()}>
          <Loading />
        </If>
        <If when={props.chats?.error()}>
          <ErrorText text={props.chats?.error()} />
          <Button size="sm" variant="ghost" onPress={() => props.chats?.refetch()}>
            {copy.reload}
          </Button>
        </If>
        <If when={chats()?.length === 0}>
          <Hint text={copy.noExternalChats} />
        </If>
        <Each of={chats() ?? []} key={(chat) => chat.peer}>
          {(chat) => (
            <ChatPolicy
              scope={props.scope}
              chat={chat()}
              platform={kind()}
              disabled={readOnly() || !props.active}
              onChanged={(updated) =>
                props.chats?.set(
                  (props.chats.data() ?? []).map((one) =>
                    one.channelId === updated.channelId && one.peer === updated.peer ? updated : one,
                  ),
                )
              }
            />
          )}
        </Each>
      </If>
      <If when={!readOnly()}>
        <Buttons>
          <If when={github()}>
            <Button size="sm" variant="ghost" disabled={busy()} onPress={() => props.onEdit()}>
              {copy.githubChannel.manage}
            </Button>
          </If>
          <Button size="sm" variant="ghost" disabled={busy()} onPress={() => void removeChannel()}>
            {copy.deleteChannel}
          </Button>
        </Buttons>
      </If>
    </View>
  );
}
