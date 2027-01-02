// One tab of the window's tab strip, drawn as Chrome draws one: the shown tab is a solid block in
// the content's colour joined to what is below it, the others have no fill until the pointer is on
// them and are told apart by short vertical rules.

import { effect, token, View, type AnimatedNode, type StyleProp, type ViewRef, type ViewStyle } from "nsh";
import { Button as BaseButton } from "nsh/base";

import type { OpenWorkspacePanel } from "@/contracts";
import { designTokens } from "@/theme";
import { PANE_ROW } from "@/theme/surface-gate";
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
  FileTypeIcon,
  CalendarClockIcon,
  SettingsIcon,
  StickyNoteIcon,
  LayoutDashboardIcon,
  HistoryIcon,
  UsersIcon,
} from "@/ui";

import { useShell } from "./actions";
import { panelTitle } from "./PanelHost";
import type { TabEdgeFade } from "./tab-bar-layout";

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
export function TabIcon(props: { panel: OpenWorkspacePanel; active: boolean }) {
  const { store } = useShell();
  const agent = () =>
    props.panel.target.kind === "agent"
      ? store.agentById(props.panel.target.agentId, props.panel.serverId)
      : undefined;
  const tint = () => token(props.active ? "foreground" : "muted-foreground");
  const fileName = () => {
    const target = props.panel.target;
    return target.kind === "file" ? target.path.split("/").pop() : undefined;
  };
  const branded = () => {
    const id = agent()?.providerId;
    return hasProviderIcon(id) ? id : undefined;
  };
  const iconPx = () => Math.max(12, designTokens().iconSize.sm + 1);
  return (
    <View
      class="shrink-0 items-center justify-center"
      style={{ width: iconPx(), height: iconPx() }}
    >
      <AgentStatusIcon status={agent()?.status} unread={agent()?.unread && !props.active}>
        <If
          when={branded()}
          else={
            <If
              when={fileName()}
              else={<Icon icon={kindIcon(props.panel.target.kind)} size={iconPx()} tint={tint()} />}
            >
              {(name) => <FileTypeIcon name={name()} size={iconPx()} />}
            </If>
          }
        >
          {(id) => <ProviderIcon providerId={id()} size={iconPx()} tint={tint()} />}
        </If>
      </AgentStatusIcon>
    </View>
  );
}

/** How far the chosen tab flares out at its foot, where it runs into its pane. */
export const FOOT = 6;

