// Status bar sharing indicator and management card (owner & guest views).
// Owner: visible only while active shares cover the current workspace/session; lets the owner
// inspect audiences, change role, or stop sharing (write-once, unknown-outcome safe).
// Guest: displays own read-only / writable identity with zero write controls.

import { computed, effect, signal, Text, token, View } from "nsh";

import {
  type ActiveWorkspaceShare,
  assertStillShared,
  changeRolePayload,
  countWorkspaceSharePeople,
  createShareWriter,
  filterWorkspaceShares,
  notifyOutgoingSharesChanged,
  openShareSheet,
  outgoingSharesVersion,
  PermissionBadge,
  resolveGuestAccess,
  type ShareGrant,
  type ShareListResult,
  type ShareResourceKind,
  type ShareSetting,
  ShareRoleSelect,
  SharingPortContext,
} from "@/sharing";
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
  CloseIcon,
  EyeIcon,
  Icon,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  tooltipBubble,
  UsersIcon,
} from "@/ui";

import { useShell } from "./actions";

export interface StatusBarSharingProps {
  readonly visible: boolean;
  readonly showLabel: boolean;
}

interface PendingStop {
  readonly label: string;
  readonly settingId: string;
  readonly groupId?: string;
  readonly resourceKind: ShareResourceKind;
  readonly resourceKey: string;
}

function scopeLabel(kind: ShareResourceKind): string {
  switch (kind) {
    case "node":
      return "Host";
    case "project":
      return "Project";
    case "workspace":
      return "Workspace";
    case "agent":
      return "Session";
  }
}

function audienceLabel(row: ActiveWorkspaceShare): string {
  if (row.groupName) return row.groupName;
  const names = [
    ...row.visits.map((v) => v.displayName || v.userId).filter(Boolean),
    ...row.setting.recipients.filter(Boolean),
  ];
  const unique = [...new Set(names)];
  if (unique.length > 0) return unique.join(", ");
  return "Direct share";
}

