// The account's devices: this one and the others, which can be removed.

import type { AccountNode } from "ait-client-core";
import { computed, effect, signal, Text, View } from "nsh";

import { Button } from "@/ui";

import { AccountContext, errorText, signedIn, useAccount } from "./account";
import { isNarrow, SettingsCard } from "./settings-ui";

export function AccountDevices() {
  const port = AccountContext();
  const view = useAccount(port);
  const devices = signal<AccountNode[]>([]);
  const busy = signal(false);
  const failure = signal<string | null>(null);
  const confirming = signal<string | null>(null);
  const owner = computed(() => (signedIn(view()) ? view().userName : null));
  const online = computed(() => view().phase === "online");

  const load = async () => {
    const account = owner();
    busy.set(true);
    failure.set(null);
    try {
      const rows = await port.nodes();
      if (owner() === account) devices.set(rows);
    } catch (error) {
      if (owner() === account) failure.set(errorText(error));
    } finally {
      busy.set(false);
    }
  };
  effect(() => {
    online();
    const account = owner();
    queueMicrotask(() => {
      devices.set([]);
      confirming.set(null);
      if (account != null) void load();
    });
  });

  const remove = async (nodeId: string) => {
    if (confirming() !== nodeId) {
      confirming.set(nodeId);
      return;
    }
    busy.set(true);
    try {
      await port.removeNode(nodeId);
      confirming.set(null);
      await load();
    } catch (error) {
      failure.set(errorText(error));
      busy.set(false);
    }
  };

  return (
    <View class="gap-4">
      <If
        when={owner() != null}
        else={<Text class="text-sm text-muted-foreground">Sign in to see your account's devices.</Text>}
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-sm font-medium text-foreground">Devices</Text>
          <Button size="sm" variant="ghost" disabled={busy()} onPress={() => void load()}>
            Refresh devices
          </Button>
        </View>
        <SettingsCard class="gap-2 p-4">
          <Each of={devices()} key={(device) => device.nodeId}>
            {(device) => (
              <View class="flex-row items-center gap-3 py-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Text class="line-clamp-1 text-sm font-medium text-foreground">
                    {device().name || "Unnamed device"}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {`${device().platform} · ${device().current ? "This device" : device().online ? "Online" : "Offline"}`}
                  </Text>
                </View>
                <If when={!device().current}>
                  <If when={confirming() === device().nodeId}>
                    <Button size="sm" variant="ghost" disabled={busy()} onPress={() => confirming.set(null)}>
                      Keep
                    </Button>
                  </If>
                  <Button
                    size="sm"
                    variant={confirming() === device().nodeId ? "destructive" : isNarrow() ? "ghost" : "outline"}
                    disabled={busy()}
                    accessibilityLabel={`${confirming() === device().nodeId ? "Confirm removing" : "Remove"} ${device().name}`}
                    onPress={() => void remove(device().nodeId)}
                  >
                    {confirming() === device().nodeId ? "Confirm" : "Remove"}
                  </Button>
                </If>
              </View>
            )}
          </Each>
          <If when={devices().length === 0}>
            <Text class="text-xs text-muted-foreground">{busy() ? "Loading…" : "No devices."}</Text>
          </If>
        </SettingsCard>
      </If>
      <If when={failure()}>{(text) => <Text class="text-xs text-destructive">{text()}</Text>}</If>
    </View>
  );
}
