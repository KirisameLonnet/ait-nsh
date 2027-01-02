// Display preferences: grouping, title source, metadata toggles and Host / Project / Label filters.

import { horizontalSizeClass, Scroll, signal, Text, token, View } from "nsh";

import { AitStoreContext, type AitStorePort, type SidebarDisplayPrefs } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  Checkbox,
  Icon,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ProjectIcon,
  SegmentedControl,
  SegmentedControlItem,
  Sheet,
  SheetContent,
  Switch,
} from "@/ui";

import { IconChevronLeft, IconChevronRight, IconSliders } from "./icons";
import { hasActiveFilters, projectFilterOptions, type ProjectFilterOption } from "./model";
import { ChoiceRow } from "./NewWorkspaceFlow";
import {
  detailedRows,
  effectiveLabels,
  setDetailedRows,
  setLabelManagerOpen,
  setRecoveryOpen,
} from "./state";

type Page = "main" | "filters";

type ToggleKey =
  | "showBranch"
  | "showProject"
  | "showHost"
  | "showPr"
  | "showChecks"
  | "showServices"
  | "showLabels";

const TOGGLES: readonly { key: ToggleKey; title: string }[] = [
  { key: "showBranch", title: "Branch" },
  { key: "showProject", title: "Project" },
  { key: "showHost", title: "Host" },
  { key: "showPr", title: "Pull request" },
  { key: "showChecks", title: "Checks" },
  { key: "showServices", title: "Services" },
  { key: "showLabels", title: "Labels" },
];

const TRAILING = [
  { key: "diff", title: "Diff stats" },
  { key: "timestamp", title: "Last activity" },
] as const;

export function DisplayPrefsMenu() {
  const store = AitStoreContext();
  const open = signal(false);
  const variant = () => (hasActiveFilters(store.sidebarPrefs()) ? "secondary" : "ghost");

  return (
    <If
      when={horizontalSizeClass() === "compact"}
      else={
        <Popover open={open()} onOpenChange={(next) => open.set(next)}>
          <PopoverTrigger
            size="sm"
            icon={IconSliders}
            variant={variant()}
            accessibilityLabel="Display options"
          />
          <PopoverContent scrollable={false} width={264}>
            <PrefsPanel store={store} />
          </PopoverContent>
        </Popover>
      }
    >
      <IconButton
        size="md"
        icon={IconSliders}
        variant={variant()}
        accessibilityLabel="Display options"
        onPress={() => open.set(true)}
      />
      <Sheet open={open()} onOpenChange={(next) => open.set(next)}>
        <SheetContent side="bottom">
          <View class="px-5 pb-6">
            <PrefsPanel store={store} />
          </View>
        </SheetContent>
      </Sheet>
    </If>
  );
}

function PrefsPanel(props: { store: AitStorePort }) {
  const page = signal<Page>("main");
  const prefs = () => props.store.sidebarPrefs();
  const update = (patch: Partial<SidebarDisplayPrefs>) => props.store.updateSidebarPrefs(patch);

  return (
    <Scroll class="max-h-[440px]">
      <If
        when={page() === "main"}
        else={<FiltersPage store={props.store} onBack={() => page.set("main")} />}
      >
        <View class="gap-3">
          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">Group by</Text>
            <SegmentedControl
              fill
              size="sm"
              value={prefs().groupMode}
              onValueChange={(value) => update({ groupMode: value === "status" ? "status" : "project" })}
            >
              <SegmentedControlItem value="project">Project</SegmentedControlItem>
              <SegmentedControlItem value="status">Status</SegmentedControlItem>
            </SegmentedControl>
          </View>
          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">Title</Text>
            <SegmentedControl
              fill
              size="sm"
              value={prefs().titleSource}
              onValueChange={(value) => update({ titleSource: value === "branch" ? "branch" : "title" })}
            >
              <SegmentedControlItem value="title">Name</SegmentedControlItem>
              <SegmentedControlItem value="branch">Branch</SegmentedControlItem>
            </SegmentedControl>
          </View>
          <View class="gap-1.5">
            <Text class="text-xs text-muted-foreground">Show</Text>
            <Each of={TRAILING} key={(t) => t.key}>
              {(choice) => (
                <Switch
                  size="sm"
                  checked={(prefs().trailing ?? "diff") === choice().key}
                  onCheckedChange={(checked) => update({ trailing: checked ? choice().key : "none" })}
                >
                  {choice().title}
                </Switch>
              )}
            </Each>
          </View>
          <Switch size="sm" checked={detailedRows()} onCheckedChange={setDetailedRows}>
            Details on every row
          </Switch>
          <View class="gap-1.5">
            <Text class="text-xs text-muted-foreground">Details include</Text>
            <Each of={TOGGLES} key={(t) => t.key}>
              {(toggle) => (
                <Switch
                  size="sm"
                  checked={prefs()[toggle().key]}
                  onCheckedChange={(checked) => update({ [toggle().key]: checked })}
                >
                  {toggle().title}
                </Switch>
              )}
            </Each>
          </View>
          <View
            role="button"
            onPress={() => page.set("filters")}
            class={
              isMobileLayout()
                ? "min-h-[48px] flex-row items-center justify-between rounded-xl px-3 py-2.5 hover:bg-foreground/6 active:bg-foreground/16"
                : "flex-row items-center justify-between rounded-md px-2 py-1.5 hover:bg-foreground/6"
            }
          >
            <Text class="text-sm text-foreground">
              {hasActiveFilters(prefs()) ? "Filters (active)" : "Filters"}
            </Text>
            <Icon icon={IconChevronRight} size={14} tint={token("muted-foreground")} />
          </View>
          <Button size="sm" variant="ghost" onPress={() => setRecoveryOpen(true)}>
            Archived workspaces…
          </Button>
        </View>
      </If>
    </Scroll>
  );
}

