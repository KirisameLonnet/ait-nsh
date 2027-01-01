import { computed, openUrl, platform, Text, token, View } from "nsh";
import { isAvailable as desktopAvailable } from "nsh/desktop";

import { AitStoreContext, type AitStorePort, type WorkspaceDescriptor } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Icon,
  Item,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  Spinner,
  SwipeAction,
  SwipeActions,
  SwipeActionsLeading,
  SwipeActionsTrailing,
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
  setImportSessionTarget,
  setLabelManagerOpen,
  setMembersTarget,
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
  const active = computed(() => store.activeWorkspaceId() === props.workspace.id);
  const heading = () => workspaceHeading(props.workspace, store.sidebarPrefs().titleSource);
  const meta = computed(() =>
    metaItems(
      { ...props.workspace, labelIds: effectiveLabelIds(props.workspace) },
      store.sidebarPrefs(),
      store.hosts(),
      effectiveLabels(store),
    ),
  );
  const shownMeta = computed(() => {
    if (detailedRows()) return meta();
    return active() ? meta().slice(0, ACTIVE_ROW_META_LIMIT) : [];
  });

  const select = () => {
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
            <View class="flex-row items-center gap-2">
              <Text
                class={
                  isMobileLayout()
                    ? "truncate min-w-0 flex-1 text-[15px] text-foreground"
                    : "truncate min-w-0 flex-1 text-sm text-foreground"
                }
                classList={{ "font-medium": props.workspace.unread || active() }}
              >
                {heading()}
              </Text>
              <If when={props.workspace.viewerOnly}>
                <View accessible accessibilityLabel="Viewer, read-only">
                  <Icon icon={IconEye} size={12} tint={token("muted-foreground")} />
                </View>
              </If>
              <If when={props.workspace.pinned && active()}>
                <Icon icon={IconPin} size={11} tint={token("muted-foreground")} />
              </If>
              <RowTrailing
                workspace={props.workspace}
                now={props.now}
                choice={store.sidebarPrefs().trailing ?? "diff"}
              />
            </View>
            <If when={shownMeta().length > 0}>
              <WorkspaceMetaRow items={shownMeta()} />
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
      ? "group mx-3 my-1 flex-row items-center rounded-xl hover:bg-ait-hover active:bg-ait-hover"
      : "group mx-2 my-[1px] flex-row items-center rounded-lg hover:bg-ait-hover";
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
                  {props.workspace.viewerOnly ? " · Viewer" : ""}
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
      {/* Pointer: fades in on hover, always visible on the selected row. Touch: active row only. */}
      <If when={!isMobileLayout() && (platform.desktop || active())}>
        <View
          class="pr-1"
          classList={{
            "opacity-0 group-hover:opacity-100": platform.desktop && !isMobileLayout() && !active(),
          }}
        >
          <Menu>
            <MenuTrigger
              variant="ghost"
              size={isMobileLayout() ? "md" : "sm"}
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
        <View class={rowClass()} classList={{ "bg-ait-selected": active() }}>
          {body()}
        </View>
      }
    >
      <Item
        selectable={false}
        class={`${rowClass()} gap-0 px-0 py-0`}
        classList={{ "bg-ait-selected": active() }}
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
        <SwipeActionsLeading>
          <SwipeAction
            tone="primary"
            icon={IconPin}
            onPress={() => store.toggleWorkspacePin(props.workspace.id, props.workspace.serverId)}
          >
            {props.workspace.pinned ? "Unpin" : "Pin"}
          </SwipeAction>
        </SwipeActionsLeading>
        <If when={!props.workspace.viewerOnly}>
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

