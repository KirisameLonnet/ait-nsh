import { Clipboard, computed, effect, signal, Storage, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

import {
  AitStoreContext,
  DaemonClientContext,
  type FileNodeEntry,
  type PanelRegistration,
  type PanelRenderContext,
} from "@/contracts";
import { DesktopOpenerContext, FileDownloadPortContext } from "@/desktop";
import { openInTarget, preferredEditorId, resolvePreferredTarget } from "@/desktop/preferred-editor";
import {
  ArrowRightToLineIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  CopyIcon,
  CopyPlusIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderMinusIcon,
  FolderOpenIcon,
  Icon,
  Input,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  MessageSquarePlusIcon,
  PencilIcon,
  ScrollEdgeFade,
  Trash2Icon,
  Tree,
  type TreeEntry,
  type TreeItem,
} from "@/ui";

import { isReadOnly } from "./access";
import { composerTarget } from "./composer";
import {
  ChevronRightIcon,
  EllipsisIcon,
  FileIcon,
  FilePlusIcon,
  FolderIcon,
  FolderPlusIcon,
  RefreshIcon,
} from "./icons";
import { baseName, dirName, errorMessage, joinPath } from "./path";
import { ToolAction } from "./ToolAction";
import { bumpDiffRevision, diffRevision } from "./revision";
import { duplicatePath, type FileSort, isValidName, sortEntries } from "./tree-model";

/** Tree id of the row being typed for a new file or folder. */
const NEW_ID = "\0new";
const SORTS: readonly { value: FileSort; label: string }[] = [
  { value: "name", label: "Sort by name" },
  { value: "modified", label: "Sort by modified" },
  { value: "size", label: "Sort by size" },
];

type Edit =
  | { readonly kind: "create"; readonly dir: string; readonly isDir: boolean }
  | { readonly kind: "rename"; readonly path: string };

export function FileTreePanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const downloads = FileDownloadPortContext();
  const opener = DesktopOpenerContext();
  const workspaceId = props.ctx.workspaceId;
  const storageKey = `ait.files.expanded.${workspaceId}`;

  const workspace = computed(() => store.workspaces().find((item) => item.id === workspaceId));
  const may = (method: string) => !isReadOnly(store, workspaceId, method);
  const mayCreate = () => may("fs.entry.create.request");
  const isLocalHost = computed(() => {
    const ws = workspace();
    if (!ws) return false;
    return store.hosts().find((h) => h.id === ws.serverId)?.isLocal === true;
  });
  const targets = computed(() => (isLocalHost() && opener.isSupported() ? opener.listTargets() : []));
  const fileManager = computed(() => targets().find((one) => one.kind === "file-manager"));
  const preferred = computed(() => resolvePreferredTarget(targets(), preferredEditorId()));
  // Downloads go over HTTP, which only a direct connection to the Host offers.
  const canDownload = computed(() => {
    const ws = workspace();
    if (!downloads || !ws) return false;
    const active = store.hostSnapshot(ws.serverId)?.activeEndpointId;
    const endpoint = store
      .hosts()
      .find((host) => host.id === ws.serverId)
      ?.endpoints.find((one) => one.id === active);
    return !endpoint || endpoint.kind === "directTcp";
  });

  const dirs = signal<Record<string, readonly FileNodeEntry[]>>({});
  const expanded = signal<readonly string[]>([]);
  const selected = signal<string | null>(null);
  const sort = signal<FileSort>("name");
  const showHidden = signal(false);
  const editing = signal<Edit | null>(null);
  const draftName = signal("");
  const notice = signal("");
  const treeHeight = signal(0);

  const entryByPath = computed(() => {
    const map = new Map<string, FileNodeEntry>();
    for (const list of Object.values(dirs())) for (const entry of list) map.set(entry.path, entry);
    return map;
  });

  const loadDir = async (dir: string) => {
    try {
      const entries = await daemon.listDirectory(workspaceId, dir);
      dirs.update((map) => ({ ...map, [dir]: entries }));
    } catch (error) {
      // A remembered folder that is gone just drops out.
      if (dir === "") notice.set(errorMessage(error));
      else expanded.update((list) => list.filter((path) => path !== dir));
    }
  };
  const reload = () => {
    const shown = ["", ...expanded()];
    // Collapsed folders are forgotten, so opening one again reads it afresh.
    dirs.update((map) => Object.fromEntries(Object.entries(map).filter(([dir]) => shown.includes(dir))));
    return Promise.all(shown.map(loadDir));
  };
  /** Drops what was read of a folder that moved or went away. */
  const forget = (path: string) => {
    const gone = (dir: string) => dir === path || dir.startsWith(`${path}/`);
    dirs.update((map) => Object.fromEntries(Object.entries(map).filter(([dir]) => !gone(dir))));
    expanded.update((list) => list.filter((dir) => !gone(dir)));
  };

  const setExpanded = (next: readonly string[]) => {
    const added = next.filter((path) => !expanded().includes(path));
    expanded.set(next);
    void Storage.setItem(storageKey, JSON.stringify(next));
    added.forEach((path) => void loadDir(path));
  };

  void Storage.getItem(storageKey)
    .then((raw) => {
      const stored: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(stored)) expanded.set(stored.filter((path) => typeof path === "string"));
    })
    .catch(() => {})
    .then(reload);

  // Reload after git actions, discards and saves.
  let seenRevision = diffRevision(workspaceId);
  effect(() => {
    const revision = diffRevision(workspaceId);
    if (revision === seenRevision) return;
    seenRevision = revision;
    void reload();
  });

  // Auto-refresh visible directories when the workspace changes on the Host.
  effect(() => {
    if (!daemon.watchDiff) return;
    return daemon.watchDiff(workspaceId, () => {
      void reload();
    });
  });

  const items = computed(() => {
    const edit = editing();
    const build = (dir: string): TreeItem[] => {
      const list: TreeItem[] = sortEntries(dirs()[dir] ?? [], sort(), showHidden()).map((entry) => ({
        id: entry.path,
        label: entry.name,
        expandable: entry.isDir,
        children: entry.isDir ? build(entry.path) : undefined,
      }));
      if (edit?.kind === "create" && edit.dir === dir) {
        list.unshift({ id: NEW_ID, label: "", expandable: edit.isDir });
      }
      return list;
    };
    return build("");
  });

  const attempt = async (work: () => Promise<unknown>) => {
    notice.set("");
    try {
      await work();
    } catch (error) {
      notice.set(errorMessage(error));
    }
  };

  /** Where "new" goes: the selected folder, or the folder of the selected file. */
  const targetDir = () => {
    const path = selected();
    if (!path) return "";
    return entryByPath().get(path)?.isDir ? path : dirName(path);
  };

  const startCreate = (dir: string, isDir: boolean) => {
    draftName.set("");
    if (dir && !expanded().includes(dir)) setExpanded([...expanded(), dir]);
    editing.set({ kind: "create", dir, isDir });
  };

  const startRename = (path: string) => {
    draftName.set(baseName(path));
    editing.set({ kind: "rename", path });
  };

  const submitEdit = () => {
    const edit = editing();
    const name = draftName().trim();
    if (!edit) return;
    if (!isValidName(name)) {
      editing.set(null);
      return;
    }
    editing.set(null);
    void attempt(async () => {
      if (edit.kind === "create") {
        const path = joinPath(edit.dir, name);
        await daemon.createFileOrDir(workspaceId, path, edit.isDir);
        await loadDir(edit.dir);
        if (!edit.isDir) props.ctx.openTarget({ kind: "file", path });
      } else if (name !== baseName(edit.path)) {
        const dir = dirName(edit.path);
        await daemon.renamePath(workspaceId, edit.path, joinPath(dir, name));
        forget(edit.path);
        await loadDir(dir);
      }
      bumpDiffRevision(workspaceId);
    });
  };

  const remove = (path: string) =>
    attempt(async () => {
      const isDir = entryByPath().get(path)?.isDir;
      const { action } = await AlertDialog.show({
        title: `Delete ${path}?`,
        description: isDir ? "The folder and everything in it will be deleted." : "This cannot be undone.",
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "delete", label: "Delete", role: "destructive" },
        ],
      });
      if (action !== "delete") return;
      await daemon.deletePath(workspaceId, path);
      forget(path);
      await loadDir(dirName(path));
      bumpDiffRevision(workspaceId);
    });

  const duplicate = (path: string) =>
    attempt(async () => {
      const file = await daemon.readFile(workspaceId, path);
      if (file.binary) throw new Error("Binary files cannot be duplicated here.");
      // The cached listing may be stale; creating first refuses a name that exists.
      const taken = new Set((await daemon.listDirectory(workspaceId, dirName(path))).map((entry) => entry.name));
      const copyPath = duplicatePath(path, taken);
      await daemon.createFileOrDir(workspaceId, copyPath, false);
      await daemon.writeFile(workspaceId, copyPath, file.content);
      await loadDir(dirName(path));
      bumpDiffRevision(workspaceId);
    });

  const addToChat = (path: string) => {
    const composer = composerTarget(store, workspaceId);
    if (!composer) {
      notice.set("Start an agent to add files to chat");
      return;
    }
    store.addComposerAttachment(composer.composerKey, {
      id: `file-${Date.now().toString(36)}`,
      kind: "file",
      path,
      name: baseName(path),
      byteSize: entryByPath().get(path)?.size,
    });
    notice.set(`Added ${baseName(path)} to chat`);
  };

  const open = (path: string, zone?: "center" | "right") =>
    props.ctx.openTarget({ kind: "file", path }, zone);

  const copy = (text: string) => attempt(() => Clipboard.writeText(text));

  // The download toast reports how it ends.
  const downloadFile = (path: string) => {
    const ws = workspace();
    if (!downloads || !ws) return;
    void downloads.downloadFile({ serverId: ws.serverId, cwd: ws.path, path, fileName: baseName(path) });
  };

  const revealLocal = (path: string) => {
    const ws = workspace();
    if (!ws || !isLocalHost()) return;
    try {
      opener.revealInFileManager(joinPath(ws.path, path));
    } catch (error) {
      notice.set(errorMessage(error));
    }
  };

  const openFolderInEditor = (path: string) => {
    const ws = workspace();
    const target = preferred();
    if (!ws || !target) return;
    try {
      openInTarget(opener, target.id, joinPath(ws.path, path));
    } catch (error) {
      notice.set(errorMessage(error));
    }
  };

  const Row = (row: { entry: TreeEntry }) => {
    const id = row.entry.id;
    const isEditing = () => {
      const edit = editing();
      return id === NEW_ID || (edit?.kind === "rename" && edit.path === id);
    };
    const folder = () => row.entry.folder;
    const Content = () => (
      <View testID={`file:${id}`} class="flex-row items-center gap-2 px-2.5 py-1.5" style={{ paddingLeft: 10 + row.entry.depth * 16 }}>
        <View class={`size-3.5 group-aria-expanded:rotate-90 ${folder() ? "" : "opacity-0"}`}>
          <Icon icon={ChevronRightIcon} size={14} tint={token("muted-foreground")} />
        </View>
        <Icon icon={folder() ? FolderIcon : FileIcon} size={15} tint={token("muted-foreground")} />
        <If
          when={isEditing()}
          else={<Text class="min-w-0 flex-1 truncate text-sm text-foreground">{row.entry.label}</Text>}
        >
          <Input
            size="sm"
            autoFocus
            class="min-w-0 flex-1"
            value={draftName()}
            onValueChange={(value) => draftName.set(value)}
            onSubmit={submitEdit}
            submitBehavior="submit"
            onBlur={() => editing.set(null)}
            placeholder={folder() ? "Folder name" : "File name"}
            accessibilityLabel="Name"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </If>
      </View>
    );
    return (
      <If when={!isEditing()} else={<Content />}>
        <ContextMenu>
          <ContextMenuTrigger focusable={false} class="w-full">
            <Content />
          </ContextMenuTrigger>
          <ContextMenuContent>
            <If when={mayCreate()}>
              <>
                <ContextMenuItem
                  icon={FilePlusIcon}
                  onSelect={() => startCreate(folder() ? id : dirName(id), false)}
                >
                  New file
                </ContextMenuItem>
                <ContextMenuItem
                  icon={FolderPlusIcon}
                  onSelect={() => startCreate(folder() ? id : dirName(id), true)}
                >
                  New folder
                </ContextMenuItem>
                <ContextMenuSeparator />
              </>
            </If>
            <If
              when={folder()}
              else={
                <>
                  <ContextMenuItem icon={FileTextIcon} onSelect={() => open(id)}>
                    Open file
                  </ContextMenuItem>
                  <ContextMenuItem icon={ArrowRightToLineIcon} onSelect={() => open(id, "right")}>
                    Open to the side
                  </ContextMenuItem>
                </>
              }
            >
              <>
                <ContextMenuItem
                  icon={FolderMinusIcon}
                  disabled={!expanded().includes(id)}
                  onSelect={() =>
                    setExpanded(expanded().filter((path) => path !== id && !path.startsWith(`${id}/`)))
                  }
                >
                  Collapse folder
                </ContextMenuItem>
                <If when={preferred()}>
                  {(target) => (
                    <ContextMenuItem icon={ExternalLinkIcon} onSelect={() => openFolderInEditor(id)}>
                      {`Open in ${target().label}`}
                    </ContextMenuItem>
                  )}
                </If>
              </>
            </If>
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={CopyIcon}
              onSelect={() => void copy(joinPath(workspace()?.path ?? "", id))}
            >
              Copy path
            </ContextMenuItem>
            <ContextMenuItem icon={CopyIcon} onSelect={() => void copy(id)}>
              Copy relative path
            </ContextMenuItem>
            <If when={fileManager()}>
              {(target) => (
                <ContextMenuItem icon={FolderOpenIcon} onSelect={() => revealLocal(id)}>
                  {`Reveal in ${target().label}`}
                </ContextMenuItem>
              )}
            </If>
            <If when={!folder() && canDownload()}>
              <ContextMenuItem icon={DownloadIcon} onSelect={() => downloadFile(id)}>
                Download
              </ContextMenuItem>
            </If>
            <If when={!folder()}>
              <ContextMenuItem icon={MessageSquarePlusIcon} onSelect={() => addToChat(id)}>
                Add to chat
              </ContextMenuItem>
            </If>
            <If when={may("fs.entry.rename.request") || (!folder() && may("fs.file.write.request"))}>
              <>
                <ContextMenuSeparator />
                <If when={may("fs.entry.rename.request")}>
                  <ContextMenuItem icon={PencilIcon} onSelect={() => startRename(id)}>
                    Rename
                  </ContextMenuItem>
                </If>
                <If when={!folder() && may("fs.file.write.request")}>
                  <ContextMenuItem icon={CopyPlusIcon} onSelect={() => void duplicate(id)}>
                    Duplicate
                  </ContextMenuItem>
                </If>
              </>
            </If>
            <If when={may("fs.entry.delete.request")}>
              <>
                <ContextMenuSeparator />
                <ContextMenuItem icon={Trash2Icon} destructive onSelect={() => void remove(id)}>
                  Delete
                </ContextMenuItem>
              </>
            </If>
          </ContextMenuContent>
        </ContextMenu>
      </If>
    );
  };

  const visibleRowCount = computed(() => {
    const openSet = new Set(expanded());
    const count = (nodes: readonly TreeItem[]): number => {
      let total = 0;
      for (const node of nodes) {
        total += 1;
        if (node.children && openSet.has(node.id)) total += count(node.children);
      }
      return total;
    };
    return count(items());
  });
  const canScroll = computed(
    () => treeHeight() > 0 && visibleRowCount() * 30 + 64 > treeHeight(),
  );

  return (
    <View
      class="relative min-h-0 flex-1 flex-col bg-background overflow-hidden"
      onLayout={(event) => {
        const h = Math.round(event.bounds.size.height);
        if (h > 0 && h !== treeHeight()) treeHeight.set(h);
      }}
    >
      <Tree
        items={items()}
        expanded={[...expanded()]}
        onExpandedChange={(next) => setExpanded(next)}
        selected={selected()}
        onSelectedChange={(id) => selected.set(id)}
        onItemPress={(id, details) => {
          const entry = entryByPath().get(id);
          if (entry && !entry.isDir && details.clicks < 2 && editing() === null) open(id);
        }}
        accessibilityLabel="Files"
        renderItem={(entry) => <Row entry={entry} />}
        class="min-h-0 flex-1"
        listStyle={{ paddingTop: canScroll() ? 56 : 48, paddingBottom: 16 }}
        style={{ borderWidth: 0, borderRadius: 0, backgroundColor: "transparent", boxShadow: "none" }}
      />
      <ScrollEdgeFade edge="top" floating inset={44} active={canScroll()} />
      <ScrollEdgeFade edge="bottom" floating active={canScroll()} />
      <View
        class="min-h-11 flex-row items-center gap-1 px-2.5 py-1.5"
        style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 }}
      >
        <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{workspace()?.title ?? "Files"}</Text>
        <If when={mayCreate()}>
          <View class="flex-row items-center gap-1">
            <ToolAction icon={FilePlusIcon} label="New file" onPress={() => startCreate(targetDir(), false)} />
            <ToolAction icon={FolderPlusIcon} label="New folder" onPress={() => startCreate(targetDir(), true)} />
          </View>
        </If>
        <ToolAction icon={RefreshIcon} label="Refresh" onPress={() => void reload()} />
        <Menu>
          <MenuTrigger size="sm" variant="ghost" icon={EllipsisIcon} accessibilityLabel="File tree options" />
          <MenuContent>
            <MenuRadioGroup
              value={sort()}
              onValueChange={(value) => sort.set(SORTS.find((item) => item.value === value)?.value ?? "name")}
            >
              <Each of={SORTS} key={(item) => item.value}>
                {(item) => <MenuRadioItem value={item().value}>{item().label}</MenuRadioItem>}
              </Each>
            </MenuRadioGroup>
            <MenuSeparator />
            <MenuCheckboxItem checked={showHidden()} onCheckedChange={(checked) => showHidden.set(checked)}>
              Show hidden files
            </MenuCheckboxItem>
            <MenuItem inset onSelect={() => setExpanded([])}>Collapse all</MenuItem>
          </MenuContent>
        </Menu>
      </View>
      <If when={notice()}>
        <View style={{ position: "absolute", top: 44, left: 0, right: 0, zIndex: 20 }}>
          <Text class="truncate bg-background/90 px-3 py-1 text-xs text-muted-foreground">{notice()}</Text>
        </View>
      </If>
    </View>
  );
}

export const filesPanelRegistration: PanelRegistration<"files"> = {
  kind: "files",
  allowedZones: ["right", "center", "bottom"],
  defaultZone: "right",
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: false },
  title: () => "Files",
  render: (ctx) => <FileTreePanel ctx={ctx} />,
};
