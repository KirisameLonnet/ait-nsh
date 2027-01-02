import { describe, expect, open, test } from "nsh/test";

import type { UsageHistoryPoint, UsageReport, UsageWindow } from "@/contracts";

import {
  buildDailyUsageSeries,
  buildModelBreakdown,
  chunkGridRows,
  computeDateTickIndices,
  computeUsageKpis,
  describeUsageProblem,
  findTightestWindowId,
  formatShortMonthDay,
  maskAccountLabel,
  partitionUsageReports,
  usageGridColumns,
  usageWindowPercentOrNull,
} from "./usage-model";
import {
  formatCompactNumber,
  formatDurationCountdown,
  formatWindowMetric,
  usageWindowPercent,
} from "./UsageSettingsPage";

function makeWindow(overrides: Partial<UsageWindow> = {}): UsageWindow {
  return {
    id: "w",
    label: "5h",
    used: 25,
    limit: 100,
    unit: "percent",
    pinned: false,
    ...overrides,
  };
}

function makeReport(overrides: Partial<UsageReport> = {}): UsageReport {
  return {
    serverId: "s1",
    providerId: "claude",
    providerName: "Claude",
    updatedAt: 1_000,
    windows: [],
    history: [],
    ...overrides,
  };
}

describe("usage helpers & model", () => {
  test("formats metrics, countdowns, and unknown percentages without treating missing as 0", () => {
    expect(formatCompactNumber(1500)).toBe("1.5K");
    expect(formatCompactNumber(2_500_000)).toBe("2.5M");
    expect(formatDurationCountdown(3_660_000, 0)).toBe("1h 1m");
    expect(usageWindowPercent(makeWindow({ used: 25 }))).toBe(25);
    expect(formatWindowMetric(makeWindow({ used: 25 }), true)).toBe("75% left");

    const unknownWin = makeWindow({ used: 0, unknown: true });
    expect(usageWindowPercentOrNull(unknownWin)).toBeNull();
    expect(formatWindowMetric(unknownWin, false)).toBe("—");
    expect(formatWindowMetric(unknownWin, true)).toBe("—");
  });

  test("masks email addresses in account labels while preserving plain names", () => {
    expect(maskAccountLabel("person@example.com")).toBe("pe***@example.com");
    expect(maskAccountLabel("ab@example.com")).toBe("a***@example.com");
    expect(maskAccountLabel("x@example.com")).toBe("*@example.com");
    expect(maskAccountLabel("Team Workspace")).toBe("Team Workspace");
    expect(maskAccountLabel("  ")).toBeUndefined();
  });

  test("describes expired, rejected, no_quota, and error states cleanly", () => {
    expect(
      describeUsageProblem(
        makeReport({
          status: "unavailable",
          problem: { kind: "rejected", status: 401, refreshedBy: "codex login" },
        }),
      ),
    ).toMatchObject({ tone: "destructive", reason: "Not signed in · Run codex login" });

    expect(
      describeUsageProblem(
        makeReport({
          status: "unavailable",
          problem: {
            kind: "expired",
            expiresAt: "2027-01-01T00:00:00Z",
            refreshedBy: "claude /login",
          },
        }),
      ),
    ).toMatchObject({ tone: "destructive", reason: "Session expired · Run claude /login" });

    expect(
      describeUsageProblem(
        makeReport({
          status: "unavailable",
          problem: { kind: "no_quota", detail: "" },
        }),
      ),
    ).toMatchObject({ tone: "muted", reason: "This provider does not report plan quotas" });

    expect(
      describeUsageProblem(
        makeReport({ status: "error", error: "Upstream 503" }),
      ),
    ).toMatchObject({ tone: "destructive", reason: "Upstream 503" });
  });

  test("partitions active quota cards vs compact unavailable rows and picks tightest window", () => {
    const activeReport = makeReport({ providerId: "claude", windows: [makeWindow()] });
    const compactReport = makeReport({ providerId: "opencode", status: "unavailable", windows: [] });
    const split = partitionUsageReports([activeReport, compactReport]);
    expect(split.active.map((r) => r.providerId)).toEqual(["claude"]);
    expect(split.compact.map((r) => r.providerId)).toEqual(["opencode"]);

    const now = 10_000_000;
    const tight = findTightestWindowId(
      [
        makeWindow({ id: "low", used: 30, resetsAt: now + 7_200_000 }),
        makeWindow({ id: "high", used: 85, resetsAt: now + 7_200_000 }),
        makeWindow({
          id: "depleting",
          used: 70,
          resetsAt: now + 7_200_000,
          runsOutAt: now + 1_800_000,
          shortfallPct: 20,
        }),
      ],
      now,
    );
    expect(tight).toBe("depleting");
  });

  test("computes adaptive grid columns and pads rows cleanly", () => {
    expect(usageGridColumns(1360, 4)).toBe(3);
    expect(usageGridColumns(1360, 2)).toBe(2);
    expect(usageGridColumns(820, 4)).toBe(2);
    expect(usageGridColumns(650, 4)).toBe(1);
    expect(chunkGridRows(["a", "b", "c", "d"], 3)).toEqual([
      ["a", "b", "c"],
      ["d", null, null],
    ]);
  });

  test("zero-fills missing dates into continuous 7d/30d timelines and thins x-axis ticks by width", () => {
    const history: UsageHistoryPoint[] = [
      { date: "2026-12-01", providerId: "claude", modelId: "sonnet", inputTokens: 100, outputTokens: 50 },
      { date: "2026-12-04", providerId: "claude", modelId: "sonnet", inputTokens: 200, outputTokens: 100 },
      { date: "2026-12-04", providerId: "codex", modelId: "gpt-5", inputTokens: 500, outputTokens: 50 },
    ];
    expect(formatShortMonthDay("2026-12-04")).toBe("Dec 4");

    const seven = buildDailyUsageSeries(history, 7, { anchorDate: "2026-12-04" });
    expect(seven.length).toBe(7);
    expect(seven[0]!.date).toBe("2026-11-28");
    expect(seven[6]!.date).toBe("2026-12-04");
    expect(seven[4]!.totalTokens).toBe(0); // Dec 2 missing -> zero filled
    expect(seven[6]!.totalTokens).toBe(850);
    expect(seven[6]!.topModels.map((m) => m.modelId)).toEqual(["gpt-5", "sonnet"]);

    const thirty = buildDailyUsageSeries(history, 30, { anchorDate: "2026-12-04" });
    expect(thirty.length).toBe(30);

    // Narrow chart width thins 30 days down to avoid label overlap, wide shows more.
    const narrowTicks = computeDateTickIndices(30, 320, 64);
    const wideTicks = computeDateTickIndices(30, 960, 64);
    expect(narrowTicks.length).toBeLessThanOrEqual(5);
    expect(narrowTicks[0]).toBe(0);
    expect(narrowTicks[narrowTicks.length - 1]).toBe(29);
    expect(wideTicks.length).toBeGreaterThan(narrowTicks.length);

    const kpis = computeUsageKpis(history, { anchorDate: "2026-12-04" });
    expect(kpis.todayTokens).toBe(850);
    expect(kpis.last7dTokens).toBe(1000);
    expect(kpis.topModel?.modelId).toBe("gpt-5");

    const breakdown = buildModelBreakdown(history);
    expect(breakdown.map((r) => r.modelId)).toEqual(["gpt-5", "sonnet"]);
    expect(Math.round(breakdown[0]!.sharePct)).toBe(55);
  });
});

