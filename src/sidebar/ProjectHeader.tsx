// A project's section header: fold, "new workspace here" and the project menu.

import { platform, Text, token, View } from "nsh";
import { isAvailable as desktopAvailable, openPath } from "nsh/desktop";

import { AitStoreContext, type ProjectDescriptor } from "@/contracts";
import { isGuestHost } from "@/hosts";
import { openProjectSettings } from "@/settings";
import { openShareSheet } from "@/sharing";
import { isMobileLayout } from "@/theme";
import { AnimatedChevron, Icon, IconButton, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, toast } from "@/ui";

import { IconChevronRight, IconEllipsis, IconPin, IconPlus } from "./icons";
import {
  openNewWorkspace,
  pinnedProjects,
  setRemoveProjectTarget,
  toggleProjectPin,
  toggleSection,
} from "./state";

export function ProjectHeader(props: {
  sectionKey: string;
  title: string;
  project: ProjectDescriptor;
  /** It groups super workspaces: nothing to pin, open or remove. */
  grouping: boolean;
  collapsed: boolean;
  count: number;
}) {
  const store = AitStoreContext();
  const pinned = () => pinnedProjects().has(props.sectionKey);
  const host = () => (store.allHosts?.() ?? store.hosts()).find((h) => h.id === props.project.serverId);
  const local = () => host()?.isLocal === true;
  const canShare = () => !isGuestHost(host());
  const canRemove = () =>
    store.hostSnapshot(props.project.serverId)?.features.projectRemove === true;

  const openFolder = () => {
    void openPath(props.project.rootPath).catch((error: unknown) => {
      toast.error("Couldn't open folder", {
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };

  return (
    <View
      class={
        isMobileLayout()
          ? "group mx-3 flex-row items-center gap-2 pt-5 pb-1 pr-1"
          : "group mx-2 flex-row items-center gap-1 pt-3.5 pb-0.5 pr-1"
      }
    >
      <View
        role="button"
        accessibilityState={{ expanded: !props.collapsed }}
        onPress={() => toggleSection(props.sectionKey)}
        class={
          isMobileLayout()
            ? "min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2.5 rounded-xl px-3 py-2 hover:bg-ait-hover active:bg-ait-hover"
            : "min-h-[28px] min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-2.5 py-1 hover:bg-ait-hover"
        }
      >
        <AnimatedChevron
          expanded={!props.collapsed}
          icon={IconChevronRight}
          size={isMobileLayout() ? 14 : 12}
          tint={token("muted-foreground")}
        />
        <Text class="truncate min-w-0 flex-1 text-xs font-medium text-muted-foreground">
          {props.title}
        </Text>
        <If when={pinned()}>
          <Icon icon={IconPin} size={11} tint={token("muted-foreground")} />
        </If>
        <If when={props.collapsed}>
          <Text class="text-xs text-muted-foreground">{props.count}</Text>
        </If>
      </View>
      <If when={!props.grouping}>
        <View
          class={isMobileLayout() ? "flex-row items-center gap-1.5" : "flex-row items-center gap-1"}
          classList={{ "opacity-0 group-hover:opacity-100": platform.desktop && !isMobileLayout() }}
        >
          <IconButton
            size={isMobileLayout() ? "md" : "sm"}
            icon={IconPlus}
            accessibilityLabel={`Create a new workspace for ${props.title}`}
            onPress={() =>
              openNewWorkspace({ serverId: props.project.serverId, projectId: props.project.id })
            }
          />
          <Menu>
            <MenuTrigger
              variant="ghost"
              size={isMobileLayout() ? "md" : "sm"}
              icon={IconEllipsis}
              accessibilityLabel={`Project actions for ${props.title}`}
            />
            <MenuContent align="end">
              <MenuItem
                onSelect={() =>
                  openNewWorkspace({ serverId: props.project.serverId, projectId: props.project.id })
                }
              >
                New workspace
              </MenuItem>
              <MenuItem onSelect={() => toggleProjectPin(props.sectionKey)}>
                {pinned() ? "Unpin" : "Pin to top"}
              </MenuItem>
              <MenuItem
                onSelect={() =>
                  openProjectSettings(store, props.project.serverId, props.project.id)
                }
              >
                Open project settings
              </MenuItem>
              <If when={canShare()}>
                <MenuItem
                  onSelect={() =>
                    openShareSheet({
                      serverId: props.project.serverId,
                      resourceKind: "project",
                      resourceKey: props.project.id,
                      displayName: props.project.name,
                    })
                  }
                >
                  Share…
                </MenuItem>
              </If>
              <If when={desktopAvailable && local() && props.project.rootPath}>
                <MenuItem onSelect={openFolder}>Open in file manager</MenuItem>
              </If>
              <MenuSeparator />
              <MenuItem
                destructive
                disabled={!canRemove()}
                onSelect={() => setRemoveProjectTarget(props.project)}
              >
                Remove project
              </MenuItem>
            </MenuContent>
          </Menu>
        </View>
      </If>
    </View>
  );
}
