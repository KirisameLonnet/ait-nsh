import { describe, expect, open, test } from "nsh/test";

import type { HostMetricsSample, HostSystemMetrics } from "@/contracts";

import {
  buildSeriesSegments,
  computeNetworkScaleMax,
  formatBytes,
  formatPercentParts,
  formatPlatformName,
  formatRate,
  formatUptime,
  HOST_HISTORY_CAPACITY,
  HostMonitorHistory,
  normalizeDisks,
  resolveHostMonitorState,
  resolveMonitorHostId,
  sameNormalizedDisks,
  sampleFromMetrics,
  sampleMemoryPercent,
} from "./host-monitor-model";

const ENTRY = "host-monitor.fixture.tsx";

function makeSample(
  at: number,
  overrides: Partial<HostMetricsSample> = {},
): HostMetricsSample {
  return {
    at,
    cpuPercent: 25,
    memoryUsedBytes: 8 * 1024 ** 3,
    memoryTotalBytes: 16 * 1024 ** 3,
    memoryPressurePercent: null,
    rxBytesPerSec: 1024,
    txBytesPerSec: 512,
    ...overrides,
  };
}

describe("host monitor ring buffer", () => {
  test("caps each host at 60 samples and evicts oldest in chronological order", () => {
    const history = new HostMonitorHistory(HOST_HISTORY_CAPACITY);
    for (let i = 0; i < 85; i += 1) {
      history.pushSample("host-a", makeSample(1_000 + i * 2_000, { cpuPercent: i }));
    }
    const list = history.samples("host-a");
    expect(list.length).toBe(60);
    expect(list[0]!.cpuPercent).toBe(25);
    expect(list[list.length - 1]!.cpuPercent).toBe(84);
  });

  test("deduplicates identical timestamps and ignores out-of-order older samples", () => {
    const history = new HostMonitorHistory(10);
    history.pushSample("host-a", makeSample(10_000, { cpuPercent: 10 }));
    history.pushSample("host-a", makeSample(10_000, { cpuPercent: 10 }));
    history.pushSample("host-a", makeSample(8_000, { cpuPercent: 99 }));
    history.pushSample("host-a", makeSample(12_000, { cpuPercent: 20 }));
    expect(history.samples("host-a").map((s) => [s.at, s.cpuPercent])).toEqual([
      [10_000, 10],
      [12_000, 20],
    ]);
  });

  test("isolates history per host so switching hosts never mixes series", () => {
    const history = new HostMonitorHistory(60);
    history.pushSample("host-a", makeSample(2_000, { cpuPercent: 12 }));
    history.pushSample("host-a", makeSample(4_000, { cpuPercent: 14 }));
    history.pushSample("host-b", makeSample(2_000, { cpuPercent: 88 }));
    history.pushSample("host-b", makeSample(4_000, { cpuPercent: 91 }));

    expect(history.samples("host-a").map((s) => s.cpuPercent)).toEqual([12, 14]);
    expect(history.samples("host-b").map((s) => s.cpuPercent)).toEqual([88, 91]);
    expect(history.samples("host-c")).toEqual([]);
  });

  test("preserves null missing values from metrics without inventing zeros", () => {
    const metrics: HostSystemMetrics = {
      cpuPercent: 0,
      cpuPercentRaw: null,
      memoryUsedBytes: 0,
      memoryTotalBytes: 0,
      sampledAt: 5_000,
    };
    const sample = sampleFromMetrics(metrics);
    expect(sample.cpuPercent).toBeNull();
    expect(sampleMemoryPercent(sample)).toBeNull();
    expect(sample.rxBytesPerSec).toBeNull();
    expect(sample.txBytesPerSec).toBeNull();
  });
});

