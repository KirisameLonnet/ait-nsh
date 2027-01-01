// Bot permissions shared by setup and settings: a preset level, the tool-group switches below it,
// and what Agents the Bot may start.

import { computed, signal, Text, View } from "nsh";

import { Button } from "@/ui";

import { AgentConfigs } from "./agent-configs";
import { Buttons, Choice, Hint, Section, Segments, Toggle } from "./common";
import { copy, fill } from "./copy";
import type { Providers } from "./execution";
import {
  applyBotPermissionLevel,
  BOT_PRESET_LEVELS,
  botPermissionLevel,
  type BotPermissionLevel,
  type BotPermissionSupport,
} from "./permissions";
import type { BotScope } from "./scope";
import type { BotPermissions, BotToolGroup } from "./types";

type Grantable = Exclude<BotToolGroup, "observe" | "workspaces">;
const GROUP_LABELS: Record<Grantable, string> = {
  agents: copy.groupAgents,
  create_agents: copy.groupCreateAgents,
  manage_agents: copy.groupManageAgents,
  create_workspaces: copy.groupCreateWorkspaces,
  stop: copy.groupStop,
  schedules: copy.groupSchedules,
  scripts: copy.groupScripts,
  terminals: copy.groupTerminals,
};
const RISKY: readonly Grantable[] = ["scripts", "terminals"];
const REACHING: readonly Grantable[] = ["agents", "manage_agents"];

export function PermissionFields(props: {
  scope: BotScope;
  providers: Providers;
  value: BotPermissions;
  onChange: (value: BotPermissions) => void;
  disabled: boolean;
  /** Setup shows the switches only for the custom level. */
  collapsed?: boolean;
  onEditingAgent?: (editing: boolean) => void;
}) {
  const legacy = () => !props.scope.has("workspaceBotPermissionGroups");
  const manageScope = () => props.scope.has("workspaceBotManageScope") && !legacy();
  const customPicked = signal(false);
  const support = (): BotPermissionSupport => ({ legacyGroups: legacy(), manageScope: manageScope() });
  const level = computed<BotPermissionLevel>(() =>
    customPicked() ? "custom" : botPermissionLevel(props.value, support()),
  );
  const agentGroups = (): Grantable[] =>
    legacy() ? ["agents", "stop"] : ["create_agents", "manage_agents", "stop"];
  const automationGroups = (): Grantable[] =>
    legacy() ? ["schedules", "scripts", "terminals"] : ["create_workspaces", "schedules", "scripts", "terminals"];
  const granted = (group: Grantable) =>
    props.value.groups.includes(group) ||
    (!legacy() &&
      (group === "create_agents" || group === "manage_agents") &&
      props.value.groups.includes("agents"));
  // Saving an edited profile drops the retired `agents` in favour of what it shows.
  const expanded = () =>
    props.value.groups.flatMap((id): BotToolGroup[] =>
      id === "agents" && !legacy() ? ["create_agents", "manage_agents"] : [id],
    );
  const setGroup = (group: Grantable, on: boolean) => {
    const current = expanded();
    const groups = on ? [...new Set([...current, group])] : current.filter((id) => id !== group);
    customPicked.set(false);
    props.onChange({ ...props.value, groups });
  };
  const setLevel = (next: string) => {
    if (next === "custom") {
      customPicked.set(true);
      return;
    }
    customPicked.set(false);
    props.onChange(applyBotPermissionLevel(props.value, next as "observe", support()));
  };
  const manageChoice = () => (granted("manage_agents") ? (props.value.manageScope ?? "all") : "off");
  const setManage = (choice: string) => {
    const groups = expanded();
    const others = groups.filter((id) => id !== "manage_agents");
    customPicked.set(false);
    props.onChange(
      choice === "off"
        ? { ...props.value, groups: others }
        : {
            ...props.value,
            groups: groups.includes("manage_agents") ? groups : [...others, "manage_agents"],
            manageScope: choice as "bot" | "all",
          },
    );
  };
  const hint = (group: Grantable) =>
    !granted(group) ? undefined : RISKY.includes(group) ? copy.commandRiskHint : REACHING.includes(group) ? copy.commandReachHint : undefined;
  const group = (id: () => Grantable) => (
    <Toggle
      label={GROUP_LABELS[id()]}
      checked={granted(id())}
      hint={RISKY.includes(id()) ? `${copy.highRisk}. ${hint(id()) ?? ""}` : hint(id())}
      disabled={props.disabled}
      onChange={(on) => setGroup(id(), on)}
    />
  );

  return (
    <View class="gap-4">
      <Section title={copy.levelTitle}>
        <Segments
          options={[...BOT_PRESET_LEVELS, "custom" as const].map((id) => ({ id, label: copy.level[id] }))}
          value={level()}
          disabled={props.disabled}
          onChange={setLevel}
        />
        <Hint text={copy.levelSummary[level()]} />
      </Section>
      <If when={!props.collapsed || level() === "custom"}>
        <Section title={copy.sectionAgents}>
          <Toggle label={copy.groupObserve} hint={copy.alwaysAllowed} checked disabled onChange={() => {}} />
          <Each of={agentGroups()} key={(id) => id}>
            {(id) => (
              <If when={id() === "manage_agents" && manageScope()} else={group(id)}>
                <Choice
                  label={copy.groupManageAgents}
                  value={manageChoice()}
                  options={(["off", "bot", "all"] as const).map((one) => ({ id: one, label: copy.manageScope[one] }))}
                  disabled={props.disabled}
                  onChange={setManage}
                />
                <Hint text={manageChoice() === "all" ? copy.commandReachHint : undefined} />
              </If>
            )}
          </Each>
        </Section>
        <Section title={copy.sectionAutomation}>
          <Hint text={copy.terminalsWarning} />
          <Each of={automationGroups()} key={(id) => id}>
            {(id) => group(id)}
          </Each>
        </Section>
      </If>
      <Section title={copy.modeCap}>
        <Hint text={copy.modeCapWarning} />
        <If
          when={props.scope.has("workspaceBotAgentConfigs")}
          else={<ProviderModes providers={props.providers} value={props.value} onChange={props.onChange} disabled={props.disabled} />}
        >
          <AgentConfigs
            scope={props.scope}
            providers={props.providers}
            value={props.value}
            disabled={props.disabled}
            onEditing={props.onEditingAgent}
            onChange={(agentConfigs) => props.onChange({ ...props.value, modes: {}, agentConfigs })}
          />
        </If>
      </Section>
    </View>
  );
}

