// The Host's settings for its agents, each read from and written to its configuration
// (`daemon.config.get` / `daemon.config.set`), as the original app's agents page.

import { signal, Text, View } from "nsh";

import type { DaemonConfigPatch } from "@/contracts/host-settings";
import { Button, Input } from "@/ui";

import { AgentProfilesSection } from "../AgentProfilesSection";
import { AgentSkillsSection } from "../AgentSkillsSection";
import { ConfigGate, HostCard, HostRow, SwitchRow } from "./common";
import { type HostConfig, useDaemonConfig } from "./state";
import { SettingsDivider } from "../settings-ui";

function SystemPrompt(props: { readonly host: HostConfig }) {
  const saved = () => props.host.config()?.appendSystemPrompt ?? "";
  const draft = signal<string | null>(null);
  const changed = () => draft() !== null && draft() !== saved();
  const save = async () => {
    const text = draft();
    if (text === null) return;
    // A failed save keeps the text on screen.
    if (await props.host.patch("Unable to save", { appendSystemPrompt: text })) draft.set(null);
  };
  return (
    <View>
      <HostRow
        title="System prompt"
        description="Adds a system prompt to all agents"
        trailing={
          <Button
            size="sm"
            variant="outline"
            accessibilityLabel="Edit system prompt"
            disabled={draft() !== null}
            onPress={() => draft.set(saved())}
          >
            Edit
          </Button>
        }
      />
      <If when={draft() !== null}>
        <View class="gap-2 pb-3">
          <Input
            size="sm"
            multiline
            grow={5}
            accessibilityLabel="Append system prompt"
            value={draft() ?? ""}
            placeholder="Always keep replies concise."
            onValueChange={(next) => draft.set(next)}
          />
          <View class="flex-row justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={props.host.writer.busy()} onPress={() => draft.set(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!changed() || props.host.writer.busy()}
              onPress={() => draft.set(saved())}
            >
              Reset
            </Button>
            <Button size="sm" disabled={!changed() || props.host.writer.busy()} onPress={() => void save()}>
              {props.host.writer.busy() ? "Saving..." : "Save"}
            </Button>
          </View>
        </View>
      </If>
    </View>
  );
}

export function HostAgentsSettingsPage(props: { readonly serverId: string }) {
  const host = useDaemonConfig(props.serverId);
  const config = () => host.config();
  const busy = () => host.writer.busy();
  const patch = (title: string, change: DaemonConfigPatch) => void host.patch(title, change);

  return (
    <View class="gap-7">
      <ConfigGate config={host} unavailable="Connect to this host to manage agents">
        <HostCard class="px-5 py-2">
          <SwitchRow
            title="Enable Ait tools"
            description="Agents will be able to manage worktrees, agents and schedules"
            label="Inject Ait tools"
            checked={config()?.mcp?.injectIntoAgents !== false}
            disabled={busy()}
            onChange={(next) => patch("Unable to save", { mcp: { injectIntoAgents: next } })}
          />
          <SettingsDivider />
          <SwitchRow
            title="Let agents on your other hosts use this host"
            description="When on, agents on any host of this account can create and control agents here. Turn it on only if you trust all of those hosts."
            label="Let agents on your other hosts use this host"
            // Off unless the Host says `true`: the setting opens it to other hosts' agents.
            checked={config()?.mcp?.acceptPeers === true}
            disabled={busy()}
            onChange={(next) => patch("Unable to save", { mcp: { acceptPeers: next } })}
          />
          <SettingsDivider />
          <SwitchRow
            title="Browser tools"
            description="Allow agents to access and control Ait browser tabs, including logged-in browser state. Only enable this for agents you trust."
            label="Enable browser tools"
            checked={config()?.browserTools?.enabled === true}
            disabled={busy()}
            onChange={(next) => patch("Unable to save", { browserTools: { enabled: next } })}
          />
          <If when={config()?.backgroundAgentNotifications !== undefined}>
            <SettingsDivider />
            <SwitchRow
              title="Notify when background agents finish"
              description="Send a notification when an agent started by another agent, a schedule or a Bot finishes, or when a scheduled run on one of your agents finishes. Errors and permission requests always notify."
              label="Notify when background agents finish"
              checked={config()?.backgroundAgentNotifications === true}
              disabled={busy()}
              onChange={(next) =>
                patch("Unable to update background agent notifications", { backgroundAgentNotifications: next })
              }
            />
          </If>
          <If when={config()?.promptSuggestions !== undefined}>
            <SettingsDivider />
            <SwitchRow
              title="Suggest a follow-up prompt"
              description="After a turn, show the next prompt you are likely to send as grey text in the empty message box of agents you started. Claude Code and Codex predict it with the chat's own model, and each suggestion is one more model request on your plan. Other providers show none. Claude Code makes none in plan mode or while your requests are billed to extra usage."
              label="Suggest a follow-up prompt"
              checked={config()?.promptSuggestions === true}
              disabled={busy()}
              onChange={(next) => patch("Unable to update prompt suggestions", { promptSuggestions: next })}
            />
          </If>
          <SettingsDivider />
          <SystemPrompt host={host} />
        </HostCard>
        <If when={busy()}>
          <Text class="text-xs text-muted-foreground">Saving...</Text>
        </If>
      </ConfigGate>
      <AgentSkillsSection serverId={props.serverId} />
      <AgentProfilesSection serverId={props.serverId} />
    </View>
  );
}
