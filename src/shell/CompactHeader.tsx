// Phone header: three floating bubbles (menu, current tab that opens the tab switcher, overflow +
// explorer) over the content.

import { safeArea, Scroll, signal, Text, token, View } from "nsh";

import { HostColorDot, mayWrite } from "@/hosts";
import { unreadNotificationCount } from "@/notifications";
import {
  copyText,
  IconChevronDown,
  IconEllipsis,
  IconMenu,
  IconPanelRight,
  setArchiveTarget,
  setImportSessionTarget,
} from "@/sidebar";
import { COMPACT_BUBBLE } from "@/theme";
import {
  ArchiveIcon,
  BellIcon,
  Button,
  CalendarClockIcon,
  ContextMenu,
  CopyIcon,
  ContextMenuContent,
  ContextMenuTrigger,
  createScrollEdgeBounds,
  FloatingChrome,
  GlobeIcon,
  Icon,
  IconButton,
  ImportIcon,
  Item,
  ItemGroup,
  Menu,
  MenuAnchor,
  MenuContent,
  MenuItem,
  menuItemGlyph,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  OverflowText,
  PlayIcon,
  ScrollEdgeFade,
  Settings2Icon,
  SettingsIcon,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SpringPress,
  StickyNoteIcon,
  SwipeAction,
  SwipeActions,
  SwipeActionsTrailing,
  SwipeGroupProvider,
  createSwipeGroup,
  toast,
} from "@/ui";

import { notepadAvailable, useShell } from "./actions";
import { panelTitle } from "./PanelHost";
import { TabMenuItems, WorkDetailsMenuSub } from "./TabMenu";
import { reorderCenterTabs } from "./tab-order";
import { explorerOpen, setDrawerOpen, setSwitcherOpen, switcherOpen } from "./state";

const BUBBLE = COMPACT_BUBBLE.size;
const BUBBLE_PAD = 3;
const BUBBLE_INNER = BUBBLE - BUBBLE_PAD * 2; // 38pt circle -> r=19 = outer(22) - pad(3)
const INNER_BTN_STYLE = {
  width: BUBBLE_INNER,
  height: BUBBLE_INNER,
  minWidth: BUBBLE_INNER,
  minHeight: BUBBLE_INNER,
  borderRadius: BUBBLE_INNER / 2,
};

/**
 * Phone header as three floating bubbles over the content: menu circle, tab capsule, action
 * capsule. No full-width bar and no bottom line; the overlay itself lets touches through
 * (`pointerEvents: "box-none"`) so the content beneath keeps scrolling. Materials come from
 * `surface-gate.ts` (`header-bubble`): Liquid Glass, frosted, or a flat bordered card.
 * Every inner button is concentric with its outer capsule (`innerRadius = outerRadius - padding`).
 */
