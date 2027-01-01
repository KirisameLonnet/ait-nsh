// Shared resources page: incoming shared hosts (viewer-only aware, with hide/leave confirmation),
// invitation link preview/open (ADR-316: accepted on the web), outgoing shares across connected
// hosts (role edit, stop with confirmation, Refresh, unknown-outcome Check status), and links to
// each host's Access Rules page. Uses `SettingsCard` / `SettingsRow` / `SettingsAction` so narrow
// viewports never render boxes inside boxes.

import { computed, effect, openUrl, signal, Text, token, View } from "nsh";

import { AitStoreContext, type HostProfile } from "@/contracts";
import { isNarrow, SettingsAction, SettingsCard, SettingsRow } from "@/settings/settings-ui";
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
  Button,
  Icon,
  Input,
  Separator,
  Spinner,
  Switch,
} from "@/ui";

import { ChevronRightIcon, RefreshCwIcon, ShieldIcon } from "./icons";
import type { ShareGrant, ShareSetting } from "./port";
import { changeRolePayload, ShareRoleSelect } from "./role";
import {
  createShareWriter,
  notifyOutgoingSharesChanged,
  outgoingSharesVersion,
  parseInvitationInput,
  sharedHostPrefsStore,
  shareErrorCode,
  shareErrorMessage,
  useSharingPort,
} from "./state";

interface OutgoingEntry {
  readonly serverId: string;
  readonly hostName: string;
  readonly groupName: string | null;
  readonly setting: ShareSetting;
}

const SCOPE_LABELS: Readonly<Record<ShareSetting["resourceKind"], string>> = {
  agent: "Session",
  node: "Node",
  project: "Project",
  workspace: "Workspace",
};

function settingTitle(entry: OutgoingEntry): string {
  return (
    entry.setting.displayName?.trim() ||
    entry.setting.projectName?.trim() ||
    entry.hostName
  );
}

function settingStatus(setting: ShareSetting): string {
  if (setting.state === "accepted") return "Active";
  if (setting.state === "pending") return "Waiting for service";
  if (setting.code === "agent_shares_unsupported") {
    return "This server does not support sharing individual sessions.";
  }
  return `Not shared · ${setting.code ?? setting.state}`;
}

