import { computed, openUrl, platform, signal, Text, token, View } from "nsh";
import { isAvailable as desktopAvailable } from "nsh/desktop";

import { AitStoreContext, type AitStorePort, type WorkspaceDescriptor } from "@/contracts";
import {
  HostBadgeChip,
  hostAppearanceStore,
  isGuestHost,
  mayWrite,
  resolveHostBadgeDisplay,
} from "@/hosts";
import { isMobileLayout, PANE_ROW } from "@/theme";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CircleCheckIcon,
  CircleIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  CopyIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderOpenIcon,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Icon,
  Item,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  menuItemGlyph,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  MonitorIcon,
  OverflowText,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SettingsIcon,
  Share2Icon,
  AlertMark,
  StatusRing,
  SwipeAction,
  SwipeActions,
  SwipeActionsLeading,
  SwipeActionsTrailing,
  TagIcon,
} from "@/ui";

import { IconEllipsis, IconEye, IconPin } from "./icons";
import {
  ISOLATION_TITLES,
  type MetaItem,
  metaItems,
  relativeTime,
  STATUS_TITLES,
  workspaceHeading,
} from "./model";
import {
  copyText,
  detailedRows,
  effectiveLabelIds,
  effectiveLabels,
  openWorkspaceInFileManager,
  openWorkspaceInNewWindow,
  setArchiveTarget,
  setLabelManagerOpen,
  setMembersTarget,
  newWorkspaceOpen,
  setNewWorkspaceOpen,
  setRenameTarget,
  setShareTarget,
  reorderPinned,
  toggleWorkspaceLabel,
} from "./state";

const DOT_CLASS = {
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
} as const;

const TONE_CLASS = {
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
} as const;

export function labelDotClass(colorToken: keyof typeof DOT_CLASS): string {
  return `size-1.5 rounded-full ${DOT_CLASS[colorToken]}`;
}

export interface WorkspaceRowProps {
  readonly workspace: WorkspaceDescriptor;
  /** Ticking clock of the owning list, so timestamps stay current. */
  readonly now: number;
  readonly onSelected?: () => void;
  /** The row sits in a reorderable `ItemGroup` (pinned group on touch): it is its own drag handle. */
  readonly reorderable?: boolean;
  /** Full ordered pinned list, for accessible Move up / Move down items in the long-press menu. */
  readonly pinnedList?: readonly WorkspaceDescriptor[];
}

/** How much of the second line a quiet (default) active row carries. */
const ACTIVE_ROW_META_LIMIT = 2;

/**
 * Quiet by default: a status dot and a one-line title. The active row adds at most two facts; the
 * rest sits in a hover card (pointer) or the menus. "Details on every row" opts back into the
 * full second line.
 */
