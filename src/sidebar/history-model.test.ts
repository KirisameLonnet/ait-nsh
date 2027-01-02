import { describe, expect, test } from "nsh/test";

import type { AgentHistoryEntry } from "@/contracts";

import {
  buildHistoryRows,
  deriveDateSectionKey,
  findHighlightSegments,
  minWideHistoryWidth,
} from "./history-model";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date(2027, 0, 15, 14, 30, 0).getTime();

const entry = (id: string, updatedAt: number): AgentHistoryEntry => ({
  id,
  serverId: "h1",
  workspaceId: "w1",
  title: `Session ${id}`,
  status: "idle",
  providerId: "claude",
  modelId: "sonnet",
  cwd: "/repo",
  createdAt: updatedAt,
  updatedAt,
});

describe("history date grouping", () => {
  test("assigns today, yesterday, this week, this month, and older buckets", () => {
    expect(deriveDateSectionKey(NOW - 60_000, NOW)).toBe("today");
    expect(deriveDateSectionKey(NOW - DAY_MS, NOW)).toBe("yesterday");
    expect(deriveDateSectionKey(NOW - 4 * DAY_MS, NOW)).toBe("thisWeek");
    expect(deriveDateSectionKey(NOW - 20 * DAY_MS, NOW)).toBe("thisMonth");
    expect(deriveDateSectionKey(NOW - 45 * DAY_MS, NOW)).toBe("older");
  });

  test("flattens entries into ordered date sections omitting empty buckets", () => {
    const rows = buildHistoryRows(
      [
        entry("a", NOW - 10_000),
        entry("b", NOW - 5 * DAY_MS),
        entry("c", NOW - 60 * DAY_MS),
      ],
      NOW,
    );
    expect(rows.map((r) => (r.type === "header" ? `#${r.label}` : r.entry.id))).toEqual([
      "#Today",
      "a",
      "#This week",
      "b",
      "#Older",
      "c",
    ]);
  });
});

describe("history search highlighting", () => {
  test("highlights multiple query words case-insensitively and merges overlaps", () => {
    expect(findHighlightSegments("refactor auth", "Refactor OAuth flow")).toEqual([
      { start: 0, text: "Refactor", marked: true },
      { start: 8, text: " O", marked: false },
      { start: 10, text: "Auth", marked: true },
      { start: 14, text: " flow", marked: false },
    ]);
    expect(findHighlightSegments("", "Plain text")).toEqual([
      { start: 0, text: "Plain text", marked: false },
    ]);
  });

  test("keeps wide-row threshold wider when host column is visible", () => {
    expect(minWideHistoryWidth(true)).toBeGreaterThan(760);
    expect(minWideHistoryWidth(false)).toBeLessThan(760);
  });
});
