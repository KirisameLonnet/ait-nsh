import { describe, expect, open, test } from "nsh/test";

import {
  computeNextScheduleRuns,
  formatLocalDateTime,
  formatScheduleCadence,
  isValidMaxRuns,
  parseLocalDateTime,
  validateCronExpression,
} from "./ScheduleFormSheet";
import { filterSchedulesByBucket, paginateSchedules } from "./SchedulesView";

describe("schedule helpers", () => {
  test("parses and formats local datetime and maxRuns", () => {
    const iso = parseLocalDateTime("2030-05-01 09:30");
    expect(iso).not.toBeNull();
    expect(formatLocalDateTime(iso!)).toBe("2030-05-01 09:30");
    expect(parseLocalDateTime("2030-02-30 09:30")).toBeNull();
    expect(parseLocalDateTime("not-a-date")).toBeNull();
    expect(isValidMaxRuns("")).toBe(true);
    expect(isValidMaxRuns("5")).toBe(true);
    expect(isValidMaxRuns("0")).toBe(false);
    expect(isValidMaxRuns("-2")).toBe(false);
    expect(isValidMaxRuns("1.5")).toBe(false);
  });

  test("handles once cadence preview and label", () => {
    const at = "2030-05-01T09:00:00.000Z";
    expect(computeNextScheduleRuns({ kind: "once", at })).toEqual([Date.parse(at)]);
    expect(formatScheduleCadence({ kind: "once", at })).toContain("Once at");
    expect(validateCronExpression("0 9 * * 1-5").ok).toBe(true);
    expect(validateCronExpression("bad cron").ok).toBe(false);
  });

  test("filters active/ended and paginates", () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      id: `s1/sch-${i}`,
      serverId: "s1",
      name: `Task ${i}`,
      prompt: "Run",
      status: i < 22 ? ("upcoming" as const) : ("completed" as const),
      cadence: { kind: "every" as const, intervalMinutes: 60 },
    }));
    const active = filterSchedulesByBucket(items, "active");
    const ended = filterSchedulesByBucket(items, "ended");
    expect(active.length).toBe(22);
    expect(ended.length).toBe(3);

    const p1 = paginateSchedules(active, 1, 20);
    expect(p1.items.length).toBe(20);
    expect(p1.page).toBe(1);
    expect(p1.pageCount).toBe(2);

    const p2 = paginateSchedules(active, 2, 20);
    expect(p2.items.length).toBe(2);
    expect(p2.page).toBe(2);
  });
});

describe("SchedulesView", () => {
  test("filters Active/Ended and opens run history output and agent conversation", async () => {
    const app = await open("schedules.fixture.tsx", { width: 1100, height: 900, platform: "linux" });
    await app.waitFor("Morning check");
    expect(app.texts()).not.toContain("Done task");

    await app.press("Ended (1)");
    await app.waitFor("Done task");
    expect(app.texts()).not.toContain("Morning check");

    await app.press("Active (1)");
    await app.waitFor("Morning check");
    await app.press("History");
    await app.waitFor("Run history");
    await app.waitFor("Succeeded");
    await app.press("Details");
    await app.waitFor("Check passed cleanly");
    await app.press("Open agent");
    await app.waitUntil(() => app.texts().some((t) => t.includes("agent-sched-1")));
    app.dispose();
  });
});