export function WorkspaceRow(props: WorkspaceRowProps) {
  const store = AitStoreContext();
  const may = (method: string) => mayWrite(store, props.workspace, method);
  const hovered = signal(false);
  const menuOpen = signal(false);
  // The New workspace page covers the workspace, so its row is the selected one.
  const active = computed(() => !newWorkspaceOpen() && store.activeWorkspaceId() === props.workspace.id);
  const heading = () => workspaceHeading(props.workspace, store.sidebarPrefs().titleSource);
  const meta = computed(() =>
    metaItems(
      { ...props.workspace, labelIds: effectiveLabelIds(props.workspace) },
      store.sidebarPrefs(),
      store.hosts(),
      effectiveLabels(store, props.workspace.serverId),
    ).filter((item) => {
      if (item.kind !== "hostBadge") return true;
      const appearance = hostAppearanceStore().get(item.serverId);
      return resolveHostBadgeDisplay(appearance, item.isLocal) !== "hidden";
    }),
  );
  const shownMeta = computed(() => {
    if (detailedRows()) return meta();
    if (active()) return meta().slice(0, ACTIVE_ROW_META_LIMIT);
    // In multi-host setups, keep remote host badges visible on every row (matching upstream)
    // without adding branch/PR/checks clutter to inactive rows.
    return meta().filter((item) => item.kind === "hostBadge");
  });
  const trailingChoice = () => store.sidebarPrefs().trailing ?? "diff";
  // Match upstream `hasSidebarWorkspaceTrailing`: under "diff", only the selected row shows diff
  // so unselected rows keep the full width for their titles; "timestamp" stays on every row.
  const showTrailing = computed(() => {
    const choice = trailingChoice();
    if (choice === "diff") return active() && props.workspace.diffStats != null;
    return choice === "timestamp";
  });
  const hasSecondLine = computed(() => shownMeta().length > 0);
  const titleSurface = () =>
    active() ? "ait-selected" : hovered() ? "ait-hover" : "ait-sidebar";

  const select = () => {
    setNewWorkspaceOpen(false);
    store.selectWorkspace(props.workspace.serverId, props.workspace.id);
    props.onSelected?.();
  };

  const main = () => (
    <View class="min-w-0 flex-1">
      <ContextMenu>
        <ContextMenuTrigger
          class={
            isMobileLayout()
              ? "min-h-[52px] flex-row items-start gap-3 px-3.5 py-3"
              : "min-h-[32px] flex-row items-start gap-2.5 px-2.5 py-1.5"
          }
          accessibilityLabel={`${heading()}, ${STATUS_TITLES[props.workspace.status]}`}
          onPress={select}
        >
          <StatusGlyph workspace={props.workspace} />
          <View class={isMobileLayout() ? "min-w-0 flex-1 gap-1.5" : "min-w-0 flex-1 gap-1"}>
            <View class="flex-row items-center gap-1.5">
              <OverflowText
                text={heading()}
                align="start"
                trigger="hover"
                class={`${
                  isMobileLayout() ? "text-[15px]" : "text-sm"
                } text-foreground ${props.workspace.unread || active() ? "font-medium" : ""}`}
                fadeWidth={16}
                surfaceToken={titleSurface()}
              />
              <If when={props.workspace.viewerOnly}>
                <View class="shrink-0" accessible accessibilityLabel={`${readOnlyLabel(store, props.workspace)}, read-only`}>
                  <Icon icon={IconEye} size={12} tint={token("muted-foreground")} />
                </View>
              </If>
              <If when={!hasSecondLine() && showTrailing()}>
                <RowTrailing
                  workspace={props.workspace}
                  now={props.now}
                  choice={trailingChoice()}
                />
              </If>
            </View>
            <If when={hasSecondLine()}>
              <View class="flex-row items-center justify-between gap-2">
                <View class="min-w-0 flex-1">
                  <WorkspaceMetaRow items={shownMeta()} />
                </View>
                <If when={showTrailing()}>
                  <RowTrailing
                    workspace={props.workspace}
                    now={props.now}
                    choice={trailingChoice()}
                  />
                </If>
              </View>
            </If>
          </View>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <WorkspaceMenuItems workspace={props.workspace} store={store} pinnedList={props.pinnedList} />
        </ContextMenuContent>
      </ContextMenu>
    </View>
  );

  const rowClass = () =>
    isMobileLayout()
      ? `group relative mx-3 my-1 flex-row items-center rounded-xl ${PANE_ROW.hover} ${PANE_ROW.pressed}`
      : `group relative mx-2 my-[1px] flex-row items-center rounded-lg ${PANE_ROW.hover}`;
  const showDesktopMenuButton = () =>
    !isMobileLayout() && (active() || (platform.desktop && (hovered() || menuOpen())));
  const body = () => (
    <>
      <If when={platform.desktop} else={main()}>
        <View class="min-w-0 flex-1">
          <HoverCard openDelay={500}>
            <HoverCardTrigger>{main()}</HoverCardTrigger>
            <HoverCardContent side="right" align="start" width={260}>
              <View class="gap-2">
                <Text class="text-sm font-medium text-foreground">{heading()}</Text>
                <Text class="text-xs text-muted-foreground">
                  {ISOLATION_TITLES[props.workspace.isolation]}
                  {props.workspace.viewerOnly ? ` · ${readOnlyLabel(store, props.workspace)}` : ""}
                </Text>
                <If when={meta().length > 0}>
                  <View class="gap-1">
                    <Each of={meta()} key={(item) => item.key}>
                      {(item) => <MetaValue item={item()} />}
                    </Each>
                  </View>
                </If>
                <WorkspaceDiffStat workspace={props.workspace} now={props.now} />
              </View>
            </HoverCardContent>
          </HoverCard>
        </View>
      </If>
      {/* Active row shows its `⋯` button; hover-only buttons on other rows overlay without reserving space. */}
      <If when={showDesktopMenuButton()}>
        <View
          class={active() ? "shrink-0 pr-1" : "rounded-md bg-ait-hover"}
          style={
            active()
              ? undefined
              : {
                  position: "absolute",
                  right: 4,
                  top: 4,
                  zIndex: 5,
                }
          }
        >
          <Menu open={menuOpen()} onOpenChange={(next) => menuOpen.set(next)}>
            <MenuTrigger
              variant="ghost"
              size="sm"
              icon={IconEllipsis}
              accessibilityLabel="Workspace actions"
            />
            <MenuContent align="end">
              <WorkspaceMenuItems workspace={props.workspace} store={store} pinnedList={props.pinnedList} />
            </MenuContent>
          </Menu>
        </View>
      </If>
    </>
  );
  // A pinned row of a touch list is its own drag handle (its `ItemGroup` owns the reorder).
  const row = () => (
    <If
      when={props.reorderable}
      else={
        <View
          class={rowClass()}
          classList={{ [PANE_ROW.selected]: active() }}
          onMouseEnter={() => hovered.set(true)}
          onMouseLeave={() => hovered.set(false)}
        >
          {body()}
        </View>
      }
    >
      <Item
        selectable={false}
        class={`${rowClass()} gap-0 px-0 py-0`}
        classList={{ [PANE_ROW.selected]: active() }}
      >
        {body()}
      </Item>
    </If>
  );

  // Phone: swipe right pins, swipe left archives (a confirmation dialog follows); the long-press
  // menu carries everything else, so the row has no `⋯` button.
  return (
    <If when={isMobileLayout()} else={row()}>
      <SwipeActions>
        <If when={may("workspace.pin.set.request")}>
          <SwipeActionsLeading>
            <SwipeAction
              tone="primary"
              icon={IconPin}
              onPress={() => store.toggleWorkspacePin(props.workspace.id, props.workspace.serverId)}
            >
              {props.workspace.pinned ? "Unpin" : "Pin"}
            </SwipeAction>
          </SwipeActionsLeading>
        </If>
        <If when={may("workspace.archive.request")}>
          <SwipeActionsTrailing>
            <SwipeAction tone="destructive" onPress={() => setArchiveTarget(props.workspace)}>
              Archive
            </SwipeAction>
          </SwipeActionsTrailing>
        </If>
        {row()}
      </SwipeActions>
    </If>
  );
}

