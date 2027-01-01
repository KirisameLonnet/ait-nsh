// One task: what was asked, its Agents, pull requests and history, and the owner's actions.

import { openUrl, Scroll, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button, Pressable } from "@/ui";

import { Buttons, ErrorText, Hint, Loading, Section, TextField } from "./common";
import { copy, fill } from "./copy";
import { action, isBotConflict, query } from "./query";
import type { BotScope } from "./scope";
import {
  isTicketClosed,
  pullStateLabel,
  reportKindLabel,
  reportSourceLabel,
  ticketStatusLabel,
  ticketWaitingLabel,
} from "./tickets";
import type { BotTicket } from "./types";
import { formatTime } from "./wake";

export function TicketDetail(props: {
  scope: BotScope;
  ticketId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const store = AitStoreContext();
  const { port, ws } = props.scope;
  const detail = query(
    () => props.ticketId,
    () => port.ticket(ws, props.ticketId),
    () => 5_000,
  );
  const update = action();
  const answer = action();
  const outcome = signal("");
  const reply = signal("");
  const queued = signal(false);
  const readOnly = () => !props.scope.canManage();
  const workspaceId = ws.slice(ws.indexOf("/") + 1);
  const agentName = (id: string) =>
    store.agentById(`${props.scope.serverId}/${id}`, props.scope.serverId)?.title?.trim() || fill(copy.tickets.agentFallback, { id: id.slice(0, 8) });

  const setStatus = async (status: "open" | "done" | "cancelled") => {
    if (status === "cancelled") {
      const yes = await props.scope.confirm({
        title: copy.tickets.cancel,
        message: copy.tickets.cancelConfirm,
        confirm: copy.tickets.cancel,
      });
      if (!yes) return;
    }
    const note = status === "open" ? "" : outcome().trim();
    await update.run(async () => {
      try {
        detail.set(await port.updateTicket(ws, props.ticketId, status, note || undefined));
        outcome.set("");
        props.onChanged();
      } catch (error) {
        if ((error as { code?: unknown }).code === "resource_exhausted") throw new Error(copy.tickets.openLimit);
        if (!isBotConflict(error)) throw error;
        detail.refetch();
        throw new Error(copy.tickets.conflict);
      }
    });
  };
  // The answer names the worker whose question was shown: the Host refuses it once the wait moved.
  const sendAnswer = (ticket: BotTicket) =>
    answer.run(async () => {
      const agentId = ticket.waiting?.agentId;
      if (!agentId) return;
      try {
        const result = await port.answerTicket(ws, props.ticketId, agentId, reply().trim());
        detail.set(result.ticket);
        reply.set("");
        queued.set(!result.delivered);
        props.onChanged();
      } catch (error) {
        if (!isBotConflict(error)) throw error;
        detail.refetch();
        throw new Error(copy.tickets.answerConflict);
      }
    });

  return (
    <View class="gap-3 rounded-(--radius) bg-card p-4">
      <View class="flex-row items-center justify-between gap-3">
        <Text class="line-clamp-1 min-w-0 flex-1 text-sm font-medium text-foreground">
          {detail.data()?.title ?? copy.tickets.title}
        </Text>
        <Button size="sm" variant="ghost" accessibilityLabel={copy.close} onPress={() => props.onClose()}>
          {copy.close}
        </Button>
      </View>
      <If when={detail.loading()}>
        <Loading />
      </If>
      <ErrorText text={detail.error()} />
      <If when={detail.data()}>
        {(ticket) => (
          <View class="gap-3">
            <Scroll class="max-h-[280px]">
              <View class="gap-3">
                <Hint
                  text={
                    ticket().status === "waiting"
                      ? `${ticketStatusLabel(ticket().status)} · ${ticketWaitingLabel(ticket().waiting?.reason)}`
                      : ticketStatusLabel(ticket().status)
                  }
                />
                <If when={ticket().status === "waiting" && ticket().waiting?.question}>
                  <Section title={copy.tickets.question}>
                    <Text class="text-sm text-foreground">{ticket().waiting?.question ?? ""}</Text>
                  </Section>
                </If>
                <If when={isTicketClosed(ticket().status)}>
                  <Section title={copy.tickets.outcome}>
                    <Hint text={ticket().outcome?.trim() || copy.tickets.noOutcome} />
                  </Section>
                </If>
                <Section title={copy.tickets.request}>
                  <Text class="text-sm text-foreground">{ticket().request.trim() || ticket().title}</Text>
                </Section>
                <Section title={copy.tickets.agents}>
                  <If when={(ticket().assignments?.length ?? 0) === 0}>
                    <Hint text={copy.tickets.noAgents} />
                  </If>
                  <Each of={ticket().assignments ?? []} key={(one) => one.agentId}>
                    {(one) => (
                      <Pressable
                        disabled={one().workspaceId !== workspaceId}
                        onPress={() => props.scope.openAgent(one().agentId)}
                      >
                        <Text class="line-clamp-1 text-sm text-foreground">{agentName(one().agentId)}</Text>
                      </Pressable>
                    )}
                  </Each>
                </Section>
                <If when={(ticket().pulls?.length ?? 0) > 0}>
                  <Section title={copy.tickets.pulls}>
                    <Each of={ticket().pulls ?? []} key={(pull) => pull.number}>
                      {(pull) => (
                        <View class="gap-1">
                          <Pressable onPress={() => void openUrl(pull().url).catch(() => {})}>
                            <Text class="text-sm text-primary">{`#${pull().number} ${pull().title}`}</Text>
                          </Pressable>
                          <Hint
                            text={[
                              pullStateLabel(pull().state),
                              pull().checks?.failing ? fill(copy.tickets.checksFailing, { count: pull().checks!.failing }) : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          />
                          <ErrorText
                            text={pull().error ? fill(copy.tickets.pullError, { error: pull().error! }) : undefined}
                          />
                        </View>
                      )}
                    </Each>
                  </Section>
                </If>
                <Section title={copy.tickets.history}>
                  <If when={(ticket().reports?.length ?? 0) === 0}>
                    <Hint text={copy.tickets.noReports} />
                  </If>
                  <Each of={ticket().reports ?? []} key={(report) => report.sequence}>
                    {(report) => (
                      <View class="gap-1">
                        <Hint
                          text={[
                            report().agentId ? agentName(report().agentId!) : reportSourceLabel(report().source),
                            reportKindLabel(report().kind),
                            report().status
                              ? fill(copy.tickets.movedTo, { status: ticketStatusLabel(report().status!) })
                              : "",
                            formatTime(report().at),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        />
                        <If when={report().text?.trim()}>
                          <Text class="text-sm text-foreground">{report().text ?? ""}</Text>
                        </If>
                      </View>
                    )}
                  </Each>
                </Section>
              </View>
            </Scroll>
            <If when={!readOnly()}>
              <View class="gap-2">
                <ErrorText text={update.error()} />
                <ErrorText text={answer.error()} />
                <Hint text={queued() ? copy.tickets.answerQueued : undefined} />
                <If
                  when={
                    props.scope.has("workspaceBotTicketAnswers") &&
                    ticket().status === "waiting" &&
                    ticket().waiting?.reason === "blocked"
                  }
                >
                  <TextField
                    label={copy.tickets.answerPlaceholder}
                    value={reply()}
                    disabled={answer.pending()}
                    onChange={(value) => reply.set(value.slice(0, 2048))}
                  />
                  <Button size="sm" disabled={answer.pending() || !reply().trim()} onPress={() => void sendAnswer(ticket())}>
                    {copy.tickets.sendAnswer}
                  </Button>
                </If>
                <If when={isTicketClosed(ticket().status)}>
                  <Button size="sm" variant="ghost" disabled={update.pending()} onPress={() => void setStatus("open")}>
                    {copy.tickets.reopen}
                  </Button>
                </If>
                <If when={ticket().status === "open" || ticket().status === "waiting"}>
                  <TextField
                    label={copy.tickets.outcome}
                    placeholder={copy.tickets.outcomePlaceholder}
                    value={outcome()}
                    disabled={update.pending()}
                    onChange={(value) => outcome.set(value.slice(0, 2048))}
                  />
                  <Buttons>
                    <Button size="sm" variant="ghost" disabled={update.pending()} onPress={() => void setStatus("cancelled")}>
                      {copy.tickets.cancel}
                    </Button>
                    <Button size="sm" disabled={update.pending()} onPress={() => void setStatus("done")}>
                      {copy.tickets.markDone}
                    </Button>
                  </Buttons>
                </If>
              </View>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
