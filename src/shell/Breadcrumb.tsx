// Where the person is, at the window's upper left corner: `Settings › Appearance`, a page's name,
// or the project and the workspace.

import { token, View } from "nsh";

import type { AitStorePort } from "@/contracts";
import { settingsSection } from "@/settings";
import { newWorkspaceOpen } from "@/sidebar";
import { ChevronRightIcon, Icon, OverflowText, tooltipBubble } from "@/ui";

import type { ShellActions } from "./actions";
import { appPanel } from "./AppPanel";
import { panelTitle } from "./PanelHost";

/** The path to the page on screen, outermost first; the app's name while there is none. */
export function pagePath(shell: ShellActions): readonly string[] {
  const store: AitStorePort = shell.store;
  if (store.settingsRoute() != null) return ["Settings", settingsSection(store).label];
  if (newWorkspaceOpen()) return ["New workspace"];
  const page = appPanel(store);
  if (page) return [panelTitle(shell, page)];
  const workspace = store.activeWorkspace();
  if (!workspace) return ["Ait"];
  return [workspace.projectName, workspace.title].filter(Boolean);
}

/** An outer part keeps its name up to this width; the last part gives way instead. */
const OUTER_MAX_WIDTH = 80;

/** The last part shrinks as the room does: a short project name never loses a letter to it. */
export function Breadcrumb(props: { path: readonly string[]; maxWidth?: number }) {
  const last = () => props.path.length - 1;
  return (
    <View
      role="text"
      accessible
      accessibilityLabel={props.path.join(", ")}
      tooltip={tooltipBubble(props.path.join(" › "))}
      class="min-w-0 shrink flex-row items-center gap-1 pl-1"
      style={props.maxWidth ? { maxWidth: props.maxWidth } : undefined}
    >
      <Each of={props.path} key={(_, index) => index}>
        {(part, index) => (
          <View
            class="min-w-0 flex-row items-center gap-1"
            style={index() === last() ? { flexShrink: 1 } : { flexShrink: 0, maxWidth: OUTER_MAX_WIDTH }}
          >
            <If when={index() > 0}>
              <Icon icon={ChevronRightIcon} size={12} tint={token("muted-foreground")} />
            </If>
            <OverflowText
              text={part()}
              align="start"
              shrink
              trigger="hover"
              surfaceToken="ait-sidebar"
              fadeWidth={14}
              class={`text-sm ${
                index() === last() ? "font-medium text-foreground" : "text-muted-foreground"
              }`}
            />
          </View>
        )}
      </Each>
    </View>
  );
}
