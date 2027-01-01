// Phone header: menu, project + current tab (opens the tab switcher), overflow and explorer.

import { Scroll, Text, token, View } from "nsh";

import { HostColorDot } from "@/hosts";
import { copyText, IconChevronDown, IconEllipsis, IconMenu, IconMonitor, IconPanelRight, IconX } from "@/sidebar";
import {
  ActionCluster,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  FloatingChrome,
  Icon,
  IconButton,
  ListRow,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SpringPress,
  toast,
} from "@/ui";

import { notepadAvailable, useShell } from "./actions";
import { panelTitle } from "./PanelHost";
import { StreamOverflowItems, TabMenuItems } from "./TabMenu";
import { explorerOpen, setDrawerOpen, setSwitcherOpen, switcherOpen } from "./state";

export function CompactHeader() {
  const shell = useShell();
  const { store } = shell;
  const title = () => {
    const panel = shell.currentPanel();
    return panel ? panelTitle(shell, panel) : "No open tabs";
  };
  const workspace = () => store.activeWorkspace();
  const hostId = () => workspace()?.serverId ?? store.activeServerId();
  const hostName = () => {
    const sid = hostId();
    return sid ? store.hosts().find((h) => h.id === sid)?.name : undefined;
  };

  return (
    <FloatingChrome chromeRole="header" class="pt-[env(safe-area-inset-top)]">
      <View class="flex-row items-center gap-3 px-4 py-2">
        <IconButton
          icon={IconMenu}
          accessibilityLabel="Workspaces"
          onPress={() => setDrawerOpen(true)}
        />
        <SpringPress
          compact
          accessibilityLabel="Switch tab"
          onPress={() => setSwitcherOpen(true)}
          class="min-h-[44px] min-w-0 flex-1 justify-center rounded-xl px-1.5 hover:bg-ait-hover active:bg-ait-hover"
        >
          <View class="flex-row items-center gap-1">
            <Text class="min-w-0 truncate text-[15px] font-semibold text-foreground">
              {title()}
            </Text>
            <Icon icon={IconChevronDown} size={14} tint={token("muted-foreground")} />
          </View>
          <View class="flex-row items-center gap-1.5">
            <Text class="truncate text-xs text-muted-foreground">
              {workspace()?.projectName ?? "Ait"}
            </Text>
            <If when={hostName()}>
              {(name) => (
                <>
                  <Text class="text-xs text-muted-foreground">·</Text>
                  <If when={hostId()}>
                    {(sid) => <HostColorDot serverId={sid()} size={6} />}
                  </If>
                  <Icon icon={IconMonitor} size={11} tint={token("muted-foreground")} />
                  <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">
                    {name()}
                  </Text>
                </>
              )}
            </If>
          </View>
        </SpringPress>
        <ActionCluster>
          <OverflowMenu />
          <IconButton
            icon={IconPanelRight}
            variant={explorerOpen() ? "secondary" : "ghost"}
            accessibilityLabel="Explorer"
            onPress={shell.toggleExplorer}
          />
        </ActionCluster>
      </View>
      <TabSwitcherSheet />
    </FloatingChrome>
  );
}

