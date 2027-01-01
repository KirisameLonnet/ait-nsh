// A small unified-diff reader. `<DiffView patch>` numbers annotation lines across the whole
// patch (each file's hunk lines, per side, joined in order), while review drafts are stored
// as (path, file line number). This maps between the two.

export type PatchSide = "old" | "new";

export interface PatchLine {
  readonly prefix: " " | "+" | "-";
  readonly text: string;
  /** 1-based line number in the old file; unset on added lines. */
  readonly oldNumber?: number;
  /** 1-based line number in the new file; unset on deleted lines. */
  readonly newNumber?: number;
}

export interface PatchFile {
  readonly path: string;
  readonly lines: readonly PatchLine[];
  /** Index of this file's first old/new line among all lines of that side. */
  readonly oldOffset: number;
  readonly newOffset: number;
}

interface FileDraft {
  oldPath?: string;
  newPath?: string;
  lines: PatchLine[];
}

function headerPath(raw: string): string | undefined {
  const name = raw.split("\t")[0].trim().replace(/^"(.*)"$/, "$1");
  if (name === "/dev/null") return undefined;
  return name.replace(/^[ab]\//, "");
}

export function parsePatch(patch: string): readonly PatchFile[] {
  const drafts: FileDraft[] = [];
  let file: FileDraft | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  let oldNumber = 0;
  let newNumber = 0;

  const start = (): FileDraft => {
    const next: FileDraft = { lines: [] };
    drafts.push(next);
    return next;
  };

  for (const line of patch.split("\n")) {
    if (file && (oldLeft > 0 || newLeft > 0)) {
      const prefix = line === "" ? " " : line[0];
      const text = line.slice(1);
      if (prefix === " ") {
        file.lines.push({ prefix, text, oldNumber: oldNumber++, newNumber: newNumber++ });
        oldLeft--;
        newLeft--;
        continue;
      }
      if (prefix === "+") {
        file.lines.push({ prefix, text, newNumber: newNumber++ });
        newLeft--;
        continue;
      }
      if (prefix === "-") {
        file.lines.push({ prefix, text, oldNumber: oldNumber++ });
        oldLeft--;
        continue;
      }
      if (prefix === "\\") continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      file ??= start();
      oldNumber = Number(hunk[1]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newNumber = Number(hunk[3]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      continue;
    }
    if (line.startsWith("diff --git ")) {
      file = start();
      const names = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      if (names) {
        file.oldPath = names[1];
        file.newPath = names[2];
      }
      continue;
    }
    if (line.startsWith("--- ")) {
      // In a plain `diff -u` patch this is what starts the next file.
      if (!file || file.lines.length > 0) file = start();
      file.oldPath = headerPath(line.slice(4));
      continue;
    }
    if (!file) continue;
    if (line.startsWith("+++ ")) file.newPath = headerPath(line.slice(4));
    else if (line.startsWith("rename to ")) file.newPath = line.slice(10);
  }

  let oldOffset = 0;
  let newOffset = 0;
  return drafts.map((draft) => {
    const result: PatchFile = {
      path: draft.newPath ?? draft.oldPath ?? "",
      lines: draft.lines,
      oldOffset,
      newOffset,
    };
    for (const entry of draft.lines) {
      if (entry.prefix !== "+") oldOffset++;
      if (entry.prefix !== "-") newOffset++;
    }
    return result;
  });
}

function sideLines(file: PatchFile, side: PatchSide): readonly PatchLine[] {
  return file.lines.filter((line) => line.prefix !== (side === "old" ? "+" : "-"));
}

/** The `DiffView` annotation line of `number` in `path`, if the patch shows that line. */
export function annotationLine(
  files: readonly PatchFile[],
  path: string,
  side: PatchSide,
  number: number,
): number | undefined {
  const file = files.find((item) => item.path === path);
  if (!file) return undefined;
  const at = sideLines(file, side).findIndex(
    (line) => (side === "old" ? line.oldNumber : line.newNumber) === number,
  );
  if (at < 0) return undefined;
  return (side === "old" ? file.oldOffset : file.newOffset) + at;
}

/** The file and file line number behind a `DiffView` line index. */
export function locateLine(
  files: readonly PatchFile[],
  side: PatchSide,
  line: number,
): { readonly path: string; readonly number: number } | undefined {
  let offset = line;
  for (const file of files) {
    const lines = sideLines(file, side);
    if (offset < lines.length) {
      const number = side === "old" ? lines[offset].oldNumber : lines[offset].newNumber;
      return number === undefined ? undefined : { path: file.path, number };
    }
    offset -= lines.length;
  }
  return undefined;
}

/** Up to `radius` patch lines on each side of the commented one, with their `+`/`-` prefixes. */
export function contextLines(
  files: readonly PatchFile[],
  path: string,
  side: PatchSide,
  number: number,
  radius = 3,
): readonly string[] {
  const file = files.find((item) => item.path === path);
  if (!file) return [];
  const at = file.lines.findIndex(
    (line) => (side === "old" ? line.oldNumber : line.newNumber) === number,
  );
  if (at < 0) return [];
  return file.lines
    .slice(Math.max(0, at - radius), at + radius + 1)
    .map((line) => `${line.prefix}${line.text}`);
}
