// One tab of the window's tab strip, drawn as Chrome draws one: the shown tab is a solid block in
// the content's colour joined to what is below it, the others have no fill until the pointer is on
// them and are told apart by short vertical rules.

import { Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

import type { OpenWorkspacePanel } from "@/contracts";
import { CloseIcon, hasProviderIcon, Icon, ProviderIcon, Spinner, type IconNode } from "@/ui";

import { useShell } from "./actions";
import { panelTitle } from "./PanelHost";

/** The narrowest and widest a tab gets; past the narrowest, the strip scrolls. */
export const TAB_MIN_WIDTH = 84;
export const TAB_MAX_WIDTH = 220;

const path = (d: string): IconNode[number] => ["path", { d }];
const FILE: IconNode = [path("M14 3H6v18h12V7z"), path("M14 3v4h4")];
const FOLDER: IconNode = [path("M3 6h6l2 2h10v11H3z")];
const TERMINAL: IconNode = [path("m5 8 4 4-4 4"), path("M12 17h7")];
const GLOBE: IconNode = [
  ["circle", { cx: "12", cy: "12", r: "9" }],
  path("M3 12h18"),
  path("M12 3c5 5 5 13 0 18-5-5-5-13 0-18"),
];
const DIFF: IconNode = [path("M12 4v10"), path("M7 9h10"), path("M7 19h10")];
const BOT: IconNode = [path("M5 8h14v12H5z"), path("M12 4v4"), path("M9 13v1"), path("M15 13v1")];
const BOARD: IconNode = [path("M4 4h6v16H4z"), path("M14 4h6v9h-6z")];
const NOTE: IconNode = [path("M5 3h14v18H5z"), path("M9 8h6"), path("M9 12h6")];
const CHAT: IconNode = [path("M7.9 20A9 9 0 1 0 4 16.1L2 22Z")];

function kindIcon(kind: OpenWorkspacePanel["target"]["kind"]): IconNode {
  switch (kind) {
    case "terminal":
      return TERMINAL;
    case "browser":
      return GLOBE;
    case "files":
      return FOLDER;
    case "file":
      return FILE;
    case "changes_tree":
    case "working_diff":
    case "turn_file_diff":
    case "commit_diff":
    case "pull_request":
      return DIFF;
    case "bot":
    case "bots":
    case "provider_subagent":
      return BOT;
    case "taskboard":
      return BOARD;
    case "notebook":
      return NOTE;
    default:
      return CHAT;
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
    <View class="h-4 w-4 items-center justify-center">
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
  const title = () => panelTitle(shell, props.panel);
  // The fade under the title's end takes the colour of whatever the tab is filled with.
  const fade = () =>
    props.active
      ? "from-background/0 to-background"
      : "from-ait-hover/0 to-ait-hover group-hover:from-ait-selected/0 group-hover:to-ait-selected";
  return (
    <View
      class="h-[34px] flex-row items-center"
      style={{ width: props.width }}
      onMouseEnter={() => props.onHover(true)}
      onMouseLeave={() => props.onHover(false)}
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
        <View class="min-w-0 flex-1 flex-row overflow-hidden">
          <Text
            class={`text-[13px] whitespace-nowrap ${
              props.active ? "text-foreground" : "text-muted-foreground"
            }`}
            style={{ numberOfLines: 1, textOverflow: "clip" }}
          >
            {title()}
          </Text>
          <View
            style={{ pointerEvents: "none" }}
            class={`absolute top-0 right-0 bottom-0 w-5 bg-linear-to-r ${fade()}`}
          />
        </View>
        <If when={props.onClose != null}>
          <BaseButton
            accessibilityLabel={`Close ${title()}`}
            hitSlop={5}
            class={`h-[18px] w-[18px] items-center justify-center rounded-full hover:bg-ait-selected ${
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
