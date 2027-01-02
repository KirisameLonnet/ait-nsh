// The Host's terminal profiles (`terminalProfiles` of its configuration). Every change writes the
// whole list; members this page does not edit, such as the icon, are kept.

import { computed, signal, Text, token, View } from "nsh";

import type { TerminalProfileRecord } from "@/contracts/host-settings";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  hasProviderIcon,
  Icon,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  MoreIcon,
  PencilIcon,
  ProviderIcon,
  TerminalIcon,
  Trash2Icon,
} from "@/ui";

import {
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
} from "../settings-ui";
import { ConfigGate, ConfirmDialog } from "./common";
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

const EMPTY_DRAFT: Draft = { id: null, name: "", command: "", args: "" };

export function HostTerminalsSettingsPage(props: { readonly serverId: string }) {
  const host = useDaemonConfig(props.serverId);
  const profiles = computed(() => host.config()?.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES);
  const dialogOpen = signal(false);
  const draft = signal<Draft>(EMPTY_DRAFT);
  const tried = signal(false);
  const removing = signal<TerminalProfileRecord | null>(null);

  const save = (next: readonly TerminalProfileRecord[]) => host.patch("Unable to save", { terminalProfiles: next });
  const open = (next: Draft) => {
    tried.set(false);
    draft.set(next);
    dialogOpen.set(true);
  };
  const close = () => {
    tried.set(false);
    dialogOpen.set(false);
  };
  const edit = (field: "name" | "command" | "args", value: string) =>
    draft.update((current) => ({ ...current, [field]: value }));
  const submit = async () => {
    if (!dialogOpen()) return;
    const current = draft();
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
    if (await save(next)) close();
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
    <SettingsPageBody>
      <ConfigGate config={host} unavailable="Connect to this host to manage terminal profiles">
        <SettingsGroup
          title="Terminal profiles"
          description="Launch terminals with a preset command and arguments."
          bare={profiles().length === 0}
          action={
            <Button
              size="sm"
              variant="outline"
              disabled={host.writer.busy()}
              onPress={() => open({ id: null, name: "", command: "", args: "" })}
            >
              Add terminal profile
            </Button>
          }
        >
          <If
            when={profiles().length > 0}
            else={
              <SettingsEmpty message="No profiles yet. Add one to launch terminals with a specific command." />
            }
          >
            <Each of={profiles()} key={(profile) => profile.id}>
              {(profile, index) => (
                <SettingsRow
                  leading={
                    <View class="h-6 w-6 items-center justify-center">
                      <If
                        when={hasProviderIcon(profile().icon)}
                        else={<Icon icon={TerminalIcon} size={18} tint={token("muted-foreground")} />}
                      >
                        <ProviderIcon
                          providerId={profile().icon!}
                          size={18}
                          tint={token("muted-foreground")}
                        />
                      </If>
                    </View>
                  }
                  title={profile().name}
                  wrapTitle
                  description={[profile().command, ...(profile().args ?? [])].join(" ")}
                  wrapDescription
                  monoDescription
                  chevron={false}
                  disabled={host.writer.busy()}
                  accessibilityLabel={`Edit profile ${profile().name}`}
                  onPress={() =>
                    open({
                      id: profile().id,
                      name: profile().name,
                      command: profile().command,
                      args: profile().args?.join(" ") ?? "",
                    })
                  }
                  trailing={
                    <Menu>
                      <MenuTrigger
                        size="sm"
                        variant="ghost"
                        icon={MoreIcon}
                        disabled={host.writer.busy()}
                        accessibilityLabel={`Actions for ${profile().name}`}
                      />
                      <MenuContent align="end">
                        <MenuItem
                          icon={PencilIcon}
                          accessibilityLabel={`Edit profile ${profile().name}`}
                          onSelect={() =>
                            open({
                              id: profile().id,
                              name: profile().name,
                              command: profile().command,
                              args: profile().args?.join(" ") ?? "",
                            })
                          }
                        >
                          Edit
                        </MenuItem>
                        <MenuItem
                          icon={ArrowUpIcon}
                          disabled={index() === 0 || host.writer.busy()}
                          accessibilityLabel={`Move up ${profile().name}`}
                          onSelect={() => move(index(), -1)}
                        >
                          Move up
                        </MenuItem>
                        <MenuItem
                          icon={ArrowDownIcon}
                          disabled={index() === profiles().length - 1 || host.writer.busy()}
                          accessibilityLabel={`Move down ${profile().name}`}
                          onSelect={() => move(index(), 1)}
                        >
                          Move down
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem
                          destructive
                          icon={Trash2Icon}
                          disabled={host.writer.busy()}
                          accessibilityLabel={`Remove ${profile().name}`}
                          onSelect={() => removing.set(profile())}
                        >
                          Remove
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  }
                />
              )}
            </Each>
          </If>
        </SettingsGroup>
      </ConfigGate>

      <Dialog
        open={dialogOpen()}
        onOpenChange={(isOpen) => {
          if (!isOpen && !host.writer.busy()) close();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {draft().id == null ? "Add terminal profile" : "Edit terminal profile"}
            </DialogTitle>
            <DialogDescription>
              Configure the command and arguments used when opening this terminal profile.
            </DialogDescription>
          </DialogHeader>
          <View class="gap-3">
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">Name</Text>
              <Input
                size="sm"
                accessibilityLabel="Profile name"
                value={draft().name}
                placeholder="Claude Code"
                disabled={host.writer.busy()}
                onValueChange={(value) => edit("name", value)}
              />
              <If when={tried() && !draft().name.trim()}>
                <Text class="text-xs text-destructive">Name is required</Text>
              </If>
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">Command</Text>
              <Input
                size="sm"
                class="font-mono"
                accessibilityLabel="Profile command"
                value={draft().command}
                placeholder="claude"
                disabled={host.writer.busy()}
                onValueChange={(value) => edit("command", value)}
              />
              <If when={tried() && !draft().command.trim()}>
                <Text class="text-xs text-destructive">Command is required</Text>
              </If>
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">Arguments</Text>
              <Input
                size="sm"
                class="font-mono"
                accessibilityLabel="Profile arguments"
                value={draft().args}
                placeholder="--dangerously-skip-permissions"
                disabled={host.writer.busy()}
                onValueChange={(value) => edit("args", value)}
              />
              <Text class="text-xs text-muted-foreground">
                Space-separated arguments passed to the command
              </Text>
            </View>
            <If when={host.writer.problem()}>
              {(problem) => (
                <Text class="text-xs text-destructive">
                  {problem().title}: {problem().message}
                </Text>
              )}
            </If>
          </View>
          <DialogFooter>
            <Button
              size="sm"
              variant="secondary"
              disabled={host.writer.busy()}
              onPress={close}
            >
              Cancel
            </Button>
            <Button size="sm" disabled={host.writer.busy()} onPress={() => void submit()}>
              {host.writer.busy() ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
    </SettingsPageBody>
  );
}