/** The diff worth showing: an unchanged tree says nothing, as in the original. */
function changes(workspace: WorkspaceDescriptor) {
  const stats = workspace.diffStats;
  return stats != null && (stats.additions > 0 || stats.deletions > 0) ? stats : undefined;
}

/** "Viewer" only for that role: a custom grant may be read-only without being it. */
function readOnlyLabel(store: AitStorePort, workspace: WorkspaceDescriptor): string {
  const role = store.hosts().find((one) => one.id === workspace.serverId)?.share?.role;
  return role === "custom" ? "Custom access" : "Viewer";
}

/** The row's end: the diff or the last activity, as the display preferences say. */
function RowTrailing(props: {
  workspace: WorkspaceDescriptor;
  now: number;
  choice: "diff" | "timestamp" | "none";
}) {
  return (
    <>
      <If when={props.choice === "diff" ? changes(props.workspace) : undefined}>
        {(stats) => (
          <View class="flex-row items-center gap-1.5">
            <Text class="text-xs text-success">+{stats().additions}</Text>
            <Text class="text-xs text-destructive">−{stats().deletions}</Text>
          </View>
        )}
      </If>
      <If when={props.choice === "timestamp"}>
        <Text class="text-xs text-muted-foreground">
          {relativeTime(props.workspace.updatedAt, props.now)}
        </Text>
      </If>
    </>
  );
}

/** `+N −M` when there is a diff, otherwise how long ago the workspace changed. */
function WorkspaceDiffStat(props: { workspace: WorkspaceDescriptor; now: number }) {
  return (
    <If
      when={changes(props.workspace)}
      else={
        <Text class="text-xs text-muted-foreground">
          {relativeTime(props.workspace.updatedAt, props.now)}
        </Text>
      }
    >
      {(stats) => (
        <View class="flex-row items-center gap-1.5">
          <Text class="text-xs text-success">+{stats().additions}</Text>
          <Text class="text-xs text-destructive">−{stats().deletions}</Text>
        </View>
      )}
    </If>
  );
}

