// The configured Bot's settings: pause and resume, execution, permissions, notifications, memory,
// channels and removal.

import { linkedSignal, signal, View } from "nsh";

import { Button } from "@/ui";

import { ChannelsSection } from "./channels/list";
import { ErrorText, Hint, Section, Toggle } from "./common";
import { copy } from "./copy";
import { ExecutionFields, executionDraft, resolveExecution, useBotProviders } from "./execution";
import { MemorySection } from "./memory";
import { NotificationSection } from "./notifications";
import { PermissionFields } from "./permission-fields";
import { action } from "./query";
import type { BotScope } from "./scope";
import type { BotPermissions, BotView } from "./types";

interface Props {
  scope: BotScope;
  bot: BotView;
  /** The Bot after a change, or `null` once removed. */
  onBot: (bot: BotView | null) => void;
  onReload: () => void;
}

function ModelSection(props: Props) {
  const draft = linkedSignal(() => executionDraft(props.bot.execution));
  const providers = useBotProviders(props.scope, () => true);
  const save = action();
  const execution = () => resolveExecution(draft(), providers.ready());
  const readOnly = () => !props.scope.canManage();
  return (
    <View class="gap-3">
      <ExecutionFields
        providers={providers}
        value={draft()}
        onChange={(value) => draft.set(value)}
        disabled={readOnly() || save.pending()}
        showMode={!props.scope.has("workspaceBotPermissions")}
      />
      <Hint
        text={
          execution().model !== props.bot.execution.model || execution().provider !== props.bot.execution.provider
            ? copy.configurationHint
            : undefined
        }
      />
      <ErrorText text={save.error()} />
      <If when={!readOnly()}>
        <Button
          size="sm"
          disabled={save.pending() || !execution().provider}
          onPress={() =>
            void save.run(async () =>
              props.onBot(await props.scope.port.update(props.scope.ws, { execution: execution() })),
            )
          }
        >
          {copy.save}
        </Button>
      </If>
    </View>
  );
}

/**
 * Permissions save as they change: each change sends the whole profile, and changes made while one
 * is in flight queue behind it in order.
 */
function PermissionsSection(props: Props) {
  const providers = useBotProviders(props.scope, () => true);
  const saving = signal<BotPermissions | null>(null);
  const error = signal<string | undefined>(undefined);
  const saved = signal(false);
  let queue: Promise<unknown> = Promise.resolve();
  const change = (next: BotPermissions) => {
    saving.set(next);
    saved.set(false);
    error.set(undefined);
    queue = queue.then(async () => {
      try {
        const bot = await props.scope.port.setPermissions(props.scope.ws, next);
        if (saving() === next) {
          saving.set(null);
          saved.set(true);
        }
        props.onBot(bot);
      } catch (failure) {
        if (saving() === next) saving.set(null);
        error.set(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };
  return (
    <Section title={copy.permissions}>
      <PermissionFields
        scope={props.scope}
        providers={providers}
        // The change being saved shows at once; a failed one falls back to what the Host holds.
        value={saving() ?? props.bot.permissions!}
        onChange={change}
        disabled={!props.scope.canManage()}
      />
      <ErrorText text={error()} />
      <Hint text={saved() ? copy.permissionsHint : undefined} />
    </Section>
  );
}

export function BotSettings(props: Props) {
  const toggle = action();
  const remove = action();
  const readOnly = () => !props.scope.canManage();
  const active = () => props.bot.state.kind === "active";
  const busy = () => toggle.pending() || remove.pending();
  const setEnabled = (on: boolean) =>
    toggle.run(async () =>
      props.onBot(await (on ? props.scope.port.resume(props.scope.ws) : props.scope.port.pause(props.scope.ws))),
    );
  const removeBot = async () => {
    const yes = await props.scope.confirm({
      title: copy.remove,
      message: copy.removeConfirm,
      confirm: copy.remove,
      destructive: true,
    });
    if (!yes) return;
    await remove.run(async () => {
      // Read first: removal retires the sessions these conversations publish.
      const published = await props.scope.port.conversations(props.scope.ws).catch(() => []);
      await props.scope.port.remove(props.scope.ws);
      for (const { sessionAgentId } of published) {
        if (sessionAgentId) props.scope.closeAgent(sessionAgentId);
      }
      props.onBot(null);
    });
  };
  return (
    <View class="gap-6">
      <Toggle
        label={copy.enable}
        hint={props.bot.state.kind === "paused" ? copy.paused : undefined}
        checked={active()}
        disabled={readOnly() || busy()}
        onChange={(on) => void setEnabled(on)}
      />
      <If when={props.bot.state.kind === "paused" && props.bot.state.reason === "directory_missing"}>
        <Hint text={copy.directoryMissing} />
      </If>
      <ErrorText text={toggle.error()} />
      <ModelSection {...props} />
      <If when={props.scope.has("workspaceBotPermissions") && props.bot.permissions}>
        <PermissionsSection {...props} />
      </If>
      <NotificationSection scope={props.scope} bot={props.bot} readOnly={readOnly()} onBot={props.onBot} />
      <MemorySection scope={props.scope} readOnly={readOnly()} active={active()} onPaused={props.onReload} />
      <ChannelsSection scope={props.scope} active={active()} />
      <ErrorText text={remove.error()} />
      <If when={!readOnly()}>
        <Button size="sm" variant="ghost" disabled={busy()} onPress={() => void removeBot()}>
          {copy.remove}
        </Button>
      </If>
    </View>
  );
}
