// One tab of the window's tab strip, drawn as Chrome draws one: the shown tab is a solid block in
// the content's colour joined to what is below it, the others have no fill until the pointer is on
// them and are told apart by short vertical rules.

import { signal, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

import type { OpenWorkspacePanel } from "@/contracts";
import {
  CloseIcon,
  hasProviderIcon,
  Icon,
  OverflowText,
  ProviderIcon,
  Spinner,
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
  }
}

/** What leads a tab's title: an agent shows its run state or its provider, the rest their kind. */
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
      <If
        when={agent()?.status === "running"}
        else={
          <If
            when={agent()?.status === "waiting_permission" || agent()?.status === "error"}
            else={
              <If
                when={branded()}
                else={<Icon icon={kindIcon(props.panel.target.kind)} size={14} tint={tint()} />}
              >
                {(id) => <ProviderIcon providerId={id()} size={14} tint={tint()} />}
              </If>
            }
          >
            <View
              class={`h-2 w-2 rounded-full ${agent()?.status === "error" ? "bg-destructive" : "bg-warning"}`}
              accessibilityLabel={agent()?.status === "error" ? "Failed" : "Waiting for approval"}
            />
          </If>
        }
      >
        <Spinner diameter={12} tint={tint()} />
      </If>
    </View>
  );
}

export function ChromeTab(props: {
  panel: OpenWorkspacePanel;
  active: boolean;
  width: number;
  /** Draws the rule on the tab's leading edge: both neighbours are at rest. */
  divided: boolean;
  onHover: (hovered: boolean) => void;
  onClose?: () => void;
}) {
  const shell = useShell();
  const hovered = signal(false);
  const title = () => panelTitle(shell, props.panel);

  return (
    <View
      class="h-[34px] shrink-0 flex-row items-center"
      style={{ width: props.width, minWidth: props.width, flexShrink: 0 }}
      onMouseEnter={() => {
        hovered.set(true);
        props.onHover(true);
      }}
      onMouseLeave={() => {
        hovered.set(false);
        props.onHover(false);
      }}
      onAuxClick={(event) => {
        if (event.button === "middle") props.onClose?.();
      }}
    >
      <View
        style={{ pointerEvents: "none" }}
        class={`absolute top-2 bottom-2 left-0 w-px ${props.divided ? "bg-muted-foreground/30" : ""}`}
      />
      <View
        class={`h-full min-w-0 flex-1 flex-row items-center gap-1.5 pr-1.5 pl-2.5 ${
          props.active
            ? "rounded-t-[10px] bg-background"
            : "mx-0.5 mb-1 h-[28px] rounded-lg group-hover:bg-ait-selected"
        }`}
      >
        <TabIcon panel={props.panel} active={props.active} />
        <OverflowText
          text={title()}
          align="start"
          trigger="hover"
          class={`text-[13px] ${props.active ? "text-foreground" : "text-muted-foreground"}`}
          fadeWidth={18}
          surfaceToken={props.active ? "background" : hovered() ? "ait-selected" : "ait-hover"}
        />
        <If when={props.onClose != null}>
          <BaseButton
            accessibilityLabel={`Close ${title()}`}
            hitSlop={5}
            class={`h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full hover:bg-ait-selected ${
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
