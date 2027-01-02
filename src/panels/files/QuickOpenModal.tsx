// The command center: the active workspace's files, workspaces, agents and registered commands, or
// only files ("search files"). Mount it once in the app shell; `shell/commands.ts` binds its keys.
import { computed, platform, resource, signal, Text, View } from "nsh";

import { AitStoreContext, CommandRegistryContext, DaemonClientContext, resolvePreferredZone } from "@/contracts";
import { Command, type CommandEntry, type CommandItem, CommandRow, Dialog, DialogContent, FileTypeIcon, ProjectIcon } from "@/ui";

import { baseName, dirName } from "./path";

export const QUICK_OPEN_COMMAND_ID = "files.quickOpen";
export const SEARCH_FILES_COMMAND_ID = "files.search";

export type QuickOpenScope = "all" | "files";

const openSig = signal(false);
const scopeSig = signal<QuickOpenScope>("all");
const querySig = signal("");

export const quickOpenOpen = () => openSig();

export function openQuickOpen(scope: QuickOpenScope = "all"): void {
  querySig.set("");
  scopeSig.set(scope);
  openSig.set(true);
}

export function toggleQuickOpen(scope: QuickOpenScope = "all"): void {
  if (openSig() && scopeSig() === scope) openSig.set(false);
  else openQuickOpen(scope);
}

const MAX_FILES = 50;

export function QuickOpenModal() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const registry = CommandRegistryContext();
  const query = querySig;

  const files = resource(
    () => {
      const workspaceId = store.activeWorkspaceId();
      return openSig() && workspaceId && query().trim() ? `${workspaceId}\n${query().trim()}` : null;
    },
    async (key) => {
      const [workspaceId, text] = key.split("\n");
      return daemon.suggestPaths(workspaceId, text, { includeFiles: true, includeDirectories: false });
    },
  );

  const items = computed<CommandItem[]>(() => {
    const text = query().trim().toLowerCase();
    const matches = (label: string) => label.toLowerCase().includes(text);
    const list: CommandItem[] = [];
    if (text) {
      for (const path of (files() ?? []).slice(0, MAX_FILES)) {
        const dir = dirName(path);
        list.push({ id: `file:${path}`, label: dir ? `${baseName(path)} — ${dir}` : baseName(path), group: "Files" });
      }
    }
    for (const workspace of scopeSig() === "files" ? [] : store.workspaces()) {
      if (!workspace.archived && matches(workspace.title)) {
        list.push({ id: `workspace:${workspace.id}`, label: workspace.title, group: "Workspaces" });
      }
    }
    const current = store.activeWorkspaceId();
    for (const agent of current && scopeSig() === "all" ? store.agentsForWorkspace(current) : []) {
      if (matches(agent.title)) list.push({ id: `agent:${agent.id}`, label: agent.title, group: "Agents" });
    }
    for (const command of scopeSig() === "all" ? registry.search(text) : []) {
      if (command.id === QUICK_OPEN_COMMAND_ID) continue;
      list.push({
        id: `command:${command.id}`,
        label: command.title,
        group: "Commands",
        shortcut: registry.shortcutFor(command.id),
      });
    }
    return list;
  });

  const choose = (id: string) => {
    openSig.set(false);
    const at = id.indexOf(":");
    const kind = id.slice(0, at);
    const value = id.slice(at + 1);
    if (kind === "file") {
      const target = { kind: "file", path: value } as const;
      store.openWorkspaceTarget(target, resolvePreferredZone(store.settings(), target) ?? "center");
    }
    if (kind === "agent") {
      const target = { kind: "agent", agentId: value } as const;
      store.openWorkspaceTarget(target, resolvePreferredZone(store.settings(), target) ?? "center");
    }
    if (kind === "command") void registry.execute(value);
    if (kind === "workspace") {
      const workspace = store.workspaces().find((item) => item.id === value);
      if (workspace) store.selectWorkspace(workspace.serverId, workspace.id);
    }
  };

  const renderRow = (entry: CommandEntry) => {
    if (entry.id.startsWith("file:")) {
      // `CommandRow` tints its icon, and these carry their own colors.
      return (
        <View
          class="flex-row items-center gap-2.5 px-2.5"
          style={{ minHeight: platform.desktop ? 32 : 44 }}
        >
          <FileTypeIcon name={baseName(entry.id.slice("file:".length))} size={16} />
          <Text class="min-w-0 flex-1 truncate text-sm text-popover-foreground">{entry.label}</Text>
        </View>
      );
    }
    if (entry.id.startsWith("workspace:")) {
      const workspaceId = entry.id.slice("workspace:".length);
      const workspace = store.workspaces().find((item) => item.id === workspaceId);
      const project = workspace
        ? store.projects(workspace.serverId).find((p) => p.id === workspace.projectId)
        : undefined;
      if (workspace && project && !project.superGroup) {
        return (
          <View
            class="flex-row items-center gap-2.5 px-2.5"
            style={{ minHeight: platform.desktop ? 32 : 44 }}
          >
            <ProjectIcon
              serverId={project.serverId}
              projectId={project.id}
              name={project.name}
              rootPath={project.rootPath}
              iconRevision={project.iconRevision}
              customIconRevision={project.customIconRevision}
              size={16}
            />
            <Text class="min-w-0 flex-1 truncate text-sm text-popover-foreground">
              {entry.label}
            </Text>
          </View>
        );
      }
    }
    return <CommandRow entry={entry} />;
  };

  return (
    <Dialog open={openSig()} onOpenChange={(open) => openSig.set(open)}>
      <DialogContent
        width={560}
        scroll={false}
        style={{ padding: 0, gap: 0, overflow: "hidden" }}
        accessibilityLabel={scopeSig() === "files" ? "Search files" : "Command center"}
      >
        <View class="h-96">
          <Command
            class="flex-1 bg-transparent"
            style={{
              backgroundColor: "transparent",
              borderWidth: 0,
              borderColor: "transparent",
              borderRadius: 0,
              boxShadow: "none",
            }}
            searchBarStyle={{ borderBottomWidth: 0, paddingTop: 2, paddingBottom: 2 }}
            groupClass="pt-2 pb-1"
            separatorClass="bg-transparent"
            separatorStyle={{ height: 12, marginVertical: 0, backgroundColor: "transparent" }}
            items={items()}
            renderItem={renderRow}
            query={query()}
            onQueryChange={(event) => query.set(event.query)}
            filterable={false}
            loading={files.loading()}
            placeholder={scopeSig() === "files" ? "Search files" : "Search files and commands"}
            onSelect={choose}
            onCancel={() => openSig.set(false)}
          />
        </View>
      </DialogContent>
    </Dialog>
  );
}