export function SharedWithMePage() {
  const store = AitStoreContext();
  const port = useSharingPort();
  const prefs = sharedHostPrefsStore();
  const writer = createShareWriter();

  const outgoing = signal<readonly OutgoingEntry[]>([]);
  const loading = signal(false);
  const listError = signal<string | null>(null);
  const pendingStop = signal<OutgoingEntry | null>(null);
  const pendingLeaveHost = signal<HostProfile | null>(null);
  const inviteDraft = signal("");
  const inviteError = signal<string | null>(null);
  const openingInvite = signal(false);

  effect(() => {
    void prefs.load();
  });

  const account = computed(() => port.account());
  const isIncomingHost = (host: HostProfile) =>
    host.preferredKind === "shared" || port.host(host.id).isGuest;
  const incomingHosts = computed(() => store.hosts().filter(isIncomingHost));
  const ownerHosts = computed(() => store.hosts().filter((host) => !isIncomingHost(host)));

  const parsedInvite = computed(() =>
    parseInvitationInput(inviteDraft(), account().centerUrl),
  );

  let loadSeq = 0;
  const loadOutgoing = async () => {
    const seq = ++loadSeq;
    loading.set(true);
    listError.set(null);

    const hosts = ownerHosts();
    const entries: OutgoingEntry[] = [];
    let firstError: string | null = null;

    await Promise.all(
      hosts.map(async (host) => {
        const info = port.host(host.id);
        if (!info.online || info.isGuest) return;
        try {
          const result = await port.listShares(host.id);
          const groupNames = new Map(result.groups.map((g) => [g.groupId, g.name]));
          for (const setting of result.shares) {
            if (setting.state === "revoked") continue;
            entries.push({
              serverId: host.id,
              hostName: host.name,
              groupName: setting.groupId ? (groupNames.get(setting.groupId) ?? null) : null,
              setting,
            });
          }
        } catch (cause) {
          if (shareErrorCode(cause) === "not_implemented") return;
          firstError ??= shareErrorMessage(cause) || "Could not load shared resources.";
        }
      }),
    );

    if (seq !== loadSeq) return;
    outgoing.set(entries);
    listError.set(firstError);
    loading.set(false);
  };

  effect(() => {
    outgoingSharesVersion();
    ownerHosts();
    void loadOutgoing();
  });

  const ruleHosts = computed(() => {
    const seen = new Map<string, string>();
    for (const entry of outgoing()) {
      if (!seen.has(entry.serverId)) seen.set(entry.serverId, entry.hostName);
    }
    return [...seen.entries()].map(([serverId, hostName]) => ({ serverId, hostName }));
  });

  const updateRole = async (entry: OutgoingEntry, permission: ShareGrant) => {
    await writer.run("Could not update sharing", async () => {
      await port.setShare(entry.serverId, changeRolePayload(entry.setting, permission));
      notifyOutgoingSharesChanged();
    });
  };

  const stopSharing = async (entry: OutgoingEntry) => {
    await writer.run("Could not stop sharing", async () => {
      await port.removeShare(entry.serverId, {
        resourceKind: entry.setting.resourceKind,
        resourceKey: entry.setting.resourceKey,
        ...(entry.setting.groupId ? { groupId: entry.setting.groupId } : {}),
      });
      outgoing.update((list) =>
        list.filter((one) => one.setting.settingId !== entry.setting.settingId),
      );
      notifyOutgoingSharesChanged();
    });
  };

  const openInvitation = async () => {
    const parsed = parsedInvite();
    if (!parsed) return;
    openingInvite.set(true);
    inviteError.set(null);
    try {
      const result = await openUrl(parsed.url);
      if (result && typeof result === "object" && "opened" in result && !result.opened) {
        throw new Error("Could not open browser.");
      }
    } catch {
      inviteError.set("Could not open the sharing page.");
    } finally {
      openingInvite.set(false);
    }
  };

  const leaveHost = async (host: HostProfile) => {
    await writer.run("Could not update shared host visibility", async () => {
      await prefs.setEnabled(account().centerUrl, host.id, false);
    });
  };

  return (
    <View class="gap-7">
      <Text class="text-xs text-muted-foreground">
        Share hosts, projects or single workspaces with teammates, or see what others shared with you.
      </Text>

      {/* Incoming shared hosts */}
      <View class="gap-2">
        <Text class="text-sm font-semibold text-foreground">
          {`Shared with me (${incomingHosts().length})`}
        </Text>
        <SettingsCard class="px-5 py-1">
          <If
            when={incomingHosts().length > 0}
            else={
              <View class="gap-0.5 py-4">
                <Text class="text-sm font-medium text-foreground">Nothing shared with you yet</Text>
                <Text class="text-xs text-muted-foreground">
                  Resources shared with you directly or through a group will appear here.
                </Text>
              </View>
            }
          >
            <Each of={incomingHosts()} key={(host) => host.id}>
              {(host, index) => {
                const enabled = computed(() => prefs.isEnabled(account().centerUrl, host().id));
                const grants = computed(() => host().shareGrants ?? []);
                const viewerOnly = computed(() =>
                  grants().length === 0 ? true : grants().every((g) => g.readonly),
                );
                const status = computed(() => store.hostSnapshot(host().id)?.status);
                return (
                  <View>
                    <If when={index() > 0}>
                      <Separator />
                    </If>
                    <SettingsRow
                      title={host().name}
                      description={
                        grants().length > 0
                          ? grants()
                              .map((g) => g.scope)
                              .join(" · ")
                          : status() === "online"
                            ? "Shared host · Online"
                            : "Shared host"
                      }
                      trailing={
                        <View class="flex-row items-center gap-2.5">
                          <If when={viewerOnly()}>
                            <Badge size="sm" variant="outline">
                              Viewer
                            </Badge>
                          </If>
                          <Switch
                            accessibilityLabel={`Show ${host().name} in Hosts`}
                            checked={enabled()}
                            disabled={!prefs.loaded() || writer.busy()}
                            onCheckedChange={(next) => {
                              if (!next) {
                                pendingLeaveHost.set(host());
                              } else {
                                void writer.run("Could not update shared host visibility", async () => {
                                  await prefs.setEnabled(account().centerUrl, host().id, true);
                                });
                              }
                            }}
                          />
                        </View>
                      }
                    />
                  </View>
                );
              }}
            </Each>
          </If>
        </SettingsCard>
      </View>

      {/* Accept invitation link (ADR-316: validated preview, opened in browser) */}
      <View class="gap-2">
        <Text class="text-sm font-semibold text-foreground">Open invitation link</Text>
        <SettingsCard class="gap-3 p-5">
          <View class="flex-row flex-wrap items-center gap-2">
            <View class="min-w-[180px] flex-1">
              <Input
                size="sm"
                accessibilityLabel="Invitation link or code"
                placeholder="https://…/dash/share-invite#…"
                value={inviteDraft()}
                disabled={openingInvite()}
                onValueChange={(next) => {
                  inviteDraft.set(next);
                  inviteError.set(null);
                }}
              />
            </View>
            <Button
              size="sm"
              disabled={!parsedInvite() || openingInvite()}
              pending={openingInvite()}
              onPress={() => void openInvitation()}
            >
              Open in browser
            </Button>
          </View>
          <If when={parsedInvite()}>
            {(parsed) => (
              <Text class="text-xs text-muted-foreground">
                {`${parsed().host} · Token ${parsed().tokenPrefix}… · Sign in on the web to accept.`}
              </Text>
            )}
          </If>
          <If when={inviteDraft().trim().length > 0 && !parsedInvite()}>
            <Text class="text-xs text-destructive">
              Enter a valid share invitation URL or 64-character token.
            </Text>
          </If>
          <If when={inviteError()}>
            {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
          </If>
        </SettingsCard>
      </View>

      {/* Outgoing shares */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-sm font-semibold text-foreground">
            {`Shared by me (${outgoing().length})`}
          </Text>
          <Button
            size="sm"
            variant="ghost"
            disabled={loading()}
            accessibilityLabel="Refresh"
            onPress={() => void loadOutgoing()}
          >
            <View class="flex-row items-center gap-1.5">
              <Icon icon={RefreshCwIcon} size={13} tint={token("muted-foreground")} />
              <Text class="text-xs text-foreground">Refresh</Text>
            </View>
          </Button>
        </View>

        <If when={writer.problem()}>
          {(problem) => (
            <View class="items-start gap-2">
              <Text class="text-xs text-destructive">
                {`${problem().title}: ${problem().message}`}
              </Text>
              <If when={problem().unknown}>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => {
                    writer.clear();
                    void loadOutgoing();
                  }}
                >
                  Check status
                </Button>
              </If>
            </View>
          )}
        </If>

        <If when={listError()}>
          {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
        </If>

        <SettingsCard class="px-5 py-1">
          <If when={loading() && outgoing().length === 0}>
            <View class="min-h-[68px] items-center justify-center">
              <Spinner tint={token("muted-foreground")} />
            </View>
          </If>
          <If when={!loading() && outgoing().length === 0}>
            <View class="gap-0.5 py-4">
              <Text class="text-sm font-medium text-foreground">You are not sharing anything</Text>
              <Text class="text-xs text-muted-foreground">
                Use the menu on a workspace or project, or open Host settings to share a whole node.
              </Text>
            </View>
          </If>
          <If when={outgoing().length > 0}>
            <Each of={outgoing()} key={(entry) => entry.setting.settingId}>
              {(entry, index) => (
                <View>
                  <If when={index() > 0}>
                    <Separator />
                  </If>
                  <SettingsRow
                    title={settingTitle(entry())}
                    description={`${SCOPE_LABELS[entry().setting.resourceKind]} · ${
                      entry().groupName ?? (entry().setting.groupId ? "Group" : "Share with people")
                    } · ${entry().hostName} · ${settingStatus(entry().setting)}`}
                    trailing={
                      <View class="flex-row flex-wrap items-center gap-2">
                        <ShareRoleSelect
                          resourceKind={entry().setting.resourceKind}
                          permission={entry().setting.permission}
                          label={`Permission for ${settingTitle(entry())}`}
                          disabled={writer.busy()}
                          frameless={isNarrow()}
                          onChange={(grant) => void updateRole(entry(), grant)}
                        />
                        <SettingsAction
                          label="Stop sharing"
                          destructive
                          disabled={writer.busy()}
                          onPress={() => pendingStop.set(entry())}
                        />
                      </View>
                    }
                  />
                </View>
              )}
            </Each>
          </If>
        </SettingsCard>
      </View>

      {/* Access rules links */}
      <If when={ruleHosts().length > 0}>
        <SettingsCard class="px-5 py-1">
          <Each of={ruleHosts()} key={(item) => item.serverId}>
            {(item, index) => (
              <View>
                <If when={index() > 0}>
                  <Separator />
                </If>
                <SettingsRow
                  title="Access rules"
                  description={`Adjust guest access · ${item().hostName}`}
                  trailing={
                    <Button
                      size="sm"
                      variant="ghost"
                      accessibilityLabel={`Access rules · ${item().hostName}`}
                      onPress={() => store.openSettings("access-rules", item().serverId)}
                    >
                      <View class="flex-row items-center gap-1.5">
                        <Icon icon={ShieldIcon} size={14} tint={token("muted-foreground")} />
                        <Icon icon={ChevronRightIcon} size={14} tint={token("muted-foreground")} />
                      </View>
                    </Button>
                  }
                />
              </View>
            )}
          </Each>
        </SettingsCard>
      </If>

      {/* Confirm stopping an outgoing share */}
      <AlertDialog
        open={pendingStop() != null}
        onOpenChange={(open) => {
          if (!open) pendingStop.set(null);
        }}
        onAction={(id) => {
          const entry = pendingStop();
          pendingStop.set(null);
          if (id === "confirm-stop" && entry) void stopSharing(entry);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop sharing?</AlertDialogTitle>
            <AlertDialogDescription>
              {`This stops sharing ${pendingStop() ? settingTitle(pendingStop()!) : "this resource"} and disconnects active guests.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="confirm-stop" role="destructive">
              Stop sharing
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirm hiding / leaving a shared host */}
      <AlertDialog
        open={pendingLeaveHost() != null}
        onOpenChange={(open) => {
          if (!open) pendingLeaveHost.set(null);
        }}
        onAction={(id) => {
          const host = pendingLeaveHost();
          pendingLeaveHost.set(null);
          if (id === "confirm-leave" && host) void leaveHost(host);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Hide shared host?</AlertDialogTitle>
            <AlertDialogDescription>
              {`Hide ${pendingLeaveHost()?.name ?? "this host"} from your Hosts list on this device. You can show it again anytime here.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="confirm-leave" role="destructive">
              Hide host
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