function OverflowMenu() {
  const shell = useShell();
  const { store, daemon } = shell;
  const workspace = () => store.activeWorkspace();
  const activeAgentId = () => {
    const panel = shell.currentPanel();
    return panel?.target.kind === "agent" ? panel.target.agentId : undefined;
  };
  const scripts = () => {
    const ws = workspace();
    return ws ? store.workspaceScripts(ws.id) : [];
  };

  const toggleScript = (scriptId: string, running: boolean) => {
    const ws = workspace();
    if (!ws) return;
    daemon
      .runWorkspaceScript(ws.id, scriptId, running ? "stop" : "start")
      .catch((error: unknown) => {
        toast.error("Script failed", {
          description: error instanceof Error ? error.message : String(error),
        });
      });
  };

  return (
    <Menu>
      <MenuTrigger variant="ghost" icon={IconEllipsis} accessibilityLabel="More" />
      <MenuContent align="end">
        <If when={activeAgentId()}>
          {(agentId) => (
            <>
              <StreamOverflowItems agentId={agentId()} includeOutline />
              <MenuSeparator />
            </>
          )}
        </If>
        <If when={scripts().length > 0}>
          <MenuSub>
            <MenuSubTrigger>Scripts</MenuSubTrigger>
            <MenuSubContent>
              <Each of={scripts()} key={(s) => s.id}>
                {(script) => {
                  const running = () =>
                    script().status === "running" || script().status === "healthy";
                  return (
                    <MenuItem onSelect={() => toggleScript(script().id, running())}>
                      {`${running() ? "Stop" : "Run"} ${script().name}`}
                    </MenuItem>
                  );
                }}
              </Each>
            </MenuSubContent>
          </MenuSub>
        </If>
        <MenuItem onSelect={() => shell.open({ kind: "browser", browserId: `${Date.now()}` })}>
          Browser
        </MenuItem>
        <MenuItem onSelect={() => shell.open({ kind: "schedule" })}>Schedules</MenuItem>
        <If when={notepadAvailable(shell.store)}>
          <MenuItem onSelect={() => shell.open({ kind: "notebook" })}>Notepad</MenuItem>
        </If>
        <If when={workspace()}>
          {(ws) => (
            <>
              <MenuSeparator />
              <MenuItem onSelect={() => copyText(ws().path, "path")}>Copy path</MenuItem>
              <If when={ws().branch}>
                {(branch) => (
                  <MenuItem onSelect={() => copyText(branch(), "branch name")}>
                    Copy branch name
                  </MenuItem>
                )}
              </If>
              <MenuItem onSelect={() => shell.open({ kind: "setup", workspaceId: ws().id })}>
                Workspace setup
              </MenuItem>
            </>
          )}
        </If>
      </MenuContent>
    </Menu>
  );
}

function TabSwitcherSheet() {
  const shell = useShell();
  const { store } = shell;
  const currentId = () => shell.currentPanel()?.panelId;
  const profiles = () => {
    const id = store.activeServerId();
    return id ? store.terminalProfiles(id) : [];
  };
  const done = () => setSwitcherOpen(false);

  return (
    <Sheet open={switcherOpen()} onOpenChange={(open) => setSwitcherOpen(open)}>
      <SheetContent side="bottom">
        <SheetHeader>
          <SheetTitle>Tabs</SheetTitle>
        </SheetHeader>
        <View class="gap-3 px-5 pb-5">
          <Scroll class="max-h-[360px]">
            <View class="gap-1">
              <Each of={shell.centerPanels()} key={(p) => p.panelId}>
                {(panel) => (
                  <ListRow
                    active={panel().panelId === currentId()}
                    class="gap-2 pr-1.5"
                    style={{ paddingVertical: 4, paddingLeft: 0 }}
                  >
                    <View class="min-w-0 flex-1">
                      <ContextMenu>
                        <ContextMenuTrigger
                          class="min-h-[44px] justify-center px-3.5 py-2.5"
                          onPress={() => {
                            shell.selectPanel(panel());
                            done();
                          }}
                        >
                          <Text class="truncate text-[15px] text-foreground">
                            {panelTitle(shell, panel())}
                          </Text>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <TabMenuItems panel={panel()} siblings={shell.centerPanels()} vertical />
                        </ContextMenuContent>
                      </ContextMenu>
                    </View>
                    <IconButton
                      size="sm"
                      icon={IconX}
                      accessibilityLabel="Close tab"
                      onPress={() => shell.requestClose([panel()])}
                    />
                  </ListRow>
                )}
              </Each>
            </View>
          </Scroll>
          <View class="flex-row flex-wrap gap-2.5 pt-1">
            <Button
              variant="secondary"
              pill
              onPress={() => {
                shell.newDraft();
                done();
              }}
            >
              New agent
            </Button>
            <Each of={profiles()} key={(p) => p.id}>
              {(profile) => (
                <Button
                  variant="ghost"
                  onPress={() => {
                    shell.open({ kind: "terminal", terminalId: `${profile().id}-${Date.now()}` });
                    done();
                  }}
                >
                  {profile().name}
                </Button>
              )}
            </Each>
            <Button
              variant="ghost"
              onPress={() => {
                const id = store.activeServerId();
                done();
                store.openSettings("terminals", id ?? undefined);
              }}
            >
              Terminal profiles…
            </Button>
          </View>
        </View>
      </SheetContent>
    </Sheet>
  );
}
