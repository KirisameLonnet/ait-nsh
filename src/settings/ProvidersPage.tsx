// The Host's providers, grouped by what the user can do about them (original
// `providers-section.tsx`). Installed providers come first with an enable switch and whole-row
// navigation into the provider sheet; uninstalled providers sit in their own group with install
// instructions and never show a switch.

import { Clipboard, computed, openUrl, signal, Text, token, View } from "nsh";

import { AitStoreContext, type ProviderDescriptor } from "@/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  BotIcon,
  Button,
  CopyIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  hasProviderIcon,
  Icon,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  MoreIcon,
  PowerIcon,
  ProviderIcon,
  SlidersIcon,
  Switch,
  toast,
  tooltipBubble,
  Trash2Icon,
} from "@/ui";

import { ProviderCatalogList } from "./ProviderCatalogList";
import { ProviderSheet } from "./ProviderSheet";
import { useProvidersPort } from "./providers-port";
import {
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
} from "./settings-ui";

type GroupId = "attention" | "available" | "notInstalled";
const GROUP_ORDER: readonly GroupId[] = ["attention", "available", "notInstalled"];

/** Disabled providers stay in the available group so their off switch remains reachable. */
export function providerGroup(provider: Pick<ProviderDescriptor, "status" | "enabled">): GroupId {
  if (!provider.enabled) return "available";
  if (provider.status === "error") return "attention";
  if (provider.status === "available") return "available";
  return "notInstalled";
}

const GROUP_TITLE: Record<GroupId, string> = {
  attention: "Needs attention",
  available: "Available",
  notInstalled: "Not installed",
};

const UNKNOWN_OUTCOME = "The Host did not confirm the change. Check status to see what it holds.";

interface InstallGuide {
  readonly command?: string;
  readonly note: string;
  readonly url?: string;
}

const INSTALL_GUIDES: Readonly<Record<string, InstallGuide>> = {
  claude: {
    command: "npm i -g @anthropic-ai/claude-code",
    note: "Install the Claude Code CLI on this host, then check status.",
    url: "https://docs.anthropic.com/en/docs/claude-code",
  },
  codex: {
    command: "npm i -g @openai/codex",
    note: "Install the Codex CLI on this host, then check status.",
    url: "https://github.com/openai/codex",
  },
  opencode: {
    command: "npm i -g opencode-ai",
    note: "Install OpenCode on this host, then check status.",
    url: "https://opencode.ai",
  },
  copilot: {
    command: "npm i -g @github/copilot",
    note: "Install GitHub Copilot CLI on this host, then check status.",
    url: "https://github.com/github/copilot-cli",
  },
  pi: {
    command: "npm i -g @mariozechner/pi-coding-agent",
    note: "Install the Pi coding agent CLI on this host, then check status.",
    url: "https://github.com/badlogic/pi-mono",
  },
  omp: {
    command: "npm i -g @oh-my-pi/pi-coding-agent",
    note: "Install Oh My Pi on this host, then check status.",
    url: "https://github.com/can1357/oh-my-pi",
  },
  antigravity: {
    note: "Install the Antigravity CLI (`agy`) on this host, then check status.",
    url: "https://antigravity.google",
  },
};

function installGuideFor(provider: ProviderDescriptor): InstallGuide {
  return (
    INSTALL_GUIDES[provider.id] ?? {
      note: `Install ${provider.name} on this host and make sure its binary is in PATH, then check status.`,
    }
  );
}

function modelCountLabel(count: number): string {
  return count === 1 ? "1 model" : `${count} models`;
}

function ProviderMark(props: { readonly id: string; readonly muted?: boolean }) {
  const tint = () => token(props.muted ? "muted-foreground" : "foreground");
  return (
    <View class="h-6 w-6 items-center justify-center">
      <If
        when={hasProviderIcon(props.id)}
        else={<Icon icon={BotIcon} size={18} tint={token("muted-foreground")} />}
      >
        <ProviderIcon providerId={props.id} size={18} tint={tint()} />
      </If>
    </View>
  );
}

export interface ProvidersPageProps {
  readonly serverId: string;
}

