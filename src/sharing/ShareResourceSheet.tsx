// Unified share management sheet for workspaces, projects, sessions, and whole hosts.
// Mirrors upstream `vendor/ait/apps/mobile/src/components/sharing/share-manager-sheet.tsx`.
// - All writes go once through `SharingPort`; unknown outcomes never auto-retry and offer Check status.
// - Stopping an active share requires explicit confirmation via `AlertDialog`.
// - Risk warnings for elevated roles are shown in full (ADR-006).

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
import type { ShareGrant, ShareGroup, ShareResourceTarget, ShareSetting } from "./port";
import { changeRolePayload, isElevatedGrant, ShareRoleSelect } from "./role";
import {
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

/** Thin wrapper for sharing an entire Host (`resourceKind: "node"`). */
export function HostSharingSheet(props: {
  readonly open: boolean;
  readonly serverId: string;
  readonly hostName: string;
  readonly onClose: () => void;
}) {
  const target = computed<ShareResourceTarget>(() => ({
    serverId: props.serverId,
    resourceKind: "node",
    resourceKey: props.serverId,
    displayName: props.hostName,
  }));
  return <ShareResourceSheet open={props.open} target={target()} onClose={props.onClose} />;
}

interface RevokeConfirm {
  readonly label: string;
  readonly groupId?: string;
}

function ShareManagerBody(props: { readonly target: ShareResourceTarget }) {
  const port = useSharingPort();
  const writer = createShareWriter();

  const loadState = signal<"loading" | "loaded" | "failed">("loading");
  const loadError = signal<string | null>(null);
  const groups = signal<readonly ShareGroup[]>([]);
  const settings = signal<readonly ShareSetting[]>([]);
  const initialRoles = signal<Readonly<Record<string, ShareGrant>>>({});
  const pendingAudience = signal<string | null>(null);
  const confirmRevoke = signal<RevokeConfirm | null>(null);
  const openPageError = signal<string | null>(null);

  const hostInfo = computed(() => port.host(props.target.serverId));
  const accountInfo = computed(() => port.account());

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
  const load = async () => {
    const seq = ++requestSeq;
    loadState.set("loading");
    loadError.set(null);
    openPageError.set(null);
    writer.clear();

    const info = port.host(props.target.serverId);
    if (info.isGuest) {
      loadError.set(
        "Only the node owner can manage sharing. Resources shared with you cannot be shared again.",
      );
      loadState.set("failed");
      return;
    }
    if (!info.online) {
      loadError.set("This Host is unavailable. Connect to it to manage sharing.");
      loadState.set("failed");
      return;
    }
    try {
      const result = await port.listShares(props.target.serverId);
      if (seq !== requestSeq) return;
      groups.set(result.groups);
      settings.set(result.shares.filter((setting) => sameResource(setting, props.target)));
      loadState.set("loaded");
    } catch (cause) {
      if (seq !== requestSeq) return;
      const code = shareErrorCode(cause);
      loadError.set(
        code === "forbidden"
          ? "Only the node owner can manage sharing. Resources shared with you cannot be shared again."
          : code === "not_implemented"
            ? "This node does not support sharing management. Update the node and try again."
            : `Could not load sharing settings. ${shareErrorMessage(cause)}`,
      );
      loadState.set("failed");
    }
  };

  effect(() => {
    void load();
  });

  const applyShare = async (groupId?: string, permission?: ShareGrant) => {
    const info = port.host(props.target.serverId);
    if (!info.online || info.isGuest || pendingAudience() != null) return;
    const key = groupId ?? "people";
    const matches = (setting: ShareSetting) => (setting.groupId ?? undefined) === groupId;
    const existing = settings().find((setting) => matches(setting) && setting.state !== "revoked");
    pendingAudience.set(key);
    openPageError.set(null);

    await writer.run("Could not update sharing", async () => {
      if (existing && !permission) {
        await port.removeShare(props.target.serverId, {
          resourceKind: props.target.resourceKind,
          resourceKey: props.target.resourceKey,
          ...(groupId ? { groupId } : {}),
        });
        settings.update((current) => current.filter((setting) => !matches(setting)));
      } else {
        const payload =
          existing && permission
            ? changeRolePayload(existing, permission)
            : {
                resourceKind: props.target.resourceKind,
                resourceKey: props.target.resourceKey,
                ...(groupId
                  ? { groupId, audience: "group" as const }
                  : { audience: "people" as const }),
                permission: permission ?? "viewer",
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
      }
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
            <Button size="sm" variant="outline" onPress={() => void load()}>
              Retry
            </Button>
          </If>
        </View>
      </If>

      <If when={loadState() === "loaded"}>
        <View class="gap-0">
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
                disabled={pendingAudience() != null}
                onChange={(permission) => {
                  if (direct()) void applyShare(undefined, permission);
                  else setDraftRole("people", permission);
                }}
              />
              <If when={pendingAudience() === "people"}>
                <Spinner size="sm" tint={token("muted-foreground")} />
              </If>
              <Switch
                accessibilityLabel="Share with people"
                checked={direct() != null}
                disabled={pendingAudience() != null}
                onCheckedChange={() => {
                  if (direct()) {
                    confirmRevoke.set({ label: "Share with people" });
                  } else {
                    void applyShare(undefined, initialRoles().people ?? "viewer");
                  }
                }}
              />
            </View>
          </View>

          <If when={direct()?.state === "pending"}>
            <View class="flex-row items-center justify-end pb-2">
              <Button size="sm" variant="ghost" onPress={() => void load()}>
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
                    onCheckStatus={() => void load()}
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
                        disabled={pendingAudience() != null}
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
                        disabled={pendingAudience() != null}
                        onCheckedChange={() => {
                          if (setting()) {
                            confirmRevoke.set({ label: group().name, groupId: group().groupId });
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
                onPress={() => {
                  writer.clear();
                  void load();
                }}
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
            void applyShare(pending.groupId);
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