describe("UsageSettingsPage UI", () => {
  test("wide viewport renders multi-column quota grid, masked emails, compact unavailable rows, 7d/30d chart, and expandable model list", async () => {
    const app = await open("usage.fixture.tsx", { width: 1400, height: 1100, platform: "linux" });
    try {
      await app.waitFor("id:usage-provider-grid");
      const texts = app.texts();

      // KPI strip + masked email addresses + unknown window rendered as dash
      expect(texts).toContain("Today");
      expect(texts).toContain("Last 7 days");
      expect(texts).toContain("Last 30 days");
      expect(texts).toContain("Top model");
      expect(texts).toContain("de***@example.com");
      expect(texts).toContain("te***@example.com");
      expect(texts).not.toContain("developer.ops@example.com");
      expect(texts).toContain("—");

      // No noisy text Refresh / Refresh All buttons
      expect(texts).not.toContain("Refresh");
      expect(texts).not.toContain("Refresh All");

      // Adaptive multi-column grid: Claude, Codex, Antigravity sit side by side on row 1
      const claudeBox = app.layout("id:usage-card-claude");
      const codexBox = app.layout("id:usage-card-codex");
      const agBox = app.layout("id:usage-card-antigravity");
      expect(claudeBox).not.toBeNull();
      expect(codexBox).not.toBeNull();
      expect(agBox).not.toBeNull();
      expect(Math.abs(claudeBox!.y - codexBox!.y)).toBeLessThan(4);
      expect(Math.abs(codexBox!.y - agBox!.y)).toBeLessThan(4);

      // Compact unavailable / failed rows explain why clearly
      expect(texts.some((t) => t.includes("Not signed in · Run gh auth login"))).toBe(true);
      expect(texts.some((t) => t.includes("Session expired · Run pi login"))).toBe(true);
      expect(texts.some((t) => t.includes("This provider does not report plan quotas"))).toBe(true);
      expect(texts.some((t) => t.includes("Quota endpoint timed out"))).toBe(true);

      // 7d/30d chart range switch works
      await app.press("text:7d");
      await app.waitUntil(() => app.texts().some((t) => t.includes("Last 7 days")));

      // Long model list defaults to top 8 and expands to all 10
      await app.waitFor("text:Show all 10 models");
      expect(app.texts()).not.toContain("deepseek-v3");
      await app.press("text:Show all 10 models");
      await app.waitFor("text:deepseek-v3");
      expect(app.texts()).toContain("Show top 8");
    } finally {
      app.dispose();
    }
  });

  test("narrow viewport stacks provider cards into 1 column", async () => {
    const app = await open("usage.fixture.tsx", { width: 700, height: 1100, platform: "linux" });
    try {
      await app.waitFor("id:usage-provider-grid");
      const claudeBox = app.layout("id:usage-card-claude");
      const codexBox = app.layout("id:usage-card-codex");
      expect(claudeBox).not.toBeNull();
      expect(codexBox).not.toBeNull();
      expect(codexBox!.y).toBeGreaterThan(claudeBox!.y + 40);
      expect(claudeBox!.x + claudeBox!.width).toBeLessThanOrEqual(700);
    } finally {
      app.dispose();
    }
  });

  test("handles loading skeleton, stale-while-revalidate, refresh failure, offline state, and sidebar summary host setting", async () => {
    const app = await open("usage.fixture.tsx", { width: 1000, height: 960, platform: "linux" });
    try {
      await app.waitFor("Display");
      await app.waitFor("Sidebar summary host");

      await app.press("Show this host");
      await app.waitFor("This host");
      expect(app.texts().some((t) => t.includes("sidebar:host-secondary"))).toBe(true);

      // Initial loading with no data -> skeleton
      await app.press("set-loading");
      await app.waitFor("id:usage-loading-skeleton");

      // Stale-while-revalidate: existing reports stay visible while loading
      await app.press("set-stale-loading");
      await app.waitFor("id:usage-provider-grid");
      expect(app.shows("id:usage-loading-skeleton")).toBe(false);

      // Refresh failure via icon button
      await app.press("set-ready");
      await app.press("fail-refresh");
      await app.press("label:Refresh all usage");
      await app.waitFor("Unable to refresh usage");
      await app.waitFor("quota endpoint down");

      // Offline state
      await app.press("set-offline");
      await app.waitFor("Connect to Build Box to see usage");
    } finally {
      app.dispose();
    }
  });
});
