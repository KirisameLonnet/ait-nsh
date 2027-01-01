// Pure ordering and naming rules of the file tree.
import type { FileNodeEntry } from "@/contracts";

import { baseName, dirName, joinPath } from "./path";

export type FileSort = "name" | "modified" | "size";

/** Folders first; `modified` and `size` put the newest and largest first. */
export function sortEntries(
  entries: readonly FileNodeEntry[],
  sort: FileSort,
  showHidden: boolean,
): readonly FileNodeEntry[] {
  return entries
    .filter((entry) => showHidden || !entry.name.startsWith("."))
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (sort === "modified") {
        const delta = (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0);
        if (delta !== 0) return delta;
      }
      if (sort === "size") {
        const delta = (b.size ?? 0) - (a.size ?? 0);
        if (delta !== 0) return delta;
      }
      return a.name.localeCompare(b.name);
    });
}

/** `notes.md` → `notes copy.md`, then `notes copy 2.md`, avoiding the names in `taken`. */
export function duplicatePath(path: string, taken: ReadonlySet<string>): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let candidate = `${stem} copy${extension}`;
  for (let n = 2; taken.has(candidate); n++) candidate = `${stem} copy ${n}${extension}`;
  return joinPath(dirName(path), candidate);
}

/** A name typed into the tree must stay one path segment. */
export function isValidName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\");
}
