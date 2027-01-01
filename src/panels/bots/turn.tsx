// One exchange: the prompt, or for a wake turn what started it, then the Bot's reply.

import { Text, token, View } from "nsh";
import { TextView } from "nsh/base";

import { Spinner } from "@/ui";

import { ErrorText, Hint } from "./common";
import { copy } from "./copy";
import { isTurnPending } from "./history";
import type { BotScope } from "./scope";
import { TurnImages } from "./turn-images";
import type { BotTurn } from "./types";
import { visibleBotMessages, WakeHeader } from "./wake";

export function TurnView(props: {
  turn: BotTurn;
  scope: BotScope;
  workspaceId: string;
  onOpenAgent: (agentId: string) => void;
  onOpenTicket?: (ticketId: string) => void;
}) {
  const pending = () => isTurnPending(props.turn);
  return (
    <View class="gap-3 px-4">
      <If
        when={props.turn.wake}
        else={
          <View class="max-w-[80%] gap-1 self-end rounded-(--radius) bg-muted px-4 py-3">
            <Text class="text-sm text-foreground">
              {props.turn.text}
            </Text>
            <If when={props.turn.images?.length}>
              <TurnImages scope={props.scope} paths={props.turn.images!.map((image) => image.path)} />
            </If>
          </View>
        }
      >
        <WakeHeader
          turn={props.turn}
          workspaceId={props.workspaceId}
          onOpenAgent={props.onOpenAgent}
          onOpenTicket={props.onOpenTicket}
        />
      </If>
      <Each of={visibleBotMessages(props.turn, pending())} key={(message) => message.id}>
        {(message) => (
          <TextView
            markdown={message().text}
            selectable
            options={{ streaming: message().status === "streaming" && pending() }}
          />
        )}
      </Each>
      <If when={(props.turn.wake || props.turn.passive) && props.turn.silent}>
        <Hint text={props.turn.passive ? copy.noReplyNeeded : copy.notifications.silent} />
      </If>
      <If when={pending()}>
        <View class="flex-row items-center gap-2">
          <Spinner diameter={12} tint={token("muted-foreground")} />
          <Hint text={copy.status[props.turn.status]} />
        </View>
      </If>
      <If when={!pending() && props.turn.status !== "completed"}>
        <Hint text={copy.status[props.turn.status]} />
      </If>
      <ErrorText text={props.turn.error ?? undefined} />
    </View>
  );
}