/** Leading 16pt status slot matching upstream `WorkspaceStatusIndicator`:
 * turning ring while working, alert when waiting on input, green dot when ready to review,
 * workspace-kind icon with red dot overlay when failed, muted dot when idle. */
export function StatusGlyph(props: { workspace: WorkspaceDescriptor }) {
  const failedKindIcon = () => {
    switch (props.workspace.isolation) {
      case "local":
        return MonitorIcon;
      case "worktree":
      case "sandboxed-worktree":
        return FolderGit2Icon;
      default:
        return FolderIcon;
    }
  };
  const dotClass = () => {
    switch (props.workspace.status) {
      case "attention":
        return "size-2 rounded-full bg-success";
      default:
        return props.workspace.unread
          ? "size-2 rounded-full bg-success"
          : "size-1.5 rounded-full bg-muted-foreground opacity-40";
    }
  };
  return (
    <View class="relative mt-0.5 size-4 items-center justify-center">
      <If
        when={props.workspace.status === "running"}
        else={
          <If
            when={props.workspace.status === "needs_input"}
            else={
              <If
                when={props.workspace.status === "failed"}
                else={<View class={dotClass()} />}
              >
                <Icon icon={failedKindIcon()} size={14} tint={token("muted-foreground")} />
                <View
                  class="size-2 rounded-full bg-destructive"
                  style={{ position: "absolute", right: -1, bottom: -1 }}
                />
              </If>
            }
          >
            <AlertMark />
          </If>
        }
      >
        <StatusRing />
      </If>
    </View>
  );
}

export function WorkspaceMetaRow(props: { items: readonly MetaItem[] }) {
  return (
    <View class="flex-row items-center gap-1 overflow-hidden">
      <Each of={props.items} key={(item) => item.key}>
        {(item, index) => (
          <View class="min-w-0 flex-row items-center gap-1">
            <If when={index() > 0}>
              <Text class="text-xs text-muted-foreground">·</Text>
            </If>
            <MetaValue item={item()} />
          </View>
        )}
      </Each>
    </View>
  );
}

function MetaValue(props: { item: MetaItem }) {
  const labelColor = () => (props.item.kind === "label" ? props.item.colorToken : null);
  const textClass = () => {
    if (props.item.kind === "checks") return `text-xs ${TONE_CLASS[props.item.tone]}`;
    if (props.item.kind === "pr") return "text-xs text-primary";
    return "text-xs text-muted-foreground";
  };
  const open = () => {
    if (props.item.kind === "pr") void openUrl(props.item.url);
  };
  return (
    <If
      when={props.item.kind === "hostBadge" ? props.item : null}
      else={
        <View class="min-w-0 flex-row items-center gap-1">
          <If when={labelColor()}>
            {(color) => <View class={labelDotClass(color())} />}
          </If>
          <If
            when={props.item.kind === "pr"}
            else={
              <Text
                class={`truncate ${textClass()}`}
                style={
                  props.item.key === "branch"
                    ? { numberOfLines: 1, textOverflow: "ellipsis-middle" }
                    : undefined
                }
              >
                {props.item.text}
              </Text>
            }
          >
            <View role="link" hitSlop={6} onPress={open}>
              <Text class={`truncate ${textClass()}`}>
                {props.item.text}
              </Text>
            </View>
          </If>
        </View>
      }
    >
      {(badge) => (
        <HostBadgeChip
          serverId={badge().serverId}
          label={badge().text}
          isLocal={badge().isLocal}
        />
      )}
    </If>
  );
}

