// The list of session configurations the Bot may start Agents with.

import { linkedSignal, signal, Text, View } from "nsh";

import { Button } from "@/ui";

import { Buttons, Choice, ErrorText, Hint, Loading, Toggle } from "./common";
import { copy } from "./copy";
import { type Providers, selectableModels } from "./execution";
import { query } from "./query";
import type { BotScope } from "./scope";
import type { BotAgentConfig, BotFeature, BotPermissions } from "./types";

const EMPTY: BotAgentConfig = { provider: "", model: "", modeId: "", thinkingOptionId: null, featureValues: {} };

/** Provider feature order can change between discovery and a saved profile. */
export const configIdentity = (config: BotAgentConfig) =>
  JSON.stringify([
    config.provider,
    config.model,
    config.modeId,
    config.thinkingOptionId,
    Object.entries(config.featureValues).sort(([a], [b]) => a.localeCompare(b)),
  ]);

function featureValues(features: readonly BotFeature[], edits: BotAgentConfig["featureValues"]) {
  const values: BotAgentConfig["featureValues"] = {};
  for (const feature of features) {
    const value = edits[feature.id] ?? feature.value;
    if (feature.type === "toggle" && typeof value === "boolean") values[feature.id] = value;
    if (feature.type === "select" && typeof value === "string" && feature.options.some((one) => one.id === value)) {
      values[feature.id] = value;
    }
  }
  return values;
}

interface ListProps {
  scope: BotScope;
  providers: Providers;
  value: BotPermissions;
  onChange: (configs: BotAgentConfig[]) => void;
  onEditing?: (editing: boolean) => void;
  disabled: boolean;
}