/** The row's end: the diff or the last activity, as the display preferences say. */
function RowTrailing(props: {
  workspace: WorkspaceDescriptor;
  now: number;
  choice: "diff" | "timestamp" | "none";
}) {
  return (
    <>
      <If when={props.choice === "diff" ? props.workspace.diffStats : undefined}>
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
      when={props.workspace.diffStats}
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

/** Leading 16pt status slot: one dot, or a spinner while running. */
export function StatusGlyph(props: { workspace: WorkspaceDescriptor }) {
  const dotClass = () => {
    switch (props.workspace.status) {
      case "needs_input":
        return "size-2 rounded-full bg-warning";
      case "failed":
        return "size-2 rounded-full bg-destructive";
      case "attention":
        return "size-2 rounded-full bg-primary";
      default:
        return props.workspace.unread
          ? "size-2 rounded-full bg-primary"
          : "size-1.5 rounded-full bg-muted-foreground opacity-40";
    }
  };
  return (
    <View class="mt-0.5 size-4 items-center justify-center">
      <If when={props.workspace.status === "running"} else={<View class={dotClass()} />}>
        <Spinner size="sm" tint={token("muted-foreground")} />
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
  );
}

/** The actions shared by the row's context menu and its ellipsis menu. */
function WorkspaceMenuItems(props: { workspace: WorkspaceDescriptor; store: AitStorePort; pinnedList?: readonly WorkspaceDescriptor[] }) {
  const ws = () => props.workspace;
  const host = () => props.store.hosts().find((h) => h.id === ws().serverId);
  const isLocalHost = () => host()?.isLocal === true;

  return (
    <>
      <MenuItem onSelect={() => copyText(ws().path, "path")}>Copy path</MenuItem>
      <If when={ws().branch}>
        {(branch) => (
          <MenuItem onSelect={() => copyText(branch(), "branch name")}>Copy branch name</MenuItem>
        )}
      </If>
      <If when={desktopAvailable && isLocalHost()}>
        <MenuItem onSelect={() => void openWorkspaceInFileManager(ws(), isLocalHost())}>
          Open in file manager
        </MenuItem>
      </If>
      <If when={desktopAvailable}>
        <MenuItem onSelect={() => openWorkspaceInNewWindow(ws())}>Open in new window</MenuItem>
      </If>
      <MenuSeparator />
      <MenuItem disabled={ws().viewerOnly} onSelect={() => setRenameTarget(ws())}>
        Rename…
      </MenuItem>
      <MenuItem onSelect={() => props.store.markWorkspaceRead(ws().id, !ws().unread, ws().serverId)}>
        {ws().unread ? "Mark as read" : "Mark as unread"}
      </MenuItem>
      <MenuItem onSelect={() => props.store.toggleWorkspacePin(ws().id, ws().serverId)}>
        {ws().pinned ? "Unpin" : "Pin"}
      </MenuItem>
      <If when={props.pinnedList && props.pinnedList.length > 1 ? props.pinnedList : undefined}>
        {(list) => {
          const idx = () => list().findIndex((one) => one.id === ws().id && one.serverId === ws().serverId);
          return (
            <>
              <MenuItem
                disabled={idx() <= 0}
                onSelect={() => {
                  const i = idx();
                  if (i > 0) reorderPinned(list(), i, i - 1);
                }}
              >
                Move up
              </MenuItem>
              <MenuItem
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
      <MenuSub>
        <MenuSubTrigger>Labels</MenuSubTrigger>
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
          <MenuItem onSelect={() => setLabelManagerOpen(true)}>Manage labels…</MenuItem>
        </MenuSubContent>
      </MenuSub>
      <If when={ws().members}>
        <MenuItem onSelect={() => setMembersTarget(ws())}>Projects…</MenuItem>
      </If>
      <MenuItem onSelect={() => setShareTarget(ws())}>Share…</MenuItem>
      <MenuItem
        disabled={ws().viewerOnly}
        onSelect={() =>
          setImportSessionTarget({
            serverId: ws().serverId,
            workspaceId: ws().id,
            cwd: ws().path,
          })
        }
      >
        Import session…
      </MenuItem>
      <MenuItem
        onSelect={() => {
          props.store.selectWorkspace(ws().serverId, ws().id);
          props.store.openSettings("workspaces", ws().serverId);
        }}
      >
        Workspace settings
      </MenuItem>
      <MenuSeparator />
      <MenuItem destructive disabled={ws().viewerOnly} onSelect={() => setArchiveTarget(ws())}>
        Archive…
      </MenuItem>
    </>
  );
}
