// UI test fixture for NotificationToaster and NotificationCenterPanel:
// exercises virtual-clock countdown auto-dismiss, hover pause, sticky errors/approvals,
// click-to-jump navigation, source filtering, unread count, single-item dismiss, and empty state.

import { cleanup, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { NotificationCenterPanel } from "./NotificationCenterPanel";
import { createNotificationStore } from "./store";
import { NotificationToaster } from "./toaster";

initThemeBus(BUILTIN_THEME_PRESETS);

const FIXED_NOW = new Date(2027, 0, 2, 14, 30, 0).getTime();

function NotificationsUiFixture() {
  const appStore = createMockAitStore();
  const notifStore = createNotificationStore({
    persist: false,
    now: () => FIXED_NOW,
  });
  const navLog = signal<readonly string[]>([]);
  const log = (entry: string) => navLog.update((prev) => [...prev, entry]);

  cleanup(
    notifStore.setNavigator({
      store: appStore,
      selectWorkspace: (serverId, workspaceId) => log(`workspace:${serverId}:${workspaceId}`),
      openTarget: (target, zone) => log(`target:${target.kind}:${zone ?? "default"}`),
      openSettings: (section, serverId) => log(`settings:${section ?? ""}:${serverId ?? ""}`),
    }),
  );

  const firstWorkspace = appStore.workspaces()[0];
  const scope = {
    serverId: firstWorkspace?.serverId ?? "host-local",
    workspaceId: firstWorkspace?.id ?? "ws-1",
    workspaceName: firstWorkspace?.title ?? "Core Refactor",
    agentId: "ag-42",
  };

  return (
    <AitStoreContext.Provider value={appStore}>
      <View class="flex-1 flex-row bg-background">
        <View class="w-[300px] gap-2 p-4">
          <Text testID="unread-count" class="text-xs text-muted-foreground">
            {`unread:${notifStore.unreadCount()}`}
          </Text>
          <View class="flex-row flex-wrap gap-1.5">
            <Button
              size="sm"
              testID="btn-info"
              onPress={() => {
                notifStore.notify({
                  id: "info-1",
                  source: "agent",
                  level: "info",
                  title: "Agent finished",
                  body: "Completed the refactor task.",
                  scope,
                });
              }}
            >
              Raise info
            </Button>
            <Button
              size="sm"
              testID="btn-warning"
              onPress={() => {
                notifStore.notify({
                  id: "warn-1",
                  source: "host",
                  level: "warning",
                  title: "Host latency high",
                  body: "Build server responded slowly.",
                  scope: { serverId: scope.serverId },
                });
              }}
            >
              Raise warning
            </Button>
            <Button
              size="sm"
              testID="btn-error"
              onPress={() => {
                notifStore.notify({
                  id: "err-1",
                  source: "git",
                  level: "error",
                  title: "Push failed",
                  body: "Remote rejected non-fast-forward update.",
                  scope,
                });
              }}
            >
              Raise error
            </Button>
            <Button
              size="sm"
              testID="btn-approval"
              onPress={() => {
                notifStore.notify({
                  id: "appr-1",
                  source: "approval",
                  level: "attention",
                  title: "Needs approval",
                  body: "Allow running git push --force-with-lease?",
                  scope,
                });
              }}
            >
              Raise approval
            </Button>
            <Button
              size="sm"
              testID="btn-earlier"
              onPress={() => {
                notifStore.notify({
                  id: "old-1",
                  source: "schedule",
                  level: "error",
                  title: "Nightly check failed",
                  body: "Exit code 1 in test step.",
                  scope: { serverId: scope.serverId },
                  createdAt: new Date(2027, 0, 1, 22, 0, 0).getTime(),
                  silent: true,
                });
              }}
            >
              Add earlier
            </Button>
            <Button
              size="sm"
              testID="btn-dismiss-error"
              onPress={() => notifStore.dismiss("err-1")}
            >
              Dismiss error
            </Button>
          </View>
          <Text testID="nav-log" class="text-xs text-muted-foreground">
            {navLog().join("\n")}
          </Text>
        </View>

        <View class="min-w-0 flex-1">
          <NotificationCenterPanel store={notifStore} now={() => FIXED_NOW} />
        </View>

        <NotificationToaster store={notifStore} />
      </View>
    </AitStoreContext.Provider>
  );
}

mount(() => (
  <Window id="main" defaultSize={{ width: 960, height: 640 }}>
    {() => <NotificationsUiFixture />}
  </Window>
));