export function AgentConfigs(props: ListProps) {
  const configs = () => props.value.agentConfigs ?? [];
  const legacy = () => Object.entries(props.value.modes);
  /** `null`: not editing; `""`: adding; else the identity of the edited entry. */
  const editing = signal<string | null>(null);
  const edit = (key: string | null) => {
    editing.set(key);
    props.onEditing?.(key !== null);
  };
  const busy = () => props.disabled || editing() !== null;
  const entry = (config: BotAgentConfig) => props.providers.ready().find((one) => one.provider === config.provider);
  const unattended = (config: BotAgentConfig) =>
    entry(config)?.modes?.some((mode) => mode.id === config.modeId && (mode.isUnattended || mode.colorTier === "dangerous"));
  const describe = (config: BotAgentConfig) => {
    const model = selectableModels(entry(config)).find((one) => one.id === config.model);
    const mode = entry(config)?.modes?.find((one) => one.id === config.modeId);
    const thinking = model?.thinkingOptions?.find((one) => one.id === config.thinkingOptionId);
    return {
      unavailable: !model || !mode || Boolean(config.thinkingOptionId && !thinking),
      details: [
        mode?.label ?? config.modeId,
        thinking?.label ?? config.thinkingOptionId,
        ...Object.entries(config.featureValues).map(([id, value]) => `${id} = ${String(value)}`),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  };
  return (
    <View class="gap-3">
      <If when={legacy().length > 0}>
        <View class="gap-2">
          <Hint text={copy.agentLegacy} />
          <Hint text={legacy().map(([provider, modes]) => `${provider} · ${modes[0]}`).join("\n")} />
          <Button size="sm" variant="ghost" disabled={busy()} onPress={() => props.onChange([])}>
            {copy.agentClearLegacy}
          </Button>
        </View>
      </If>
      <If when={legacy().length === 0 && configs().length === 0 && editing() === null}>
        <Hint text={copy.agentEmpty} />
      </If>
      <Each of={configs()} key={configIdentity}>
        {(config) => (
          <View class="gap-1">
            <Text class="text-sm font-medium text-foreground">
              {`${entry(config())?.label || config().provider} / ${config().model}`}
            </Text>
            <Hint text={describe(config()).details} />
            <Hint text={describe(config()).unavailable ? copy.agentUnavailable : undefined} />
            <Hint text={unattended(config()) ? copy.unattendedModeHint : undefined} />
            <Buttons>
              <Button size="sm" variant="ghost" disabled={busy()} onPress={() => edit(configIdentity(config()))}>
                {copy.agentEdit}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy()}
                onPress={() => props.onChange(configs().filter((one) => one !== config()))}
              >
                {copy.agentRemove}
              </Button>
            </Buttons>
          </View>
        )}
      </Each>
      <If
        when={editing() !== null}
        else={
          <Button
            size="sm"
            variant="ghost"
            disabled={props.disabled || props.providers.ready().length === 0 || configs().length >= 64}
            onPress={() => edit("")}
          >
            {copy.agentAdd}
          </Button>
        }
      >
        <AgentEditor
          scope={props.scope}
          providers={props.providers}
          disabled={props.disabled}
          initial={configs().find((one) => configIdentity(one) === editing())}
          others={configs().filter((one) => configIdentity(one) !== editing())}
          onCancel={() => edit(null)}
          onSave={(next) => {
            const old = configs().find((one) => configIdentity(one) === editing());
            props.onChange(old ? configs().map((one) => (one === old ? next : one)) : [...configs(), next]);
            edit(null);
          }}
        />
      </If>
    </View>
  );
}

/** A partial edit stays local until the settings of this exact selection have loaded. */
function AgentEditor(props: {
  scope: BotScope;
  providers: Providers;
  disabled: boolean;
  initial: BotAgentConfig | undefined;
  others: BotAgentConfig[];
  onSave: (config: BotAgentConfig) => void;
  onCancel: () => void;
}) {
  const draft = signal<BotAgentConfig>(props.initial ?? EMPTY);
  const entry = () => props.providers.ready().find((one) => one.provider === draft().provider);
  const models = () => selectableModels(entry());
  const model = () => models().find((one) => one.id === draft().model);
  const modes = () => entry()?.modes ?? [];
  const thinking = () => model()?.thinkingOptions ?? [];
  const ready = () =>
    Boolean(
      model() &&
        modes().some((one) => one.id === draft().modeId) &&
        (thinking().length
          ? thinking().some((one) => one.id === draft().thinkingOptionId)
          : draft().thinkingOptionId === null),
    );
  const features = query(
    () =>
      ready() && !props.disabled
        ? JSON.stringify([draft().provider, draft().model, draft().modeId, draft().thinkingOptionId])
        : null,
    () => {
      const { provider, model: id, modeId, thinkingOptionId } = draft();
      return props.scope.port.providerFeatures(props.scope.ws, {
        provider,
        cwd: props.scope.cwd,
        model: id,
        modeId,
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
      });
    },
  );
  const values = () => featureValues(ready() ? (features.data() ?? []) : [], draft().featureValues);
  const config = () => ({ ...draft(), featureValues: values() });
  const duplicate = () => props.others.some((one) => configIdentity(one) === configIdentity(config()));
  const savable = () =>
    ready() &&
    features.data() !== undefined &&
    features.data()!.every((feature) => Object.hasOwn(values(), feature.id)) &&
    !duplicate();
  return (
    <View class="gap-3">
      <Choice
        label={copy.provider}
        value={draft().provider}
        options={props.providers.ready().map((one) => ({ id: one.provider, label: one.label || one.provider }))}
        disabled={props.disabled}
        onChange={(provider) => draft.set({ ...EMPTY, provider })}
      />
      <If when={entry()}>
        <Choice
          label={copy.model}
          value={draft().model}
          options={models().map((one) => ({ id: one.id, label: one.label !== one.id ? `${one.label} · ${one.id}` : one.id }))}
          disabled={props.disabled}
          onChange={(next) => draft.set({ ...EMPTY, provider: draft().provider, model: next })}
        />
      </If>
      <If when={entry() && (models().length === 0 || modes().length === 0)}>
        <Hint text={copy.agentUnavailable} />
      </If>
      <If when={thinking().length > 0}>
        <Choice
          label={copy.thinking}
          value={draft().thinkingOptionId ?? ""}
          options={thinking()}
          disabled={props.disabled}
          onChange={(next) => draft.set({ ...draft(), thinkingOptionId: next, featureValues: {} })}
        />
      </If>
      <If when={model() && modes().length > 0}>
        <Choice
          label={copy.mode}
          value={draft().modeId}
          options={modes().map((one) => ({ id: one.id, label: one.label }))}
          disabled={props.disabled}
          onChange={(next) => draft.set({ ...draft(), modeId: next, featureValues: {} })}
        />
      </If>
      <If when={features.loading()}>
        <Loading />
      </If>
      <ErrorText text={features.error()} />
      <If when={features.error()}>
        <Button size="sm" variant="ghost" onPress={() => features.refetch()}>
          {copy.retry}
        </Button>
      </If>
      <Each of={ready() ? (features.data() ?? []) : []} key={(feature) => feature.id}>
        {(feature) => (
          <If
            when={feature().type === "toggle"}
            else={
              <Choice
                label={feature().label}
                value={String(values()[feature().id] ?? "")}
                options={(feature() as Extract<BotFeature, { type: "select" }>).options}
                disabled={props.disabled}
                onChange={(value) => draft.set({ ...draft(), featureValues: { ...draft().featureValues, [feature().id]: value } })}
              />
            }
          >
            <Toggle
              label={feature().label}
              hint={feature().description}
              checked={values()[feature().id] === true}
              disabled={props.disabled}
              onChange={(value) => draft.set({ ...draft(), featureValues: { ...draft().featureValues, [feature().id]: value } })}
            />
          </If>
        )}
      </Each>
      <Hint text={duplicate() ? copy.agentDuplicate : undefined} />
      <Buttons>
        <Button size="sm" disabled={props.disabled || !savable()} onPress={() => props.onSave(config())}>
          {props.initial ? copy.save : copy.agentAdd}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => props.onCancel()}>
          Cancel
        </Button>
      </Buttons>
    </View>
  );
}
