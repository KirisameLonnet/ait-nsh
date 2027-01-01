// Provider, model, permission mode and reasoning selectors shared by setup and settings.

import { cleanup, Text } from "nsh";

import { Choice, ErrorText } from "./common";
import { copy } from "./copy";
import { query, type Query } from "./query";
import type { BotScope } from "./scope";
import type { BotExecution, BotProvider } from "./types";

/** An empty string stands for the provider default. */
export interface ExecutionDraft {
  provider: string;
  model: string;
  modeId: string;
  thinking: string;
}

export const executionDraft = (execution?: BotExecution): ExecutionDraft => ({
  provider: execution?.provider ?? "",
  model: execution?.model ?? "",
  modeId: execution?.modeId ?? "",
  thinking: execution?.thinking ?? "",
});

/** The wire shape of a draft, falling back to the first ready provider. */
export const resolveExecution = (draft: ExecutionDraft, providers: readonly BotProvider[]): BotExecution => ({
  provider: draft.provider || providers[0]?.provider || "",
  model: draft.model || null,
  modeId: draft.modeId || null,
  thinking: draft.thinking || null,
});

export const selectableModels = (entry: BotProvider | undefined) =>
  (entry?.models ?? []).filter((model) => model.isSelectable !== false);

export interface Providers {
  /** Ready providers the Bot can run on. */
  ready(): BotProvider[];
  all: Query<BotProvider[]>;
}

export function useBotProviders(scope: BotScope, enabled: () => boolean): Providers {
  const all = query(
    () => (enabled() ? scope.ws : null),
    () => scope.port.providers(scope.ws, scope.cwd),
  );
  cleanup(scope.port.onProviders(scope.serverId, () => all.refetch()));
  return {
    all,
    ready: () => (all.data() ?? []).filter((one) => one.enabled !== false && one.status === "ready"),
  };
}

export function ExecutionFields(props: {
  providers: Providers;
  value: ExecutionDraft;
  onChange: (value: ExecutionDraft) => void;
  disabled: boolean;
  /** Hosts with Bot permissions run the Bot in the strictest mode, so the picker is hidden there. */
  showMode: boolean;
}) {
  const selected = () => props.value.provider || props.providers.ready()[0]?.provider || "";
  const entry = () => props.providers.ready().find((one) => one.provider === selected());
  const models = () => selectableModels(entry());
  const model = () =>
    models().find((one) => one.id === props.value.model) ??
    (props.value.model ? undefined : models().find((one) => one.isDefault));
  const options = (items: readonly { id: string; label: string }[]) => [
    { id: "", label: copy.defaultOption },
    ...items,
  ];
  return (
    <>
      <Choice
        label={copy.provider}
        value={selected()}
        options={props.providers.ready().map((one) => ({ id: one.provider, label: one.label || one.provider }))}
        onChange={(provider) => props.onChange({ provider, model: "", modeId: "", thinking: "" })}
        disabled={props.disabled}
      />
      <Choice
        label={copy.model}
        value={props.value.model}
        options={options(models())}
        onChange={(next) => props.onChange({ ...props.value, model: next, thinking: "" })}
        disabled={props.disabled}
      />
      <If when={props.showMode}>
        <Choice
          label={copy.mode}
          value={props.value.modeId}
          options={options(entry()?.modes ?? [])}
          onChange={(modeId) => props.onChange({ ...props.value, modeId })}
          disabled={props.disabled}
        />
      </If>
      <If when={entry()?.botSession?.aitTools === false}>
        <Text class="text-xs text-muted-foreground">{copy.noteNoAitTools}</Text>
      </If>
      <Choice
        label={copy.thinking}
        value={props.value.thinking}
        options={options(model()?.thinkingOptions ?? [])}
        onChange={(thinking) => props.onChange({ ...props.value, thinking })}
        disabled={props.disabled}
      />
      <ErrorText text={props.providers.all.error()} />
    </>
  );
}
