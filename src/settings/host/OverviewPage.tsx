import { computed, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { HostStatusDot, isGuestHost, LocalDaemonCard, useLocalDaemon } from "@/hosts";
import { HostSharingSheet } from "@/sharing";
import { isMobileLayout } from "@/theme";
import { Badge, Button, Progress } from "@/ui";

import { AppearanceCard } from "./AppearanceCard";
import { HostCard, HostRow } from "./common";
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
    <View class="gap-7">

      <If
        when={host()}
        else={<Text class="text-xs text-muted-foreground">Select a host.</Text>}
      >
        {(h) => (
          <View class="gap-7">
            <HostCard class="gap-4 p-5">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2.5">
                  <HostStatusDot status={snapshot()?.status} />
                  <View class="gap-0.5">
                    <Text class="text-sm font-semibold text-foreground">{h().name}</Text>
                    <Text class="text-xs text-muted-foreground">
                      ID: {h().id} · Daemon {h().daemonVersion ?? "unknown"} ·{" "}
                      {h().platformOs ?? "unknown"}
                    </Text>
                  </View>
                </View>
                <Badge size="sm" variant="outline">
                  {h().isLocal ? "Local" : h().preferredKind}
                </Badge>
              </View>

              <If when={snapshot()?.metrics}>
                {(metrics) => (
                  <View class="gap-2 pt-1">
                    <View class="gap-1">
                      <View class="flex-row justify-between">
                        <Text class="text-xs text-muted-foreground">CPU</Text>
                        <Text class="text-xs font-medium text-foreground">
                          {Math.round(metrics().cpuPercent)}%
                        </Text>
                      </View>
                      <Progress
                        value={metrics().cpuPercent}
                        trackClass="h-1.5 rounded-full bg-border"
                        indicatorClass="h-1.5 rounded-full bg-primary"
                      />
                    </View>
                    <View class="gap-1">
                      <View class="flex-row justify-between">
                        <Text class="text-xs text-muted-foreground">Memory</Text>
                        <Text class="text-xs font-medium text-foreground">{memPercent()}%</Text>
                      </View>
                      <Progress
                        value={memPercent()}
                        trackClass="h-1.5 rounded-full bg-border"
                        indicatorClass="h-1.5 rounded-full bg-primary"
                      />
                    </View>
                  </View>
                )}
              </If>

            </HostCard>

            <AppearanceCard serverId={props.serverId} />

            <If when={!isGuestHost(h())}>
              <View class="gap-2">
                <Text class="text-sm font-semibold text-foreground">Sharing</Text>
                <HostCard class="px-5 py-1">
                  <HostRow
                    title="Share this node"
                    description="Give people or groups access to every project and workspace on this Host."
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
                </HostCard>
              </View>

              <HostSharingSheet
                open={sharingOpen()}
                serverId={props.serverId}
                hostName={h().name}
                onClose={() => sharingOpen.set(false)}
              />
            </If>

            <If when={isBuiltIn()}>
              <LocalDaemonCard bare={!isMobileLayout()} />
            </If>

            {/* The built-in daemon restarts from its own card. */}
            <If when={!isBuiltIn()}>
              <Each of={[props.serverId]}>{(id) => <RestartDaemonCard serverId={id()} />}</Each>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
