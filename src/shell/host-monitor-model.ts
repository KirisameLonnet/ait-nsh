// Pure data model, per-host ring buffer, gap-aware series segmentation, and formatters
// for the desktop HostMonitor popover.

import type {
  AitStorePort,
  HostConnectionStatus,
  HostDiskMetrics,
  HostMetricsSample,
  HostProfile,
  HostSystemMetrics,
  LoadState,
} from "@/contracts";

export const HOST_HISTORY_CAPACITY = 60;
export const HOST_HISTORY_WINDOW_MS = 180_000;
export const HOST_HISTORY_GAP_MS = 10_000;
export const HOST_HISTORY_MIN_SPAN_MS = 2_000;
export const HOST_MONITOR_FOLLOW_WORKSPACE = "__follow__";

export type HostMonitorState = "offline" | "upgrade" | "failed" | "loading" | null;

export interface SeriesPoint {
  readonly at: number;
  readonly value: number;
}

export interface SeriesSegment {
  readonly id: string;
  readonly points: readonly SeriesPoint[];
}

export interface SeriesChartModel {
  readonly segments: readonly SeriesSegment[];
  readonly hasLine: boolean;
  readonly domain: readonly [number, number];
  readonly windowSeconds: number;
}

export interface NormalizedDiskRow {
  readonly mount: string;
  readonly label: string;
  readonly totalBytes: number;
  readonly availableBytes: number;
  readonly usedBytes: number;
  readonly usedPercent: number;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Extracts a single timestamped sample from a `HostSystemMetrics` payload without inventing zeros. */
export function sampleFromMetrics(
  metrics: HostSystemMetrics,
  fallbackAt: number = Date.now(),
): HostMetricsSample {
  const cpu =
    metrics.cpuPercentRaw === undefined
      ? finiteOrNull(metrics.cpuPercent)
      : finiteOrNull(metrics.cpuPercentRaw);
  return {
    at: finiteOrNull(metrics.sampledAt) ?? fallbackAt,
    cpuPercent: cpu,
    memoryUsedBytes: Math.max(0, finiteOrNull(metrics.memoryUsedBytes) ?? 0),
    memoryTotalBytes: Math.max(0, finiteOrNull(metrics.memoryTotalBytes) ?? 0),
    memoryPressurePercent: finiteOrNull(metrics.memoryPressurePercent),
    rxBytesPerSec: finiteOrNull(metrics.netRxBytesPerSec),
    txBytesPerSec: finiteOrNull(metrics.netTxBytesPerSec),
  };
}

/** Memory load: kernel pressure where available (macOS), otherwise used/total percentage. */
export function sampleMemoryPercent(
  sample: Pick<
    HostMetricsSample,
    "memoryPressurePercent" | "memoryUsedBytes" | "memoryTotalBytes"
  >,
): number | null {
  if (
    typeof sample.memoryPressurePercent === "number" &&
    Number.isFinite(sample.memoryPressurePercent)
  ) {
    return Math.min(100, Math.max(0, sample.memoryPressurePercent));
  }
  if (!Number.isFinite(sample.memoryTotalBytes) || sample.memoryTotalBytes <= 0) return null;
  if (!Number.isFinite(sample.memoryUsedBytes) || sample.memoryUsedBytes < 0) return null;
  return Math.min(100, Math.max(0, (sample.memoryUsedBytes / sample.memoryTotalBytes) * 100));
}

function sameSample(a: HostMetricsSample, b: HostMetricsSample): boolean {
  return (
    a.at === b.at &&
    a.cpuPercent === b.cpuPercent &&
    a.memoryUsedBytes === b.memoryUsedBytes &&
    a.memoryTotalBytes === b.memoryTotalBytes &&
    (a.memoryPressurePercent ?? null) === (b.memoryPressurePercent ?? null) &&
    a.rxBytesPerSec === b.rxBytesPerSec &&
    a.txBytesPerSec === b.txBytesPerSec
  );
}

/**
 * Per-host fixed-capacity ring buffer (~60 samples per host).
 * Keeps each host strictly isolated so switching hosts never mixes series.
 */
export class HostMonitorHistory {
  readonly capacity: number;
  private readonly buffers = new Map<string, HostMetricsSample[]>();

  constructor(capacity = HOST_HISTORY_CAPACITY) {
    this.capacity = Math.max(1, capacity);
  }

