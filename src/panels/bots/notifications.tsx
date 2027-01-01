// The wake scope and a short read-only list of recent notifications, which also shows the ones
// that did not wake the Bot and why.

import { Text, View } from "nsh";

import { Choice, ErrorText, Hint, Loading, Section } from "./common";
import { copy } from "./copy";
import { action, query } from "./query";
import type { BotScope } from "./scope";
import type { BotLoggedNotification, BotView, BotWakeScope } from "./types";
import { formatTime, notificationKindLabel } from "./wake";

export function WakeScopeField(props: {
  value: BotWakeScope;
  onChange: (value: BotWakeScope) => void;
  disabled: boolean;
}) {
  return (
    <View class="gap-1.5">
      <Choice
        label={copy.notifications.wakeScope}
        value={props.value}
        options={[
          { id: "own", label: copy.notifications.wakeScopeOwn },
          { id: "all", label: copy.notifications.wakeScopeAll },
        ]}
        onChange={(next) => props.onChange(next === "all" ? "all" : "own")}
        disabled={props.disabled}
      />
      <Hint text={copy.notifications.wakeScopeHint} />
    </View>
  );
}

function wakeLabel(wake: BotLoggedNotification["wake"]): string {
  const table = (labels: Record<string, string>, key: string) =>
    (Object.hasOwn(labels, key) ? labels[key] : labels.other) as string;
  return wake.state === "skipped"
    ? table(copy.notifications.skipped, wake.reason ?? "")
    : table(copy.notifications.state, wake.state);
}

export function NotificationSection(props: {
  scope: BotScope;
  bot: BotView;
  readOnly: boolean;
  onBot: (bot: BotView) => void;
}) {
  // A Host that advertises the method but returns no wake scope cannot accept it either.
  const available = () => props.scope.has("workspaceBotNotifications") && props.bot.wakeScope !== undefined;
  const recent = query(
    () => (available() ? props.scope.ws : null),
    () => props.scope.port.notifications(props.scope.ws, 10),
    () => 15_000,
  );
  const save = action();
  return (
    <If when={available()}>
      <Section title={copy.notifications.title}>
        <WakeScopeField
          value={props.bot.wakeScope ?? "own"}
          disabled={props.readOnly || save.pending()}
          onChange={(next) => {
            if (next === props.bot.wakeScope) return;
            // The execution stays absent: resending it could revert a change made elsewhere.
            void save.run(async () => props.onBot(await props.scope.port.update(props.scope.ws, { wakeScope: next })));
          }}
        />
        <ErrorText text={save.error()} />
        <Text class="text-sm text-foreground">{copy.notifications.recent}</Text>
        <If when={recent.loading()}>
          <Loading />
        </If>
        <ErrorText text={recent.error()} />
        <If when={recent.data()?.length === 0}>
          <Hint text={copy.notifications.empty} />
        </If>
        <Each of={recent.data() ?? []} key={(entry) => entry.sequence}>
          {(entry) => (
            <View class="gap-1">
              <Text class="line-clamp-2 text-sm text-foreground">{entry().notification.title}</Text>
              <Hint
                text={`${notificationKindLabel(entry().notification.kind)} · ${formatTime(entry().notification.at)} · ${wakeLabel(entry().wake)}`}
              />
            </View>
          )}
        </Each>
      </Section>
    </If>
  );
}
