// Pure date grouping, responsive column threshold, and search highlight helpers for History.

import type { AgentHistoryEntry } from "@/contracts";

export type DateSectionKey = "today" | "yesterday" | "thisWeek" | "thisMonth" | "older";

export const DATE_SECTION_ORDER: readonly DateSectionKey[] = [
  "today",
  "yesterday",
  "thisWeek",
  "thisMonth",
  "older",
];

export const DATE_SECTION_LABELS: Readonly<Record<DateSectionKey, string>> = {
  today: "Today",
  yesterday: "Yesterday",
  thisWeek: "This week",
  thisMonth: "This month",
  older: "Older",
};

export type HistoryRow =
  | {
      readonly type: "header";
      readonly key: string;
      readonly section: DateSectionKey;
      readonly label: string;
    }
  | {
      readonly type: "entry";
      readonly key: string;
      readonly entry: AgentHistoryEntry;
    };

export interface HighlightSegment {
  readonly start: number;
  readonly text: string;
  readonly marked: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Maps a timestamp to its calendar-day history bucket relative to `now`. */
export function deriveDateSectionKey(timestamp: number, now: number): DateSectionKey {
  const nowDate = new Date(now);
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const yesterdayStart = todayStart - DAY_MS;

  const atDate = new Date(timestamp);
  const activityStart = new Date(atDate.getFullYear(), atDate.getMonth(), atDate.getDate()).getTime();

  if (activityStart >= todayStart) return "today";
  if (activityStart >= yesterdayStart) return "yesterday";

  const diffDays = Math.floor((todayStart - activityStart) / DAY_MS);
  if (diffDays <= 7) return "thisWeek";
  if (diffDays <= 30) return "thisMonth";
  return "older";
}

/** Flattens chronologically sorted history entries into virtual-list header and entry rows. */
export function buildHistoryRows(
  entries: readonly AgentHistoryEntry[],
  now: number,
): readonly HistoryRow[] {
  const buckets = new Map<DateSectionKey, AgentHistoryEntry[]>();
  for (const entry of entries) {
    const section = deriveDateSectionKey(entry.updatedAt, now);
    const list = buckets.get(section);
    if (list) list.push(entry);
    else buckets.set(section, [entry]);
  }

  const rows: HistoryRow[] = [];
  for (const section of DATE_SECTION_ORDER) {
    const list = buckets.get(section);
    if (!list || list.length === 0) continue;
    rows.push({
      type: "header",
      key: `header:${section}`,
      section,
      label: DATE_SECTION_LABELS[section],
    });
    for (const entry of list) {
      rows.push({
        type: "entry",
        key: `${entry.serverId}:${entry.id}`,
        entry,
      });
    }
  }
  return rows;
}

/**
 * Splits `text` into marked and unmarked runs for every whitespace-separated token in `query`
 * (case-insensitive), merging overlapping ranges.
 */
export function findHighlightSegments(query: string, text: string): readonly HighlightSegment[] {
  if (!text) return [];
  const tokens = query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [{ start: 0, text, marked: false }];

  const lower = text.toLocaleLowerCase();
  const ranges: { start: number; end: number }[] = [];
  for (const token of tokens) {
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(token, from);
      if (idx === -1) break;
      ranges.push({ start: idx, end: idx + token.length });
      from = idx + token.length;
    }
  }
  if (ranges.length === 0) return [{ start: 0, text, marked: false }];

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const range of merged) {
    if (range.start > cursor) {
      segments.push({ start: cursor, text: text.slice(cursor, range.start), marked: false });
    }
    segments.push({ start: range.start, text: text.slice(range.start, range.end), marked: true });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({ start: cursor, text: text.slice(cursor), marked: false });
  }
  return segments;
}

/** Narrowest container width that still leaves wide 5-column rows readable without clipping. */
export function minWideHistoryWidth(showHostColumn: boolean): number {
  return showHostColumn ? 870 : 720;
}
