// A turn that notifications started: what happened, in place of a user message.

import { Text, View } from "nsh";

import { Pressable } from "@/ui";

import { Hint } from "./common";
import { copy, fill } from "./copy";
import type { BotNotification, BotTurn, BotTurnMessage } from "./types";

/** The exact reply a Bot gives when a wake-up needs no message. */
const SILENT_REPLY = "NO_REPLY";

export function formatTime(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** Kinds from later Hosts read as a generic update. */
export function notificationKindLabel(kind: string): string {
  const labels = copy.notifications.kind as Record<string, string>;
  return (Object.hasOwn(labels, kind) ? labels[kind] : labels.other) as string;
}

/**
 * A turn's assistant messages as the chat shows them. A wake or passive turn never shows the
 * silent sentinel, nor text that may still become it while it streams.
 */
export function visibleBotMessages(turn: BotTurn, pending: boolean): BotTurnMessage[] {
  const messages: BotTurnMessage[] = turn.messages?.length
    ? turn.messages
    : turn.reply
      ? [{ id: "legacy", text: turn.reply, status: "completed" }]
      : [];
  if (!turn.wake && !turn.passive) return messages;
  if (turn.silent) return [];
  return messages.filter((message) => {
    const text = message.text.trim();
    if (text === SILENT_REPLY) return false;
    return !(pending && text.length > 0 && SILENT_REPLY.startsWith(text));
  });
}

export function WakeHeader(props: {
  turn: BotTurn;
  workspaceId: string;
  onOpenAgent: (agentId: string) => void;
  /** Absent when the Host serves no tickets, so a named task stays plain text. */
  onOpenTicket?: (ticketId: string) => void;
}) {
  // Subjects in another workspace of the Bot's scope stay plain text.
  const target = (one: BotNotification) =>
    one.workspaceId === props.workspaceId && one.agentId ? one.agentId : undefined;
  return (
    <View class="gap-2 rounded-(--radius) bg-muted p-3">
      <Hint text={copy.notifications.wokeBy} />
      <Each of={props.turn.wake?.notifications ?? []} key={(one) => one.id}>
        {(one) => (
          <View class="gap-1">
            <Pressable
              disabled={!target(one())}
              onPress={() => {
                const agent = target(one());
                if (agent) props.onOpenAgent(agent);
              }}
            >
              <Text class="line-clamp-2 text-sm text-foreground">{one().title}</Text>
            </Pressable>
            <Hint text={notificationKindLabel(one().kind)} />
            <Hint text={one().summary ?? undefined} />
            <If when={one().ticketId}>
              <Pressable disabled={!props.onOpenTicket} onPress={() => props.onOpenTicket?.(one().ticketId!)}>
                <Text class="line-clamp-1 text-xs text-primary">
                  {fill(copy.tickets.linked, { title: one().ticketTitle?.trim() || copy.tickets.untitled })}
                </Text>
              </Pressable>
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}
