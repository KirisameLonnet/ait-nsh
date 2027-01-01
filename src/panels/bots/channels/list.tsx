// The Bot's external channels.

import { signal, View } from "nsh";

import { Button } from "@/ui";

import { ErrorText, Hint, Loading, Section } from "../common";
import { copy } from "../copy";
import { query } from "../query";
import type { BotScope } from "../scope";
import type { BotChannel } from "../types";
import { AddChannel, channelKinds } from "./add";
import { GithubForm } from "./github";
import { ChannelRow } from "./row";

export function ChannelsSection(props: { scope: BotScope; active: boolean }) {
  const { port, ws } = props.scope;
  const adding = signal(false);
  const editing = signal<BotChannel | null>(null);
  const channels = query(
    () => ws,
    () => port.channels(ws),
    () => 10_000,
  );
  const types = query(
    () => ws,
    () => port.channelTypes(ws),
  );
  const readOnly = () => !props.scope.canManage();
  const external = () =>
    (channels.data() ?? []).filter((one) => !one.deleted && one.config.kind !== "builtin");
  const reception = (channel: BotChannel) =>
    channel.config.kind === "feishu" || channel.config.kind === "lark";
  const chats = query(
    () =>
      !readOnly() && props.scope.has("workspaceBotChatReception") && external().some(reception) ? ws : null,
    () => port.chats(ws),
    () => 10_000,
  );
  const kinds = () => (types.data() ? channelKinds(types.data()!, props.scope.has) : []);
  const done = () => {
    adding.set(false);
    editing.set(null);
    channels.refetch();
  };
  return (
    <Section title={copy.channels}>
      <If when={channels.loading()}>
        <Loading />
      </If>
      <ErrorText text={channels.error() ?? types.error()} />
      <If when={channels.error() ?? types.error()}>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            channels.refetch();
            types.refetch();
          }}
        >
          {copy.reload}
        </Button>
      </If>
      <Hint text={!readOnly() && !props.active ? copy.resumeToEdit : undefined} />
      <Each of={external()} key={(one) => one.id}>
        {(one) => (
          <ChannelRow
            scope={props.scope}
            channel={one()}
            active={props.active}
            chats={
              !readOnly() && props.scope.has("workspaceBotChatReception") && reception(one()) ? chats : undefined
            }
            onChanged={() => channels.refetch()}
            onEdit={() => editing.set(one())}
          />
        )}
      </Each>
      <If when={readOnly() ? null : editing()}>
        {(channel) => (
          <Each of={[channel()]} key={(one) => one.id}>
            {(one) => <GithubForm scope={props.scope} channel={one()} active={props.active} onDone={done} />}
          </Each>
        )}
      </If>
      <If when={!readOnly() && adding() && kinds().length > 0}>
        <AddChannel scope={props.scope} kinds={kinds()} active={props.active} onDone={done} />
      </If>
      <If when={!readOnly() && !adding() && kinds().length > 0}>
        <Button size="sm" variant="ghost" disabled={!props.active} onPress={() => adding.set(true)}>
          {copy.addChannel}
        </Button>
      </If>
    </Section>
  );
}
