// The rows above the tree and the footer below it. Navigation goes through the command registry, so
// the sidebar does not depend on the shell.

import { openUrl, signal, Text, token, View } from "nsh";

import { AitStoreContext, CommandRegistryContext } from "@/contracts";
import { AddHostMethodModal } from "@/hosts";
import { AccountContext, signedIn, useAccount } from "@/settings";
import { designTokens, isMobileLayout, PANE_ROW } from "@/theme";
import { Icon, IconButton, Menu, MenuContent, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger, SpringPress, toast } from "@/ui";
import { UsageSidebarItem } from "@/usage";

import {
  IconBot,
  IconClock,
  IconHelp,
  IconHistory,
  IconList,
  IconPlus,
  IconSearch,
  IconSettings,
  IconUsers,
} from "./icons";
import { IconFolderPlus, IconImport, IconKeyboard, IconLogOut, IconServer, IconUser } from "./footer-icons";
import { type BuiltinSidebarNavId, resolveSidebarNavItems } from "./nav-order";
import { setImportSessionTarget, setNewProjectOpen } from "./state";

const ISSUE_URL = "https://github.com/ait-app/ait/issues/new";

export function SidebarNavRows(props: { onNavigate?: () => void }) {
  const store = AitStoreContext();
  const registry = CommandRegistryContext();
  const run = (command: string) => {
    props.onNavigate?.();
    void registry.execute(command);
  };
  const rows = () => {
    const byId: Record<
      BuiltinSidebarNavId,
      { id: string; title: string; icon: typeof IconPlus; disabled: boolean; press: () => void } | null
    > = {
      "new-workspace": { id: "new-workspace", title: "New workspace", icon: IconPlus, disabled: false, press: () => run("shell.new-workspace") },
      tasks: { id: "tasks", title: "Task Board", icon: IconList, disabled: false, press: () => run("shell.taskboard") },
      history: { id: "sessions", title: "History", icon: IconHistory, disabled: false, press: () => run("shell.sessions") },
      search: { id: "search", title: "Search", icon: IconSearch, disabled: false, press: () => run("files.quickOpen") },
      shared: { id: "shared", title: "Shared", icon: IconUsers, disabled: false, press: () => run("shell.sharing") },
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
                ? `flex-row items-center gap-3 rounded-xl px-3.5 py-3 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
                : `flex-row items-center gap-2.5 rounded-lg ${PANE_ROW.hover}`
            }
            style={
              isMobileLayout()
                ? { minHeight: designTokens("mobile").listRowMinHeight }
                : {
                    minHeight: designTokens("desktop").listRowMinHeight,
                    paddingHorizontal: designTokens("desktop").listRowPaddingX,
                    paddingVertical: designTokens("desktop").listRowPaddingY,
                  }
            }
            classList={{ "opacity-50": row().disabled }}
          >
            <Icon
              icon={row().icon}
              size={designTokens().iconSize.md}
              tint={token("muted-foreground")}
            />
            <Text class={isMobileLayout() ? "min-w-0 flex-1 truncate text-[15px] text-foreground" : "min-w-0 flex-1 truncate text-sm text-foreground"}>
              {row().title}
            </Text>
          </SpringPress>
        )}
      </Each>
    </View>
  );
}

/**
 * The sidebar's bottom row, as the original's: who is signed in (or Settings) on the left, hosts
 * and "add project" beside it. Signed out, help and import sit there too; signed in, the account
 * menu holds them, with "Sign out" last.
 */
export function SidebarFooter() {
  const store = AitStoreContext();
  const registry = CommandRegistryContext();
  const account = AccountContext();
  const view = useAccount(account);
  const addHostOpen = signal(false);
  const size = () => (isMobileLayout() ? "md" : "sm");
  const importSession = () =>
    setImportSessionTarget({ serverId: store.activeServerId() ?? undefined });
  const signOut = () =>
    void account.logout().catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  const hostState = (id: string, version: string | undefined) =>
    store.hostSnapshot(id)?.status === "online" ? (version ?? "Online") : "Offline";

  const helpItems = () => (
    <>
      <MenuGroupLabel>Help</MenuGroupLabel>
      <MenuItem icon={IconKeyboard} onSelect={() => void registry.execute("shell.shortcuts")}>
        Keyboard shortcuts
      </MenuItem>
      <MenuSeparator />
      <MenuGroupLabel>Report an issue</MenuGroupLabel>
      <MenuItem icon={IconHelp} onSelect={() => void openUrl(ISSUE_URL)}>
        Create GitHub issue
      </MenuItem>
    </>
  );

  return (
    <View class={isMobileLayout() ? "gap-2 px-3 py-2" : "gap-2.5 pt-2 pr-3 pb-1 pl-2"}>
      <View class={isMobileLayout() ? "" : "px-1"}>
        <UsageSidebarItem />
      </View>
      <View class="flex-row items-center gap-1">
        <View class="min-w-0 flex-1 flex-row">
          <If
            when={signedIn(view())}
            else={
              <SpringPress
                compact
                accessibilityLabel="Settings"
                onPress={() => store.openSettings()}
                class={`min-w-0 flex-1 flex-row items-center gap-2.5 rounded-lg ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                style={{
                  minHeight: designTokens().listRowMinHeight,
                  paddingHorizontal: designTokens().listRowPaddingX,
                  paddingVertical: designTokens().listRowPaddingY,
                }}
              >
                <Icon icon={IconSettings} size={designTokens().iconSize.md} tint={token("muted-foreground")} />
                <Text class="min-w-0 flex-1 truncate text-sm text-foreground">Settings</Text>
              </SpringPress>
            }
          >
            <Menu>
              {/* A trigger with a view inside draws no button of its own: this row is the whole target. */}
              <MenuTrigger>
                <View
                  role="button"
                  accessible
                  focusable
                  testID="sidebar-account"
                  accessibilityLabel={`Account ${view().userName ?? ""}`}
                  class={`min-w-0 flex-1 flex-row items-center gap-2.5 px-2.5 ${
                    isMobileLayout() ? "min-h-[44px] rounded-xl" : "min-h-[32px] rounded-lg"
                  } ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                >
                  <Icon icon={IconUser} size={16} tint={token("muted-foreground")} />
                  <Text class="line-clamp-1 min-w-0 flex-1 text-sm font-medium text-foreground">
                    {view().userName ?? "Account"}
                  </Text>
                </View>
              </MenuTrigger>
              <MenuContent side="top" align="start">
                <MenuItem icon={IconSettings} onSelect={() => store.openSettings()}>
                  Settings
                </MenuItem>
                <MenuItem icon={IconImport} onSelect={importSession}>
                  Import session
                </MenuItem>
                <MenuSeparator />
                {helpItems()}
                <MenuSeparator />
                <MenuItem icon={IconLogOut} onSelect={signOut}>
                  Sign out
                </MenuItem>
              </MenuContent>
            </Menu>
          </If>
        </View>
        <Menu>
          <MenuTrigger variant="ghost" size={size()} icon={IconServer} accessibilityLabel="Hosts" />
          <MenuContent side="top" align="end">
            <Each of={store.hosts()} key={(host) => host.id}>
              {(host) => (
                <MenuItem icon={IconServer} onSelect={() => store.openSettings("host", host().id)}>
                  {`${host().name} · ${hostState(host().id, host().daemonVersion)}`}
                </MenuItem>
              )}
            </Each>
            <MenuSeparator />
            <MenuItem icon={IconPlus} onSelect={() => addHostOpen.set(true)}>
              Add host…
            </MenuItem>
          </MenuContent>
        </Menu>
        <IconButton
          size={size()}
          icon={IconFolderPlus}
          accessibilityLabel="Add project"
          onPress={() => setNewProjectOpen(true)}
        />
        <If when={!signedIn(view())}>
          <Menu>
            <MenuTrigger
              variant="ghost"
              size={size()}
              icon={IconHelp}
              accessibilityLabel="Help and support"
            />
            <MenuContent side="top" align="end">
              <MenuItem icon={IconImport} onSelect={importSession}>
                Import session
              </MenuItem>
              <MenuSeparator />
              {helpItems()}
            </MenuContent>
          </Menu>
        </If>
      </View>
      <AddHostMethodModal open={addHostOpen()} onOpenChange={(open) => addHostOpen.set(open)} />
    </View>
  );
}
