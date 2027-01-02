// One tab of the window's tab strip, drawn as Chrome draws one: the shown tab is a solid block in
// the content's colour joined to what is below it, the others have no fill until the pointer is on
// them and are told apart by short vertical rules.

import { signal, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

import type { OpenWorkspacePanel } from "@/contracts";
import {
  BellIcon,
  CloseIcon,
  hasProviderIcon,
  Icon,
  OverflowText,
  ProviderIcon,
  AgentStatusIcon,
  type IconNode,
  PlusIcon,
  SquarePenIcon,
  MessageSquareIcon,
  BotIcon,
  SquareTerminalIcon,
  GlobeIcon,
  FileDiffIcon,
  GitCommitHorizontalIcon,
  GitPullRequestIcon,
  FilesIcon,
  FileIcon,
  CalendarClockIcon,
  SettingsIcon,
  StickyNoteIcon,
  LayoutDashboardIcon,
  HistoryIcon,
  UsersIcon,
} from "@/ui";

import { useShell } from "./actions";
import { panelTitle } from "./PanelHost";

/** Minimum width of inactive tabs, active tab, and maximum tab width; past these the strip scrolls. */
export const TAB_MIN_WIDTH = 72;
export const ACTIVE_TAB_MIN_WIDTH = 140;
export const TAB_MAX_WIDTH = 220;

function kindIcon(kind: OpenWorkspacePanel["target"]["kind"]): IconNode {
  switch (kind) {
    case "new_tab":
      return PlusIcon;
    case "draft":
      return SquarePenIcon;
    case "agent":
      return MessageSquareIcon;
    case "provider_subagent":
    case "bot":
    case "bots":
      return BotIcon;
    case "terminal":
    case "setup":
      return SquareTerminalIcon;
    case "browser":
      return GlobeIcon;
    case "changes_tree":
    case "working_diff":
    case "turn_file_diff":
      return FileDiffIcon;
    case "commit_diff":
      return GitCommitHorizontalIcon;
    case "pull_request":
      return GitPullRequestIcon;
    case "files":
      return FilesIcon;
    case "file":
      return FileIcon;
    case "schedule":
      return CalendarClockIcon;
    case "settings":
      return SettingsIcon;
    case "notebook":
      return StickyNoteIcon;
    case "taskboard":
      return LayoutDashboardIcon;
    case "sessions":
      return HistoryIcon;
    case "sharing":
      return UsersIcon;
    case "notifications":
      return BellIcon;
  }
}

/** What leads a tab's title: an agent shows its provider with its state on the corner, the rest their kind. */
function TabIcon(props: { panel: OpenWorkspacePanel; active: boolean }) {
  const { store } = useShell();
  const agent = () =>
    props.panel.target.kind === "agent"
      ? store.agentById(props.panel.target.agentId, props.panel.serverId)
      : undefined;
  const tint = () => token(props.active ? "foreground" : "muted-foreground");
  const branded = () => {
    const id = agent()?.providerId;
    return hasProviderIcon(id) ? id : undefined;
  };
  return (
    <View class="h-4 w-4 shrink-0 items-center justify-center">
      <AgentStatusIcon status={agent()?.status} unread={agent()?.unread && !props.active}>
        <If
          when={branded()}
          else={<Icon icon={kindIcon(props.panel.target.kind)} size={14} tint={tint()} />}
        >
          {(id) => <ProviderIcon providerId={id()} size={14} tint={tint()} />}
        </If>
      </AgentStatusIcon>
    </View>
  );
}

/** How far the chosen tab flares out at its foot, where it runs into its pane. */
export const FOOT = 6;

/** The quarter curve between a tab's side and the top of its pane: a ring showing one corner. */
function TabFoot(props: { side: "left" | "right" }) {
  const size = FOOT * 4;
  return (
    <View
      class="absolute bottom-0 overflow-hidden"
      style={{
        width: FOOT,
        height: FOOT,
        pointerEvents: "none",
        ...(props.side === "left" ? { left: 0 } : { right: 0 }),
      }}
    >
      <View
        class="absolute border-background"
        style={{
          width: size,
          height: size,
          borderWidth: FOOT,
          borderRadius: size / 2,
          top: -size / 2,
          left: props.side === "left" ? -size / 2 : FOOT - size / 2,
        }}
      />
    </View>
  );
}

export function ChromeTab(props: {
  panel: OpenWorkspacePanel;
  active: boolean;
  /** At the pane's own left edge, which it continues straight up. */
  first: boolean;
  width: number;
  onClose?: () => void;
}) {
  const shell = useShell();
  const title = () => panelTitle(shell, props.panel);

  return (
    <View
      class="h-[32px] shrink-0 flex-row items-center"
      style={{ width: props.width, minWidth: props.width, flexShrink: 0 }}
      onAuxClick={(event) => {
        if (event.button === "middle") props.onClose?.();
      }}
    >
      <If when={props.active}>
        <If when={!props.first}>
          <TabFoot side="left" />
        </If>
        <TabFoot side="right" />
      </If>
      <View
        style={{ marginLeft: props.first ? 0 : FOOT, marginRight: FOOT }}
        class={`min-w-0 flex-1 flex-row items-center gap-1.5 pr-1.5 pl-2.5 ${
          props.active
            ? "h-full rounded-t-[10px] bg-background"
            : "mb-0.5 h-[28px] rounded-lg hover:bg-foreground/8"
        }`}
      >
        <TabIcon panel={props.panel} active={props.active} />
        <OverflowText
          text={title()}
          align="start"
          trigger="hover"
          class={`text-[13px] ${props.active ? "text-foreground" : "text-muted-foreground"}`}
          fadeWidth={18}
          surfaceToken={props.active ? "background" : "ait-sidebar"}
        />
        <If when={props.onClose != null}>
          <BaseButton
            accessibilityLabel={`Close ${title()}`}
            hitSlop={5}
            class={`h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full hover:bg-foreground/12 ${
              // An inactive tab's title has the button's room until the pointer is on the tab.
              props.active ? "" : "hidden group-hover:flex"
            }`}
            onPress={() => props.onClose?.()}
          >
            <Icon icon={CloseIcon} size={11} tint={token("muted-foreground")} />
          </BaseButton>
        </If>
      </View>
    </View>
  );
}
