// A single session shared with this account, ported from upstream
// `vendor/ait/apps/mobile/src/components/sharing/shared-agent.tsx` and `use-shared-timeline.ts`.
// A narrow grant cannot subscribe or list anything around the session, so the timeline is read
// again after each answer: sooner while the agent runs.

import { cleanup, computed, effect, lifecycle, Scroll, signal, Text, token, untracked, View } from "nsh";

import type { HostProfile } from "@/contracts";
import { Button, Input, Spinner } from "@/ui";

import type { SharedAuthor, SharedEntry, SharedTimelinePage } from "./port";
import { shareErrorMessage, useSharingPort } from "./state";

const RUNNING_INTERVAL_MS = 1500;
const IDLE_INTERVAL_MS = 12_000;

/** The new tail, after the older pages already read when the history is continuous. */
function mergeTail(previous: SharedTimelinePage | null, next: SharedTimelinePage): SharedTimelinePage {
  const start = next.entries[0]?.seqStart;
  if (
    !previous ||
    next.reset ||
    !next.hasOlder ||
    next.epoch !== previous.epoch ||
    start === undefined ||
    !previous.entries.some((row) => row.seqStart === start)
  ) {
    return next;
  }
  return {
    ...next,
    entries: [...previous.entries.filter((row) => row.seqStart < start), ...next.entries],
    startCursor: previous.startCursor,
    hasOlder: previous.hasOlder,
  };
}

/** Who wrote a message, unless it was the reader. */
function authorName(author: SharedAuthor | undefined, accountId: string | null): string | null {
  if (!author) return null;
  if (author.kind === "owner") return "Owner";
  if (author.kind === "agent") return `Agent · ${author.shortId}`;
  if (author.userId === accountId) return null;
  return author.displayName?.trim() || "Guest";
}

export function SharedAgent(props: { readonly host: HostProfile; readonly onBack: () => void }) {
  const port = useSharingPort();
  const page = signal<SharedTimelinePage | null>(null);
  const failed = signal<string | null>(null);
  const loadingOlder = signal(false);
  const sending = signal(false);
  const sendFailed = signal(false);
  const draft = signal("");
  /** A sent message the next read has not answered for yet. */
  const pending = signal(false);
  const version = signal(0);

  const serverId = () => props.host.id;
  const agentId = () => props.host.share?.resourceKey ?? "";
  const online = computed(() => port.host(serverId()).online);
  const writable = computed(() => props.host.share?.canSendMessage === true);

  effect(() => {
    version();
    if (!online() || lifecycle() === "background") return;
    const id = untracked(serverId);
    const agent = untracked(agentId);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let running = false;
      try {
        const next = await port.sharedTimeline(id, agent);
        if (disposed) return;
        running = next.running;
        page.set(mergeTail(untracked(page), next));
        failed.set(null);
      } catch (error) {
        if (disposed) return;
        failed.set(shareErrorMessage(error));
      }
      pending.set(false);
      timer = setTimeout(() => void poll(), running ? RUNNING_INTERVAL_MS : IDLE_INTERVAL_MS);
    };
    void poll();
    cleanup(() => {
      disposed = true;
      clearTimeout(timer);
    });
  });

  const older = async () => {
    const held = page();
    if (!held?.startCursor || loadingOlder()) return;
    loadingOlder.set(true);
    try {
      const result = await port.sharedTimeline(serverId(), agentId(), held.startCursor);
      const current = untracked(page);
      if (
        current &&
        current.epoch === result.epoch &&
        !result.reset &&
        current.startCursor?.seq === held.startCursor.seq
      ) {
        page.set({
          ...current,
          startCursor: result.startCursor,
          hasOlder: result.hasOlder,
          entries: [...result.entries, ...current.entries],
        });
      }
    } catch (error) {
      failed.set(shareErrorMessage(error));
    } finally {
      loadingOlder.set(false);
    }
  };

  // The same text keeps its message id, so sending it again cannot post it twice.
  let attempt: { readonly text: string; readonly messageId: string } | null = null;
  const blocked = computed(() => {
    const text = draft().trim();
    const held = page();
    return !online() || !held || held.running || pending() || sending() || !text || text.startsWith("/");
  });
  const send = async () => {
    if (!writable() || blocked()) return;
    const text = draft().trim();
    sending.set(true);
    sendFailed.set(false);
    if (attempt?.text !== text) attempt = { text, messageId: crypto.randomUUID() };
    try {
      await port.sendShared(serverId(), agentId(), text, attempt.messageId);
      attempt = null;
      draft.set("");
      pending.set(true);
      version.update((n) => n + 1);
    } catch {
      sendFailed.set(true);
    } finally {
      sending.set(false);
    }
  };

  const messages = computed(() => (page()?.entries ?? []).filter((row) => row.kind !== "other"));
  const author = (row: SharedEntry) =>
    row.kind === "user" ? authorName(row.author, port.account().accountId) : null;

  return (
    <View class="gap-4">
      <View class="flex-row items-center gap-2">
        <Button size="sm" variant="ghost" onPress={() => props.onBack()}>
          Back
        </Button>
        <Text class="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {props.host.share?.displayName ?? props.host.name}
        </Text>
      </View>

      <If when={!online()}>
        <Text class="text-xs text-muted-foreground">This Host is unavailable.</Text>
      </If>
      <If when={failed()}>
        {(message) => <Text class="text-xs text-destructive">{`Could not load. ${message()}`}</Text>}
      </If>
      <If when={online() && !page() && !failed()}>
        <View class="min-h-[64px] items-center justify-center">
          <Spinner tint={token("muted-foreground")} />
        </View>
      </If>

      <Scroll style={{ maxHeight: 460 }}>
        <View class="gap-4">
          <If when={page()?.hasOlder}>
            <Button size="sm" variant="ghost" pending={loadingOlder()} onPress={() => void older()}>
              Load older
            </Button>
          </If>
          <Each of={messages()} key={(row) => row.seqStart}>
            {(row) => (
              <View
                class={
                  row().kind === "user"
                    ? "items-end gap-1 self-end rounded-xl bg-muted px-3 py-2"
                    : "gap-1"
                }
              >
                <Text class="text-sm text-foreground">{row().text}</Text>
                <If when={author(row())}>
                  {(name) => <Text class="text-xs text-muted-foreground">{name()}</Text>}
                </If>
              </View>
            )}
          </Each>
        </View>
      </Scroll>

      <If when={writable()} else={<Text class="text-xs text-muted-foreground">Read-only</Text>}>
        <View class="gap-2">
          <View class="flex-row items-center gap-2">
            <View class="min-w-0 flex-1">
              <Input
                size="sm"
                accessibilityLabel="Message"
                placeholder="Message Agent…"
                value={draft()}
                onValueChange={(next) => draft.set(next)}
              />
            </View>
            <Button size="sm" disabled={blocked()} pending={sending()} onPress={() => void send()}>
              Send
            </Button>
          </View>
          <If when={sendFailed()}>
            <Text class="text-xs text-destructive">
              The message may not have been sent. Sending it again will not post it twice.
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
