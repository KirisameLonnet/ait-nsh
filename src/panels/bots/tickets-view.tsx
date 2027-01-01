// The Bot's tasks beside its chat: a count, the list with waiting ones first, and one task's detail.

import { Scroll, Text, View, signal, type Signal } from "nsh";

import { Button, Pressable } from "@/ui";

import { ErrorText, Hint } from "./common";
import { copy, fill } from "./copy";
import { query } from "./query";
import type { BotScope } from "./scope";
import { TicketDetail } from "./ticket-detail";
import { countOpenTickets, isTicketClosed, orderTickets, reportKindLabel, reportSourceLabel, ticketStatusLabel, ticketWaitingLabel } from "./tickets";
import type { BotTicketSummary } from "./types";

function TicketRow(props: { ticket: BotTicketSummary; onOpen: (id: string) => void }) {
  const facts = () => {
    const state =
      props.ticket.status === "waiting"
        ? ticketWaitingLabel(props.ticket.waiting?.reason)
        : ticketStatusLabel(props.ticket.status);
    return `${state} · ${fill(copy.tickets.agentCount, { count: props.ticket.assignments?.length ?? 0 })}`;
  };
  const latest = () => {
    const report = props.ticket.latestReport;
    return report
      ? `${reportSourceLabel(report.source)}: ${report.text?.trim() || reportKindLabel(report.kind)}`
      : undefined;
  };
  return (
    <Pressable
      accessibilityLabel={`${props.ticket.title}, ${ticketStatusLabel(props.ticket.status)}`}
      onPress={() => props.onOpen(props.ticket.id)}
    >
      <View class="gap-1 py-2">
        <Text class="line-clamp-1 text-sm font-medium text-foreground">{props.ticket.title}</Text>
        <Hint text={facts()} />
        <Hint text={latest()} />
      </View>
    </Pressable>
  );
}

export function TicketsStrip(props: { scope: BotScope; selected: Signal<string | null> }) {
  const listed = signal(false);
  const showClosed = signal(false);
  const tickets = query(
    () => `${props.scope.ws}:${showClosed()}`,
    () => props.scope.port.tickets(props.scope.ws, showClosed()),
    () => 10_000,
  );
  const ordered = () => orderTickets(tickets.data() ?? []);
  const open = () => ordered().filter((one) => !isTicketClosed(one.status));
  const closed = () => ordered().filter((one) => isTicketClosed(one.status));
  const pill = () => {
    const counts = countOpenTickets(ordered());
    if (counts.open === 0) return copy.tickets.title;
    const parts = counts.waiting > 0 ? [fill(copy.tickets.pillWaiting, { count: counts.waiting })] : [];
    return [...parts, fill(copy.tickets.pillOpen, { count: counts.open })].join(" · ");
  };
  return (
    <View class="gap-2">
      <Button size="sm" variant="ghost" accessibilityLabel={copy.tickets.title} onPress={() => listed.update((on) => !on)}>
        {pill()}
      </Button>
      <ErrorText text={tickets.error()} />
      <If when={props.selected()}>
        {(id) => (
          <Each of={[id()]} key={(one) => one}>
            {() => (
              <TicketDetail
                scope={props.scope}
                ticketId={id()}
                onClose={() => props.selected.set(null)}
                onChanged={() => tickets.refetch()}
              />
            )}
          </Each>
        )}
      </If>
      <If when={listed() && !props.selected()}>
        <Scroll class="max-h-[240px]">
          <If when={tickets.data() !== undefined && open().length === 0}>
            <Hint text={copy.tickets.empty} />
          </If>
          <Each of={open()} key={(one) => one.id}>
            {(one) => <TicketRow ticket={one()} onOpen={(id) => props.selected.set(id)} />}
          </Each>
          <If when={showClosed()}>
            <Hint text={copy.tickets.closedHeading} />
            <If when={tickets.data() !== undefined && closed().length === 0}>
              <Hint text={copy.tickets.noClosed} />
            </If>
            <Each of={closed()} key={(one) => one.id}>
              {(one) => <TicketRow ticket={one()} onOpen={(id) => props.selected.set(id)} />}
            </Each>
          </If>
          <Button size="sm" variant="ghost" onPress={() => showClosed.update((on) => !on)}>
            {showClosed() ? copy.tickets.hideClosed : copy.tickets.showClosed}
          </Button>
        </Scroll>
      </If>
    </View>
  );
}