  /** Appends one sample for `serverId`, deduplicating identical timestamps and evicting oldest past capacity. */
  pushSample(serverId: string, sample: HostMetricsSample): readonly HostMetricsSample[] {
    if (!serverId) return [];
    let list = this.buffers.get(serverId);
    if (!list) {
      list = [];
      this.buffers.set(serverId, list);
    }
    const last = list[list.length - 1];
    if (last) {
      if (sample.at < last.at) return list.slice();
      if (sample.at === last.at) {
        if (sameSample(last, sample)) return list.slice();
        list[list.length - 1] = sample;
        return list.slice();
      }
    }
    list.push(sample);
    if (list.length > this.capacity) {
      list.splice(0, list.length - this.capacity);
    }
    return list.slice();
  }

  /**
   * Records a `HostSystemMetrics` snapshot for `serverId`, merging optional `metrics.history`
   * (chronologically) before appending the latest sample.
   */
  pushMetrics(
    serverId: string,
    metrics: HostSystemMetrics,
    fallbackAt: number = Date.now(),
  ): readonly HostMetricsSample[] {
    if (!serverId) return [];
    if (metrics.history && metrics.history.length > 0) {
      const sorted = [...metrics.history].sort((a, b) => a.at - b.at);
      const start = Math.max(0, sorted.length - this.capacity);
      for (let i = start; i < sorted.length; i += 1) {
        this.pushSample(serverId, sorted[i]!);
      }
    }
    return this.pushSample(serverId, sampleFromMetrics(metrics, fallbackAt));
  }

  /** Returns a defensive copy of the recorded samples for `serverId`. */
  samples(serverId: string | null | undefined): readonly HostMetricsSample[] {
    if (!serverId) return [];
    return this.buffers.get(serverId)?.slice() ?? [];
  }

  /** Drops history for one host or all hosts. */
  clear(serverId?: string): void {
    if (serverId !== undefined) this.buffers.delete(serverId);
    else this.buffers.clear();
  }

