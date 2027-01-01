import { describe, expect, open, test } from "nsh/test";

import {
  formatCompactNumber,
  formatDurationCountdown,
  formatWindowMetric,
  usageWindowPercent,
} from "./UsageSettingsPage";

describe("usage helpers", () => {
  test("formats metrics and countdowns", () => {
    expect(formatCompactNumber(1500)).toBe("1.5K");
    expect(formatCompactNumber(2_500_000)).toBe("2.5M");
    expect(formatDurationCountdown(3_660_000, 0)).toBe("1h 1m");
    expect(usageWindowPercent({ id: "w", label: "5h", used: 25, limit: 100, unit: "percent", pinned: false })).toBe(25);
    expect(
      formatWindowMetric({ id: "w", label: "5h", used: 25, limit: 100, unit: "percent", pinned: false }, true),
    ).toBe("75% left");
  });
});

describe("UsageSettingsPage", () => {
  test("shows refresh failure, offline state, and sidebar summary host setting", async () => {
    const app = await open("usage.fixture.tsx", { width: 1000, height: 900, platform: "linux" });
    await app.waitFor("Display");
    await app.waitFor("Sidebar summary host");

    await app.press("Show this host");
    await app.waitFor("This host");
    expect(app.texts().some((t) => t.includes("sidebar:host-secondary"))).toBe(true);

    await app.press("fail-refresh");
    await app.press("Refresh All");
    await app.waitFor("Unable to refresh usage");
    await app.waitFor("quota endpoint down");

    await app.press("set-offline");
    await app.waitFor("Connect to Build Box to see usage");
    app.dispose();
  });
});
