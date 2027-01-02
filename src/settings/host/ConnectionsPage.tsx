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
import {
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
} from "../settings-ui";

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
    <SettingsPageBody>
      <If
        when={host()}
        else={
          <SettingsGroup title="Connections" bare>
            <SettingsEmpty message="Select a host." />
          </SettingsGroup>
        }
      >
        {(h) => (
          <SettingsPageBody>
            <SettingsGroup title={`Endpoints (${h().endpoints.length})`}>
              <Each of={h().endpoints} key={(ep) => ep.id}>
                {(ep) => (
                  <SettingsRow
                    title={ep().label}
                    badge={
                      <If when={ep().active}>
                        <Badge size="sm">Active</Badge>
                      </If>
                    }
                    description={ep().uri ?? ep().kind}
                    wrapDescription
                    trailing={
                      <If when={ep().latencyMs != null}>
                        <Text
                          class="text-xs text-muted-foreground"
                          style={{ fontVariant: ["tabular-nums"] }}
                        >
                          {`${ep().latencyMs} ms`}
                        </Text>
                      </If>
                    }
                  />
                )}
              </Each>
            </SettingsGroup>

            <SettingsGroup title="Sync & sharing">
              <HostSync
                serverId={props.serverId}
                name={h().name}
                online={store.hostSnapshot(props.serverId)?.status === "online"}
              />
              <If when={!isGuestHost(h())}>
                <SettingsRow
                  title="Host sharing"
                  badge={
                    <If when={shared()}>
                      {(count) => <Badge size="sm">{`${count()} shared`}</Badge>}
                    </If>
                  }
                  description="Manage people and groups with access to this Host."
                  wrapDescription
                  trailing={
                    <Button
                      size="sm"
                      variant="outline"
                      accessibilityLabel="Manage host sharing"
                      onPress={() => sharingOpenSig.set(true)}
                    >
                      Manage
                    </Button>
                  }
                />
              </If>
            </SettingsGroup>

            <If when={!isGuestHost(h())}>
              <HostSharingSheet
                open={sharingOpenSig()}
                serverId={props.serverId}
                hostName={h().name}
                onClose={() => sharingOpenSig.set(false)}
              />
            </If>

            <SettingsGroup title="Danger zone">
              <SettingsRow
                title={isBuiltIn() ? "Remove localhost connection" : "Remove host"}
                description={
                  isBuiltIn()
                    ? "Turns off built-in daemon management on this machine."
                    : "Removes this host from your client without modifying the daemon."
                }
                wrapDescription
                trailing={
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
                }
              />
              <If when={removeError()}>
                {(message) => (
                  <View class="pb-2.5">
                    <Text class="text-xs text-destructive">{message()}</Text>
                  </View>
                )}
              </If>
            </SettingsGroup>
          </SettingsPageBody>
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
    </SettingsPageBody>
  );
}
