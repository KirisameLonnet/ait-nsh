// The Host's structured diffs as `DiffResult`: the patch is put back into the unified format.

import type { TimelineRow } from "ait-client-core";

import type { DiffFileSummary } from "../../contracts/models";
import type { DiffResult } from "../../contracts/transport";
import { list, num, obj, str } from "../wire";

function fileStatus(file: Record<string, unknown>): DiffFileSummary["status"] {
  if (file.isNew === true) return "added";
  if (file.isDeleted === true) return "deleted";
  return str(file.oldPath) && file.oldPath !== file.path ? "renamed" : "modified";
}

const MARKS: Record<string, string> = { add: "+", remove: "-", context: " " };

function patchOf(file: Record<string, unknown>): string {
  const path = str(file.path) ?? "";
  const old = str(file.oldPath) ?? path;
  const lines = [
    `diff --git a/${old} b/${path}`,
    file.isNew === true ? "--- /dev/null" : `--- a/${old}`,
    file.isDeleted === true ? "+++ /dev/null" : `+++ b/${path}`,
  ];
  for (const rawHunk of list(file.hunks)) {
    const hunk = obj(rawHunk);
    lines.push(`@@ -${num(hunk.oldStart)},${num(hunk.oldCount)} +${num(hunk.newStart)},${num(hunk.newCount)} @@`);
    for (const rawLine of list(hunk.lines)) {
      const line = obj(rawLine);
      // A header line repeats the `@@` above.
      if (line.type !== "header") lines.push(`${MARKS[str(line.type) ?? ""] ?? " "}${str(line.content) ?? ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function toDiffResult(files: readonly unknown[], baseRef?: string): DiffResult {
  const parsed = files.map(obj);
  return {
    patch: parsed.map(patchOf).join(""),
    files: parsed.map((file) => ({
      path: str(file.path) ?? "",
      status: fileStatus(file),
      additions: num(file.additions) ?? 0,
      deletions: num(file.deletions) ?? 0,
      oldPath: str(file.oldPath),
      binary: file.status === "binary" || undefined,
    })),
    baseRef,
  };
}

export interface TurnSnapshotFile {
  readonly path: string;
  readonly status: DiffFileSummary["status"];
  readonly additions: number;
  readonly deletions: number;
  readonly patch?: string;
}

/** A path inside the checkout: not absolute and not climbing out of it. */
function isCheckoutPath(path: string): boolean {
  return !/^(?:[A-Za-z]:|[\\/])/.test(path) && !path.split(/[\\/]/).some((part) => part === ".." || part === ".");
}

/**
 * The files the Host recorded for a turn (a plugin entry of `ait`, kind `turn-changes`); undefined
 * for any other entry and for one that cannot be read. An empty list says the turn changed nothing.
 */
export function readTurnSnapshot(wire: unknown): readonly TurnSnapshotFile[] | undefined {
  const entry = obj(wire);
  if (entry.pluginId !== "ait" || entry.kind !== "turn-changes" || entry.version !== 1) return undefined;
  const raw = obj(entry.data).files;
  if (!Array.isArray(raw)) return undefined;
  const files: TurnSnapshotFile[] = [];
  for (const one of raw.map(obj)) {
    const path = str(one.path);
    if (!path || !isCheckoutPath(path)) return undefined;
    files.push({
      path,
      status: one.deleted === true ? "deleted" : one.added === true ? "added" : "modified",
      additions: num(one.additions) ?? 0,
      deletions: num(one.deletions) ?? 0,
      patch: str(one.patch),
    });
  }
  return files;
}

/** The recorded diff of a turn, of one file when `path` is given; undefined without its patch. */
export function snapshotDiff(files: readonly TurnSnapshotFile[], path?: string): DiffResult | undefined {
  const shown = files.filter((file) => path === undefined || file.path === path);
  if (shown.length === 0 || (path !== undefined && !shown[0]!.patch)) return undefined;
  return {
    patch: shown
      .map(({ path: file, status, patch }) => {
        const at = (patch ?? "").search(/^@@ /m);
        const hunks = at < 0 ? "" : `${patch!.slice(at).replace(/\r?\n$/, "")}\n`;
        return [
          `diff --git a/${file} b/${file}\n`,
          status === "added" ? "--- /dev/null\n" : `--- a/${file}\n`,
          status === "deleted" ? "+++ /dev/null\n" : `+++ b/${file}\n`,
          hunks,
        ].join("");
      })
      .join(""),
    files: shown.map(({ patch: _, ...file }) => file),
  };
}

/**
 * Locates the diff for one response in `rows`: prefers a recorded `turn-changes` snapshot in the
 * matching response segment (even if the plugin row omitted `turnId` or the turn had no `turnId`),
 * falling back to edit/write tool calls in that same segment.
 */
export function findTurnDiffInRows(
  rows: readonly TimelineRow[],
  turnId: string,
  path?: string,
): DiffResult | undefined {
  const segments: TimelineRow[][] = [];
  let current: TimelineRow[] | undefined;
  let currentTurnId = "";
  for (const row of rows) {
    const isMeta = row.body.kind === "plugin" || row.body.kind === "turn_footer";
    const rowTurnId = row.turnId ?? "";
    const startsNew =
      !current ||
      (!isMeta &&
        ((row.body.kind === "user_message" && (!rowTurnId || rowTurnId !== currentTurnId)) ||
          (rowTurnId !== "" && currentTurnId !== "" && rowTurnId !== currentTurnId)));
    if (startsNew || !current) {
      current = [];
      segments.push(current);
      currentTurnId = isMeta ? "" : rowTurnId;
    } else if (!isMeta && !currentTurnId && rowTurnId) {
      currentTurnId = rowTurnId;
    }
    current.push(row);
  }

  const diffOfSegment = (segment: readonly TimelineRow[]): DiffResult | undefined => {
    for (const row of segment) {
      const files = row.body.kind === "plugin" ? readTurnSnapshot(row.body.wire) : undefined;
      const recorded = files && snapshotDiff(files, path);
      if (recorded) return recorded;
    }
    const calls = segment.flatMap((row) => (row.body.kind === "tool_call" ? [row.body.call] : []));
    if (calls.length > 0) {
      const derived = turnDiff(calls, path);
      if (derived.files.length > 0 || path === undefined) return derived;
    }
    return undefined;
  };

  if (turnId) {
    const matched = segments.find((segment) =>
      segment.some((row) => row.turnId === turnId || row.id === turnId),
    );
    return matched ? diffOfSegment(matched) : undefined;
  }

  // Legacy/untagged fallback when caller passes empty turnId: check untagged segments newest first.
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i]!;
    if (segment.some((row) => Boolean(row.turnId))) continue;
    const found = diffOfSegment(segment);
    if (found && found.files.length > 0) return found;
  }
  return undefined;
}

/** The diff of a turn without a recorded one, from the edit and write calls of its timeline rows. */
export function turnDiff(
  calls: readonly { detail: Record<string, unknown> }[],
  path?: string,
): DiffResult {
  const files = new Map<string, { patch: string; additions: number; deletions: number; added: boolean }>();
  for (const { detail } of calls) {
    if (detail.type !== "edit" && detail.type !== "write") continue;
    const file = str(detail.filePath) ?? "";
    if (path !== undefined && file !== path && !file.endsWith(`/${path}`)) continue;
    let body = str(detail.unifiedDiff);
    if (body === undefined) {
      const split = (text: string | undefined) => (text ? text.replace(/\n$/, "").split("\n") : []);
      const before = split(str(detail.oldString));
      const after = split(str(detail.newString) ?? str(detail.content));
      body = [
        `@@ -1,${before.length} +1,${after.length} @@`,
        ...before.map((line) => `-${line}`),
        ...after.map((line) => `+${line}`),
      ].join("\n");
    }
    const lines = body.split("\n");
    const entry = files.get(file) ?? { patch: "", additions: 0, deletions: 0, added: detail.type === "write" };
    entry.additions += lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
    entry.deletions += lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
    const hunks = lines.filter((line) => !/^(diff |--- |\+\+\+ |index )/.test(line)).join("\n");
    entry.patch += `${hunks.replace(/\n$/, "")}\n`;
    files.set(file, entry);
  }
  return {
    patch: [...files]
      .map(([file, one]) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${one.patch}`)
      .join(""),
    files: [...files].map(([file, one]) => ({
      path: file,
      status: one.added ? "added" : "modified",
      additions: one.additions,
      deletions: one.deletions,
    })),
  };
}
