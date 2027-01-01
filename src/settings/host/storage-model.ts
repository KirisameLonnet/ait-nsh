// What the storage page lists and what archiving from it deletes, as the original app's
// `workspace-storage/model.ts` decides it. The Host owns the decision; these sentences warn.

import type { StorageEntry, StoragePool, StorageWorkspace } from "@/contracts/host-settings";

export interface StorageRow {
  readonly workspace: StorageWorkspace;
  readonly path: string;
  readonly status: StorageEntry["status"];
  readonly bytes: number | null;
  /** The Host stopped counting: `bytes` is a lower bound. */
  readonly truncated: boolean;
  readonly reclaimPath: string | null;
  readonly sharedPool: string | null;
}

export interface Measure {
  readonly bytes: number;
  readonly exact: boolean;
}

export interface DeletedDirectory {
  readonly path: string;
  readonly size: Measure;
  readonly rows: readonly StorageRow[];
  readonly wholeFolder: boolean;
  readonly repositories: readonly StorageRow[];
  readonly missing: boolean;
}

export interface HeldDirectory {
  readonly path: string;
  readonly rows: readonly StorageRow[];
  readonly users: readonly string[];
}

export interface ArchiveEffect {
  readonly deleted: readonly DeletedDirectory[];
  readonly held: readonly HeldDirectory[];
  readonly freed: Measure;
}

export function bytes(value: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let amount = Math.max(value, 0);
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return `${index === 0 ? Math.round(amount) : Number(amount.toFixed(1))} ${units[index]}`;
}

