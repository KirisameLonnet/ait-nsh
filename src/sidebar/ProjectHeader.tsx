// A project's section header: fold, "new workspace here" and the project menu.

import { platform, signal, Text, token, View } from "nsh";
import { isAvailable as desktopAvailable, openPath } from "nsh/desktop";

import { AitStoreContext, type ProjectDescriptor } from "@/contracts";
import { isGuestHost, mayWrite } from "@/hosts";
import { openProjectSettings } from "@/settings";
import { openShareSheet } from "@/sharing";
import { isMobileLayout, PANE_ROW } from "@/theme";
import {
  AnimatedChevron,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  FolderOpenIcon,
  Icon,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  OverflowText,
  PinIcon,
  PinOffIcon,
  ProjectIcon,
  SettingsIcon,
  Share2Icon,
  Trash2Icon,
  toast,
} from "@/ui";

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
  /** Every Host's copy of it, when there is more than one. */
  copies?: readonly ProjectDescriptor[];
  /** It groups super workspaces: nothing to pin, open or remove. */
  grouping: boolean;
  collapsed: boolean;
  count: number;
}) {
  const store = AitStoreContext();
  const hovered = signal(false);
  const pinned = () => pinnedProjects().has(props.sectionKey);
  const mayCreate = () => mayWrite(store, props.project, "workspace.create.request");
  const showHoverChevron = () =>
    !props.grouping && platform.desktop && !isMobileLayout() && hovered();

  const foldContent = () => (
    <View
      class={
        isMobileLayout()
          ? `min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2.5 rounded-xl px-3 py-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
          : `min-h-[28px] min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-2.5 py-1 ${PANE_ROW.hover}`
      }
    >
      <View
        class="shrink-0 items-center justify-center"
        style={{ width: isMobileLayout() ? 18 : 16, height: 20 }}
      >
        <If
          when={props.grouping || showHoverChevron()}
          else={
            <ProjectIcon
              serverId={props.project.serverId}
              projectId={props.project.id}
              name={props.title}
              rootPath={props.project.rootPath}
              iconRevision={props.project.iconRevision}
              customIconRevision={props.project.customIconRevision}
              copies={props.copies?.map((copy) => ({
                serverId: copy.serverId,
                projectId: copy.id,
                rootPath: copy.rootPath,
                iconRevision: copy.iconRevision,
                customIconRevision: copy.customIconRevision,
              }))}
              size={isMobileLayout() ? 18 : 16}
            />
          }
        >
          <AnimatedChevron
            expanded={!props.collapsed}
            icon={IconChevronRight}
            size={isMobileLayout() ? 14 : 12}
            tint={token("muted-foreground")}
          />
        </If>
      </View>
      <OverflowText
        text={props.title}
        align="start"
        trigger="hover"
        class="text-xs font-medium text-muted-foreground"
        fadeWidth={14}
        surfaceToken="ait-sidebar"
      />
      <If when={pinned()}>
        <Icon icon={IconPin} size={11} tint={token("muted-foreground")} />
      </If>
      <If when={props.collapsed}>
        <Text class="text-xs text-muted-foreground">{props.count}</Text>
      </If>
    </View>
  );
  const fold = () => (
    <View
      role="button"
      accessibilityState={{ expanded: !props.collapsed }}
      onPress={() => toggleSection(props.sectionKey)}
      class="min-w-0 flex-1"
    >
      {foldContent()}
    </View>
  );

  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      class={
        isMobileLayout()
          ? "group mx-3 flex-row items-center gap-2 pt-5 pb-1 pr-1"
          : "group mx-2 flex-row items-center gap-1 pt-3.5 pb-0.5 pr-1"
      }
    >
      <If when={isMobileLayout() && !props.grouping} else={fold()}>
        <ContextMenu>
          <ContextMenuTrigger class="min-w-0 flex-1" onPress={() => toggleSection(props.sectionKey)}>
            {foldContent()}
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ProjectMenuItems {...props} />
          </ContextMenuContent>
        </ContextMenu>
      </If>
      <If when={!props.grouping}>
        <View
          class={isMobileLayout() ? "flex-row items-center gap-1.5" : "flex-row items-center gap-1"}
          classList={{ "opacity-0 group-hover:opacity-100": platform.desktop && !isMobileLayout() }}
        >
          <If when={mayCreate()}>
            <IconButton
              size={isMobileLayout() ? "md" : "sm"}
              icon={IconPlus}
              accessibilityLabel={`Create a new workspace for ${props.title}`}
              onPress={() =>
                openNewWorkspace({ serverId: props.project.serverId, projectId: props.project.id })
              }
            />
          </If>
          <If when={!isMobileLayout()}>
          <Menu>
            <MenuTrigger
              variant="ghost"
              size={isMobileLayout() ? "md" : "sm"}
              icon={IconEllipsis}
              accessibilityLabel={`Project actions for ${props.title}`}
            />
            <MenuContent align="end">
              <ProjectMenuItems {...props} />
            </MenuContent>
          </Menu>
          </If>
        </View>
      </If>
    </View>
  );
}

/** Project actions, shared by the `⋯` menu (pointer) and the long-press menu (phone). */
function ProjectMenuItems(props: {
  sectionKey: string;
  title: string;
  project: ProjectDescriptor;
  /** Every Host's copy of it, when there is more than one. */
  copies?: readonly ProjectDescriptor[];
  grouping: boolean;
  collapsed: boolean;
  count: number;
}) {
  const store = AitStoreContext();
  const pinned = () => pinnedProjects().has(props.sectionKey);
  const host = () => (store.allHosts?.() ?? store.hosts()).find((h) => h.id === props.project.serverId);
  const local = () => host()?.isLocal === true;
  /** Each Host's copy is removed on its own: files and workspaces differ between them. */
  const removable = () =>
    (props.copies ?? [props.project]).filter((one) => mayWrite(store, one, "project.remove.request"));
  const hostName = (id: string) =>
    (store.allHosts?.() ?? store.hosts()).find((h) => h.id === id)?.name ?? "host";
  const openFolder = () => {
    void openPath(props.project.rootPath).catch((error: unknown) => {
      toast.error("Couldn't open folder", {
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };
  return (
    <>
      <MenuItem
        icon={pinned() ? PinOffIcon : PinIcon}
        onSelect={() => toggleProjectPin(props.sectionKey)}
      >
        {pinned() ? "Unpin" : "Pin to top"}
      </MenuItem>
      <MenuItem
        icon={SettingsIcon}
        onSelect={() =>
          openProjectSettings(store, props.project.serverId, props.project.id)
        }
      >
        Open project settings
      </MenuItem>
      <If when={!isGuestHost(host())}>
        <MenuItem
          icon={Share2Icon}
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
        <MenuItem icon={FolderOpenIcon} onSelect={openFolder}>
          Open in file manager
        </MenuItem>
      </If>
      <Each of={removable()} key={(one) => `${one.serverId}:${one.id}`}>
        {(one) => (
          <MenuItem
            icon={Trash2Icon}
            disabled={store.hostSnapshot(one().serverId)?.features.projectRemove !== true}
            onSelect={() => setRemoveProjectTarget(one())}
          >
            {props.copies ? `Remove from ${hostName(one().serverId)}` : "Remove project"}
          </MenuItem>
        )}
      </Each>
    </>
  );
}
