import { describe, expect, open, test } from "nsh/test";

import {
  buildQuotaResumeSchedule,
  findScheduledResume,
  formatRemaining,
  parseLocalDateTime,
  parseQuotaFailure,
  RESET_GRACE_MS,
  suggestedResumeAt,
} from "./quota-resume";

const FAILURE_ID = "22222222-2222-4222-8222-222222222222";
const OPEN = { width: 800, height: 600, platform: "linux" } as const;

describe("quota resume helpers", () => {
  test("parses valid quotaFailure and rejects invalid ids", () => {
    expect(parseQuotaFailure({ id: "not-a-uuid" })).toBeUndefined();
    expect(parseQuotaFailure(null)).toBeUndefined();
    expect(
      parseQuotaFailure({ id: FAILURE_ID, resetsAt: "2030-01-01T10:00:00Z", window: "5h" }),
    ).toEqual({
      id: FAILURE_ID,
      resetsAt: "2030-01-01T10:00:00Z",
      window: "5h",
    });
  });

  test("adds grace window and rounds suggested resume time up to minute", () => {
    const now = Date.parse("2030-01-01T08:00:12Z");
    const resetsAt = "2030-01-01T09:00:12Z";
    const expected = new Date(
      Math.ceil((Date.parse(resetsAt) + RESET_GRACE_MS) / 60_000) * 60_000,
    ).toISOString();
    expect(suggestedResumeAt({ id: FAILURE_ID, resetsAt }, now)).toBe(expected);
    expect(suggestedResumeAt({ id: FAILURE_ID, resetsAt: "2030-01-01T07:50:00Z" }, now)).toBeNull();
  });

  test("formats remaining time and builds one-shot resume schedule", () => {
    expect(formatRemaining(45_000)).toBe("45s");
    expect(formatRemaining(12 * 60_000)).toBe("12m");
    expect(formatRemaining(95 * 60_000)).toBe("1h 35m");
    expect(parseLocalDateTime("2030-02-30 10:00")).toBeNull();

    const entry = buildQuotaResumeSchedule({
      serverId: "s1",
      workspaceId: "s1/w1",
      agentId: "s1/a1",
      quotaFailureId: FAILURE_ID,
      runAtIso: "2030-01-01T09:03:00.000Z",
    });
    expect(entry.quotaFailureId).toBe(FAILURE_ID);
    expect(entry.cadence).toEqual({ kind: "once", at: "2030-01-01T09:03:00.000Z" });
    expect(entry.targetType).toBe("agent");
    expect(entry.targetAgentId).toBe("s1/a1");
    expect(entry.maxRuns).toBe(1);
    expect(findScheduledResume([entry], FAILURE_ID, "s1/a1")?.id).toBe(entry.id);
    expect(findScheduledResume([{ ...entry, status: "completed" }], FAILURE_ID, "s1/a1")).toBeUndefined();
  });
});

describe("QuotaResumeCard and QuotaFailureNotice", () => {
  test("expands paused notice, schedules resume, cancels it, and hides when unsupported", async () => {
    const app = await open("./quota-resume.fixture.tsx", OPEN);
    await app.waitFor("Claude Code limit reached");
    expect(app.texts()).toContain("5h");

    // Expand historical failure notice
    await app.press("label:Paused at limit");
    await app.waitFor("Claude usage limit reached until reset.");

    // Schedule auto-resume
    const resumeBtn = app.texts().find((t) => t.startsWith("Resume "));
    expect(resumeBtn).toBeTruthy();
    await app.press(resumeBtn!);
    await app.waitFor("Cancel");
    expect(app.texts().join("\n")).toContain(`save:${FAILURE_ID}:s1/a1:once`);

    // Cancel scheduled resume
    await app.press("Cancel");
    await app.waitFor("Custom time");
    expect(app.texts().join("\n")).toContain("delete:s1/sch-resume-1");

    // Error state on rejected save
    await app.press("toggle-fail");
    const retryBtn = app.texts().find((t) => t.startsWith("Resume "));
    await app.press(retryBtn!);
    await app.waitFor("Schedule rejected by host");

    // Hidden when host does not support schedules
    await app.press("toggle-schedules");
    await app.waitUntil(() => !app.texts().includes("Claude Code limit reached"));

    app.dispose();
  });
});
