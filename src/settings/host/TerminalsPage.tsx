// The Host's terminal profiles (`terminalProfiles` of its configuration). Every change writes the
// whole list; members this page does not edit, such as the icon, are kept.

import { computed, signal, Text, View } from "nsh";

import type { TerminalProfileRecord } from "@/contracts/host-settings";
import { Button, Input } from "@/ui";

import { ConfigGate, ConfirmDialog, HostCard } from "./common";
import { useDaemonConfig } from "./state";

/** What a Host without the setting runs, as the protocol names it. */
const DEFAULT_TERMINAL_PROFILES: readonly TerminalProfileRecord[] = [
  { id: "claude", name: "Claude Code", command: "claude", args: ["{{{prompt}}}"], icon: "claude" },
  { id: "codex", name: "Codex", command: "codex", args: ["{{{prompt}}}"], icon: "codex" },
  { id: "opencode", name: "OpenCode", command: "opencode", args: ["--prompt={{{prompt}}}"], icon: "opencode" },
  { id: "pi", name: "Pi", command: "pi", args: ["{{{prompt}}}"], icon: "pi" },
];

interface Draft {
  /** `null` for a new profile. */
  readonly id: string | null;
  readonly name: string;
  readonly command: string;
  readonly args: string;
}

const newId = () => `profile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;

const parseArgs = (raw: string) => {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
};

export function HostTerminalsSettingsPage(props: { readonly serverId: string }) {
  const host = useDaemonConfig(props.serverId);
  const profiles = computed(() => host.config()?.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES);
  const draft = signal<Draft | null>(null);
  const tried = signal(false);
  const removing = signal<TerminalProfileRecord | null>(null);

  const save = (next: readonly TerminalProfileRecord[]) => host.patch("Unable to save", { terminalProfiles: next });
  const open = (next: Draft) => {
    tried.set(false);
    draft.set(next);
  };
  const edit = (field: "name" | "command" | "args", value: string) =>
    draft.update((current) => (current ? { ...current, [field]: value } : current));
  const submit = async () => {
    const current = draft();
    if (!current) return;
    tried.set(true);
    const name = current.name.trim();
    const command = current.command.trim();
    if (!name || !command) return;
    const args = parseArgs(current.args);
    const next =
      current.id === null
        ? [...profiles(), { id: newId(), name, command, args }]
        : profiles().map((one) => (one.id === current.id ? { ...one, name, command, args } : one));
    // A failed save keeps the form and its text.
    if (await save(next)) draft.set(null);
  };
  const move = (index: number, delta: -1 | 1) => {
    const next = [...profiles()];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    void save(next);
  };

  return (
    <View class="gap-7">
      <ConfigGate config={host} unavailable="Connect to this host to manage terminal profiles">
        <View class="flex-row justify-end">
          <Button
            size="sm"
            variant="outline"
            disabled={host.writer.busy()}
            onPress={() => open({ id: null, name: "", command: "", args: "" })}
          >
            Add terminal profile
          </Button>
        </View>

        <If when={profiles().length === 0}>
          <Text class="text-sm text-muted-foreground">
            No profiles yet. Add one to launch terminals with a specific command.
          </Text>
        </If>
        <View class="gap-3">
          <Each of={profiles()} key={(profile) => profile.id}>
            {(profile, index) => (
              <HostCard class="flex-row items-center justify-between gap-2 px-4 py-3">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Text class="line-clamp-1 text-sm font-medium text-foreground">{profile().name}</Text>
                  <Text class="line-clamp-1 text-xs text-muted-foreground">
                    {[profile().command, ...(profile().args ?? [])].join(" ")}
                  </Text>
                </View>
                <View class="flex-row items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Move up ${profile().name}`}
                    disabled={index() === 0 || host.writer.busy()}
                    onPress={() => move(index(), -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Move down ${profile().name}`}
                    disabled={index() === profiles().length - 1 || host.writer.busy()}
                    onPress={() => move(index(), 1)}
                  >
                    ↓
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Edit profile ${profile().name}`}
                    disabled={host.writer.busy()}
                    onPress={() =>
                      open({
                        id: profile().id,
                        name: profile().name,
                        command: profile().command,
                        args: profile().args?.join(" ") ?? "",
                      })
                    }
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Remove ${profile().name}`}
                    disabled={host.writer.busy()}
                    onPress={() => removing.set(profile())}
                  >
                    Remove
                  </Button>
                </View>
              </HostCard>
            )}
          </Each>
        </View>

        <If when={draft() !== null}>
          <HostCard class="gap-3 p-5">
            <Text class="text-sm font-semibold text-foreground">
              {draft()?.id == null ? "Add terminal profile" : "Edit terminal profile"}
            </Text>
            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">Name</Text>
              <Input
                size="sm"
                accessibilityLabel="Profile name"
                value={draft()?.name ?? ""}
                placeholder="Claude Code"
                onValueChange={(value) => edit("name", value)}
              />
              <If when={tried() && !draft()?.name.trim()}>
                <Text class="text-xs text-destructive">Name is required</Text>
              </If>
            </View>
            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">Command</Text>
              <Input
                size="sm"
                accessibilityLabel="Profile command"
                value={draft()?.command ?? ""}
                placeholder="claude"
                onValueChange={(value) => edit("command", value)}
              />
              <If when={tried() && !draft()?.command.trim()}>
                <Text class="text-xs text-destructive">Command is required</Text>
              </If>
            </View>
            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">Arguments</Text>
              <Input
                size="sm"
                accessibilityLabel="Profile arguments"
                value={draft()?.args ?? ""}
                placeholder="--dangerously-skip-permissions"
                onValueChange={(value) => edit("args", value)}
              />
              <Text class="text-xs text-muted-foreground">Space-separated arguments passed to the command</Text>
            </View>
            <View class="flex-row justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={host.writer.busy()} onPress={() => draft.set(null)}>
                Cancel
              </Button>
              <Button size="sm" disabled={host.writer.busy()} onPress={() => void submit()}>
                {host.writer.busy() ? "Saving..." : "Save"}
              </Button>
            </View>
          </HostCard>
        </If>
      </ConfigGate>

      <ConfirmDialog
        open={removing() !== null}
        title="Remove profile?"
        message={`Remove "${removing()?.name ?? ""}"?`}
        confirm="Remove"
        onConfirm={() => {
          const gone = removing();
          removing.set(null);
          if (gone) void save(profiles().filter((one) => one.id !== gone.id));
        }}
        onClose={() => removing.set(null)}
      />
    </View>
  );
}
