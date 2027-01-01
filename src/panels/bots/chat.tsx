// The Bot's conversations: the built-in one to write in, other channels' read-only.

import { computed, effect, Image, signal, Text, View } from "nsh";

import {
  Button,
  Input,
  MessageScroller,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/ui";

import { Buttons, Choice, ErrorText, Hint, Loading } from "./common";
import { copy } from "./copy";
import { selectableModels, useBotProviders } from "./execution";
import { fetchHistory, isTurnPending, mergeTurns } from "./history";
import { encodePictures, usePictures } from "./pictures";
import { action, query, type Query } from "./query";
import type { BotScope } from "./scope";
import { TicketsStrip } from "./tickets-view";
import { TurnView } from "./turn";
import type { BotConversation, BotImage, BotTurn, BotView } from "./types";

const CHANNEL_NAMES: Record<string, string> = {
  telegram: copy.telegram,
  feishu: copy.feishu,
  lark: copy.lark,
  weixin: copy.weixin,
  qq: copy.qq,
  photon_imessage: copy.imessage,
  webhook: copy.webhook,
  github: copy.githubChannel.github,
};

/** A label a person recognizes another channel's conversation by. */
export function conversationLabel(conversation: BotConversation): string {
  const channel = CHANNEL_NAMES[conversation.channelKind ?? ""] ?? copy.conversationOtherChannel;
  const parts = [channel, conversation.peer];
  if (conversation.sender !== conversation.peer) parts.push(conversation.sender);
  const label = parts.join(" · ");
  return conversation.thread ? `${label} #${conversation.thread}` : label;
}

export function BotChat(props: { scope: BotScope; bot: BotView; onOpenSettings: () => void }) {
  const { port, ws } = props.scope;
  const writable = () => props.scope.canManage() && props.bot.state.kind === "active";
  const conversations = query(
    () => ws,
    async () =>
      [...(await port.conversations(ws))].sort((a, b) =>
        (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""),
      ),
    () => 10_000,
  );
  const builtin = (one: BotConversation) =>
    one.channelKind === "builtin" || one.channelId === props.bot.builtinChannelId;
  const opened = query(
    () => (writable() ? ws : null),
    () => port.openConversation(ws),
  );
  const own = () => (writable() ? opened.data() : conversations.data()?.find(builtin));
  // A reset retires the published session; its open tab could only show a load error.
  let published: string | undefined;
  effect(() => {
    const next = own()?.sessionAgentId;
    if (!next) return;
    const previous = published;
    published = next;
    if (previous && previous !== next) queueMicrotask(() => props.scope.closeAgent(previous));
  });
  const viewedId = signal("");
  const viewed = () => conversations.data()?.find((one) => one.id === viewedId() && !builtin(one));
  const activeId = computed(() => viewed()?.id ?? own()?.id ?? null);
  const history: Query<BotTurn[]> = query<BotTurn[]>(
    () => activeId(),
    async (cached) => {
      const id = activeId()!;
      const fetched = await fetchHistory(port, ws, id, cached);
      // A message may have been accepted while the history read was in flight.
      return mergeTurns(history.data() ?? [], fetched);
    },
    (turns) => (turns?.some(isTurnPending) ? 1000 : 3000),
  );
  const turns = () => history.data() ?? [];
  const pendingTurn = () => turns().find(isTurnPending);

  const text = signal("");
  const pictures = usePictures();
  const imagesSupported = () => props.scope.has("workspaceBotImages");
  const send = action();
  // One message as last sent, so that sending it again is the same input to the Host.
  let attempt: { key: string; message: { conversationId: string; messageId: string; text: string; images?: BotImage[] } } | null =
    null;
  const sendable = () => Boolean(text().trim()) || pictures.pictures().length > 0;
  const submit = () => {
    const conversation = own();
    if (!conversation || !writable() || !sendable()) return;
    const written = text();
    const attached = pictures.pictures();
    void send.run(async () => {
      if (new TextEncoder().encode(written).length > 16 * 1024) throw new Error(copy.tooLong);
      const key = JSON.stringify([conversation.id, written, attached.map((one) => one.id)]);
      if (attempt?.key !== key) {
        const images = await encodePictures(attached);
        attempt = {
          key,
          message: {
            conversationId: conversation.id,
            messageId: crypto.randomUUID(),
            text: written,
            // Absent without pictures: Hosts that predate them reject the field.
            ...(images ? { images } : {}),
          },
        };
      }
      const turn = await port.send(ws, attempt.message);
      attempt = null;
      // Text typed while the send was in flight is the next message.
      if (text() === written) text.set("");
      pictures.remove(attached);
      if (activeId() === turn.conversationId) history.set(mergeTurns(turns(), [turn]));
    });
  };
  const cancel = action();
  const reset = action();
  const resetConversation = async () => {
    const conversation = own();
    if (!conversation) return;
    const shared = props.scope.has("workspaceBotSharedContext");
    const yes = await props.scope.confirm({
      title: copy.reset,
      message: shared ? copy.resetSharedConfirm : copy.resetConfirm,
      confirm: copy.reset,
    });
    if (!yes) return;
    await reset.run(async () => {
      const updated = await (shared ? port.resetContext(ws) : port.resetConversation(ws, conversation.id));
      opened.set(updated);
      // A reset changes generations and pending turns.
      history.set([]);
      history.refetch();
      conversations.refetch();
    });
  };

  const ticketsShown = () => props.scope.has("workspaceBotTickets") && props.bot.state.kind !== "retired";
  const openTicket = signal<string | null>(null);
  const providers = useBotProviders(props.scope, () => true);
  const modelLabel = () => {
    const entry = providers.all.data()?.find((one) => one.provider === props.bot.execution.provider);
    const models = selectableModels(entry);
    const wanted = props.bot.execution.model;
    const model = models.find((one) => one.id === wanted) ?? (wanted ? undefined : models.find((one) => one.isDefault));
    return model?.label ?? wanted ?? copy.defaultOption;
  };
  // Only a started turn of the current generation proves the published session exists.
  const session = () =>
    !viewed() && turns().some((turn) => turn.generation === own()?.generation && turn.status !== "queued")
      ? own()?.sessionAgentId
      : undefined;
  const external = () => (conversations.data() ?? []).filter((one) => !builtin(one));
  const disabled = () => !writable() || !own() || reset.pending();
  const errors = () =>
    [opened.error(), conversations.error(), history.error(), send.error(), reset.error(), cancel.error(), pictures.error()].filter(
      (error): error is string => Boolean(error),
    );

  return (
    <View class="min-h-0 flex-1 flex-col">
      <If when={history.loading() || (writable() && opened.loading())}>
        <Loading />
      </If>
      <MessageScroller class="min-h-0 flex-1" defaultScrollPosition="end" autoScroll>
        <MessageScrollerViewport
          each={turns()}
          keyExtractor={(turn) => turn.id}
          contentStyle={{ paddingVertical: 16, gap: 24 }}
          empty={
            <View class="items-center py-16">
              <Hint text={copy.emptyChat} />
            </View>
          }
        >
          {(turn) => (
            <MessageScrollerItem messageId={() => turn().id}>
              <TurnView
                turn={turn()}
                scope={props.scope}
                workspaceId={ws.slice(ws.indexOf("/") + 1)}
                onOpenAgent={props.scope.openAgent}
                onOpenTicket={ticketsShown() ? (id) => openTicket.set(id) : undefined}
              />
            </MessageScrollerItem>
          )}
        </MessageScrollerViewport>
      </MessageScroller>
      <View class="gap-2 px-4 py-3">
        <If when={session()}>
          {(agentId) => (
            <Button size="sm" variant="ghost" onPress={() => props.scope.openAgent(agentId())}>
              {copy.session}
            </Button>
          )}
        </If>
        <If when={ticketsShown()}>
          <TicketsStrip scope={props.scope} selected={openTicket} />
        </If>
        <Each of={errors()} key={(error) => error}>
          {(error) => <ErrorText text={error()} />}
        </Each>
        <If when={external().length > 0}>
          <Choice
            label={copy.conversation}
            value={viewed()?.id ?? ""}
            options={[
              { id: "", label: copy.conversationOwner },
              ...external().map((one) => ({ id: one.id, label: conversationLabel(one) })),
            ]}
            onChange={(id) => viewedId.set(id)}
          />
        </If>
        <If when={props.scope.canManage() && !viewed()}>
          <Buttons>
            <Each of={[...pictures.pictures()]} key={(picture) => picture.id}>
              {(picture) => (
                <View class="flex-row items-center gap-1">
                  <Image src={picture().uri} class="h-12 w-12 rounded-(--radius)" style={{ objectFit: "cover" }} />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={send.pending()}
                    accessibilityLabel={copy.removeImage}
                    onPress={() => pictures.remove([picture()])}
                  >
                    {`${picture().file.name || "image"} ×`}
                  </Button>
                </View>
              )}
            </Each>
          </Buttons>
          <Input
          multiline
            accessibilityLabel={copy.message}
            placeholder={copy.message}
            value={text()}
            disabled={disabled()}
            onValueChange={(value) => text.set(value)}
            onPaste={(event) => {
              if (imagesSupported() && !send.pending()) pictures.accept(event.files);
            }}
          />
          <View class="flex-row items-center gap-2.5">
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={`${copy.model}: ${modelLabel()}`}
              onPress={() => props.onOpenSettings()}
            >
              {modelLabel()}
            </Button>
            <View class="flex-1" />
            <If when={imagesSupported()}>
              <Button size="sm" variant="ghost" disabled={disabled() || send.pending()} onPress={() => void pictures.pick()}>
                {copy.addImage}
              </Button>
            </If>
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel={copy.reset}
              disabled={disabled() || Boolean(pendingTurn()) || send.pending()}
              onPress={() => void resetConversation()}
            >
              {copy.reset}
            </Button>
            <If when={pendingTurn()}>
              {(turn) => (
                <Button
                  size="sm"
                  variant="ghost"
                  accessibilityLabel={copy.stop}
                  disabled={cancel.pending()}
                  onPress={() => void cancel.run(async () => {
                    await port.cancelTurn(ws, turn().id);
                    history.refetch();
                  })}
                >
                  {copy.stop}
                </Button>
              )}
            </If>
            <Button size="sm" disabled={disabled() || send.pending() || !sendable()} onPress={submit}>
              {copy.send}
            </Button>
          </View>
        </If>
      </View>
    </View>
  );
}
