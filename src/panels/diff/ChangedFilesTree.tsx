import { computed, signal, Text, token, View } from "nsh";

import type { DiffFileSummary } from "@/contracts";
import { baseName } from "@/panels/files";
import {
  ChevronRightIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  FileTypeIcon,
  Icon,
  Tree,
  type TreeEntry,
  type TreeItem,
  Undo2Icon,
} from "@/ui";

interface ChangeNode {
  readonly id: string;
  readonly label: string;
  /** The full path, for confirmations. */
  readonly path: string;
  /** Every changed file at or under this node. */
  readonly paths: readonly string[];
  readonly file?: DiffFileSummary;
  readonly children: ChangeNode[];
}

/** Nests changed paths into folders, merging chains of single-folder directories. */
export function buildChangeTree(files: readonly DiffFileSummary[]): readonly ChangeNode[] {
  interface Dir {
    dirs: Map<string, Dir>;
    files: DiffFileSummary[];
  }
  const root: Dir = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      let next = dir.dirs.get(part);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        dir.dirs.set(part, next);
      }
      dir = next;
    }
    dir.files.push(file);
  }

  const convert = (dir: Dir, prefix: string): ChangeNode[] => {
    const folders = [...dir.dirs.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, child]): ChangeNode => {
        let label = name;
        let path = prefix ? `${prefix}/${name}` : name;
        let current = child;
        while (current.files.length === 0 && current.dirs.size === 1) {
          const [nextName, next] = [...current.dirs.entries()][0];
          label = `${label}/${nextName}`;
          path = `${path}/${nextName}`;
          current = next;
        }
        const children = convert(current, path);
        return { id: `dir:${path}`, label, path, paths: children.flatMap((node) => node.paths), children };
      });
    const leaves = [...dir.files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file): ChangeNode => ({
        id: file.path,
        label: baseName(file.path),
        path: file.path,
        // Both ends of a rename, or discarding it would only delete the new file.
        paths: file.oldPath && file.status === "renamed" ? [file.oldPath, file.path] : [file.path],
        file,
        children: [],
      }));
    return [...folders, ...leaves];
  };

  return convert(root, "");
}

const STATUS_DOT: Record<DiffFileSummary["status"], string> = {
  added: "bg-success",
  untracked: "bg-success",
  modified: "bg-warning",
  renamed: "bg-info",
  deleted: "bg-destructive",
};

export interface ChangedFilesTreeProps {
  readonly files: readonly DiffFileSummary[];
  readonly onOpen: (path: string) => void;
  /** Unset when changes cannot be discarded from here. */
  readonly onDiscard?: (paths: readonly string[], label: string) => void;
}

export function ChangedFilesTree(props: ChangedFilesTreeProps) {
  const nodes = computed(() => buildChangeTree(props.files));
  const index = computed(() => {
    const map = new Map<string, ChangeNode>();
    const walk = (list: readonly ChangeNode[]) => {
      for (const node of list) {
        map.set(node.id, node);
        walk(node.children);
      }
    };
    walk(nodes());
    return map;
  });
  const items = computed(() => {
    const convert = (list: readonly ChangeNode[]): TreeItem[] =>
      list.map((node) => ({
        id: node.id,
        label: node.label,
        children: node.file ? undefined : convert(node.children),
      }));
    return convert(nodes());
  });
  const collapsed = signal<ReadonlySet<string>>(new Set<string>());
  const folderIds = computed(() => [...index().values()].filter((node) => !node.file).map((node) => node.id));
  const selected = signal<string | null>(null);

  const Row = (row: { entry: TreeEntry }) => {
    const node = () => index().get(row.entry.id);
    const content = () => (
      <View class="flex-row items-center gap-2.5 px-2.5 py-1.5" style={{ paddingLeft: 10 + row.entry.depth * 16 }}>
        <If when={row.entry.folder} else={<FileTypeIcon name={row.entry.label} size={15} />}>
          <View class="size-[15px] items-center justify-center group-aria-expanded:rotate-90">
            <Icon icon={ChevronRightIcon} size={14} tint={token("muted-foreground")} />
          </View>
        </If>
        <Text
          class={`min-w-0 flex-1 truncate text-sm ${row.entry.folder ? "text-muted-foreground" : "text-foreground"}`}
        >
          {row.entry.label}
        </Text>
        <If when={node()?.file}>
          {(file) => (
            <View
              accessibilityLabel={`${file().status}, ${file().additions} added, ${file().deletions} deleted`}
              class={`size-1.5 rounded-full ${STATUS_DOT[file().status]}`}
            />
          )}
        </If>
      </View>
    );
    return (
      <If when={props.onDiscard} else={content()}>
        <ContextMenu>
          <ContextMenuTrigger focusable={false} class="w-full">
            {content()}
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              icon={Undo2Icon}
              destructive
              onSelect={() => {
                const current = node();
                if (current) props.onDiscard?.(current.paths, current.path);
              }}
            >
              {row.entry.folder ? "Discard folder changes" : "Discard changes"}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </If>
    );
  };

  return (
    <Tree
      items={items()}
      expanded={folderIds().filter((id) => !collapsed().has(id))}
      onExpandedChange={(expanded) => collapsed.set(new Set(folderIds().filter((id) => !expanded.includes(id))))}
      selected={selected()}
      onSelectedChange={(id) => selected.set(id)}
      onItemPress={(id) => {
        const node = index().get(id);
        if (node?.file) props.onOpen(node.file.path);
      }}
      accessibilityLabel="Changed files"
      renderItem={(entry) => <Row entry={entry} />}
      class="min-h-0 flex-1"
      style={{ borderWidth: 0, borderRadius: 0, backgroundColor: "transparent", boxShadow: "none" }}
    />
  );
}