export function timeAgo(at: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d ago`;
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const rank = (row: StorageRow) => (row.status === "measured" ? 0 : row.status === "pending" ? 1 : 2);

/** The rows of a scan, largest first; a Workspace archived since is left out. */
export function buildRows(entries: readonly StorageEntry[], workspaces: readonly StorageWorkspace[]): StorageRow[] {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const rows: StorageRow[] = [];
  for (const entry of entries) {
    const workspace = byId.get(entry.workspaceId);
    if (!workspace || workspace.archiving) continue;
    const measured = entry.status === "measured" && typeof entry.bytes === "number";
    rows.push({
      workspace,
      path: entry.path,
      status: entry.status === "measured" && !measured ? "failed" : entry.status,
      bytes: measured ? (entry.bytes ?? null) : null,
      truncated: measured && entry.truncated === true,
      reclaimPath: entry.reclaimPath,
      sharedPool: entry.sharedPool ?? null,
    });
  }
  return rows.sort(
    (a, b) => rank(a) - rank(b) || (b.bytes ?? 0) - (a.bytes ?? 0) || a.workspace.name.localeCompare(b.workspace.name),
  );
}

/** Workspaces the scan does not have; the Host keeps a directory for them all the same. */
export function unlisted(entries: readonly StorageEntry[], workspaces: readonly StorageWorkspace[]): StorageWorkspace[] {
  const listed = new Set(entries.map((entry) => entry.workspaceId));
  return workspaces.filter((workspace) => !workspace.archiving && !listed.has(workspace.id));
}

function within(path: string, root: string): boolean {
  if (path === root) return true;
  if (!path.startsWith(root)) return false;
  return /[\\/]$/.test(root) || /[\\/]/.test(path.charAt(root.length));
}

function outermost(rows: readonly StorageRow[]): StorageRow[] {
  const byPath = new Map<string, StorageRow>();
  for (const row of rows) {
    if (row.bytes !== null && !byPath.has(row.path)) byPath.set(row.path, row);
  }
  const directories = [...byPath.values()];
  return directories.filter((row) => !directories.some((other) => other !== row && within(row.path, other.path)));
}

const sum = (rows: readonly StorageRow[]): Measure => ({
  bytes: rows.reduce((total, row) => total + (row.bytes ?? 0), 0),
  exact: rows.every((row) => !row.truncated),
});

/** Disk space of the listed rows; a directory shared or nested counts once. */
export const measuredTotal = (rows: readonly StorageRow[]): Measure => sum(outermost(rows));

export function archiveEffect(
  rows: readonly StorageRow[],
  selected: ReadonlySet<string>,
  others: readonly StorageWorkspace[] = [],
): ArchiveEffect {
  const chosen = rows.filter((row) => selected.has(row.workspace.id));
  const kept = rows.filter((row) => !selected.has(row.workspace.id));
  const uses = (row: StorageRow, root: string) => row.reclaimPath === root || within(row.path, root);
  const inside = (root: string) => chosen.filter((row) => uses(row, root));
  const users = (root: string) => [
    ...kept.filter((row) => uses(row, root)).map((row) => row.workspace.name),
    ...others.filter((workspace) => within(workspace.directory, root)).map((workspace) => workspace.name),
  ];
  const roots = [...new Set(chosen.flatMap((row) => row.reclaimPath ?? []))];
  const held = roots
    .map((root) => ({ path: root, rows: inside(root), users: users(root) }))
    .filter((directory) => directory.users.length > 0);
  const emptied = roots.filter((root) => !held.some((directory) => directory.path === root));
  const deleted = emptied
    .filter((root) => !emptied.some((other) => other !== root && within(root, other)))
    .map((root): DeletedDirectory => {
      const own = rows.filter((row) => row.path === root);
      const measured = own.find((row) => row.bytes !== null);
      const missing = own.some((row) => row.status === "missing");
      let size: Measure = { ...sum(outermost(inside(root))), exact: false };
      if (missing) size = { bytes: 0, exact: true };
      else if (measured) size = sum([measured]);
      return {
        path: root,
        size,
        rows: inside(root),
        wholeFolder: inside(root).some(
          (row) => Boolean(row.workspace.members) || row.path !== root || row.workspace.kind !== "worktree",
        ),
        repositories: inside(root).filter((row) => row.workspace.kind === "local_checkout"),
        missing,
      };
    });
  return {
    deleted,
    held,
    freed: {
      bytes: deleted.reduce((total, directory) => total + directory.size.bytes, 0),
      exact: deleted.every((directory) => directory.size.exact),
    },
  };
}

/** Whether archiving `row` while `other` stays would leave `row`'s directory on disk for good. */
export const strands = (row: StorageRow, other: StorageRow): boolean =>
  row.reclaimPath !== null && other.reclaimPath !== row.reclaimPath && within(other.path, row.reclaimPath);

/** A Workspace that owns no directory goes first, so that it keeps no one else's on disk. */
export const archiveOrder = (rows: readonly StorageRow[]): StorageRow[] => [
  ...rows.filter((row) => row.reclaimPath === null),
  ...rows.filter((row) => row.reclaimPath !== null),
];

const paragraphs = (lines: readonly (string | null)[]) => lines.filter((line) => line !== null).join("\n\n");
const FREES_NOTHING = "No disk space is freed: archiving deletes no files.";
const COMMITS_STAY = "Commits on a branch stay in the worktree's repository.";

export function freesLabel(effect: ArchiveEffect): string {
  const size = bytes(effect.freed.bytes);
  if (effect.freed.exact) return `Frees ${size}`;
  return effect.freed.bytes > 0 ? `Frees more than ${size}` : "Frees space that has not been measured";
}

function deletesLine(directory: DeletedDirectory): string {
  const { path: folder, size } = directory;
  if (directory.missing) {
    return `${folder} was not found when it was measured. If it is there again, archiving deletes it.`;
  }
  if (size.exact) return `Archiving deletes ${folder} and frees ${bytes(size.bytes)}.`;
  return size.bytes > 0
    ? `Archiving deletes ${folder} and frees more than ${bytes(size.bytes)}.`
    : `Archiving deletes ${folder}. Its size has not been measured.`;
}

/** What the user agrees to when archiving `row` alone. */
export function rowQuestion(row: StorageRow, effect: ArchiveEffect): string {
  const closes = "Its agents and terminals are closed.";
  if (row.reclaimPath === null) return paragraphs([closes, FREES_NOTHING]);
  const unsaved = row.workspace.dirty
    ? "This workspace has uncommitted changes. They are deleted with the folder."
    : null;
  const [directory] = effect.deleted;
  if (!directory) {
    const held = effect.held.map(
      (folder) =>
        `${folder.path} stays on disk while other workspaces are in it: ${folder.users.join(", ")}. Without them, archiving deletes it.`,
    );
    return paragraphs([closes, ...held, unsaved, COMMITS_STAY]);
  }
  const wholeFolder =
    "This is the last workspace in that folder, so everything in it is deleted. That includes every worktree with its uncommitted changes, and any repository cloned there with all its commits.";
  if (row.workspace.members) {
    return paragraphs([
      closes,
      deletesLine(directory),
      wholeFolder,
      `The worktrees of these projects are removed from disk, together with any uncommitted changes: ${row.workspace.members.join(", ")}\n\nCommits already on their branches stay in each repository.`,
    ]);
  }
  if (row.workspace.sourceDirectory) {
    return paragraphs([
      closes,
      deletesLine(directory),
      `This isolated copy is removed from disk. Changes that were not applied to ${row.workspace.sourceDirectory} are lost.`,
    ]);
  }
  return paragraphs([
    closes,
    deletesLine(directory),
    directory.wholeFolder ? wholeFolder : null,
    unsaved,
    directory.repositories.length > 0
      ? "This workspace is a repository of its own, not a worktree. It is deleted with all its commits, including any that were never pushed."
      : null,
    COMMITS_STAY,
  ]);
}

/** What the user agrees to when archiving several at once. */
export function bulkQuestion(count: number, effect: ArchiveEffect): string {
  const { deleted, held } = effect;
  const found = deleted.filter((directory) => !directory.missing);
  const gone = deleted.filter((directory) => directory.missing);
  const size = bytes(effect.freed.bytes);
  let freed: string | null = null;
  if (found.length > 0) {
    if (effect.freed.exact) freed = `${size} is freed by deleting the folders Ait created for these workspaces.`;
    else if (effect.freed.bytes > 0) {
      freed = `More than ${size} is freed by deleting the folders Ait created for these workspaces.`;
    } else freed = "The folders Ait created for these workspaces are deleted. Their size has not been measured.";
  } else if (deleted.length === 0 && held.length === 0) {
    freed = FREES_NOTHING;
  }
  const names = (rows: readonly StorageRow[]) => rows.map((row) => row.workspace.name).join(", ");
  const paths = (list: readonly { readonly path: string }[]) => list.map((item) => item.path).join(", ");
  const atRisk = [
    ...new Map(
      [...deleted, ...held].flatMap((directory) => directory.rows.map((row) => [row.workspace.id, row] as const)),
    ).values(),
  ];
  const unsaved = atRisk.filter((row) => row.workspace.dirty);
  const isolated = atRisk.filter((row) => row.workspace.sourceDirectory);
  const repositories = deleted.flatMap((directory) => directory.repositories);
  const folders = deleted
    .filter((directory) => directory.wholeFolder)
    .map(
      (directory) => directory.rows.find((row) => row.path === directory.path)?.workspace.name ?? directory.path,
    );
  return paragraphs([
    `Workspaces selected: ${count}. Their agents and terminals are closed.`,
    freed,
    gone.length > 0
      ? `These folders were not found when they were measured. Any that are there again are deleted: ${paths(gone)}`
      : null,
    held.length > 0
      ? `These folders stay on disk while other workspaces are in them. Without those, archiving deletes them: ${paths(held)}`
      : null,
    unsaved.length > 0
      ? `These workspaces have uncommitted changes, which are deleted with their folders: ${names(unsaved)}`
      : null,
    isolated.length > 0
      ? `These are isolated copies of folders. Changes that were not applied to the original folders are lost: ${names(isolated)}`
      : null,
    folders.length > 0
      ? `These folders are deleted with everything in them, which includes every worktree with its uncommitted changes and any repository cloned there with all its commits: ${folders.join(", ")}`
      : null,
    repositories.length > 0
      ? `These are repositories of their own, not worktrees. They are deleted with all their commits, including any that were never pushed: ${names(repositories)}`
      : null,
    found.length > 0 ? COMMITS_STAY : null,
  ]);
}

export function summarizePools(pools: readonly StoragePool[], rows: readonly StorageRow[]) {
  if (pools.length === 0) return null;
  const total = (pick: (pool: StoragePool) => number) => pools.reduce((all, pool) => all + pick(pool), 0);
  const shared = new Map<string, number>();
  for (const row of rows) {
    if (row.sharedPool !== null && row.bytes !== null && !shared.has(row.path)) shared.set(row.path, row.bytes);
  }
  const logical = Math.max(
    total((pool) => pool.logicalBytes),
    [...shared.values()].reduce((all, value) => all + value, 0),
  );
  const physical = total((pool) => pool.physicalBytes);
  const saved = Math.max(0, logical - physical);
  return {
    logical,
    physical,
    saved,
    percent: logical > 0 ? Math.round((saved / logical) * 100) : null,
    reclaimable: total((pool) => pool.reusableBytes),
    workspaces: total((pool) => pool.activeWorkspaces),
    needsCompact: pools.some((pool) => pool.needsCompact || pool.reusableBytes > 0),
  };
}
