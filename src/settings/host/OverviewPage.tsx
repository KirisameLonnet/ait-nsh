import { computed, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { HostStatusDot, isGuestHost, LocalDaemonCard, useLocalDaemon } from "@/hosts";
import { HostSharingSheet } from "@/sharing";
import { Badge, Button, Progress } from "@/ui";

import {
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
} from "../settings-ui";
import { AppearanceCard } from "./AppearanceCard";
import { RestartDaemonCard } from "./RestartDaemonCard";

export function HostOverviewSettingsPage(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const host = computed(() => store.hosts().find((h) => h.id === props.serverId));
  const snapshot = computed(() => store.hostSnapshot(props.serverId));
  const sharingOpen = signal(false);

  const daemon = useLocalDaemon();
  // The built-in daemon's own host, or one the core knows as this machine.
  const isBuiltIn = () =>
    daemon.available() &&
    (host()?.isLocal === true || daemon.status()?.serverId === props.serverId);

  const memPercent = computed(() => {
    const m = snapshot()?.metrics;
    if (!m || m.memoryTotalBytes <= 0) return 0;
    return Math.round((m.memoryUsedBytes / m.memoryTotalBytes) * 100);
  });

  return (
    <SettingsPageBody>
      <If
        when={host()}
        else={
          <SettingsGroup title="Host" bare>
            <SettingsEmpty message="Select a host." />
          </SettingsGroup>
        }
      >
        {(h) => (
          <SettingsPageBody>
            <SettingsGroup title="Host">
              <SettingsRow
                leading={<HostStatusDot status={snapshot()?.status} />}
                title={h().name}
                description={`ID: ${h().id} · Daemon ${h().daemonVersion ?? "unknown"} · ${h().platformOs ?? "unknown"}`}
                wrapDescription
                trailing={
                  <Badge size="sm">
                    {h().isLocal ? "Local" : h().preferredKind}
                  </Badge>
                }
              />

              <If when={snapshot()?.metrics}>
                {(metrics) => (
                  <View class="gap-3 py-2.5">
                    <View class="gap-1.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-xs text-muted-foreground">CPU</Text>
                        <Text
                          class="text-xs font-medium text-foreground"
                          style={{ fontVariant: ["tabular-nums"] }}
                        >
                          {`${Math.round(metrics().cpuPercent)}%`}
                        </Text>
                      </View>
                      <Progress
                        value={metrics().cpuPercent}
                        trackClass="h-1.5 rounded-full bg-ait-selected"
                        indicatorClass="h-1.5 rounded-full bg-primary"
                      />
                    </View>
                    <View class="gap-1.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-xs text-muted-foreground">Memory</Text>
                        <Text
                          class="text-xs font-medium text-foreground"
                          style={{ fontVariant: ["tabular-nums"] }}
                        >
                          {`${memPercent()}%`}
                        </Text>
                      </View>
                      <Progress
                        value={memPercent()}
                        trackClass="h-1.5 rounded-full bg-ait-selected"
                        indicatorClass="h-1.5 rounded-full bg-primary"
                      />
                    </View>
                  </View>
                )}
              </If>
            </SettingsGroup>

            <AppearanceCard serverId={props.serverId} />

            <If when={!isGuestHost(h())}>
              <SettingsGroup title="Sharing">
                <SettingsRow
                  title="Share this node"
                  description="Give people or groups access to every project and workspace on this Host."
                  wrapDescription
                  trailing={
                    <Button
                      size="sm"
                      variant="outline"
                      accessibilityLabel="Manage host sharing"
                      onPress={() => sharingOpen.set(true)}
                    >
                      Manage
                    </Button>
                  }
                />
              </SettingsGroup>

              <HostSharingSheet
                open={sharingOpen()}
                serverId={props.serverId}
                hostName={h().name}
                onClose={() => sharingOpen.set(false)}
              />
            </If>

            <If when={isBuiltIn()}>
              <SettingsGroup title="Daemon">
                <LocalDaemonCard bare />
              </SettingsGroup>
            </If>

            {/* The built-in daemon restarts from its own card. */}
            <If when={!isBuiltIn()}>
              <Each of={[props.serverId]}>{(id) => <RestartDaemonCard serverId={id()} />}</Each>
            </If>
          </SettingsPageBody>
        )}
      </If>
    </SettingsPageBody>
  );
}
