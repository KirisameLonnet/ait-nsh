// Unified share management sheet for workspaces, projects, sessions, and whole hosts.
// Mirrors upstream `vendor/ait/apps/mobile/src/components/sharing/share-manager-sheet.tsx`.
// - Node shares use `resourceKey: ""` (`vendor/ait/crates/model/src/share.rs:196`).
// - Automatic reloads trigger ONLY on resource/connection state transitions, never on heartbeats,
//   and keep drafts / issued links / unknown-outcome errors intact.
// - Writes go once through `SharingPort`; unknown outcomes lock all write controls until
//   "Check status" successfully reloads from the Host.
// - Stopping an active share captures its exact `settingId` snapshot and refuses to create a new
//   share if settings changed while the confirmation dialog was open.

import { computed, effect, openUrl, signal, Text, token, View } from "nsh";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  Separator,
  Spinner,
  Switch,
} from "@/ui";

import { AlertTriangleIcon, UserIcon, UsersIcon } from "./icons";
import { ShareInvitationForm } from "./invitation-form";
import type {
  ShareGrant,
  ShareGroup,
  ShareResourceKind,
  ShareResourceTarget,
  ShareSetting,
} from "./port";
import { changeRolePayload, isElevatedGrant, ShareRoleSelect } from "./role";
import {
  assertStillShared,
  createShareWriter,
  notifyOutgoingSharesChanged,
  shareErrorCode,
  shareErrorMessage,
  useSharingPort,
} from "./state";

function sameResource(setting: ShareSetting, target: ShareResourceTarget): boolean {
  return setting.resourceKind === target.resourceKind && setting.resourceKey === target.resourceKey;
}

function scopeHint(kind: ShareResourceTarget["resourceKind"]): string {
  switch (kind) {
    case "agent":
      return "Only this session is shared. Other sessions and files stay private.";
    case "node":
      return "Everything on this node";
    case "project":
      return "This project and its workspaces";
    case "workspace":
      return "Only this workspace";
  }
}

function statusText(setting: ShareSetting | undefined, group?: ShareGroup): string {
  if (!setting) {
    if (!group) return "Invite people by email or username.";
    return group.myRole === "admin" ? "You manage this group" : "Group member";
  }
  if (setting.state === "accepted") return "Shared";
  if (setting.state === "pending") return "Waiting for service";
  if (setting.code === "direct_shares_unsupported") {
    return "This service does not support direct sharing.";
  }
  if (setting.code === "agent_shares_unsupported") {
    return "This server does not support sharing individual sessions.";
  }
  return `Not shared · ${setting.code ?? setting.state}`;
}