describe("host monitor series segmentation & scaling", () => {
  test("breaks line on missing (null) samples instead of plotting 0", () => {
    const samples: HostMetricsSample[] = [
      makeSample(10_000, { cpuPercent: 20 }),
      makeSample(12_000, { cpuPercent: 30 }),
      makeSample(14_000, { cpuPercent: null }),
      makeSample(16_000, { cpuPercent: 50 }),
      makeSample(18_000, { cpuPercent: 60 }),
    ];
    const model = buildSeriesSegments(samples, (s) => s.cpuPercent);
    expect(model.hasLine).toBe(true);
    expect(model.segments.length).toBe(2);
    expect(model.segments[0]!.points.map((p) => p.value)).toEqual([20, 30]);
    expect(model.segments[1]!.points.map((p) => p.value)).toEqual([50, 60]);
    expect(model.windowSeconds).toBe(8);
  });

  test("breaks line across timestamp gaps exceeding 10 seconds", () => {
    const samples: HostMetricsSample[] = [
      makeSample(10_000, { cpuPercent: 15 }),
      makeSample(12_000, { cpuPercent: 18 }),
      makeSample(35_000, { cpuPercent: 40 }),
      makeSample(37_000, { cpuPercent: 44 }),
    ];
    const model = buildSeriesSegments(samples, (s) => s.cpuPercent);
    expect(model.segments.length).toBe(2);
    expect(model.segments[0]!.points.map((p) => p.at)).toEqual([10_000, 12_000]);
    expect(model.segments[1]!.points.map((p) => p.at)).toEqual([35_000, 37_000]);
  });

  test("omits single isolated points so hasLine stays false until >= 2 contiguous points exist", () => {
    const samples: HostMetricsSample[] = [
      makeSample(10_000, { cpuPercent: 15 }),
      makeSample(12_000, { cpuPercent: null }),
      makeSample(14_000, { cpuPercent: 40 }),
    ];
    const model = buildSeriesSegments(samples, (s) => s.cpuPercent);
    expect(model.hasLine).toBe(false);
    expect(model.segments.length).toBe(0);
  });

  test("computes power-of-two network ceiling ignoring null samples", () => {
    const samples: HostMetricsSample[] = [
      makeSample(10_000, { rxBytesPerSec: null, txBytesPerSec: null }),
      makeSample(12_000, { rxBytesPerSec: 3_000, txBytesPerSec: 500 }),
    ];
    expect(computeNetworkScaleMax(samples)).toBe(4096);
    expect(computeNetworkScaleMax([makeSample(10_000, { rxBytesPerSec: null, txBytesPerSec: null })])).toBe(
      1024,
    );
  });
});

describe("host monitor selection, states & formatting", () => {
  test("resolves host selection and keeps offline picked host until removed", () => {
    const hosts = [{ id: "h1" }, { id: "h2" }];
    expect(resolveMonitorHostId(hosts, null, "h1")).toBe("h1");
    expect(resolveMonitorHostId(hosts, "h2", "h1")).toBe("h2");
    expect(resolveMonitorHostId(hosts, "gone", "h1")).toBe("h1");
    expect(resolveMonitorHostId(hosts, null, null)).toBe("h1");
  });

  test("resolves offline, upgrade, failed, loading, and live states", () => {
    expect(
      resolveHostMonitorState({ status: "offline", supported: true, hasMetrics: true }),
    ).toEqual({ state: "offline", stale: true });
    expect(
      resolveHostMonitorState({ status: "online", supported: false, hasMetrics: false }),
    ).toEqual({ state: "upgrade", stale: true });
    expect(
      resolveHostMonitorState({
        status: "online",
        supported: true,
        statsState: { status: "error", error: "boom" },
        hasMetrics: true,
      }),
    ).toEqual({ state: "failed", stale: true });
    expect(
      resolveHostMonitorState({ status: "online", supported: true, hasMetrics: false }),
    ).toEqual({ state: "loading", stale: false });
    expect(
      resolveHostMonitorState({ status: "online", supported: true, hasMetrics: true }),
    ).toEqual({ state: null, stale: false });
  });

  test("formats percentages, bytes, rates, uptime, platforms, and normalized disks", () => {
    expect(formatPercentParts(null)).toEqual({ text: "—" });
    expect(formatPercentParts(6.42)).toEqual({ text: "6.4", unit: "%" });
    expect(formatPercentParts(42.7)).toEqual({ text: "43", unit: "%" });
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatRate(null)).toBe("—");
    expect(formatUptime(4 * 86400 + 3 * 3600)).toBe("4d 3h");
    expect(formatUptime(45 * 60)).toBe("45m");
    expect(formatUptime(20)).toBe("<1m");
    expect(formatPlatformName("macos")).toBe("macOS");
    expect(formatPlatformName("linux")).toBe("Linux");

    const disks = normalizeDisks({
      cpuPercent: 10,
      memoryUsedBytes: 100,
      memoryTotalBytes: 200,
      platform: "macos",
      disks: [
        { mount: "/Volumes/Work", totalBytes: 2000, availableBytes: 500 },
        { mount: "/", totalBytes: 1000, availableBytes: 400 },
      ],
    });
    expect(disks.map((d) => d.mount)).toEqual(["/", "/Volumes/Work"]);
    expect(disks[0]!.label).toBe("APFS");
    expect(disks[0]!.usedBytes).toBe(600);
    expect(sameNormalizedDisks(disks, [...disks])).toBe(true);
  });
});

