// The workspace / worktree tree: a virtualized list of sections and rows.

import { cleanup, computed, type JSX, List, platform, type ScrollEvent, signal, Text, token, untracked, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { isMobileLayout, PANE_ROW, SURFACE_TIER } from "@/theme";
import { ActionCluster, AnimatedChevron, Button, IconButton, ItemGroup, ScrollEdgeFade, scrollEdgeMask } from "@/ui";

import { DisplayPrefsMenu } from "./DisplayPrefsMenu";
import { IconChevronRight, IconPlus } from "./icons";
import {
  flattenSections,
  hasActiveFilters,
  PROJECT_PAGE,
  type SidebarRow,
  STATUS_TITLES,
} from "./model";
import { ProjectHeader } from "./ProjectHeader";
import { SidebarFooter, SidebarNavRows } from "./SidebarNav";
import {
  collapsedSections,
  reorderPinned,
  restoreSidebarState,
  sectionLimits,
  setImportSessionTarget,
  setNewProjectOpen,
  setSectionLimit,
  sidebarSections,
  toggleSection,
} from "./state";
import { WorkspaceRow } from "./WorkspaceRow";

export interface LeftSidebarProps {
  /** Called after a workspace is chosen (the compact shell closes its drawer). */
  readonly onNavigate?: () => void;
  readonly class?: string;
  /**
   * The desktop column's title bar. With it the list runs from the window's top to its bottom,
   * and the title bar and the footer float over it.
   */
  readonly titleBar?: () => JSX.Element;
}

/** The title bar's height (`nsh.json` `window.titleBar.height`). */
const TITLE_BAR_HEIGHT = 44;

const BADGE_CLASS = {
  needs_input: "bg-warning",
  failed: "bg-destructive",
  running: "bg-info",
  attention: "bg-primary",
  done: "bg-muted",
} as const;

export function LeftSidebar(props: LeftSidebarProps) {
  const store = AitStoreContext();
  restoreSidebarState();
  const floating = untracked(() => props.titleBar !== undefined);
  const footerHeight = signal(48);
  const listHeight = signal(0);
  // A side that is scrolled to its end has nothing passing under its chrome.
  const atTop = signal(true);
  const atBottom = signal(false);
  const onScroll = (event: ScrollEvent) => {
    atTop.set(event.offset.y <= 1);
    atBottom.set(event.offset.y + event.size.height >= event.contentSize.height - 1);
  };

  const now = signal(Date.now());
  const clock = setInterval(() => now.set(Date.now()), 60_000);
  cleanup(() => clearInterval(clock));

  const rows = computed(() =>
    flattenSections(sidebarSections(store), collapsedSections(), sectionLimits(), {
      groupPinned: !platform.desktop,
    }),
  );
  const filtered = () => hasActiveFilters(store.sidebarPrefs());
  const clearFilters = () =>
    store.updateSidebarPrefs({
      hostFilterId: "all",
      projectFilterId: "all",
      labelFilterIds: [],
      includeUnlabelled: true,
    });
  const showMore = (row: Extract<SidebarRow, { type: "more" }>) => {
    if (row.expanded) {
      setSectionLimit(row.sectionKey, null);
      return;
    }
    const section = sidebarSections(store).find((one) => one.key === row.sectionKey);
    if (!section) return;
    const current = sectionLimits().get(row.sectionKey) ?? PROJECT_PAGE.initial;
    setSectionLimit(
      row.sectionKey,
      section.kind === "project" ? current + PROJECT_PAGE.step : section.workspaces.length,
    );
  };

  // An empty list from a Host that did not answer is not an empty Host.
  const hostNotice = () => {
    const status = store.hostSnapshot(store.activeServerId() ?? "")?.status;
    if (status === "connecting" || status === "idle") return "Connecting to the host…";
    if (status === "offline") return "Host offline.";
    if (status === "error") return store.hostSnapshot(store.activeServerId() ?? "")?.errorMessage ?? "Host error.";
    return undefined;
  };

  const intro = () => (
    <View>
      <SidebarNavRows onNavigate={props.onNavigate} />
      <View
        class={
          isMobileLayout()
            ? "flex-row items-center gap-2 px-4 pt-4 pb-2"
            : "flex-row items-center gap-1 px-3 pt-3 pb-1"
        }
      >
        <Text class="flex-1 px-1.5 text-xs font-medium text-muted-foreground">Workspaces</Text>
        <ActionCluster>
          <DisplayPrefsMenu />
          <IconButton
            size={isMobileLayout() ? "md" : "sm"}
            icon={IconPlus}
            accessibilityLabel="Add project"
            onPress={() => setNewProjectOpen(true)}
          />
        </ActionCluster>
      </View>
    </View>
  );

  return (
    <View class={`relative min-h-0 flex-1 ${props.class ?? ""}`}>
      <If when={!floating}>{intro()}</If>
      <View
        class="relative min-h-0 flex-1"
        onLayout={(event) => listHeight.set(Math.round(event.bounds.size.height))}
      >
        <View
          class="min-h-0 flex-1"
          style={
            floating
              ? {
                  maskImage: scrollEdgeMask(
                    listHeight(),
                    atTop() ? 0 : TITLE_BAR_HEIGHT,
                    atBottom() ? 0 : footerHeight(),
                  ),
                }
              : undefined
          }
        >
        <List
          class="flex-1"
          each={rows()}
          keyExtractor={(row: SidebarRow) => row.key}
          header={floating ? intro() : undefined}
          onScroll={onScroll}
          // The system's own thin indicator, kept out from under the floating chrome.
          scrollbar
          scrollbarInset={floating ? { top: TITLE_BAR_HEIGHT, bottom: footerHeight() } : undefined}
          contentStyle={
            floating
              ? { paddingTop: TITLE_BAR_HEIGHT, paddingBottom: footerHeight() + 8 }
              : isMobileLayout()
                ? { paddingTop: 4, paddingBottom: 20 }
                : undefined
          }
        empty={
          <View class="items-center gap-2 px-4 py-8">
            <If
              when={hostNotice()}
              else={
                <If
                  when={filtered()}
                  else={
                    <>
                      <Text class="text-sm font-medium text-foreground">No projects yet</Text>
                      <Text class="text-xs text-muted-foreground">Add a project to get started</Text>
                      <Button
                        size={isMobileLayout() ? "md" : "sm"}
                        pill={isMobileLayout()}
                        variant="secondary"
                        onPress={() => setNewProjectOpen(true)}
                      >
                        Add project
                      </Button>
                      <Button
                        size={isMobileLayout() ? "md" : "sm"}
                        variant="ghost"
                        onPress={() =>
                          setImportSessionTarget({ serverId: store.activeServerId() ?? undefined })
                        }
                      >
                        Import session
                      </Button>
                    </>
                  }
                >
                  <Text class="text-sm font-medium text-foreground">No workspaces match</Text>
                  <Text class="text-center text-xs text-muted-foreground">
                    Change or clear the sidebar filters to see workspaces.
                  </Text>
                  <Button
                    size={isMobileLayout() ? "md" : "sm"}
                    variant="ghost"
                    onPress={clearFilters}
                  >
                    Clear filters
                  </Button>
                </If>
              }
            >
              {(notice) => <Text class="text-sm text-muted-foreground">{notice()}</Text>}
            </If>
          </View>
        }
      >
        {(item: () => SidebarRow) => {
          // Cells are recycled, so one cell can turn from a header into a row and back.
          const projectHeader = () => {
            const row = item();
            return row.type === "section" && row.section.kind === "project" ? row : null;
          };
          const header = () => {
            const row = item();
            return row.type === "section" && row.section.kind !== "project" ? row : null;
          };
          const pinnedGroup = () => {
            const row = item();
            return row.type === "pinned-group" ? row : null;
          };
          const more = () => {
            const row = item();
            return row.type === "more" ? row : null;
          };
          const workspace = () => {
            const row = item();
            return row.type === "workspace" ? row.workspace : null;
          };
          return (
            <View>
              <If when={projectHeader()}>
                {(row) => (
                  <ProjectHeader
                    sectionKey={row().section.key}
                    title={row().section.title}
                    project={row().section.project!}
                    grouping={
                      row().section.project?.superGroup === true ||
                      row().section.workspaces.some((ws) => ws.isolation === "super-workspace")
                    }
                    collapsed={row().collapsed}
                    count={row().section.workspaces.length}
                  />
                )}
              </If>
              <If when={header()}>
                {(row) => (
                  <View
                    role="button"
                    accessibilityState={{ expanded: !row().collapsed }}
                    onPress={() => toggleSection(row().section.key)}
                    class={
                      isMobileLayout()
                        ? `mx-3 min-h-[40px] flex-row items-center gap-2 rounded-xl px-3 pt-5 pb-2 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
                        : `mx-2 min-h-[28px] flex-row items-center gap-2 rounded-lg px-2.5 pt-3.5 pb-1 ${PANE_ROW.hover}`
                    }
                  >
                    <AnimatedChevron
                      expanded={!row().collapsed}
                      icon={IconChevronRight}
                      size={12}
                      tint={token("muted-foreground")}
                    />
                    <Text class="truncate flex-1 text-xs font-medium text-muted-foreground">
                      {row().section.title}
                    </Text>
                    <If when={row().badge}>
                      {(badge) => (
                        <View
                          accessible
                          accessibilityLabel={STATUS_TITLES[badge()]}
                          class={`size-1.5 rounded-full ${BADGE_CLASS[badge()]}`}
                        />
                      )}
                    </If>
                    <If when={row().collapsed}>
                      <Text class="text-xs text-muted-foreground">
                        {row().section.workspaces.length}
                      </Text>
                    </If>
                  </View>
                )}
              </If>
              <If when={workspace()}>
                {(ws) => (
                  <WorkspaceRow workspace={ws()} now={now()} onSelected={props.onNavigate} />
                )}
              </If>
              <If when={pinnedGroup()}>
                {(row) => (
                  <ItemGroup onReorder={(event) => reorderPinned(row().all, event.from, event.to)}>
                    <Each of={row().workspaces} key={(ws) => ws.id}>
                      {(ws) => (
                        <WorkspaceRow
                          reorderable
                          pinnedList={row().all}
                          workspace={ws()}
                          now={now()}
                          onSelected={props.onNavigate}
                        />
                      )}
                    </Each>
                  </ItemGroup>
                )}
              </If>
              <If when={more()}>
                {(row) => (
                  <View
                    role="button"
                    onPress={() => showMore(row())}
                    class={
                      isMobileLayout()
                        ? `mx-3 min-h-[44px] justify-center rounded-xl px-4 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`
                        : `mx-2 rounded-md px-8 py-2 ${PANE_ROW.hover}`
                    }
                  >
                    <Text class="text-xs text-muted-foreground">
                      {row().expanded ? "Show less" : "Show more"}
                    </Text>
                  </View>
                )}
              </If>
            </View>
          );
        }}
      </List>
        </View>
        <If when={isMobileLayout()}>
          <ScrollEdgeFade edge="top" surfaceToken={SURFACE_TIER === "flat-crisp" ? "ait-sidebar" : "background"} />
          <ScrollEdgeFade edge="bottom" surfaceToken={SURFACE_TIER === "flat-crisp" ? "ait-sidebar" : "background"} />
        </If>
        <If when={floating && !atTop()}>
          <ScrollEdgeFade edge="top" floating bare inset={TITLE_BAR_HEIGHT} />
        </If>
        <If when={floating && !atBottom()}>
          <ScrollEdgeFade edge="bottom" floating bare inset={footerHeight()} />
        </If>
      </View>
      <View
        class={floating ? "absolute right-0 bottom-0 left-0" : ""}
        style={{ zIndex: 20 }}
        onLayout={(event) => footerHeight.set(Math.round(event.bounds.size.height))}
      >
        <SidebarFooter />
      </View>
      <If when={floating}>
        <View class="absolute top-0 right-0 left-0" style={{ zIndex: 20 }}>
          {props.titleBar?.()}
        </View>
      </If>
    </View>
  );
}
