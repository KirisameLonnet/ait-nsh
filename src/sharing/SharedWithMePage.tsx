// Shared resources page: incoming shared hosts (real `sharePermission` / `shareGrants`, never
// guessing Viewer, hide confirmation keyed by `[center, accountId, hostId]`, and Task Inbox entry),
// plus outgoing shares across connected hosts (role edit, device limit, stop confirmation,
// explicit "Status unknown" rows for offline/failed hosts, and unknown-outcome write locks).
// Mirrors upstream `vendor/ait/apps/mobile/src/screens/shared-resources-screen.tsx` (no arbitrary
// invite-link input box).

import { computed, effect, signal, Text, token, View } from "nsh";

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
  Separator,
  Spinner,
  Switch,
} from "@/ui";

import { DeviceLimitButton, deviceRestrictionLabel } from "./DeviceLimit";
import { ChevronRightIcon, RefreshCwIcon, ShieldIcon } from "./icons";
import type { ShareGrant, ShareRecentDevice, ShareSetting } from "./port";
import { changeRolePayload, PERMISSION_LABELS, ShareRoleSelect } from "./role";
import { SharedAgent } from "./SharedAgent";
import {
  assertStillShared,
  createShareWriter,
  isGuestHost,
  notifyOutgoingSharesChanged,
  outgoingSharesVersion,
  setActiveSharedAccount,
  type SharedHostAccountKey,
  sharedHostPrefsStore,
  shareErrorCode,
  shareErrorMessage,
  useSharingPort,
} from "./state";
import { TaskInbox } from "./TaskInbox";

interface OutgoingEntry {
  readonly serverId: string;
  readonly hostName: string;
  readonly groupName: string | null;
  readonly setting: ShareSetting;
  readonly verifiedClients: boolean;
  readonly devices: readonly ShareRecentDevice[];
}