export function ShareResourceSheet(props: {
  readonly open: boolean;
  readonly target: ShareResourceTarget | null;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      open={props.open && props.target != null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent class="max-w-[500px]">
        <DialogHeader>
          <DialogTitle>
            {props.target ? `Share ${props.target.displayName}` : "Share resource"}
          </DialogTitle>
          <If when={props.target}>
            {(target) => (
              <DialogDescription>{scopeHint(target().resourceKind)}</DialogDescription>
            )}
          </If>
        </DialogHeader>
        <If when={props.open ? props.target : null}>
          {(target) => (
            <Each of={[`${target().serverId}:${target().resourceKind}:${target().resourceKey}`]}>
              {() => <ShareManagerBody target={target()} />}
            </Each>
          )}
        </If>
      </DialogContent>
    </Dialog>
  );
}

/** Thin wrapper for sharing an entire Host (`resourceKind: "node"`, `resourceKey: ""`). */
export function HostSharingSheet(props: {
  readonly open: boolean;
  readonly serverId: string;
  readonly hostName: string;
  readonly onClose: () => void;
}) {
  const target = computed<ShareResourceTarget>(() => ({
    serverId: props.serverId,
    resourceKind: "node",
    // Required by `vendor/ait/crates/model/src/share.rs:196` and upstream `host-page.tsx:408`.
    resourceKey: "",
    displayName: props.hostName,
  }));
  return <ShareResourceSheet open={props.open} target={target()} onClose={props.onClose} />;
}

interface RevokeConfirm {
  readonly label: string;
  readonly groupId?: string;
  readonly settingId: string;
  readonly resourceKind: ShareResourceKind;
  readonly resourceKey: string;
}

function ShareManagerBody(props: { readonly target: ShareResourceTarget }) {
  const port = useSharingPort();
  const writer = createShareWriter();

  const loadState = signal<"loading" | "loaded" | "failed">("loading");
  const refreshing = signal(false);
  const loadError = signal<string | null>(null);
  const groups = signal<readonly ShareGroup[]>([]);
  const settings = signal<readonly ShareSetting[]>([]);
  const initialRoles = signal<Readonly<Record<string, ShareGrant>>>({});
  const pendingAudience = signal<string | null>(null);
  const confirmRevoke = signal<RevokeConfirm | null>(null);
  const openPageError = signal<string | null>(null);

  const hostInfo = computed(() => port.host(props.target.serverId));
  const accountInfo = computed(() => port.account());
  /** The listed settings were not confirmed by the Host since the last failure or disconnect. */
  const stale = signal(false);
  const controlsLocked = computed(
    () => pendingAudience() != null || writer.locked() || stale() || !hostInfo().online,
  );

  const direct = computed(
    () =>
      settings().find(
        (setting) => setting.audience === "people" && setting.state !== "revoked",
      ) ?? null,
  );

  const hasElevatedRole = computed(() => {
    const activeGrants = settings()
      .filter((s) => s.state !== "revoked")
      .map((s) => s.permission);
    const all = [...activeGrants, ...Object.values(initialRoles())];
    return all.some(isElevatedGrant);
  });

  const hasSubmitter = computed(() => {
    const activeGrants = settings()
      .filter((s) => s.state !== "revoked")
      .map((s) => s.permission);
    const all = [...activeGrants, ...Object.values(initialRoles())];
    return all.includes("submitter");
  });

  let requestSeq = 0;
  const load = async (options?: { readonly clearUnknownOnSuccess?: boolean }): Promise<boolean> => {
    const seq = ++requestSeq;
    const isInitial = loadState() !== "loaded";
    if (isInitial) {
      loadState.set("loading");
    } else {
      refreshing.set(true);
    }
    loadError.set(null);
    openPageError.set(null);

    const info = port.host(props.target.serverId);
    if (info.isGuest) {
      loadError.set(
        "Only the node owner can manage sharing. Resources shared with you cannot be shared again.",
      );
      if (isInitial) loadState.set("failed");
      refreshing.set(false);
      return false;
    }
    if (!info.online) {
      loadError.set("This Host is unavailable. Connect to it to manage sharing.");
      if (isInitial) loadState.set("failed");
      else stale.set(true);
      refreshing.set(false);
      return false;
    }
    try {
      const result = await port.listShares(props.target.serverId);
      if (seq !== requestSeq) return false;
      groups.set(result.groups);
      settings.set(result.shares.filter((setting) => sameResource(setting, props.target)));
      loadState.set("loaded");
      stale.set(false);
      // Only clear unknown-outcome lock when the user explicitly checked status and succeeded.
      if (options?.clearUnknownOnSuccess) writer.clear();
      return true;
    } catch (cause) {
      if (seq !== requestSeq) return false;
      const code = shareErrorCode(cause);
      loadError.set(
        code === "forbidden"
          ? "Only the node owner can manage sharing. Resources shared with you cannot be shared again."
          : code === "not_implemented"
            ? "This node does not support sharing management. Update the node and try again."
            : `Could not load sharing settings. ${shareErrorMessage(cause)}`,
      );
      if (isInitial) loadState.set("failed");
      else stale.set(true);
      return false;
    } finally {
      if (seq === requestSeq) refreshing.set(false);
    }
  };

  // Depend strictly on target identity + online/guest state transitions (never host heartbeats).
  const loadKey = computed(() => {
    const info = hostInfo();
    return `${props.target.serverId}:${props.target.resourceKind}:${props.target.resourceKey}:${
      info.online ? "1" : "0"
    }:${info.isGuest ? "g" : "o"}`;
  });
  let lastLoadKey: string | null = null;
  effect(() => {
    const key = loadKey();
    if (key === lastLoadKey) return;
    lastLoadKey = key;
    void load();
  });

  const applyShare = async (groupId: string | undefined, permission: ShareGrant) => {
    const info = port.host(props.target.serverId);
    if (!info.online || info.isGuest || controlsLocked()) return;
    const key = groupId ?? "people";
    const matches = (setting: ShareSetting) => (setting.groupId ?? undefined) === groupId;
    const existing = settings().find((setting) => matches(setting) && setting.state !== "revoked");
    pendingAudience.set(key);
    openPageError.set(null);

    await writer.run("Could not update sharing", async () => {
      const latest = existing
        ? await assertStillShared(port, props.target.serverId, existing.settingId, () =>
            settings.update((list) => list.filter((one) => one.settingId !== existing.settingId)),
          )
        : undefined;
      const payload = latest
        ? changeRolePayload(latest, permission)
        : {
            resourceKind: props.target.resourceKind,
            resourceKey: props.target.resourceKey,
            ...(groupId
              ? { groupId, audience: "group" as const }
              : { audience: "people" as const }),
            permission,
            recipients: [] as const,
            displayName: props.target.displayName,
            projectName: props.target.projectName,
          };
      const updated = await port.setShare(props.target.serverId, payload);
      initialRoles.update((roles) => {
        if (!(key in roles)) return roles;
        const next = { ...roles };
        delete next[key];
        return next;
      });
      settings.update((current) => [
        ...current.filter((setting) => !matches(setting)),
        updated,
      ]);
      notifyOutgoingSharesChanged();
    });
    pendingAudience.set(null);
  };

  // Dedicated stop path: bound to the exact `settingId` captured when the confirm dialog opened.
  // Never falls back to creating a share if settings changed during confirmation.
  const stopConfirmedShare = async (pending: RevokeConfirm) => {
    const info = port.host(props.target.serverId);
    if (!info.online || info.isGuest || controlsLocked()) return;
    const current = settings().find(
      (setting) => setting.settingId === pending.settingId && setting.state !== "revoked",
    );
    if (!current) {
      writer.lock("Could not stop sharing", "Sharing settings changed. Check status and try again.");
      return;
    }
    const key = pending.groupId ?? "people";
    pendingAudience.set(key);
    openPageError.set(null);

    await writer.run("Could not stop sharing", async () => {
      await port.removeShare(props.target.serverId, {
        resourceKind: pending.resourceKind,
        resourceKey: pending.resourceKey,
        ...(pending.groupId ? { groupId: pending.groupId } : {}),
      });
      settings.update((list) =>
        list.filter((setting) => setting.settingId !== pending.settingId),
      );
      notifyOutgoingSharesChanged();
    });
    pendingAudience.set(null);
  };

  const openInvitations = async () => {
    const current = direct();
    const center = accountInfo().centerUrl;
    if (!current || current.state !== "accepted" || !current.shareId || !center) return;
    openPageError.set(null);
    try {
      const url = new URL(`/dash/shares/${encodeURIComponent(current.shareId)}`, center);
      const result = await openUrl(url.href);
      if (result && typeof result === "object" && "opened" in result && !result.opened) {
        throw new Error("Could not open browser.");
      }
    } catch {
      openPageError.set("Could not open the sharing page.");
    }
  };

  const setDraftRole = (key: string, permission: ShareGrant) => {
    initialRoles.update((roles) => ({ ...roles, [key]: permission }));
  };

  const requestStop = (setting: ShareSetting, label: string) => {
    confirmRevoke.set({
      label,
      groupId: setting.groupId ?? undefined,
      settingId: setting.settingId,
      resourceKind: setting.resourceKind,
      resourceKey: setting.resourceKey,
    });
  };

  return (
    <View class="gap-4">
      <Text class="text-xs text-muted-foreground">
        People you invite and group members can open this resource while the Host is online.
      </Text>

      <If when={loadState() === "loading"}>
        <View class="min-h-[100px] items-center justify-center">
          <Spinner tint={token("muted-foreground")} />
        </View>
      </If>

      <If when={loadState() === "failed"}>
        <View class="items-start gap-2">
          <Text class="text-sm text-destructive">{loadError() ?? "Could not load sharing settings."}</Text>
          <If when={hostInfo().online && !hostInfo().isGuest}>
            <Button size="sm" variant="outline" onPress={() => void load({ clearUnknownOnSuccess: true })}>
              Retry
            </Button>
          </If>
        </View>
      </If>

      <If when={loadState() === "loaded"}>
        <View class="gap-0">
          <If when={loadError()}>
            {(msg) => (
              <View class="items-start gap-2 pb-2">
                <Text class="text-xs text-destructive">{msg()}</Text>
              </View>
            )}
          </If>

          {/* Direct share ("Share with people") */}
          <View class="min-h-[56px] flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
            <View class="min-w-[140px] flex-1 flex-row items-center gap-3">
              <Icon icon={UserIcon} size={16} tint={token("muted-foreground")} />
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class="text-sm font-medium text-foreground">Share with people</Text>
                <Text class="text-xs text-muted-foreground">{statusText(direct() ?? undefined)}</Text>
              </View>
            </View>
            <View class="shrink-0 flex-row items-center gap-2">
              <ShareRoleSelect
                resourceKind={props.target.resourceKind}
                permission={direct()?.permission ?? initialRoles().people ?? "viewer"}
                label="Direct share permission"
                disabled={controlsLocked()}
                onChange={(permission) => {
                  if (direct()) void applyShare(undefined, permission);
                  else setDraftRole("people", permission);
                }}
              />
              <If when={pendingAudience() === "people" || refreshing()}>
                <Spinner size="sm" tint={token("muted-foreground")} />
              </If>
              <Switch
                accessibilityLabel="Share with people"
                checked={direct() != null}
                disabled={controlsLocked()}
                onCheckedChange={() => {
                  const current = direct();
                  if (current) {
                    requestStop(current, "Share with people");
                  } else {
                    void applyShare(undefined, initialRoles().people ?? "viewer");
                  }
                }}
              />
            </View>
          </View>

          <If when={direct()?.state === "pending"}>
            <View class="flex-row items-center justify-end pb-2">
              <Button size="sm" variant="ghost" onPress={() => void load({ clearUnknownOnSuccess: true })}>
                Check status
              </Button>
            </View>
          </If>

          <If when={direct()?.state === "accepted" ? direct()?.shareId : null}>
            {(shareId) => (
              <View class="gap-2 pb-3 pt-1">
                <If
                  when={accountInfo().signedIn && accountInfo().centerUrl}
                  else={
                    <Text class="text-xs text-muted-foreground">
                      Sign in to AIT to generate an invitation link.
                    </Text>
                  }
                >
                  <ShareInvitationForm
                    center={accountInfo().centerUrl!}
                    shareId={shareId()}
                    disabled={writer.locked()}
                    onCheckStatus={() => load({ clearUnknownOnSuccess: true })}
                  />
                </If>
                <If when={accountInfo().centerUrl}>
                  <View class="items-start">
                    <Button size="sm" variant="ghost" onPress={() => void openInvitations()}>
                      Manage invitations on the web
                    </Button>
                  </View>
                </If>
                <If when={openPageError()}>
                  {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
                </If>
              </View>
            )}
          </If>

          {/* Group shares */}
          <Each of={groups()} key={(group) => group.groupId}>
            {(group) => {
              const setting = computed(
                () =>
                  settings().find(
                    (candidate) =>
                      candidate.groupId === group().groupId && candidate.state !== "revoked",
                  ) ?? null,
              );
              return (
                <View>
                  <Separator />
                  <View class="min-h-[56px] flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
                    <View class="min-w-[140px] flex-1 flex-row items-center gap-3">
                      <Icon icon={UsersIcon} size={16} tint={token("muted-foreground")} />
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="truncate text-sm font-medium text-foreground">
                          {group().name}
                        </Text>
                        <Text class="text-xs text-muted-foreground">
                          {statusText(setting() ?? undefined, group())}
                        </Text>
                      </View>
                    </View>
                    <View class="shrink-0 flex-row items-center gap-2">
                      <ShareRoleSelect
                        resourceKind={props.target.resourceKind}
                        permission={
                          setting()?.permission ?? initialRoles()[group().groupId] ?? "viewer"
                        }
                        label={`Permission for ${group().name}`}
                        disabled={controlsLocked()}
                        onChange={(permission) => {
                          if (setting()) void applyShare(group().groupId, permission);
                          else setDraftRole(group().groupId, permission);
                        }}
                      />
                      <If when={pendingAudience() === group().groupId}>
                        <Spinner size="sm" tint={token("muted-foreground")} />
                      </If>
                      <Switch
                        accessibilityLabel={group().name}
                        checked={setting() != null}
                        disabled={controlsLocked()}
                        onCheckedChange={() => {
                          const current = setting();
                          if (current) {
                            requestStop(current, group().name);
                          } else {
                            void applyShare(
                              group().groupId,
                              initialRoles()[group().groupId] ?? "viewer",
                            );
                          }
                        }}
                      />
                    </View>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      <If when={hasElevatedRole()}>
        <View class="gap-2">
          <If when={props.target.resourceKind === "agent"}>
            <Text class="text-xs text-muted-foreground">
              Collaborators can send plain text when Codex or Claude is idle. All MCP tools are
              disabled for the shared session.
            </Text>
          </If>
          <View class="flex-row items-start gap-2">
            <Icon icon={AlertTriangleIcon} size={14} tint={token("warning")} />
            <Text class="min-w-0 flex-1 text-xs text-warning">
              {hasSubmitter()
                ? "Submitted tasks start an agent immediately and may run commands as the host user. Only grant this to trusted people."
                : "Agents and terminals can run commands as the host user. File and Git restrictions apply only to direct actions."}
            </Text>
          </View>
        </View>
      </If>

      <Text class="text-xs text-muted-foreground">
        New shares start as Viewer. A role change disconnects guests and applies on reconnect.
      </Text>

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
                onPress={() => void load({ clearUnknownOnSuccess: true })}
              >
                Check status
              </Button>
            </If>
          </View>
        )}
      </If>

      <AlertDialog
        open={confirmRevoke() != null}
        onOpenChange={(open) => {
          if (!open) confirmRevoke.set(null);
        }}
        onAction={(id) => {
          const pending = confirmRevoke();
          confirmRevoke.set(null);
          if (id === "confirm-revoke" && pending) {
            void stopConfirmedShare(pending);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop sharing?</AlertDialogTitle>
            <AlertDialogDescription>
              {`This stops sharing ${props.target.displayName} with ${confirmRevoke()?.label ?? "this audience"} and disconnects active guests.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="confirm-revoke" role="destructive">
              Stop sharing
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
