// First setup: execution, permissions, wake scope and whether to clear the saved memory.

import { signal, View } from "nsh";

import { Button } from "@/ui";

import { ErrorText, Hint, Toggle } from "./common";
import { copy } from "./copy";
import { ExecutionFields, executionDraft, resolveExecution, useBotProviders } from "./execution";
import { PermissionFields } from "./permission-fields";
import { defaultBotPermissions } from "./permissions";
import { action, isBotConflict } from "./query";
import type { BotScope } from "./scope";
import type { BotPermissions, BotView, BotWakeScope } from "./types";
import { WakeScopeField } from "./notifications";

export function BotSetup(props: {
  scope: BotScope;
  onConfigured: (bot: BotView) => void;
  /** Another device configured a Bot first: read it instead of the wizard. */
  onConflict: () => void;
}) {
  const configuring = signal(false);
  const editingAgent = signal(false);
  const draft = signal(executionDraft());
  const clearMemory = signal(false);
  const permissionsDraft = signal<BotPermissions | null>(null);
  const wakeScope = signal<BotWakeScope>("own");
  const save = action();
  const providers = useBotProviders(props.scope, () => configuring());
  const has = (feature: string) => props.scope.has(feature);
  const execution = () => resolveExecution(draft(), providers.ready());
  const permissions = () =>
    permissionsDraft() ??
    defaultBotPermissions({
      legacyGroups: !has("workspaceBotPermissionGroups"),
      manageScope: has("workspaceBotManageScope"),
      agentConfigs: has("workspaceBotAgentConfigs"),
    });
  const disabled = () => save.pending();
  const submit = () =>
    save.run(async () => {
      try {
        const bot = await props.scope.port.setup(props.scope.ws, {
          execution: execution(),
          ...(has("workspaceBotPermissions") ? { permissions: permissions() } : {}),
          ...(has("workspaceBotNotifications") ? { wakeScope: wakeScope() } : {}),
          ...(clearMemory() ? { clearMemory: true } : {}),
        });
        props.onConfigured(bot);
      } catch (error) {
        if (isBotConflict(error)) props.onConflict();
        throw error;
      }
    });

  return (
    <View class="gap-4">
      <Toggle
        label={copy.enable}
        checked={configuring()}
        disabled={disabled()}
        onChange={(on) => {
          configuring.set(on);
          editingAgent.set(false);
        }}
      />
      <If when={configuring()}>
        <ExecutionFields
          providers={providers}
          value={draft()}
          onChange={(value) => draft.set(value)}
          disabled={disabled()}
          showMode={!has("workspaceBotPermissions")}
        />
        <If when={has("workspaceBotPermissions")}>
          <PermissionFields
            scope={props.scope}
            providers={providers}
            value={permissions()}
            onChange={(value) => permissionsDraft.set(value)}
            disabled={disabled()}
            onEditingAgent={(editing) => editingAgent.set(editing)}
            collapsed
          />
        </If>
        <If when={has("workspaceBotNotifications")}>
          <WakeScopeField value={wakeScope()} onChange={(value) => wakeScope.set(value)} disabled={disabled()} />
        </If>
        <Toggle
          label={copy.clearMemory}
          checked={clearMemory()}
          disabled={disabled()}
          onChange={(on) => clearMemory.set(on)}
        />
        <ErrorText text={save.error()} />
        <If when={providers.all.data() !== undefined && providers.ready().length === 0}>
          <Hint text={copy.noProviders} />
        </If>
        <Button disabled={disabled() || editingAgent() || !execution().provider} onPress={() => void submit()}>
          {copy.setup}
        </Button>
      </If>
    </View>
  );
}