/** The mode each provider's Agents get, on hosts without individual configurations. */
function ProviderModes(props: {
  providers: Providers;
  value: BotPermissions;
  onChange: (value: BotPermissions) => void;
  disabled: boolean;
}) {
  const rows = () => {
    const ready = props.providers.ready();
    const known = new Set(ready.map((one) => one.provider));
    return [
      ...ready.map((one) => ({
        provider: one.provider,
        label: one.label || one.provider,
        available: true,
        modes: one.modes ?? [],
      })),
      ...Object.keys(props.value.modes)
        .filter((provider) => !known.has(provider))
        .map((provider) => ({ provider, label: provider, available: false, modes: [] })),
    ];
  };
  return (
    <If when={rows().length > 0} else={<Hint text={copy.noProviders} />}>
      <Each of={rows()} key={(row) => row.provider}>
        {(row) => {
          const selected = () => props.value.modes[row().provider]?.[0] ?? "";
          const options = () => {
            // A saved mode the provider stopped listing stays selectable.
            const modes = row().modes.map((mode) => ({ id: mode.id, label: mode.label }));
            if (selected() && !modes.some((mode) => mode.id === selected())) {
              modes.push({ id: selected(), label: selected() });
            }
            return [{ id: "", label: copy.modeNotAllowed }, ...modes];
          };
          const unattended = () =>
            row().modes.some((mode) => mode.id === selected() && (mode.isUnattended || mode.colorTier === "dangerous"));
          return (
            <View class="gap-1">
              <Choice
                label={fill(copy.agentModeFor, { provider: row().label })}
                value={selected()}
                options={options()}
                disabled={props.disabled}
                onChange={(mode) => {
                  const modes = { ...props.value.modes };
                  if (mode) modes[row().provider] = [mode];
                  else delete modes[row().provider];
                  props.onChange({ ...props.value, modes });
                }}
              />
              <Hint
                text={!row().available ? copy.providerUnavailableHint : unattended() ? copy.unattendedModeHint : undefined}
              />
            </View>
          );
        }}
      </Each>
    </If>
  );
}