function FiltersPage(props: { store: AitStorePort; onBack: () => void }) {
  const prefs = () => props.store.sidebarPrefs();
  const update = (patch: Partial<SidebarDisplayPrefs>) => props.store.updateSidebarPrefs(patch);
  const projectOptions = () => {
    const host = prefs().hostFilterId;
    return projectFilterOptions(props.store.projects(host === "all" ? undefined : host));
  };
  const hostHint = (option: ProjectFilterOption) => {
    if (props.store.hosts().length <= 1 || prefs().hostFilterId !== "all") return undefined;
    const names = option.copies
      .map((copy) => props.store.hosts().find((h) => h.id === copy.serverId)?.name)
      .filter((name): name is string => Boolean(name));
    return names.length > 0 ? names.join(" · ") : undefined;
  };
  const isProjectSelected = (option: ProjectFilterOption) => {
    const active = prefs().projectFilterId;
    if (active === option.id) return true;
    return option.copies.length === 1 && active === option.project.id;
  };
  const toggleLabel = (id: string) => {
    const ids = prefs().labelFilterIds;
    update({ labelFilterIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
  };

  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-1">
        <IconButton
          size="sm"
          icon={IconChevronLeft}
          accessibilityLabel="Back"
          onPress={() => props.onBack()}
        />
        <Text class="text-sm font-medium text-foreground">Filters</Text>
      </View>

      <Text class="text-xs text-muted-foreground">Host</Text>
      <View>
        <ChoiceRow
          title="All hosts"
          selected={prefs().hostFilterId === "all"}
          onPress={() => update({ hostFilterId: "all" })}
        />
        <Each of={props.store.hosts()} key={(h) => h.id}>
          {(host) => (
            <ChoiceRow
              title={host().name}
              selected={prefs().hostFilterId === host().id}
              onPress={() => update({ hostFilterId: host().id, projectFilterId: "all" })}
            />
          )}
        </Each>
      </View>

      <Text class="text-xs text-muted-foreground">Project</Text>
      <View>
        <ChoiceRow
          title="All projects"
          selected={prefs().projectFilterId === "all"}
          onPress={() => update({ projectFilterId: "all" })}
        />
        <Each of={projectOptions()} key={(option) => option.id}>
          {(option) => (
            <ChoiceRow
              title={option().title}
              hint={hostHint(option())}
              leading={
                <ProjectIcon
                  serverId={option().project.serverId}
                  projectId={option().project.id}
                  name={option().title}
                  rootPath={option().project.rootPath}
                  iconRevision={option().project.iconRevision}
                  customIconRevision={option().project.customIconRevision}
                  copies={option().copies.map((copy) => ({
                    serverId: copy.serverId,
                    projectId: copy.id,
                    rootPath: copy.rootPath,
                    iconRevision: copy.iconRevision,
                    customIconRevision: copy.customIconRevision,
                  }))}
                  size={16}
                />
              }
              selected={isProjectSelected(option())}
              onPress={() => update({ projectFilterId: option().id })}
            />
          )}
        </Each>
      </View>

      <Text class="text-xs text-muted-foreground">Labels</Text>
      <View class="gap-1.5">
        <Each of={effectiveLabels(props.store)} key={(l) => l.id}>
          {(label) => (
            <Checkbox
              checked={prefs().labelFilterIds.includes(label().id)}
              onCheckedChange={() => toggleLabel(label().id)}
            >
              {label().name}
            </Checkbox>
          )}
        </Each>
        <Checkbox
          checked={prefs().includeUnlabelled}
          onCheckedChange={(checked) => update({ includeUnlabelled: checked === true })}
        >
          Unlabelled
        </Checkbox>
      </View>
      <Button
        size="sm"
        variant="ghost"
        onPress={() =>
          setLabelManagerOpen(
            true,
            prefs().hostFilterId !== "all"
              ? prefs().hostFilterId
              : (props.store.activeServerId() ?? props.store.hosts()[0]?.id),
          )
        }
      >
        Manage labels…
      </Button>
    </View>
  );
}