/** The actions shared by the row's context menu and its ellipsis menu. */
export function WorkspaceMenuItems(props: { workspace: WorkspaceDescriptor; store: AitStorePort; pinnedList?: readonly WorkspaceDescriptor[] }) {
  const ws = () => props.workspace;
  const host = () => (props.store.allHosts?.() ?? props.store.hosts()).find((h) => h.id === ws().serverId);
  const isLocalHost = () => host()?.isLocal === true;
  const may = (method: string) => mayWrite(props.store, ws(), method);
  const subGlyph = () => menuItemGlyph();

  return (
    <>
      <MenuItem icon={CopyIcon} onSelect={() => copyText(ws().path, "path")}>
        Copy path
      </MenuItem>
      <If when={ws().branch}>
        {(branch) => (
          <MenuItem icon={CopyIcon} onSelect={() => copyText(branch(), "branch name")}>
            Copy branch name
          </MenuItem>
        )}
      </If>
      <MenuItem
        icon={PencilIcon}
        disabled={!may("workspace.title.set.request")}
        onSelect={() => setRenameTarget(ws())}
      >
        Rename workspace
      </MenuItem>
      <If when={may(ws().unread ? "workspace.mark_unread.request" : "workspace.clear_attention.request")}>
        <MenuItem
          icon={ws().unread ? CircleCheckIcon : CircleIcon}
          onSelect={() => props.store.markWorkspaceRead(ws().id, !ws().unread, ws().serverId)}
        >
          {ws().unread ? "Mark as read" : "Mark as unread"}
        </MenuItem>
      </If>
      <If when={may("workspace.pin.set.request")}>
        <MenuItem
          icon={ws().pinned ? PinOffIcon : PinIcon}
          onSelect={() => props.store.toggleWorkspacePin(ws().id, ws().serverId)}
        >
          {ws().pinned ? "Unpin" : "Pin to top"}
        </MenuItem>
      </If>
      <If when={props.pinnedList && props.pinnedList.length > 1 ? props.pinnedList : undefined}>
        {(list) => {
          const idx = () => list().findIndex((one) => one.id === ws().id && one.serverId === ws().serverId);
          return (
            <>
              <MenuItem
                icon={ArrowUpIcon}
                disabled={idx() <= 0}
                onSelect={() => {
                  const i = idx();
                  if (i > 0) reorderPinned(list(), i, i - 1);
                }}
              >
                Move up
              </MenuItem>
              <MenuItem
                icon={ArrowDownIcon}
                disabled={idx() < 0 || idx() >= list().length - 1}
                onSelect={() => {
                  const i = idx();
                  if (i >= 0 && i < list().length - 1) reorderPinned(list(), i, i + 1);
                }}
              >
                Move down
              </MenuItem>
            </>
          );
        }}
      </If>
      <MenuItem
        icon={SettingsIcon}
        onSelect={() => {
          props.store.selectWorkspace(ws().serverId, ws().id);
          props.store.openSettings("workspaces", ws().serverId);
        }}
      >
        Workspace settings
      </MenuItem>
      <If when={ws().members}>
        <MenuItem icon={FolderGit2Icon} onSelect={() => setMembersTarget(ws())}>
          Projects…
        </MenuItem>
      </If>
      <If when={!ws().viewerOnly && !isGuestHost(host())}>
        <MenuItem icon={Share2Icon} onSelect={() => setShareTarget(ws())}>
          Share…
        </MenuItem>
      </If>
      <If when={may("workspace.label.assignment.set.request")}>
        <MenuSub>
          <MenuSubTrigger
            leading={
              <Icon
                icon={TagIcon}
                size={subGlyph().size}
                tint={subGlyph().tint}
                class={subGlyph().class}
              />
            }
          >
            Labels
          </MenuSubTrigger>
          <MenuSubContent>
            <Each of={effectiveLabels(props.store, ws().serverId)} key={(l) => l.id}>
              {(label) => (
                <MenuCheckboxItem
                  checked={effectiveLabelIds(ws()).includes(label().id)}
                  onCheckedChange={() => toggleWorkspaceLabel(props.store, ws(), label().id)}
                >
                  {label().name}
                </MenuCheckboxItem>
              )}
            </Each>
            <If when={may("workspace.label.update.request")}>
              <MenuItem inset onSelect={() => setLabelManagerOpen(true, ws().serverId)}>
                Manage labels…
              </MenuItem>
            </If>
          </MenuSubContent>
        </MenuSub>
      </If>
      <If when={desktopAvailable}>
        <MenuItem icon={ExternalLinkIcon} onSelect={() => openWorkspaceInNewWindow(ws())}>
          Open in new window
        </MenuItem>
      </If>
      <If when={desktopAvailable && isLocalHost()}>
        <MenuItem
          icon={FolderOpenIcon}
          onSelect={() => void openWorkspaceInFileManager(ws(), isLocalHost())}
        >
          Open in file manager
        </MenuItem>
      </If>
      <MenuItem
        icon={ArchiveIcon}
        disabled={!may("workspace.archive.request")}
        onSelect={() => setArchiveTarget(ws())}
      >
        Archive
      </MenuItem>
    </>
  );
}