export function CompactHeader() {
  const shell = useShell();
  const moreOpen = signal(false);
  const titlePlayCount = signal(0);
  const capsuleWidth = signal(BUBBLE_INNER * 2 + 2 + BUBBLE_PAD * 2); // 84pt
  const title = () => {
    const panel = shell.currentPanel();
    return panel ? panelTitle(shell, panel) : "No open tabs";
  };

  return (
    <>
    <View
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 30,
        paddingTop: safeArea().top + COMPACT_BUBBLE.top,
        paddingHorizontal: COMPACT_BUBBLE.edge,
        flexDirection: "row",
        alignItems: "center",
        gap: COMPACT_BUBBLE.gap,
        pointerEvents: "box-none",
      }}
    >
      <FloatingChrome
        chromeRole="header-bubble"
        interactive
        class="items-center justify-center rounded-full"
        style={{
          width: BUBBLE,
          height: BUBBLE,
          padding: BUBBLE_PAD,
          overflow: "hidden",
        }}
      >
        <IconButton
          round
          icon={IconMenu}
          accessibilityLabel="Workspaces"
          style={INNER_BTN_STYLE}
          onPress={() => setDrawerOpen(true)}
        />
      </FloatingChrome>
      <View class="min-w-0 flex-1 items-center" style={{ pointerEvents: "box-none" }}>
        <SpringPress
          compact
          accessibilityLabel="Switch tab"
          onPressDown={() => titlePlayCount.update((n) => n + 1)}
          onPress={() => setSwitcherOpen(true)}
          class="min-w-0 max-w-full rounded-full"
          style={{ overflow: "hidden", borderRadius: BUBBLE / 2 }}
        >
          <FloatingChrome
            chromeRole="header-bubble"
            interactive
            class="min-w-0 max-w-full flex-row items-center justify-center rounded-full"
            style={{
              height: BUBBLE,
              paddingLeft: 16,
              paddingRight: 13,
              gap: 6,
              overflow: "hidden",
            }}
          >
            <If when={shell.store.activeWorkspace()?.serverId ?? shell.store.activeServerId()}>
              {(serverId) => <HostColorDot serverId={serverId()} size={6} />}
            </If>
            <OverflowText
              text={title()}
              trigger="hover"
              triggerCount={titlePlayCount()}
              class="text-sm font-semibold text-foreground"
              fadeWidth={18}
              surfaceToken="card"
            />
            <View style={{ flexShrink: 0 }}>
              <Icon icon={IconChevronDown} size={14} tint={token("muted-foreground")} />
            </View>
          </FloatingChrome>
        </SpringPress>
      </View>
      <View
        class="relative"
        style={{ pointerEvents: "box-none" }}
        onLayout={(e) => {
          const w = Math.round(e.bounds.size.width);
          if (w > 0) capsuleWidth.set(w);
        }}
      >
        <FloatingChrome
          chromeRole="header-bubble"
          interactive
          class="flex-row items-center rounded-full"
          style={{
            height: BUBBLE,
            padding: BUBBLE_PAD,
            gap: 2,
            overflow: "hidden",
          }}
        >
          <IconButton
            round
            icon={IconEllipsis}
            variant={moreOpen() ? "secondary" : "ghost"}
            accessibilityLabel="More"
            accessibilityState={{ expanded: moreOpen() }}
            style={INNER_BTN_STYLE}
            onPress={() => moreOpen.update((open) => !open)}
          />
          <IconButton
            round
            icon={IconPanelRight}
            variant={explorerOpen() ? "secondary" : "ghost"}
            accessibilityLabel="Explorer"
            style={INNER_BTN_STYLE}
            onPress={shell.toggleExplorer}
          />
        </FloatingChrome>
        <OverflowMenu
          open={moreOpen()}
          onOpenChange={(open) => moreOpen.set(open)}
          anchorX={capsuleWidth()}
        />
      </View>
    </View>
    <TabSwitcherSheet />
    </>
  );
}