  /** Lists host IDs currently holding buffered samples. */
  hostIds(): string[] {
    return Array.from(this.buffers.keys());
  }
}

const storeHistories = new WeakMap<object, HostMonitorHistory>();

/** Returns the isolated per-host history ring associated with `store`. */
export function hostMonitorHistoryFor(store: Pick<AitStorePort, "hosts">): HostMonitorHistory {
  let history = storeHistories.get(store);
  if (!history) {
    history = new HostMonitorHistory(HOST_HISTORY_CAPACITY);
    storeHistories.set(store, history);
  }
  return history;
}

/**
 * Splits a metric series into contiguous line segments over the visible time window.
 * Missing values (`null` / `undefined` / `NaN`) and time gaps (`> gapMs`) break the line
 * instead of plotting 0 or inventing continuity across pauses.
 */
export function buildSeriesSegments(
  samples: readonly HostMetricsSample[],
  pick: (sample: HostMetricsSample) => number | null | undefined,
  options?: {
    readonly windowMs?: number;
    readonly gapMs?: number;
    readonly clampMin?: number;
    readonly clampMax?: number;
  },
): SeriesChartModel {
  const windowMs = options?.windowMs ?? HOST_HISTORY_WINDOW_MS;
  const gapMs = options?.gapMs ?? HOST_HISTORY_GAP_MS;
  const clampMin = options?.clampMin;
  const clampMax = options?.clampMax;

  const end = samples.length > 0 ? samples[samples.length - 1]!.at : 0;
  if (samples.length === 0) {
    return {
      segments: [],
      hasLine: false,
      domain: [0, HOST_HISTORY_MIN_SPAN_MS],
      windowSeconds: 0,
    };
  }

  const cutoff = end - windowMs;
  const visible = samples.filter((s) => s.at >= cutoff);
  // After a pause/sleep gap exceeding `gapMs`, restart from the most recent contiguous run
  // rather than showing disconnected historical fragments.
  let runStart = 0;
  for (let i = visible.length - 1; i > 0; i -= 1) {
    if (visible[i]!.at - visible[i - 1]!.at > gapMs) {
      runStart = i;
      break;
    }
  }
  const activeRun = visible.slice(runStart);
  const firstAt = activeRun[0]?.at ?? end;
  const span = Math.max(HOST_HISTORY_MIN_SPAN_MS, end - firstAt);
  const domainStart = end - span;
  const windowSeconds = Math.max(0, Math.round((end - firstAt) / 1000));

  const segments: SeriesSegment[] = [];
  let current: SeriesPoint[] = [];

  const flush = () => {
    if (current.length >= 2) {
      segments.push({
        id: String(current[0]!.at),
        points: current,
      });
    }
    current = [];
  };

  for (const sample of activeRun) {
    const raw = pick(sample);
    if (raw == null || !Number.isFinite(raw)) {
      flush();
      continue;
    }
    let value = raw;
    if (clampMin !== undefined && value < clampMin) value = clampMin;
    if (clampMax !== undefined && value > clampMax) value = clampMax;
    current.push({ at: sample.at, value });
  }
  flush();

  return {
    segments,
    hasLine: segments.length > 0,
    domain: [domainStart, end],
    windowSeconds,
  };
}

/** Shared binary power-of-two ceiling (min 1 KiB/s) for download/upload dual-line chart. */
export function computeNetworkScaleMax(
  samples: readonly HostMetricsSample[],
  windowMs: number = HOST_HISTORY_WINDOW_MS,
): number {
  const end = samples.length > 0 ? samples[samples.length - 1]!.at : 0;
  const cutoff = end - windowMs;
  let peak = 1024;
  for (const sample of samples) {
    if (sample.at < cutoff) continue;
    if (sample.rxBytesPerSec != null && Number.isFinite(sample.rxBytesPerSec)) {
      if (sample.rxBytesPerSec > peak) peak = sample.rxBytesPerSec;
    }
    if (sample.txBytesPerSec != null && Number.isFinite(sample.txBytesPerSec)) {
      if (sample.txBytesPerSec > peak) peak = sample.txBytesPerSec;
    }
  }
  return 2 ** Math.ceil(Math.log2(peak));
}

/** Keep an explicitly picked host (even offline) while it exists; never silently jump to another machine. */
export function resolveMonitorHostId(
  hosts: readonly Pick<HostProfile, "id">[],
  picked: string | null,
  activeServerId: string | null,
): string | null {
  if (picked && hosts.some((h) => h.id === picked)) return picked;
  if (activeServerId && hosts.some((h) => h.id === activeServerId)) return activeServerId;
  return hosts[0]?.id ?? null;
}

/** Resolves the live/offline/upgrade/failed/loading state of a monitored host. */
export function resolveHostMonitorState(input: {
  readonly status: HostConnectionStatus;
  readonly supported: boolean;
  readonly statsState?: LoadState;
  readonly hasMetrics: boolean;
}): { readonly state: HostMonitorState; readonly stale: boolean } {
  const connected = input.status === "online";
  const failed = input.statsState?.status === "error";
  const state: HostMonitorState = !connected
    ? "offline"
    : !input.supported
      ? "upgrade"
      : failed
        ? "failed"
        : !input.hasMetrics
          ? "loading"
          : null;
  const stale = !connected || !input.supported || failed;
  return { state, stale };
}

/** Formats a percentage into a numeric text and unit flag for `Stat`. */
export function formatPercentParts(value: number | null | undefined): {
  readonly text: string;
  readonly unit?: string;
} {
  if (value == null || !Number.isFinite(value)) return { text: "—" };
  const bounded = Math.min(100, Math.max(0, value));
  const text = bounded < 10 ? String(Number(bounded.toFixed(1))) : String(Math.round(bounded));
  return { text, unit: "%" };
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let amount = Math.max(bytes, 0);
  let idx = 0;
  while (amount >= 1024 && idx < units.length - 1) {
    amount /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? Math.round(amount) : Number(amount.toFixed(1))} ${units[idx]}`;
}

export function formatRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec == null || !Number.isFinite(bytesPerSec)) return "—";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatUptime(uptimeSeconds: number | null | undefined): string | null {
  if (uptimeSeconds == null || !Number.isFinite(uptimeSeconds) || uptimeSeconds < 0) return null;
  const totalMinutes = Math.floor(uptimeSeconds / 60);
  if (totalMinutes < 1) return "<1m";
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

export function formatPlatformName(platform: string | null | undefined): string | null {
  if (!platform) return null;
  const lower = platform.trim().toLowerCase();
  if (!lower) return null;
  if (lower === "macos" || lower === "darwin") return "macOS";
  if (lower === "linux") return "Linux";
  if (lower === "windows" || lower === "win32") return "Windows";
  return platform.trim();
}

export function formatDiskLabel(mount: string, platform?: string): string {
  if (mount === "/") {
    const p = platform?.trim().toLowerCase();
    return p === "macos" || p === "darwin" ? "APFS" : "System";
  }
  return mount;
}

export function formatSampleClock(timestampMs: number | null | undefined): string | null {
  if (timestampMs == null || !Number.isFinite(timestampMs)) return null;
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

const IGNORED_MOUNT_PREFIXES = [
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/snap/",
  "/private/var/vm",
  "/System/Volumes/VM",
  "/System/Volumes/Preboot",
  "/System/Volumes/Update",
  "/System/Volumes/xarts",
  "/System/Volumes/iSCPreboot",
  "/System/Volumes/Hardware",
  "/System/Volumes/Recovery",
] as const;

const IGNORED_MOUNT_FRAGMENTS = [
  "/.ait-server-desktop/worktrees/",
  "/.ait/worktrees/",
  "/layerfs/",
  "/Library/Developer/CoreSimulator/",
] as const;

/** True when a mount path represents a virtual, system-internal, or isolated worktree overlay mount. */
export function isIgnoredDiskMount(mount: string): boolean {
  const normalized = mount.trim().replace(/\\/g, "/");
  if (!normalized) return true;
  if (normalized === "/") return false;
  for (const prefix of IGNORED_MOUNT_PREFIXES) {
    if (prefix.endsWith("/")) {
      if (normalized.startsWith(prefix)) return true;
    } else if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  for (const fragment of IGNORED_MOUNT_FRAGMENTS) {
    if (normalized.includes(fragment)) return true;
  }
  return false;
}

function mountDepth(mount: string): number {
  if (mount === "/") return 0;
  return mount.split("/").filter(Boolean).length;
}

export function normalizeDisks(metrics: HostSystemMetrics | undefined): readonly NormalizedDiskRow[] {
  if (!metrics) return [];
  let source: readonly HostDiskMetrics[];
  if (metrics.disks && metrics.disks.length > 0) {
    source = metrics.disks;
  } else if (metrics.diskTotalBytes != null && metrics.diskTotalBytes > 0) {
    const availableBytes =
      metrics.diskAvailableBytes ??
      Math.max(0, metrics.diskTotalBytes - (metrics.diskUsedBytes ?? 0));
    source = [{ mount: "/", totalBytes: metrics.diskTotalBytes, availableBytes }];
  } else {
    return [];
  }

  // Filter out zero-capacity mounts and virtual/overlay/worktree mounts.
  const valid = source.filter(
    (disk) =>
      Number.isFinite(disk.totalBytes) &&
      disk.totalBytes > 0 &&
      !isIgnoredDiskMount(disk.mount),
  );

  // Order shallowest mount first (`/` first) so bind/overlay duplicates collapse to the primary mount.
  const ordered = [...valid].sort((a, b) => {
    if (a.mount === "/") return -1;
    if (b.mount === "/") return 1;
    const depthDiff = mountDepth(a.mount) - mountDepth(b.mount);
    if (depthDiff !== 0) return depthDiff;
    if (a.mount.length !== b.mount.length) return a.mount.length - b.mount.length;
    return a.mount.localeCompare(b.mount);
  });

  // Deduplicate same-device bind/overlay mounts (identical total + available bytes, or duplicate mount).
  const seenMounts = new Set<string>();
  const seenVolumes = new Set<string>();
  const rows: NormalizedDiskRow[] = [];

  for (const disk of ordered) {
    const totalBytes = Math.max(0, disk.totalBytes);
    const availableBytes = Math.max(0, Math.min(totalBytes, disk.availableBytes));
    const mountKey = disk.mount.trim();
    const volumeKey = `${totalBytes}:${availableBytes}`;
    if (seenMounts.has(mountKey) || seenVolumes.has(volumeKey)) continue;
    seenMounts.add(mountKey);
    seenVolumes.add(volumeKey);

    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const usedPercent =
      totalBytes > 0 ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)) : 0;
    rows.push({
      mount: disk.mount,
      label: formatDiskLabel(disk.mount, metrics.platform),
      totalBytes,
      availableBytes,
      usedBytes,
      usedPercent,
    });
  }

  return rows;
}

export function sameNormalizedDisks(
  a: readonly NormalizedDiskRow[] | undefined,
  b: readonly NormalizedDiskRow[],
): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.mount !== right.mount ||
      left.label !== right.label ||
      left.totalBytes !== right.totalBytes ||
      left.availableBytes !== right.availableBytes
    ) {
      return false;
    }
  }
  return true;
}