export function StatusBarSharing(props: StatusBarSharingProps) {
  const shell = useShell();
  const { store } = shell;
  const sharingPort = SharingPortContext();
  const writer = createShareWriter();

  const open = signal(false);
  const shareList = signal<ShareListResult | null>(null);
  const pendingId = signal<string | null>(null);
  const confirmStop = signal<PendingStop | null>(null);

  const workspace = computed(() => store.activeWorkspace());
  const serverId = computed(() => workspace()?.serverId ?? store.activeServerId());
  const host = computed(() => {
    const sid = serverId();
    return sid ? (store.allHosts?.() ?? store.hosts()).find((h) => h.id === sid) : undefined;
  });
  const snapshot = computed(() => {
    const sid = serverId();
    return sid ? store.hostSnapshot(sid) : undefined;
  });
  const hostOnline = computed(() => snapshot()?.status === "online");
  const guest = computed(() => resolveGuestAccess(host(), workspace()));

  const activeAgentId = computed(() => {
    const panel = shell.currentPanel();
    return panel?.target.kind === "agent" ? panel.target.agentId : null;
  });

  const activeShares = computed(() => {
    if (!hostOnline() || guest().isGuest) return [];
    return filterWorkspaceShares(shareList(), workspace(), activeAgentId());
  });
  const peopleCount = computed(() => countWorkspaceSharePeople(activeShares()));

  let reqSeq = 0;
  const loadShares = async (options?: { readonly clearUnknownOnSuccess?: boolean }) => {
    const sid = serverId();
    if (!sharingPort || !sid || !hostOnline() || guest().isGuest) {
      shareList.set(null);
      return;
    }
    const info = sharingPort.host(sid);
    if (!info.online || info.isGuest || !info.supportsSharing) {
      shareList.set(null);
      return;
    }
    const seq = ++reqSeq;
    try {
      const result = await sharingPort.listShares(sid);
      if (seq !== reqSeq) return;
      shareList.set(result);
      if (options?.clearUnknownOnSuccess) writer.clear();
    } catch {
      if (seq !== reqSeq) return;
      // Keep prior state or leave empty; checkStatus clears unknown only on success.
    }
  };

  // Reload strictly on host/online/guest/version transitions (never on heartbeats).
  const fetchKey = computed(() => {
    const sid = serverId();
    if (!sharingPort || !sid || !hostOnline() || guest().isGuest) return "";
    return `${sid}:${outgoingSharesVersion()}`;
  });
  let lastKey = "";
  effect(() => {
    const key = fetchKey();
    if (key === lastKey) return;
    lastKey = key;
    queueMicrotask(() => {
      if (!key) {
        shareList.set(null);
        return;
      }
      void loadShares();
    });
  });

  const controlsLocked = computed(() => pendingId() != null || writer.locked() || !hostOnline());

  const changeRole = async (setting: ShareSetting, permission: ShareGrant) => {
    const sid = serverId();
    if (!sharingPort || !sid || controlsLocked()) return;
    pendingId.set(setting.settingId);
    await writer.run("Could not update sharing", async () => {
      const latest = await assertStillShared(sharingPort, sid, setting.settingId, () => {
        shareList.update((prev) =>
          prev
            ? { ...prev, shares: prev.shares.filter((one) => one.settingId !== setting.settingId) }
            : prev,
        );
      });
      const updated = await sharingPort.setShare(sid, changeRolePayload(latest, permission));
      shareList.update((prev) =>
        prev
          ? {
              ...prev,
              shares: [
                ...prev.shares.filter((one) => one.settingId !== setting.settingId),
                updated,
              ],
            }
          : prev,
      );
      notifyOutgoingSharesChanged();
    });
    pendingId.set(null);
  };

  const performStop = async (pending: PendingStop) => {
    const sid = serverId();
    if (!sharingPort || !sid || controlsLocked()) return;
    const current = shareList()?.shares.find(
      (one) => one.settingId === pending.settingId && one.state !== "revoked",
    );
    if (!current) {
      writer.lock("Could not stop sharing", "Sharing settings changed. Check status and try again.");
      return;
    }
    pendingId.set(pending.settingId);
    await writer.run("Could not stop sharing", async () => {
      await sharingPort.removeShare(sid, {
        resourceKind: pending.resourceKind,
        resourceKey: pending.resourceKey,
        ...(pending.groupId ? { groupId: pending.groupId } : {}),
      });
      shareList.update((prev) =>
        prev
          ? { ...prev, shares: prev.shares.filter((one) => one.settingId !== pending.settingId) }
          : prev,
      );
      notifyOutgoingSharesChanged();
    });
    pendingId.set(null);
  };

  const shouldShowGuest = computed(() => props.visible && workspace() != null && guest().isGuest);
  const shouldShowOwner = computed(
    () => props.visible && workspace() != null && !guest().isGuest && activeShares().length > 0,
  );

  const openManageSheet = () => {
    const ws = workspace();
    if (!ws) return;
    open.set(false);
    openShareSheet({
      serverId: ws.serverId,
      resourceKind: "workspace",
      resourceKey: ws.id,
      displayName: ws.title,
      projectName: ws.projectName,
    });
  };

  return (
    <If when={shouldShowGuest() || shouldShowOwner()}>
      <View class="shrink-0 flex-row items-center">
        <Popover
          open={open()}
          onOpenChange={(next) => {
            open.set(next);
            if (next && !guest().isGuest) void loadShares();
          }}
        >
          <PopoverTrigger>
            <If
              when={shouldShowGuest()}
              else={
                <View
                  role="button"
                  accessibilityLabel={`Shared with ${peopleCount()} ${peopleCount() === 1 ? "person" : "people"}`}
                  tooltip={tooltipBubble(
                    `Shared with ${peopleCount()} ${peopleCount() === 1 ? "person" : "people"}`,
                  )}
                  class="min-h-[26px] shrink-0 flex-row items-center gap-1 rounded-md px-1.5 hover:bg-ait-hover"
                >
                  <View class="size-1.5 rounded-full bg-success" />
                  <Icon icon={UsersIcon} size={12} tint={token("muted-foreground")} />
                  <If when={props.showLabel}>
                    <Text class="text-xs text-muted-foreground">{peopleCount()}</Text>
                  </If>
                </View>
              }
            >
              <View
                role="button"
                accessibilityLabel={`Shared workspace: ${guest().label} (${guest().roleLabel})`}
                tooltip={tooltipBubble(`Shared with you · ${guest().label} (${guest().roleLabel})`)}
                class="min-h-[26px] shrink-0 flex-row items-center gap-1 rounded-md px-1.5 hover:bg-ait-hover"
              >
                <Icon
                  icon={guest().readOnly ? EyeIcon : UsersIcon}
                  size={12}
                  tint={token("muted-foreground")}
                />
                <If when={props.showLabel}>
                  <Text class="text-xs text-muted-foreground">{guest().label}</Text>
                </If>
              </View>
            </If>
          </PopoverTrigger>

          <PopoverContent side="top" align="end" width={shouldShowGuest() ? 276 : 344}>
            <If
              when={shouldShowGuest()}
              else={
                <View class="gap-3">
                  <View class="flex-row items-center justify-between gap-2 px-1">
                    <Text class="text-xs font-medium text-muted-foreground">
                      {`Shared (${peopleCount()})`}
                    </Text>
                    <Button size="sm" variant="ghost" onPress={openManageSheet}>
                      Manage…
                    </Button>
                  </View>

                  <If when={writer.problem()}>
                    {(problem) => (
                      <View class="items-start gap-2 rounded-md bg-foreground/5 p-2">
                        <Text class="text-xs text-destructive">
                          {`${problem().title}: ${problem().message}`}
                        </Text>
                        <If when={problem().unknown}>
                          <Button
                            size="sm"
                            variant="outline"
                            onPress={() => void loadShares({ clearUnknownOnSuccess: true })}
                          >
                            Check status
                          </Button>
                        </If>
                      </View>
                    )}
                  </If>

                  <View class="gap-1.5">
                    <Each of={activeShares()} key={(row) => row.setting.settingId}>
                      {(row) => (
                        <View class="flex-row items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-ait-hover">
                          <View class="min-w-0 flex-1 gap-0.5">
                            <Text class="truncate text-xs font-medium text-foreground">
                              {audienceLabel(row())}
                            </Text>
                            <Text class="truncate text-xs text-muted-foreground">
                              {scopeLabel(row().setting.resourceKind)}
                            </Text>
                          </View>
                          <ShareRoleSelect
                            resourceKind={row().setting.resourceKind}
                            permission={row().setting.permission}
                            frameless
                            label={`Permission for ${audienceLabel(row())}`}
                            disabled={controlsLocked()}
                            onChange={(next) => void changeRole(row().setting, next)}
                          />
                          <If
                            when={pendingId() === row().setting.settingId}
                            else={
                              <IconButton
                                size="sm"
                                icon={CloseIcon}
                                disabled={controlsLocked()}
                                accessibilityLabel={`Stop sharing with ${audienceLabel(row())}`}
                                tooltip={tooltipBubble("Stop sharing")}
                                onPress={() => {
                                  const s = row().setting;
                                  open.set(false);
                                  confirmStop.set({
                                    label: audienceLabel(row()),
                                    settingId: s.settingId,
                                    groupId: s.groupId ?? undefined,
                                    resourceKind: s.resourceKind,
                                    resourceKey: s.resourceKey,
                                  });
                                }}
                              />
                            }
                          >
                            <Spinner size="sm" tint={token("muted-foreground")} />
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              }
            >
              {/* Guest access identity (read-only info, zero write controls) */}
              <View class="gap-2.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-sm font-medium text-foreground">Shared with you</Text>
                  <PermissionBadge
                    permission={host()?.share?.role ?? (guest().readOnly ? "viewer" : "collaborator")}
                  />
                </View>
                <View class="gap-1">
                  <View class="flex-row items-center justify-between gap-4">
                    <Text class="text-xs text-muted-foreground">Access</Text>
                    <Text class="text-xs text-foreground">{guest().label}</Text>
                  </View>
                  <If when={guest().scopeName}>
                    {(name) => (
                      <View class="flex-row items-center justify-between gap-4">
                        <Text class="text-xs text-muted-foreground">Scope</Text>
                        <Text class="truncate text-xs text-foreground">{name()}</Text>
                      </View>
                    )}
                  </If>
                </View>
                <Text class="text-xs text-muted-foreground">
                  Only the host owner can manage sharing.
                </Text>
              </View>
            </If>
          </PopoverContent>
        </Popover>

        <AlertDialog
          open={confirmStop() != null}
          onOpenChange={(next) => {
            if (!next) confirmStop.set(null);
          }}
          onAction={(id) => {
            const pending = confirmStop();
            confirmStop.set(null);
            if (id === "confirm-stop" && pending) void performStop(pending);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Stop sharing?</AlertDialogTitle>
              <AlertDialogDescription>
                {`This stops sharing with ${confirmStop()?.label ?? "this audience"} and disconnects active guests.`}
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
      </View>
    </If>
  );
}
