// The rows above the tree and the footer below it. Navigation goes through the command registry, so
// the sidebar does not depend on the shell.

import { computed, openUrl, signal, Text, token, View } from "nsh";

import { AitStoreContext, CommandRegistryContext } from "@/contracts";
import { isMobileLayout } from "@/theme";
import { Icon, IconButton, Menu, MenuContent, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger, SpringPress } from "@/ui";
import { UsageSidebarItem } from "@/usage";

import { ChangelogDialog } from "./ChangelogDialog";
import {
  IconBot,
  IconClock,
  IconGift,
  IconHelp,
  IconHistory,
  IconList,
  IconPlus,
  IconSearch,
  IconSettings,
  IconUsers,
} from "./icons";
import { type BuiltinSidebarNavId, resolveSidebarNavItems } from "./nav-order";

const ISSUE_URL = "https://github.com/ait-app/ait/issues/new";

export function SidebarNavRows(props: { onNavigate?: () => void }) {
  const store = AitStoreContext();
  const registry = CommandRegistryContext();
  const run = (command: string) => {
    props.onNavigate?.();
    void registry.execute(command);
  };
  const shared = computed(() => store.hosts().some((host) => (host.shareGrants?.length ?? 0) > 0));

  const rows = () => {
    const byId: Record<
      BuiltinSidebarNavId,
      { id: string; title: string; icon: typeof IconPlus; disabled: boolean; press: () => void } | null
    > = {
      "new-workspace": { id: "new-workspace", title: "New workspace", icon: IconPlus, disabled: false, press: () => run("shell.new-workspace") },
      tasks: { id: "tasks", title: "Task Board", icon: IconList, disabled: false, press: () => run("shell.taskboard") },
      history: { id: "sessions", title: "History", icon: IconHistory, disabled: false, press: () => run("shell.sessions") },
      search: { id: "search", title: "Search", icon: IconSearch, disabled: false, press: () => run("files.quickOpen") },
      shared: shared()
        ? { id: "shared", title: "Shared", icon: IconUsers, disabled: false, press: () => store.openSettings("sharing") }
        : null,
      schedules: { id: "schedules", title: "Schedules", icon: IconClock, disabled: false, press: () => run("shell.schedules") },
      bots: { id: "bots", title: "Bots", icon: IconBot, disabled: false, press: () => run("shell.bots") },
    };
    const configured = resolveSidebarNavItems({
      preferences: store.settings().sidebarNavItems ?? [],
      experimentalFeatures: store.settings().experimentalFeatures,
    });
    return configured
      .filter((item) => item.visible)
      .map((item) => byId[item.id])
      .filter((row): row is NonNullable<typeof row> => row !== null);
  };

  return (
    <View class={isMobileLayout() ? "gap-1 px-3 pt-3 pb-1" : "gap-0.5 px-2 pt-2"}>
      <Each of={rows()} key={(row) => row.id}>
        {(row) => (
          <SpringPress
            compact
            accessibilityState={{ disabled: row().disabled }}
            disabled={row().disabled}
            onPress={() => row().press()}
            class={
              isMobileLayout()
                ? "min-h-[48px] flex-row items-center gap-3 rounded-xl px-3.5 py-3 hover:bg-ait-hover active:bg-ait-hover"
                : "min-h-[32px] flex-row items-center gap-2.5 rounded-lg px-2.5 py-1.5 hover:bg-ait-hover"
            }
            classList={{ "opacity-50": row().disabled }}
          >
            <Icon
              icon={row().icon}
              size={isMobileLayout() ? 18 : 16}
              tint={token("muted-foreground")}
            />
            <Text class={isMobileLayout() ? "text-[15px] text-foreground" : "text-sm text-foreground"}>
              {row().title}
            </Text>
          </SpringPress>
        )}
      </Each>
    </View>
  );
}

export function SidebarFooter() {
  const store = AitStoreContext();
  const registry = CommandRegistryContext();
  const changelogOpen = signal(false);

  return (
    <View
      class={
        isMobileLayout()
          ? "flex-row items-center gap-2 border-t border-ait-divider px-4 py-3"
          : "min-h-[36px] flex-row items-center gap-2 border-t border-ait-divider px-3 py-1.5"
      }
    >
      <View class="min-w-0 flex-1">
        <UsageSidebarItem />
      </View>
      <IconButton
        size={isMobileLayout() ? "md" : "sm"}
        icon={IconSettings}
        accessibilityLabel="Settings"
        onPress={() => store.openSettings()}
      />
      <Menu>
        <MenuTrigger
          variant="ghost"
          size={isMobileLayout() ? "md" : "sm"}
          icon={IconHelp}
          accessibilityLabel="Help and support"
        />
        <MenuContent align="end">
          <MenuGroupLabel>Help</MenuGroupLabel>
          <MenuItem onSelect={() => void registry.execute("shell.shortcuts")}>
            Keyboard shortcuts
          </MenuItem>
          <MenuItem icon={IconGift} onSelect={() => changelogOpen.set(true)}>
            What's new
          </MenuItem>
          <MenuSeparator />
          <MenuGroupLabel>Report an issue</MenuGroupLabel>
          <MenuItem onSelect={() => void openUrl(ISSUE_URL)}>Create GitHub issue</MenuItem>
          <MenuSeparator />
          <Each of={store.hosts()} key={(host) => host.id}>
            {(host) => (
              <MenuItem disabled>
                {`${host().name} · ${
                  store.hostSnapshot(host().id)?.status === "online"
                    ? (host().daemonVersion ?? "Online")
                    : "Offline"
                }`}
              </MenuItem>
            )}
          </Each>
        </MenuContent>
      </Menu>
      <ChangelogDialog open={changelogOpen()} onOpenChange={(open) => changelogOpen.set(open)} />
    </View>
  );
}