function OverflowMenu(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchorX: number;
}) {
  const shell = useShell();
  const { store, daemon } = shell;
  const activeAgentId = () => {
    const panel = shell.currentPanel();
    return panel?.target.kind === "agent" ? panel.target.agentId : undefined;
  };
  const workspace = () => store.activeWorkspace();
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
    <Menu open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <MenuAnchor x={props.anchorX} y={BUBBLE} />
      <MenuContent align="end" side="bottom" sideOffset={8} collisionPadding={16} minWidth={220}>
        <MenuItem
          icon={BellIcon}
          onSelect={() => shell.open({ kind: "notifications" }, "center")}
        >
          {unreadNotificationCount() > 0
            ? `Notifications (${unreadNotificationCount()})`
            : "Notifications"}
        </MenuItem>
        <MenuSeparator />
        <If when={activeAgentId()}>
          {(id) => (
            <>
              <WorkDetailsMenuSub agentId={id()} />
              <MenuSeparator />
            </>
          )}
        </If>
        <If when={scripts().length > 0}>
          <MenuSub>
            <MenuSubTrigger
              leading={
                <Icon
                  icon={PlayIcon}
                  size={menuItemGlyph().size}
                  tint={menuItemGlyph().tint}
                  class={menuItemGlyph().class}
                />
              }
            >
              Scripts
            </MenuSubTrigger>
            <MenuSubContent>
              <Each of={scripts()} key={(s) => s.id}>
                {(script) => {
                  const running = () =>
                    script().status === "running" || script().status === "healthy";
                  return (
                    <MenuItem icon={PlayIcon} onSelect={() => toggleScript(script().id, running())}>
                      {`${running() ? "Stop" : "Run"} ${script().name}`}
                    </MenuItem>
                  );
                }}
              </Each>
            </MenuSubContent>
          </MenuSub>
        </If>
        <MenuItem
          icon={GlobeIcon}
          onSelect={() => shell.open({ kind: "browser", browserId: `${Date.now()}` })}
        >
          New browser tab
        </MenuItem>
        <MenuItem icon={CalendarClockIcon} onSelect={() => shell.open({ kind: "schedule" })}>
          New schedule
        </MenuItem>
        <If when={notepadAvailable(shell.store)}>
          <MenuItem icon={StickyNoteIcon} onSelect={() => shell.open({ kind: "notebook" })}>
            Notepad
          </MenuItem>
        </If>
        <If when={workspace()}>
          {(ws) => (
            <>
              <MenuItem
                icon={CopyIcon}
                disabled={!ws().path}
                onSelect={() => copyText(ws().path, "workspace path")}
              >
                Copy workspace path
              </MenuItem>
              <If when={ws().branch}>
                {(branch) => (
                  <MenuItem
                    icon={CopyIcon}
                    onSelect={() => copyText(branch(), "branch name")}
                  >
                    Copy branch name
                  </MenuItem>
                )}
              </If>
              <MenuItem
                icon={ImportIcon}
                disabled={!mayWrite(store, ws(), "agent.import.request")}
                onSelect={() =>
                  setImportSessionTarget({
                    serverId: ws().serverId,
                    workspaceId: ws().id,
                    cwd: ws().path,
                  })
                }
              >
                Import session
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={SettingsIcon}
                onSelect={() => {
                  store.selectWorkspace(ws().serverId, ws().id);
                  store.openSettings("workspaces", ws().serverId);
                }}
              >
                Workspace settings
              </MenuItem>
              <MenuItem
                icon={Settings2Icon}
                onSelect={() => shell.open({ kind: "setup", workspaceId: ws().id })}
              >
                Show setup
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={ArchiveIcon}
                disabled={!mayWrite(store, ws(), "workspace.archive.request")}
                onSelect={() => setArchiveTarget(ws())}
              >
                Archive workspace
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
  const swipeGroup = createSwipeGroup();
  const listBounds = createScrollEdgeBounds();
  const activeAgentId = () => {
    const panel = shell.currentPanel();
    return panel?.target.kind === "agent" ? panel.target.agentId : undefined;
  };
  const workspace = () => store.activeWorkspace();
  const hostName = () => {
    const sid = workspace()?.serverId ?? store.activeServerId();
    return sid ? store.hosts().find((h) => h.id === sid)?.name : undefined;
  };
  const context = () =>
    [workspace()?.projectName ?? "Ait", hostName()].filter((part) => !!part).join(" · ");

  return (
    <Sheet open={switcherOpen()} onOpenChange={(open) => setSwitcherOpen(open)}>
      <SheetContent side="bottom">
        <SheetHeader>
          <SheetTitle>Tabs</SheetTitle>
          <Text class="text-xs text-muted-foreground">{context()}</Text>
        </SheetHeader>
        <View class="gap-3 pb-2">
          <View class="relative overflow-hidden">
            <Scroll
              class="max-h-[360px]"
              contentStyle={{ paddingVertical: 8 }}
              onScroll={listBounds.onScroll}
              onLayout={listBounds.onLayout}
            >
              <SwipeGroupProvider group={swipeGroup}>
                <ItemGroup
                  class="gap-1"
                  onReorder={(event) => reorderCenterTabs(shell.centerPanels(), event.from, event.to)}
                >
                  <Each of={shell.centerPanels()} key={(p) => p.panelId}>
                    {(panel) => (
                      <SwipeActions>
                        <SwipeActionsTrailing>
                          <SwipeAction
                            tone="destructive"
                            onPress={() => shell.requestClose([panel()])}
                          >
                            Close
                          </SwipeAction>
                        </SwipeActionsTrailing>
                        <Item
                          size="sm"
                          selectable={false}
                          class="rounded-xl px-0 py-0"
                          classList={{ "bg-ait-selected": panel().panelId === currentId() }}
                        >
                          <ContextMenu>
                            <ContextMenuTrigger
                              class="min-h-[44px] min-w-0 flex-1 justify-center px-3.5 py-2.5"
                              onPress={() => {
                                shell.selectPanel(panel());
                                done();
                              }}
                            >
                              <OverflowText
                                text={panelTitle(shell, panel())}
                                align="start"
                                trigger="hover"
                                class="text-[15px] text-foreground"
                                surfaceToken={panel().panelId === currentId() ? "ait-selected" : "popover"}
                              />
                            </ContextMenuTrigger>
                            <ContextMenuContent>
                              <TabMenuItems panel={panel()} siblings={shell.centerPanels()} vertical />
                            </ContextMenuContent>
                          </ContextMenu>
                        </Item>
                      </SwipeActions>
                    )}
                  </Each>
                </ItemGroup>
              </SwipeGroupProvider>
            </Scroll>
            <ScrollEdgeFade edge="top" floating surfaceToken="popover" active={!listBounds.atTop()} />
            <ScrollEdgeFade edge="bottom" floating surfaceToken="popover" active={!listBounds.atBottom()} />
          </View>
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