/** The quarter curve between a tab's side and the top of its pane: a ring showing one corner. */
function TabFoot(props: { side: "left" | "right"; opacity?: AnimatedNode | number }) {
  const size = FOOT * 4;
  return (
    <View
      class="absolute bottom-0 overflow-hidden"
      style={{
        width: FOOT,
        height: FOOT,
        pointerEvents: "none",
        ...(props.opacity !== undefined ? { opacity: props.opacity } : {}),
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

/** Horizontal padding inside the tab body: gives equal >=10pt optical inset on both ends (12pt left icon, 8pt + ~4pt close glyph right). */
export const TAB_PADDING_LEFT = 12;
export const TAB_PADDING_RIGHT = 8;

/** Non-text horizontal chrome width of a `ChromeTab` (feet, padding, icon, gaps, and active close button). */
export function chromeTabChromeWidth(flushLeft: boolean, active: boolean, closable: boolean): number {
  const feet = (flushLeft ? 0 : FOOT) + FOOT;
  const padding = TAB_PADDING_LEFT + TAB_PADDING_RIGHT;
  const iconAndGap = 14 + 4; // w-3.5 + gap-1
  const closeAndGap = active && closable ? 16 + 4 : 0; // w-4 + gap-1
  const buffer = 2; // prevents 1px subpixel rounding from triggering overflow fade
  return feet + padding + iconAndGap + closeAndGap + buffer;
}

/** Fallback single-line width estimate used before `OverflowText` reports its measured text width. */
export function estimateTabTitleWidth(title: string): number {
  return Math.ceil(title.length * 7.5 + 4);
}

export function ChromeTab(props: {
  panel: OpenWorkspacePanel;
  active: boolean;
  /** Flush with the pane's own left edge (no prefix before it), which it continues straight up. */
  first: boolean;
  width: number;
  /** Fixed inner width while entering/exiting so text never re-wraps or jitters during width animation. */
  contentWidth?: number;
  /** Animated transform/opacity style for the sliding active background plate. */
  activePlateStyle?: StyleProp<ViewStyle>;
  /** Animated opacity for the active tab's bottom corner feet during plate slide. */
  footOpacity?: AnimatedNode | number;
  /** Extra style for enter/exit opacity and scale on the tab slot. */
  slotStyle?: StyleProp<ViewStyle>;
  /** True while the tab is animating out after close. */
  exiting?: boolean;
  edgeFade?: TabEdgeFade | null;
  tabRef?: (ref: ViewRef) => void;
  onActiveReveal?: () => void;
  onNaturalTextWidth?: (width: number) => void;
  onClose?: () => void;
}) {
  const shell = useShell();
  const title = () => panelTitle(shell, props.panel);
  let rootRef: ViewRef | undefined;
  let laidOut = false;
  let pendingReveal = false;

  const revealSelf = () => {
    if (!rootRef || !laidOut) return;
    rootRef.reveal({ horizontal: "nearest", animated: false });
    props.onActiveReveal?.();
  };

  // Automatically scroll the active tab into full view (including both bottom feet).
  effect(() => {
    if (props.active) {
      pendingReveal = true;
      revealSelf();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (props.active) {
            pendingReveal = false;
            revealSelf();
          }
        });
      }
    } else {
      pendingReveal = false;
    }
  });

  const fade = () => props.edgeFade ?? null;
  const clipping = () => props.contentWidth != null;

  return (
    <View
      testID={`chrome-tab-${props.panel.panelId}`}
      accessibilityElementsHidden={props.exiting || undefined}
      ref={(node) => {
        rootRef = node;
        props.tabRef?.(node);
      }}
      onLayout={(event) => {
        const w = event.bounds.size.width;
        const firstLayout = !laidOut && w > 0;
        if (w > 0) laidOut = true;
        if ((firstLayout || pendingReveal) && props.active && !props.exiting) {
          pendingReveal = false;
          revealSelf();
        }
      }}
      class="relative shrink-0 flex-row items-center"
      style={[
        {
          height: designTokens("desktop").listRowMinHeight,
          width: props.width,
          minWidth: props.width,
          flexShrink: 0,
          ...(clipping() ? { overflow: "hidden" } : {}),
          ...(props.exiting ? { pointerEvents: "none" } : {}),
          ...(fade()?.maskImage ? { maskImage: fade()!.maskImage! } : {}),
        },
        props.slotStyle,
      ]}
      onAuxClick={(event) => {
        if (event.button === "middle" && !props.exiting) props.onClose?.();
      }}
    >
      <If when={props.active && !props.exiting}>
        <View
          testID={`chrome-tab-active-plate-${props.panel.panelId}`}
          class="absolute top-0 bottom-0 rounded-t-[10px] bg-background"
          style={[
            {
              left: props.first ? 0 : FOOT,
              right: FOOT,
              pointerEvents: "none",
            },
            props.activePlateStyle,
          ]}
        />
        <If when={!props.first}>
          <TabFoot side="left" opacity={props.footOpacity} />
        </If>
        <TabFoot side="right" opacity={props.footOpacity} />
      </If>
      <View
        testID={`chrome-tab-body-${props.panel.panelId}`}
        style={{
          marginLeft: props.first ? 0 : FOOT,
          marginRight: FOOT,
          paddingLeft: TAB_PADDING_LEFT,
          paddingRight: TAB_PADDING_RIGHT,
          ...(props.active ? {} : { height: designTokens("desktop").buttonHeight.md }),
          ...(props.contentWidth != null
            ? { width: Math.max(1, props.contentWidth - (props.first ? 0 : FOOT) - FOOT), flexShrink: 0 }
            : {}),
        }}
        class={`${props.contentWidth != null ? "shrink-0" : "min-w-0 flex-1"} flex-row items-center gap-1 ${
          props.active
            ? "h-full"
            : `mb-0.5 rounded-lg ${PANE_ROW.hover}`
        }`}
      >
        <View testID={`chrome-tab-icon-${props.panel.panelId}`} class="shrink-0">
          <TabIcon panel={props.panel} active={props.active} />
        </View>
        <OverflowText
          testID={`tab-title-${props.panel.panelId}`}
          text={title()}
          align="start"
          bare={!props.active}
          trigger="hover"
          class={`text-[13px] ${props.active ? "text-foreground" : "text-muted-foreground"}`}
          fadeWidth={18}
          surfaceToken="background"
          onNaturalWidth={props.onNaturalTextWidth}
        />
        <If when={props.onClose != null}>
          <BaseButton
            testID={`chrome-tab-close-${props.panel.panelId}`}
            accessibilityLabel={`Close ${title()}`}
            hitSlop={5}
            class={`h-4 w-4 shrink-0 items-center justify-center rounded-full hover:bg-foreground/12 ${
              // An inactive tab's title has the button's room until the pointer is on the tab.
              props.active ? "" : "hidden group-hover:flex"
            }`}
            onPress={() => props.onClose?.()}
          >
            <View testID={`chrome-tab-close-icon-${props.panel.panelId}`} class="shrink-0">
              <Icon
                icon={CloseIcon}
                size={Math.max(10, designTokens("desktop").iconSize.sm - 1)}
                tint={token("muted-foreground")}
              />
            </View>
          </BaseButton>
        </If>
      </View>
    </View>
  );
}
