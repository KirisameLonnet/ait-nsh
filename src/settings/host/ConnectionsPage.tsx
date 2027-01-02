import { computed, effect, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { changeDaemonSettings, isGuestHost, useLocalDaemon } from "@/hosts";
import { HostSharingSheet, outgoingSharesVersion, SharingPortContext } from "@/sharing";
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
} from "@/ui";

import { HostSync } from "../HostSync";
import { HostCard, HostRow } from "./common";
import { SettingsDivider } from "../settings-ui";

interface RemoveHostTarget {
  readonly serverId: string;
  readonly name: string;
  readonly isBuiltIn: boolean;
  readonly stopsDaemon: boolean;
}

export function HostConnectionsSettingsPage(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const host = computed(() => store.hosts().find((h) => h.id === props.serverId));
  const removeConfirmSig = signal<RemoveHostTarget | null>(null);
  const sharingOpenSig = signal(false);

  const sharing = SharingPortContext();
  /** How many shares the Host lists; `null` while it has not said. */
  const online = computed(() => store.hostSnapshot(props.serverId)?.status === "online");
  const sharedKey = computed(() => {
    const version = outgoingSharesVersion();
    const serverId = props.serverId;
    if (!sharing || !online() || isGuestHost(host())) return null;
    return `${serverId}|${version}`;
  });
  const sharedResult = signal<{ readonly key: string; readonly count: number } | null>(null);
  const shared = computed(() => {
    const key = sharedKey();
    const res = sharedResult();
    return key && res?.key === key ? res.count : null;
  });
  effect(() => {
    const key = sharedKey();
    if (!key || !sharing) return;
    const serverId = props.serverId;
    let cancelled = false;
    void sharing.listShares(serverId).then(
      (listed) => {
        if (!cancelled) {
          sharedResult.set({
            key,
            count: listed.shares.filter((one) => one.state !== "revoked").length,
          });
        }
      },
      () => {}, // Unread is not zero: nothing is shown.
    );
    return () => {
      cancelled = true;
    };
  });

  const daemon = useLocalDaemon();
  const removeError = signal<string | null>(null);
  const isBuiltIn = () => daemon.status()?.serverId === props.serverId;
  const stopsDaemon = () => isBuiltIn() && daemon.status()?.owned === true;

  const remove = async (target: RemoveHostTarget) => {
    removeError.set(null);
    try {
      // Turning management off first stops the daemon this app launched.
      if (target.isBuiltIn) daemon.take(await changeDaemonSettings({ enabled: false }));
      if (store.hosts().some((one) => one.id === target.serverId)) store.removeHost(target.serverId);
    } catch (error) {
      removeError.set(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <View class="gap-7">
      <If when={host()}>
        {(h) => (
          <View class="gap-5">
            <HostCard class="gap-4 p-5">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-sm font-semibold text-foreground">
                  Endpoints ({h().endpoints.length})
                </Text>
              </View>

              <Each of={h().endpoints} key={(ep) => ep.id}>
                {(ep) => (
                  <View class="flex-row items-center justify-between gap-2 py-1">
                    <View class="min-w-0 flex-1">
                      <Text class="truncate text-xs font-medium text-foreground">{ep().label}</Text>
                      <Text class="truncate text-xs text-muted-foreground">
                        {ep().uri ?? ep().kind}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <If when={ep().latencyMs != null}>
                        <Badge size="sm" variant="outline">
                          {`${ep().latencyMs}ms`}
                        </Badge>
                      </If>
                      <If when={ep().active}>
                        <Badge size="sm" variant="outline">
                          Active
                        </Badge>
                      </If>
                    </View>
                  </View>
                )}
              </Each>
            </HostCard>

            <HostCard class="px-5 py-2">
              <HostSync
                serverId={props.serverId}
                name={h().name}
                online={store.hostSnapshot(props.serverId)?.status === "online"}
              />
              <If when={!isGuestHost(h())}>
                <SettingsDivider />
                <HostRow
                  title="Host sharing"
                  trailing={
                    <View class="flex-row items-center gap-2">
                      <If when={shared()}>
                        {(count) => (
                          <Badge size="sm" variant="outline">
                            {`${count()} shared`}
                          </Badge>
                        )}
                      </If>
                      <Button
                        size="sm"
                        variant="outline"
                        accessibilityLabel="Manage host sharing"
                        onPress={() => sharingOpenSig.set(true)}
                      >
                        Manage
                      </Button>
                    </View>
                  }
                />
              </If>
            </HostCard>

            <If when={!isGuestHost(h())}>
              <HostSharingSheet
                open={sharingOpenSig()}
                serverId={props.serverId}
                hostName={h().name}
                onClose={() => sharingOpenSig.set(false)}
              />
            </If>

            <HostCard class="gap-2 p-5">
              <View class="flex-row items-center justify-between">
                <Text class="text-sm font-medium text-destructive">
                  {isBuiltIn() ? "Remove localhost connection" : "Remove host"}
                </Text>
                <Button
                  size="sm"
                  variant="destructive"
                  onPress={() =>
                    removeConfirmSig.set({
                      serverId: h().id,
                      name: h().name,
                      isBuiltIn: isBuiltIn(),
                      stopsDaemon: stopsDaemon(),
                    })
                  }
                >
                  Remove
                </Button>
              </View>
              <If when={removeError()}>
                {(message) => <Text class="text-sm text-destructive">{message()}</Text>}
              </If>
            </HostCard>
          </View>
        )}
      </If>

      <AlertDialog
        open={removeConfirmSig() !== null}
        onOpenChange={(o) => {
          if (!o) removeConfirmSig.set(null);
        }}
        onAction={(id) => {
          const target = removeConfirmSig();
          removeConfirmSig.set(null);
          if (id === "remove-host" && target) {
            void remove(target);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove host?</AlertDialogTitle>
            <AlertDialogDescription>
              {removeConfirmSig()?.stopsDaemon
                ? "This removes the localhost connection, turns off built-in daemon management and stops the managed daemon. Remote hosts stay connected."
                : `This removes ${removeConfirmSig()?.name ?? "this host"} from your client. The daemon itself is not modified.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="remove-host" role="destructive">
              Remove Host
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
