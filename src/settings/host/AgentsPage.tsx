// The Host's settings for its agents, each read from and written to its configuration
// (`daemon.config.get` / `daemon.config.set`), as the original app's agents page.

import { signal, Text, View } from "nsh";

import type { DaemonConfigPatch } from "@/contracts/host-settings";
import { Button, Input } from "@/ui";

import { AgentProfilesSection } from "../AgentProfilesSection";
import { AgentSkillsSection } from "../AgentSkillsSection";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "../settings-ui";
import { ConfigGate, SwitchRow } from "./common";
import { type HostConfig, useDaemonConfig } from "./state";

const PEERS_TIP =
  "Turn this on only if you trust every host signed into this account.";

const BROWSER_TOOLS_TIP =
  "Includes logged-in browser state. Only enable this for agents you trust.";

const BG_NOTIF_TIP =
  "Errors and permission requests always notify.";

const PROMPT_SUGGESTIONS_TIP =
  "Claude Code and Codex predict follow-ups using the chat's own model, which counts as one extra model request on your plan. Other providers show none. Claude Code skips suggestions in plan mode or extra usage.";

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
      <SettingsRow
        title="System prompt"
        description={saved().trim() ? saved() : "Add instructions appended to all agents."}
        trailing={
          <If when={draft() === null}>
            <Button
              size="sm"
              variant="outline"
              accessibilityLabel="Edit system prompt"
              onPress={() => draft.set(saved())}
            >
              Edit
            </Button>
          </If>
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
            <Button
              size="sm"
              variant="ghost"
              disabled={props.host.writer.busy()}
              onPress={() => draft.set(null)}
            >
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
            <Button
              size="sm"
              disabled={!changed() || props.host.writer.busy()}
              onPress={() => void save()}
            >
              {props.host.writer.busy() ? "Saving…" : "Save"}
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
    <SettingsPageBody>
      <ConfigGate config={host} unavailable="Connect to this host to manage agents">
        <SettingsGroup title="Capabilities">
          <SwitchRow
            title="Enable Ait tools"
            description="Let agents manage worktrees, agents, and schedules."
            label="Inject Ait tools"
            checked={config()?.mcp?.injectIntoAgents !== false}
            disabled={busy()}
            onChange={(next) => patch("Unable to save", { mcp: { injectIntoAgents: next } })}
          />
          <SwitchRow
            title="Allow agents from other hosts"
            description="Let agents on your other hosts create and control agents here."
            tooltip={PEERS_TIP}
            label="Let agents on your other hosts use this host"
            // Off unless the Host says `true`: the setting opens it to other hosts' agents.
            checked={config()?.mcp?.acceptPeers === true}
            disabled={busy()}
            onChange={(next) => patch("Unable to save", { mcp: { acceptPeers: next } })}
          />
          <SwitchRow
            title="Browser tools"
            description="Let agents access and control Ait browser tabs."
            tooltip={BROWSER_TOOLS_TIP}
            label="Enable browser tools"
            checked={config()?.browserTools?.enabled === true}
            disabled={busy()}
            onChange={(next) => patch("Unable to save", { browserTools: { enabled: next } })}
          />
          <If when={config()?.backgroundAgentNotifications !== undefined}>
            <SwitchRow
              title="Notify when background agents finish"
              description="Notify when background, scheduled, or bot-started agents finish."
              tooltip={BG_NOTIF_TIP}
              label="Notify when background agents finish"
              checked={config()?.backgroundAgentNotifications === true}
              disabled={busy()}
              onChange={(next) =>
                patch("Unable to update background agent notifications", {
                  backgroundAgentNotifications: next,
                })
              }
            />
          </If>
          <If when={config()?.promptSuggestions !== undefined}>
            <SwitchRow
              title="Suggest a follow-up prompt"
              description="Preview likely next prompts in empty message boxes."
              tooltip={PROMPT_SUGGESTIONS_TIP}
              label="Suggest a follow-up prompt"
              checked={config()?.promptSuggestions === true}
              disabled={busy()}
              onChange={(next) =>
                patch("Unable to update prompt suggestions", { promptSuggestions: next })
              }
            />
          </If>
          <SystemPrompt host={host} />
        </SettingsGroup>
        <If when={busy()}>
          <Text class="px-5 text-xs text-muted-foreground">Saving…</Text>
        </If>
      </ConfigGate>
      <AgentSkillsSection serverId={props.serverId} />
      <AgentProfilesSection serverId={props.serverId} />
    </SettingsPageBody>
  );
}