describe("HostMonitor UI", () => {
  test("opens online monitor popover with CPU, memory, network, disks, and footer; updates on tick and closes cleanly", async () => {
    const app = await open(ENTRY, { width: 1280, height: 760, platform: "linux" });
    try {
      await app.waitFor("label:Host status: Studio Mac");
      expect(app.shows("id:host-monitor-popover")).toBe(false);

      await app.press("label:Host status: Studio Mac");
      await app.waitFor("id:host-monitor-popover");
      const texts = app.texts();
      expect(texts).toContain("Studio Mac");
      expect(texts).not.toContain("__follow__");
      expect(texts).toContain("Live");
      expect(texts).toContain("4 ms");
      expect(texts).toContain("CPU");
      expect(texts).toContain("Memory pressure");
      expect(texts).toContain("Network");
      expect(texts).toContain("APFS");
      expect(texts).toContain("/Volumes/Work");
      expect(texts.some((t) => t.includes("macOS · 12 cores · Up 4d 3h · v0.12.4"))).toBe(true);

      // Verify popover fits comfortably without clipping inside the viewport.
      const box = app.layout("id:host-monitor-popover");
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(340);
      expect(box!.width).toBeLessThanOrEqual(400);
      expect(box!.height).toBeLessThan(560);

      // Close button disposes popover content.
      await app.press("label:Close host monitor");
      await app.waitUntil(() => !app.shows("id:host-monitor-popover"));
    } finally {
      app.dispose();
    }
  });

  test("switches hosts inside popover without cross-host data leakage", async () => {
    const app = await open(ENTRY, { width: 1280, height: 760, platform: "linux" });
    try {
      await app.waitFor("label:Host status: Studio Mac");
      await app.press("label:Host status: Studio Mac");
      await app.waitFor("id:host-monitor-popover");
      expect(app.texts().some((t) => t.includes("macOS · 12 cores"))).toBe(true);

      await app.press("label:Select monitored host");
      await app.waitFor("text:Build Linux");
      await app.press("text:Build Linux");
      await app.waitUntil(() => app.texts().some((t) => t.includes("Linux · 32 cores")));
      expect(app.texts()).toContain("18 ms");
      expect(app.texts()).toContain("/data");
      expect(app.texts()).not.toContain("APFS");

      // Switch to offline host in the same switcher
      await app.press("label:Select monitored host");
      await app.waitFor("text:Edge Node");
      await app.press("text:Edge Node");
      await app.waitUntil(() => app.texts().includes("SSH tunnel closed."));
      expect(app.texts()).toContain("Offline");
      expect(app.texts()).toContain("Reconnect");

      // Return to Follow workspace
      await app.press("label:Select monitored host");
      await app.waitFor("text:Follow workspace");
      await app.press("text:Follow workspace");
      await app.waitUntil(() => app.texts().some((t) => t.includes("macOS · 12 cores")));
    } finally {
      app.dispose();
    }
  });

  test("renders offline, upgrade, failed, and loading states with working Reconnect and Retry actions", async () => {
    const app = await open(ENTRY, { width: 1280, height: 760, platform: "linux" });
    try {
      // Offline state
      await app.press("label:scenario offline");
      await app.waitFor("label:Host offline: Studio Mac. Click to reconnect");
      await app.press("label:Host offline: Studio Mac. Click to reconnect");
      await app.waitFor("id:host-monitor-popover");
      expect(app.texts()).toContain("Offline");
      expect(app.texts()).toContain("Connection to daemon lost.");
      await app.press("text:Reconnect");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("reconnect:host-studio"));
      await app.press("label:Close host monitor");
      await app.waitUntil(() => !app.shows("id:host-monitor-popover"));

      // Upgrade state
      await app.press("label:scenario upgrade");
      await app.waitFor("label:Host status: Studio Mac");
      await app.press("label:Host status: Studio Mac");
      await app.waitFor("text:Update this host to view resource statistics.");
      expect(app.texts()).toContain("Paused");
      await app.press("label:Close host monitor");
      await app.waitUntil(() => !app.shows("id:host-monitor-popover"));

      // Failed state with Retry button
      await app.press("label:scenario failed");
      await app.press("label:Host status: Studio Mac");
      await app.waitFor("text:Stats request timed out.");
      expect(app.texts()).toContain("Paused");
      await app.press("text:Retry");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("retryStats:host-studio"));
      await app.press("label:Close host monitor");
      await app.waitUntil(() => !app.shows("id:host-monitor-popover"));

      // Loading state
      await app.press("label:scenario loading");
      await app.press("label:Host status: Studio Mac");
      await app.waitFor("text:Reading host statistics…");
      expect(app.texts()).toContain("Loading");
    } finally {
      app.dispose();
    }
  });
});