export function ProvidersPage(props: ProvidersPageProps) {
  const store = AitStoreContext();
  const port = useProvidersPort();
  const pending = signal<string | null>(null);
  const failure = signal<string | null>(null);
  const sheetTarget = signal<{ readonly serverId: string; readonly providerId: string } | null>(null);
  const installTarget = signal<ProviderDescriptor | null>(null);
  const confirmRemove = signal<{
    readonly serverId: string;
    readonly provider: ProviderDescriptor;
  } | null>(null);

  const hasServer = computed(() => props.serverId.length > 0);
  const isOnline = computed(
    () => hasServer() && store.hostSnapshot(props.serverId)?.status === "online",
  );
  const canRemoveFeature = computed(
    () => hasServer() && port.supports(props.serverId, "providerRemoval"),
  );
  const providers = computed(() => store.providers(props.serverId));
  const groupOf = (id: GroupId) => providers().filter((one) => providerGroup(one) === id);

  const checkStatus = () => {
    failure.set(null);
    port.reloadProviders(props.serverId);
  };

  const setEnabled = async (provider: ProviderDescriptor, enabled: boolean) => {
    if (pending()) return;
    const serverId = props.serverId;
    pending.set(provider.id);
    failure.set(null);
    try {
      // The store reloads the providers after the Host answers, so the row shows the Host's state.
      await port.patchProvider(serverId, provider.id, { enabled });
    } catch {
      failure.set(`Could not update ${provider.name}. ${UNKNOWN_OUTCOME}`);
    } finally {
      pending.set(null);
    }
  };

  const removeProvider = async (serverId: string, provider: ProviderDescriptor) => {
    if (pending()) return;
    pending.set(provider.id);
    failure.set(null);
    try {
      await port.removeProvider(serverId, provider.id);
    } catch {
      failure.set(`Could not remove ${provider.name}. ${UNKNOWN_OUTCOME}`);
    } finally {
      pending.set(null);
    }
  };

  const renderInstalledRow = (
    provider: () => ProviderDescriptor,
    reserveMenuSlot: () => boolean,
  ) => {
    const hasError = () => Boolean(provider().enabled && provider().errorMessage);
    const description = () =>
      hasError() ? provider().errorMessage! : modelCountLabel(provider().models.length);
    const canRemove = () => canRemoveFeature() && provider().source === "custom";
    const menuServerId = signal(props.serverId);

    return (
      <SettingsRow
        leading={<ProviderMark id={provider().id} muted={!provider().enabled} />}
        title={provider().name}
        badge={
          <If when={!provider().enabled}>
            <Badge size="sm">Disabled</Badge>
          </If>
        }
        description={description()}
        descriptionTone={hasError() ? "destructive" : "muted"}
        wrapDescription={hasError()}
        accessibilityLabel={`Configure ${provider().name}`}
        onPress={() => sheetTarget.set({ serverId: props.serverId, providerId: provider().id })}
        trailing={
          <View class="flex-row items-center gap-1.5">
            <Switch
              checked={provider().enabled}
              disabled={pending() !== null}
              accessibilityLabel={`Enable ${provider().name}`}
              onCheckedChange={(checked: boolean) => void setEnabled(provider(), checked)}
            />
            <If when={reserveMenuSlot()}>
              <View class="w-6 items-center justify-center">
                <If when={canRemove()}>
                  <Menu
                    onOpenChange={(open) => {
                      if (open) menuServerId.set(props.serverId);
                    }}
                  >
                    <MenuTrigger
                      size="sm"
                      variant="ghost"
                      icon={MoreIcon}
                      disabled={pending() !== null}
                      accessibilityLabel={`More actions for ${provider().name}`}
                    />
                    <MenuContent align="end">
                      <MenuItem
                        destructive
                        icon={Trash2Icon}
                        onSelect={() =>
                          confirmRemove.set({ serverId: menuServerId(), provider: provider() })
                        }
                      >
                        Remove
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                </If>
              </View>
            </If>
          </View>
        }
      />
    );
  };

  const renderNotInstalledRow = (provider: () => ProviderDescriptor) => {
    const guide = () => installGuideFor(provider());
    const isAitAgent = () => provider().id === "ait-agent";
    const canRemove = () => canRemoveFeature() && provider().source === "custom";
    const errorMessage = () => provider().errorMessage?.trim() || null;
    const menuServerId = signal(props.serverId);

    return (
      <SettingsRow
        leading={<ProviderMark id={provider().id} muted />}
        title={provider().name}
        description={
          errorMessage() ??
          (isAitAgent()
            ? "Add a model connection on this host to enable"
            : guide().command ?? "Install on this host, then check status")
        }
        descriptionTone={errorMessage() ? "destructive" : "muted"}
        wrapDescription={errorMessage() !== null}
        accessibilityLabel={`Configure ${provider().name}`}
        onPress={() => sheetTarget.set({ serverId: props.serverId, providerId: provider().id })}
        trailing={
          <View class="flex-row items-center gap-1.5">
            <If
              when={isAitAgent()}
              else={
                <Button
                  size="sm"
                  variant="outline"
                  accessibilityLabel={`Install ${provider().name}`}
                  onPress={() => installTarget.set(provider())}
                >
                  Install…
                </Button>
              }
            >
              <Button
                size="sm"
                variant="outline"
                accessibilityLabel={`Set up ${provider().name}`}
                onPress={() =>
                  sheetTarget.set({ serverId: props.serverId, providerId: provider().id })
                }
              >
                Set up
              </Button>
            </If>
            <Menu
              onOpenChange={(open) => {
                if (open) menuServerId.set(props.serverId);
              }}
            >
              <MenuTrigger
                size="sm"
                variant="ghost"
                icon={MoreIcon}
                disabled={pending() !== null}
                accessibilityLabel={`More actions for ${provider().name}`}
              />
              <MenuContent align="end">
                <MenuItem
                  icon={SlidersIcon}
                  onSelect={() =>
                    sheetTarget.set({ serverId: menuServerId(), providerId: provider().id })
                  }
                >
                  Configure
                </MenuItem>
                <MenuItem
                  icon={PowerIcon}
                  accessibilityLabel={`${provider().enabled ? "Disable" : "Enable"} ${provider().name}`}
                  onSelect={() => void setEnabled(provider(), !provider().enabled)}
                >
                  {provider().enabled ? "Disable" : "Enable"}
                </MenuItem>
                <If when={canRemove()}>
                  <MenuSeparator />
                  <MenuItem
                    destructive
                    icon={Trash2Icon}
                    onSelect={() =>
                      confirmRemove.set({ serverId: menuServerId(), provider: provider() })
                    }
                  >
                    Remove
                  </MenuItem>
                </If>
              </MenuContent>
            </Menu>
          </View>
        }
      />
    );
  };

  const emptyMessage = computed(() =>
    !isOnline()
      ? "Connect to this host to see providers"
      : "No providers available on this host.",
  );

  const copyCommand = (command: string) => {
    void Clipboard.writeText(command).then(
      () => toast.success("Copied install command"),
      () => toast.error("Could not copy command"),
    );
  };

  return (
    <SettingsPageBody>
      <If when={failure()}>
        {(text) => (
          <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-4 py-2.5">
            <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
            <Button size="sm" variant="outline" onPress={checkStatus}>
              Check status
            </Button>
          </View>
        )}
      </If>

      <If
        when={isOnline() && providers().length > 0}
        else={
          <SettingsGroup title="Providers" bare>
            <SettingsEmpty
              message={emptyMessage()}
              action={
                <If when={isOnline()}>
                  <Button size="sm" variant="outline" onPress={checkStatus}>
                    Check status
                  </Button>
                </If>
              }
            />
          </SettingsGroup>
        }
      >
        <Each of={GROUP_ORDER} key={(id) => id}>
          {(id) => {
            const hasRemovable = () =>
              canRemoveFeature() && groupOf(id()).some((one) => one.source === "custom");
            return (
              <If when={groupOf(id()).length > 0}>
                <SettingsGroup title={GROUP_TITLE[id()]}>
                  <Each of={groupOf(id())} key={(provider) => provider.id}>
                    {(provider) => (
                      <If
                        when={id() === "notInstalled"}
                        else={renderInstalledRow(provider, hasRemovable)}
                      >
                        {renderNotInstalledRow(provider)}
                      </If>
                    )}
                  </Each>
                </SettingsGroup>
              </If>
            );
          }}
        </Each>
      </If>

      <If when={isOnline()}>
        <ProviderCatalogList serverId={props.serverId} />
      </If>

      <Dialog
        open={installTarget() !== null}
        onOpenChange={(open) => {
          if (!open) installTarget.set(null);
        }}
      >
        <DialogContent width={460}>
          <If when={installTarget()}>
            {(prov) => {
              const guide = () => installGuideFor(prov());
              return (
                <>
                  <DialogHeader>
                    <DialogTitle>{`Install ${prov().name}`}</DialogTitle>
                    <DialogDescription>{guide().note}</DialogDescription>
                  </DialogHeader>
                  <If when={guide().command}>
                    {(cmd) => (
                      <View class="flex-row items-center justify-between gap-2 rounded-xl bg-muted px-3.5 py-2.5">
                        <Text class="min-w-0 flex-1 font-mono text-xs text-foreground">
                          {cmd()}
                        </Text>
                        <IconButton
                          size="sm"
                          variant="ghost"
                          icon={CopyIcon}
                          accessibilityLabel="Copy install command"
                          tooltip={tooltipBubble("Copy")}
                          onPress={() => copyCommand(cmd())}
                        />
                      </View>
                    )}
                  </If>
                  <DialogFooter>
                    <If when={guide().url}>
                      {(url) => (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => void openUrl(url())}
                        >
                          Documentation
                        </Button>
                      )}
                    </If>
                    <Button
                      size="sm"
                      variant="outline"
                      onPress={() => {
                        installTarget.set(null);
                        checkStatus();
                      }}
                    >
                      Check status
                    </Button>
                    <Button size="sm" onPress={() => installTarget.set(null)}>
                      Done
                    </Button>
                  </DialogFooter>
                </>
              );
            }}
          </If>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={confirmRemove() !== null}
        onOpenChange={(open) => {
          if (!open) confirmRemove.set(null);
        }}
        onAction={(actionId) => {
          const target = confirmRemove();
          confirmRemove.set(null);
          if (actionId === "remove-provider" && target) {
            void removeProvider(target.serverId, target.provider);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{`Remove ${confirmRemove()?.provider.name ?? "provider"}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the provider entry from config.json. It cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="remove-provider" role="destructive">
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ProviderSheet
        open={sheetTarget() !== null}
        serverId={sheetTarget()?.serverId ?? props.serverId}
        providerId={sheetTarget()?.providerId ?? null}
        onOpenChange={(open) => {
          if (!open) sheetTarget.set(null);
        }}
      />
    </SettingsPageBody>
  );
}
