// The original app's workspaces page: auto-archiving and how the Host creates worktrees.

import { computed, Text } from "nsh";

import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsPageBody,
  settingsCardPadX,
} from "../settings-ui";
import { ConfigGate, SwitchRow } from "./common";
import { useDaemonConfig } from "./state";

const WORKTREE_COMMANDS = [
  { value: "worktree", label: "Git (default)" },
  { value: "layerfs", label: "LayerFS" },
  { value: "cow", label: "cow" },
];

export function HostWorkspacesSettingsPage(props: { readonly serverId: string }) {
  const host = useDaemonConfig(props.serverId);
  const subcommand = () => host.config()?.gitWorktreeSubcommand;
  // A value set in the Host's file without an option here shows by its name.
  const options = computed(() => {
    const value = subcommand();
    if (value === undefined || WORKTREE_COMMANDS.some((one) => one.value === value)) {
      return WORKTREE_COMMANDS;
    }
    return [...WORKTREE_COMMANDS, { value, label: value }];
  });

  return (
    <SettingsPageBody>
      <ConfigGate config={host} unavailable="Connect to this host to manage workspaces">
        <SettingsGroup title="Workspaces">
          <SwitchRow
            title="Archive merged PR workspaces"
            description="Automatically archive clean Ait workspaces after their pull request is merged."
            wrapDescription
            label="Archive merged PR workspaces"
            checked={host.config()?.autoArchiveAfterMerge === true}
            disabled={host.writer.busy()}
            onChange={(next) =>
              void host.patch("Unable to update workspaces", { autoArchiveAfterMerge: next })
            }
          />
          <If when={subcommand() !== undefined}>
            <SettingsChoiceRow
              title="Git worktrees"
              description="How worktrees are created and managed."
              value={subcommand() ?? ""}
              options={options()}
              disabled={host.writer.busy()}
              onChange={(next) =>
                void host.patch("Unable to update workspaces", { gitWorktreeSubcommand: next })
              }
            />
          </If>
        </SettingsGroup>
        <If when={host.writer.busy()}>
          <Text class={`${settingsCardPadX()} text-xs text-muted-foreground`}>Saving…</Text>
        </If>
      </ConfigGate>
    </SettingsPageBody>
  );
}