interface UnknownHostEntry {
  readonly serverId: string;
  readonly hostName: string;
  readonly reason: "offline" | "error";
  readonly message: string;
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

/**
 * The role the live handshake told. Without one nothing is guessed: the core holds an offline
 * shared Host read-only, which is not a grant.
 */
function incomingRoleLabel(host: HostProfile): string {
  const role = host.share?.role;
  return role && role in PERMISSION_LABELS
    ? PERMISSION_LABELS[role as keyof typeof PERMISSION_LABELS]
    : "Shared";
}

export function SharedWithMePage() {
  const store = AitStoreContext();
  const port = useSharingPort();
  const prefs = sharedHostPrefsStore();
  const writer = createShareWriter();

  const outgoing = signal<readonly OutgoingEntry[]>([]);
  const unknownHosts = signal<readonly UnknownHostEntry[]>([]);
  const loading = signal(false);
  const loadedOnce = signal(false);
  const listError = signal<string | null>(null);
  const pendingStop = signal<OutgoingEntry | null>(null);
  const pendingLeaveHost = signal<HostProfile | null>(null);
  /** The share whose task inbox or session is open: named, not copied, so that it stays current. */
  const opened = signal<{ readonly serverId: string; readonly resource: string } | null>(null);
  const resourceOf = (host: HostProfile) => `${host.share?.resourceKind}:${host.share?.resourceKey}`;
  const openShare = (host: HostProfile) => opened.set({ serverId: host.id, resource: resourceOf(host) });
  /** The open share as it is now; `null` once it was stopped. */
  const openedHost = computed(() => {
    const target = opened();
    if (!target) return null;
    const host = store.hosts().find((one) => one.id === target.serverId);
    return host && resourceOf(host) === target.resource ? host : null;
  });

  effect(() => {
    void prefs.load();
  });

  const account = computed(() => port.account());
  const accountKey = computed<SharedHostAccountKey>(() => ({
    centerUrl: account().centerUrl,
    accountId: account().accountId,
  }));

  effect(() => {
    setActiveSharedAccount(accountKey());
  });

  const isIncomingHost = (host: HostProfile) =>
    isGuestHost(host) || port.host(host.id).isGuest;
  // Hidden Hosts leave `store.hosts()`, and this page is where they are shown again.
  const allHosts = () => store.allHosts?.() ?? store.hosts();
  const incomingHosts = computed(() => allHosts().filter(isIncomingHost));
  const ownerHosts = computed(() => allHosts().filter((host) => !isIncomingHost(host)));

  /** The Host of the last write: only reading it again settles an unknown outcome. */
  let writtenServerId: string | null = null;
  const writeTo = (serverId: string, title: string, write: () => Promise<void>) => {
    if (writer.locked()) return Promise.resolve(false);
    writtenServerId = serverId;
    return writer.run(title, write);
  };

  let loadSeq = 0;
  const loadOutgoing = async (options?: { readonly clearUnknownOnSuccess?: boolean }) => {
    const seq = ++loadSeq;
    loading.set(true);
    listError.set(null);

    const hosts = ownerHosts();
    const entries: OutgoingEntry[] = [];
    const unknown: UnknownHostEntry[] = [];
    let firstError: string | null = null;

    await Promise.all(
      hosts.map(async (host) => {
        const info = port.host(host.id);
        if (info.isGuest) return;
        if (!info.online) {
          unknown.push({
            serverId: host.id,
            hostName: host.name,
            reason: "offline",
            message: "Offline — status unknown.",
          });
          return;
        }
        try {
          const result = await port.listShares(host.id);
          const groupNames = new Map(result.groups.map((g) => [g.groupId, g.name]));
          const devices = result.recentDevices ?? [];
          const verifiedClients = result.verifiedClients === true;
          for (const setting of result.shares) {
            if (setting.state === "revoked") continue;
            entries.push({
              serverId: host.id,
              hostName: host.name,
              groupName: setting.groupId ? (groupNames.get(setting.groupId) ?? null) : null,
              setting,
              verifiedClients,
              devices,
            });
          }
        } catch (cause) {
          if (shareErrorCode(cause) === "not_implemented") return;
          const message = shareErrorMessage(cause) || "Could not load shared resources.";
          firstError ??= message;
          unknown.push({
            serverId: host.id,
            hostName: host.name,
            reason: "error",
            message: `Status unknown: ${message}`,
          });
        }
      }),
    );

    if (seq !== loadSeq) return;
    outgoing.set(entries);
    unknownHosts.set(unknown);
    listError.set(firstError);
    loadedOnce.set(true);
    loading.set(false);

    // Only unlock an unknown write outcome once its Host was read successfully.
    if (
      options?.clearUnknownOnSuccess &&
      !unknown.some((one) => one.serverId === writtenServerId)
    ) {
      writer.clear();
    }
  };

  // Depend strictly on version + owner host id/online/guest transitions (ignore latency heartbeats).
  const loadKey = computed(() => {
    const version = outgoingSharesVersion();
    const parts = ownerHosts()
      .map((host) => {
        const info = port.host(host.id);
        return `${host.id}:${info.online ? "1" : "0"}:${info.isGuest ? "g" : "o"}`;
      })
      .sort()
      .join(",");
    return `${version}|${parts}`;
  });
  let lastLoadKey: string | null = null;
  effect(() => {
    const key = loadKey();
    if (key === lastLoadKey) return;
    lastLoadKey = key;
    void loadOutgoing();
  });

  const ruleHosts = computed(() => {
    const seen = new Map<string, string>();
    for (const entry of outgoing()) {
      if (!seen.has(entry.serverId)) seen.set(entry.serverId, entry.hostName);
    }
    return [...seen.entries()].map(([serverId, hostName]) => ({ serverId, hostName }));
  });

  const stillShared = (entry: OutgoingEntry) =>
    assertStillShared(port, entry.serverId, entry.setting.settingId, notifyOutgoingSharesChanged);

  const updateRole = async (entry: OutgoingEntry, permission: ShareGrant) => {
    await writeTo(entry.serverId, "Could not update sharing", async () => {
      const latest = await stillShared(entry);
      await port.setShare(entry.serverId, changeRolePayload(latest, permission));
      notifyOutgoingSharesChanged();
    });
  };

  const updateDeviceLimit = async (
    entry: OutgoingEntry,
    deviceId: string | null,
    recipient?: string,
  ) => {
    const center = account().centerUrl;
    await writeTo(entry.serverId, "Could not update sharing", async () => {
      if (deviceId) {
        if (
          !center ||
          !recipient ||
          !entry.setting.shareId ||
          (await port.soleRecipient(center, entry.setting.shareId)) !== recipient
        ) {
          notifyOutgoingSharesChanged();
          throw new Error("Recipients changed. Refresh and try again.");
        }
      }
      const latest = await stillShared(entry);
      await port.setShare(entry.serverId, {
        ...changeRolePayload(latest, latest.permission),
        requiredDeviceId: deviceId,
      });
      notifyOutgoingSharesChanged();
    });
  };

  const stopSharing = async (entry: OutgoingEntry) => {
    await writeTo(entry.serverId, "Could not stop sharing", async () => {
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

  const leaveHost = async (host: HostProfile) => {
    await writer.run("Could not update shared host visibility", async () => {
      await prefs.setEnabled(accountKey(), host.id, false);
    });
  };

  const controlsLocked = computed(() => writer.locked());

  return (
    <If
      when={opened()}
      else={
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
                    const enabled = computed(() => prefs.isEnabled(accountKey(), host().id));
                    const info = computed(() => port.host(host().id));
                    const roleLabel = computed(() => incomingRoleLabel(host()));
                    const status = computed(() => store.hostSnapshot(host().id)?.status);
                    const share = computed(() => host().share);
                    // The original opens a shared session for any role, and the inbox only for a
                    // submitter on a wider share.
                    const canView = computed(
                      () => share()?.resourceKind === "agent" && share()?.role != null && info().online,
                    );
                    const canOpenTasks = computed(
                      () =>
                        share() != null &&
                        share()!.resourceKind !== "agent" &&
                        share()!.role === "submitter" &&
                        info().online &&
                        info().supportsTasks === true,
                    );
                    return (
                      <View>
                        <If when={index() > 0}>
                          <Separator />
                        </If>
                        <SettingsRow
                          title={host().name}
                          description={
                            share() && share()!.displayName !== host().name
                              ? share()!.displayName
                              : status() === "online"
                                ? "Shared host · Online"
                                : "Shared host"
                          }
                          trailing={
                            <View class="flex-row items-center gap-2.5">
                              <Badge size="sm" variant="outline">
                                {roleLabel()}
                              </Badge>
                              <If when={canOpenTasks()}>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  accessibilityLabel={`Tasks for ${host().name}`}
                                  onPress={() => openShare(host())}
                                >
                                  Tasks
                                </Button>
                              </If>
                              <If when={canView()}>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  accessibilityLabel={`Open ${share()?.displayName}`}
                                  onPress={() => openShare(host())}
                                >
                                  Open
                                </Button>
                              </If>
                              <Switch
                                accessibilityLabel={`Show ${host().name} in Hosts`}
                                checked={enabled()}
                                // An empty account in the key would hide the Host for nobody, or for anybody.
                                disabled={!prefs.loaded() || !account().accountId || controlsLocked()}
                                onCheckedChange={(next) => {
                                  if (!next) {
                                    pendingLeaveHost.set(host());
                                  } else {
                                    void writer.run("Could not update shared host visibility", async () => {
                                      await prefs.setEnabled(accountKey(), host().id, true);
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
                      onPress={() => void loadOutgoing({ clearUnknownOnSuccess: true })}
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
              <If when={loading() && !loadedOnce() && outgoing().length === 0}>
                <View class="min-h-[68px] items-center justify-center">
                  <Spinner tint={token("muted-foreground")} />
                </View>
              </If>
              <If
                when={
                  loadedOnce() &&
                  !loading() &&
                  outgoing().length === 0 &&
                  unknownHosts().length === 0
                }
              >
                <View class="gap-0.5 py-4">
                  <Text class="text-sm font-medium text-foreground">You are not sharing anything</Text>
                  <Text class="text-xs text-muted-foreground">
                    Use the menu on a workspace or project, or open Host settings to share a whole node.
                  </Text>
                </View>
              </If>
              <If when={unknownHosts().length > 0}>
                <Each of={unknownHosts()} key={(item) => item.serverId}>
                  {(item, index) => (
                    <View>
                      <If when={index() > 0}>
                        <Separator />
                      </If>
                      <SettingsRow
                        title={item().hostName}
                        description={item().message}
                        trailing={
                          <Badge size="sm" variant="outline">
                            Status unknown
                          </Badge>
                        }
                      />
                    </View>
                  )}
                </Each>
              </If>
              <If when={outgoing().length > 0}>
                <Each of={outgoing()} key={(entry) => entry.setting.settingId}>
                  {(entry, index) => {
                    const limitedDevice = computed(() =>
                      entry().setting.requiredDeviceId
                        ? entry().devices.find(
                            (d) => d.deviceId === entry().setting.requiredDeviceId,
                          )
                        : undefined,
                    );
                    return (
                      <View>
                        <If when={index() > 0 || unknownHosts().length > 0}>
                          <Separator />
                        </If>
                        <SettingsRow
                          title={settingTitle(entry())}
                          description={`${SCOPE_LABELS[entry().setting.resourceKind]} · ${
                            entry().groupName ?? (entry().setting.groupId ? "Group" : "Share with people")
                          } · ${entry().hostName} · ${settingStatus(entry().setting)}${
                            entry().setting.requiredDeviceId
                              ? ` · ${deviceRestrictionLabel(limitedDevice())}`
                              : ""
                          }`}
                          trailing={
                            <View class="flex-row flex-wrap items-center gap-2">
                              <ShareRoleSelect
                                resourceKind={entry().setting.resourceKind}
                                permission={entry().setting.permission}
                                label={`Permission for ${settingTitle(entry())}`}
                                disabled={controlsLocked()}
                                frameless={isNarrow()}
                                onChange={(grant) => void updateRole(entry(), grant)}
                              />
                              <DeviceLimitButton
                                serverId={entry().serverId}
                                setting={entry().setting}
                                devices={entry().devices}
                                verifiedClients={entry().verifiedClients}
                                disabled={controlsLocked()}
                                onChange={(deviceId, recipient) =>
                                  void updateDeviceLimit(entry(), deviceId, recipient)
                                }
                              />
                              <SettingsAction
                                label="Stop sharing"
                                destructive
                                disabled={controlsLocked()}
                                onPress={() => pendingStop.set(entry())}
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
      }
    >
      {() => (
        <If
          when={openedHost()}
          else={
            <View class="gap-3">
              <Button size="sm" variant="ghost" onPress={() => opened.set(null)}>
                Back
              </Button>
              <Text class="text-sm text-muted-foreground">This share is no longer available.</Text>
            </View>
          }
        >
          {(host) => (
            <If
              when={host().share?.resourceKind === "agent"}
              else={<TaskInbox serverId={host().id} hostName={host().name} onBack={() => opened.set(null)} />}
            >
              <SharedAgent host={host()} onBack={() => opened.set(null)} />
            </If>
          )}
        </If>
      )}
    </If>
  );
}
