// The original app's workspaces page: auto-archiving and how the Host creates worktrees.

import { computed, Text, View } from "nsh";


import { ConfigGate, HostCard, HostRow, SwitchRow } from "./common";
import { ChoiceSelect } from "./select";
import { useDaemonConfig } from "./state";
import { SettingsDivider } from "../settings-ui";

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
    if (value === undefined || WORKTREE_COMMANDS.some((one) => one.value === value)) return WORKTREE_COMMANDS;
    return [...WORKTREE_COMMANDS, { value, label: value }];
  });

  return (
    <View class="gap-7">
      <ConfigGate config={host} unavailable="Connect to this host to manage workspaces">
        <HostCard class="px-5 py-2">
          <SwitchRow
            title="Archive merged PR workspaces"
            description="Automatically archive clean Ait workspaces after their pull request is merged"
            label="Archive merged PR workspaces"
            checked={host.config()?.autoArchiveAfterMerge === true}
            disabled={host.writer.busy()}
            onChange={(next) => void host.patch("Unable to update workspaces", { autoArchiveAfterMerge: next })}
          />
          <If when={subcommand() !== undefined}>
            <SettingsDivider />
            <HostRow
              title="Git worktrees"
              description="How worktrees are created and managed"
              trailing={
                <View class="w-48">
                  <ChoiceSelect
                    label="Git worktrees"
                    value={subcommand() ?? null}
                    options={options()}
                    disabled={host.writer.busy()}
                    onChange={(next) => void host.patch("Unable to update workspaces", { gitWorktreeSubcommand: next })}
                  />
                </View>
              }
            />
          </If>
        </HostCard>
        <If when={host.writer.busy()}>
          <Text class="text-xs text-muted-foreground">Saving...</Text>
        </If>
      </ConfigGate>
    </View>
  );
}
