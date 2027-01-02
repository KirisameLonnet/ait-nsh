// Pure data model, masking, quota ranking, continuous zero-filled daily time series,
// width-aware date tick thinning, and summary KPIs for the Usage settings page.

import type { UsageHistoryPoint, UsageReport, UsageWindow } from "@/contracts";

export type UsageRange = "7d" | "30d";

export interface DailyTopModel {
  readonly providerId: string;
  readonly modelId: string;
  readonly totalTokens: number;
}

export interface DailyUsageRow {
  readonly date: string;
  readonly shortDate: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly topModels: readonly DailyTopModel[];
}

export interface ModelBreakdownRow {
  readonly key: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly sharePct: number;
  readonly costUsd: number;
}

export interface UsageSummaryKpis {
  readonly todayTokens: number;
  readonly last7dTokens: number;
  readonly last30dTokens: number;
  readonly topModel: {
    readonly modelId: string;
    readonly providerId: string;
    readonly sharePct: number;
  } | null;
}

export interface UsageStatusMessage {
  readonly tag: string;
  readonly reason: string;
  readonly tone: "muted" | "destructive";
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const EMAIL_RE = /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

/** Masks email local-parts in account labels (`alice@example.com` -> `al***@example.com`). */
export function maskAccountLabel(label: string | null | undefined): string | undefined {
  const trimmed = label?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(EMAIL_RE, (_match, local: string, domain: string) => {
    if (local.length <= 1) return `*@${domain}`;
    if (local.length === 2) return `${local[0]}***@${domain}`;
    return `${local.slice(0, 2)}***@${domain}`;
  });
}

/** True when a report has at least one quota window or balance to render as a full card. */
export function hasQuotaData(report: UsageReport): boolean {
  return (
    report.windows.length > 0 ||
    report.balance != null ||
    (report.balances != null && report.balances.length > 0)
  );
}

/** Splits reports into full quota cards and compact unavailable/failed rows. */
export function partitionUsageReports(reports: readonly UsageReport[]): {
  readonly active: readonly UsageReport[];
  readonly compact: readonly UsageReport[];
} {
  const active: UsageReport[] = [];
  const compact: UsageReport[] = [];
  for (const report of reports) {
    if (hasQuotaData(report)) active.push(report);
    else compact.push(report);
  }
  return { active, compact };
}

/** Explains why a provider has no live quota or why a refresh failed. */
export function describeUsageProblem(report: UsageReport): UsageStatusMessage {
  const problem = report.problem;
  if (problem) {
    if (problem.kind === "expired") {
      return {
        tag: "Expired",
        reason: problem.refreshedBy
          ? `Session expired · Run ${problem.refreshedBy}`
          : "Session expired · Sign in again",
        tone: "destructive",
      };
    }
    if (problem.kind === "rejected") {
      const notSignedIn = problem.status === 401;
      return {
        tag: notSignedIn ? "Not signed in" : "Auth error",
        reason: problem.refreshedBy
          ? `${notSignedIn ? "Not signed in" : `Rejected (${problem.status})`} · Run ${problem.refreshedBy}`
          : `${notSignedIn ? "Not signed in" : `Rejected (${problem.status})`} · Sign in again`,
        tone: "destructive",
      };
    }
    return {
      tag: "No quota",
      reason: problem.detail.trim() || "This provider does not report plan quotas",
      tone: "muted",
    };
  }
  if (report.status === "error") {
    return {
      tag: "Failed",
      reason: report.error?.trim() || "Unable to read quota",
      tone: "destructive",
    };
  }
  if (report.status === "unavailable") {
    return {
      tag: "Unavailable",
      reason: report.error?.trim() || "This provider does not report plan quotas",
      tone: "muted",
    };
  }
  return {
    tag: "No quota",
    reason: "No active quota windows reported",
    tone: "muted",
  };
}

/** Returns percentage in [0, 100], or `null` when missing/unknown (never treats missing as 0). */
export function usageWindowPercentOrNull(win: UsageWindow): number | null {
  if (win.unknown || win.limit <= 0 || !Number.isFinite(win.used)) return null;
  return Math.max(0, Math.min(100, (win.used / win.limit) * 100));
}

/** True when projected burn rate will exhaust the window before its reset. */
export function isWindowDepletionAtRisk(win: UsageWindow, nowMs: number): boolean {
  const runsOut = win.runsOutAt;
  if (runsOut == null || !Number.isFinite(runsOut)) return false;
  if (win.shortfallPct != null && win.shortfallPct > 0) return runsOut > nowMs;
  if (win.resetsAt != null && Number.isFinite(win.resetsAt)) return runsOut < win.resetsAt;
  return runsOut - nowMs < 6 * 3_600_000;
}

/**
 * Picks the most urgent window when a provider reports multiple windows:
 * 1) At-risk windows (earliest depletion first)
 * 2) Highest known used percentage
 */
export function findTightestWindowId(
  windows: readonly UsageWindow[],
  nowMs: number,
): string | null {
  if (windows.length === 0) return null;
  if (windows.length === 1) return windows[0]!.id;
  let best: UsageWindow | null = null;
  let bestAtRisk = false;
  let bestPct = -1;
  for (const win of windows) {
    const atRisk = isWindowDepletionAtRisk(win, nowMs);
    const pct = usageWindowPercentOrNull(win) ?? -1;
    if (!best) {
      best = win;
      bestAtRisk = atRisk;
      bestPct = pct;
      continue;
    }
    if (atRisk && !bestAtRisk) {
      best = win;
      bestAtRisk = true;
      bestPct = pct;
      continue;
    }
    if (atRisk && bestAtRisk) {
      if ((win.runsOutAt ?? Infinity) < (best.runsOutAt ?? Infinity)) {
        best = win;
        bestPct = pct;
      }
      continue;
    }
    if (!bestAtRisk && pct > bestPct) {
      best = win;
      bestPct = pct;
    }
  }
  return best?.id ?? null;
}

/** Responsive provider grid column count: 3 cols wide, 2 cols medium, 1 col narrow. */
export function usageGridColumns(containerWidth: number, itemCount: number): number {
  const maxCols = containerWidth >= 1020 ? 3 : containerWidth >= 720 ? 2 : 1;
  if (itemCount <= 0) return maxCols;
  return Math.min(maxCols, Math.max(1, itemCount));
}

/** Groups items into fixed-length rows (padding tail with `null` so flex columns keep even width). */
export function chunkGridRows<T>(
  items: readonly T[],
  columns: number,
): readonly (readonly (T | null)[])[] {
  const cols = Math.max(1, columns);
  const rows: (T | null)[][] = [];
  for (let i = 0; i < items.length; i += cols) {
    const row: (T | null)[] = items.slice(i, i + cols);
    while (row.length < cols) row.push(null);
    rows.push(row);
  }
  return rows;
}

function parseIsoDayUtc(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Date.UTC(year, month - 1, day);
}

function formatIsoDayUtc(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Formats `YYYY-MM-DD` as `Dec 4` (short month + unpadded day). */
export function formatShortMonthDay(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return dateStr;
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const month = MONTH_NAMES[monthIdx];
  if (!month || !Number.isFinite(day)) return dateStr;
  return `${month} ${day}`;
}

function resolveAnchorDayUtc(
  history: readonly UsageHistoryPoint[],
  anchorDate?: string,
  nowMs?: number,
): number {
  if (anchorDate) {
    const parsed = parseIsoDayUtc(anchorDate);
    if (parsed != null) return parsed;
  }
  let latest: number | null = null;
  for (const point of history) {
    const parsed = parseIsoDayUtc(point.date);
    if (parsed != null && (latest == null || parsed > latest)) {
      latest = parsed;
    }
  }
  if (latest != null) return latest;
  const now = new Date(nowMs ?? Date.now());
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

const DAY_MS = 86_400_000;

/**
 * Builds a continuous `rangeDays`-day (7 or 30) series ending on the latest data date (or today),
 * zero-filling missing days and aggregating per-day top models for hover details.
 */
export function buildDailyUsageSeries(
  history: readonly UsageHistoryPoint[],
  rangeDays: 7 | 30,
  options?: { readonly anchorDate?: string; readonly nowMs?: number },
): readonly DailyUsageRow[] {
  if (history.length === 0) return [];
  const endUtc = resolveAnchorDayUtc(history, options?.anchorDate, options?.nowMs);
  const startUtc = endUtc - (rangeDays - 1) * DAY_MS;

  const byDate = new Map<
    string,
    {
      input: number;
      output: number;
      models: Map<string, DailyTopModel>;
    }
  >();

  for (const point of history) {
    const dayUtc = parseIsoDayUtc(point.date);
    if (dayUtc == null || dayUtc < startUtc || dayUtc > endUtc) continue;
    const key = formatIsoDayUtc(dayUtc);
    let bucket = byDate.get(key);
    if (!bucket) {
      bucket = { input: 0, output: 0, models: new Map() };
      byDate.set(key, bucket);
    }
    const input = Math.max(0, Number.isFinite(point.inputTokens) ? point.inputTokens : 0);
    const output = Math.max(0, Number.isFinite(point.outputTokens) ? point.outputTokens : 0);
    bucket.input += input;
    bucket.output += output;

    const modelKey = `${point.providerId}::${point.modelId}`;
    const prevModel = bucket.models.get(modelKey);
    const added = input + output;
    if (added > 0) {
      if (prevModel) {
        bucket.models.set(modelKey, { ...prevModel, totalTokens: prevModel.totalTokens + added });
      } else {
        bucket.models.set(modelKey, {
          providerId: point.providerId,
          modelId: point.modelId,
          totalTokens: added,
        });
      }
    }
  }

  const rows: DailyUsageRow[] = [];
  for (let i = 0; i < rangeDays; i += 1) {
    const iso = formatIsoDayUtc(startUtc + i * DAY_MS);
    const bucket = byDate.get(iso);
    if (!bucket) {
      rows.push({
        date: iso,
        shortDate: formatShortMonthDay(iso),
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        topModels: [],
      });
    } else {
      const topModels = Array.from(bucket.models.values())
        .sort((a, b) => b.totalTokens - a.totalTokens)
        .slice(0, 3);
      rows.push({
        date: iso,
        shortDate: formatShortMonthDay(iso),
        inputTokens: bucket.input,
        outputTokens: bucket.output,
        totalTokens: bucket.input + bucket.output,
        topModels,
      });
    }
  }
  return rows;
}

/**
 * Width-aware X-axis tick index thinning for bar charts so short date labels (`Dec 4`) never collide.
 * Always keeps the first and last indices when there is room, and drops any penultimate tick that
 * would sit too close to the final tick.
 */
export function computeDateTickIndices(
  count: number,
  chartWidthPx: number,
  minSlotPx = 68,
): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const width = Math.max(120, chartWidthPx);
  const maxTicks = Math.max(2, Math.floor(width / minSlotPx));
  if (count <= maxTicks) {
    return Array.from({ length: count }, (_, i) => i);
  }
  const last = count - 1;
  const step = Math.ceil(last / (maxTicks - 1));
  const indices: number[] = [];
  for (let i = 0; i < last; i += step) {
    indices.push(i);
  }
  // Keep the final day visible, replacing the previous tick if it sits too close.
  const prev = indices[indices.length - 1]!;
  if (last - prev < Math.max(1, Math.floor(step * 0.6)) && indices.length > 1) {
    indices[indices.length - 1] = last;
  } else if (prev !== last) {
    indices.push(last);
  }
  return indices;
}

/** Builds the ranked Provider/Model breakdown with share percentages. */
export function buildModelBreakdown(
  history: readonly UsageHistoryPoint[],
  allowedDates?: ReadonlySet<string>,
): readonly ModelBreakdownRow[] {
  const byModel = new Map<
    string,
    { providerId: string; modelId: string; input: number; output: number; costUsd: number }
  >();
  let grandTotal = 0;
  for (const point of history) {
    if (allowedDates && !allowedDates.has(point.date)) continue;
    const input = Math.max(0, Number.isFinite(point.inputTokens) ? point.inputTokens : 0);
    const output = Math.max(0, Number.isFinite(point.outputTokens) ? point.outputTokens : 0);
    const total = input + output;
    if (total === 0) continue;
    grandTotal += total;
    const key = `${point.providerId}::${point.modelId}`;
    const prev = byModel.get(key);
    if (prev) {
      prev.input += input;
      prev.output += output;
      prev.costUsd += point.costUsd ?? 0;
    } else {
      byModel.set(key, {
        providerId: point.providerId,
        modelId: point.modelId,
        input,
        output,
        costUsd: point.costUsd ?? 0,
      });
    }
  }
  return Array.from(byModel.entries())
    .map(([key, row]) => {
      const totalTokens = row.input + row.output;
      return {
        key,
        providerId: row.providerId,
        modelId: row.modelId,
        inputTokens: row.input,
        outputTokens: row.output,
        totalTokens,
        sharePct: grandTotal > 0 ? (totalTokens / grandTotal) * 100 : 0,
        costUsd: row.costUsd,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

/** Computes top-level summary KPIs: today, last 7d, last 30d, and most-used model. */
export function computeUsageKpis(
  history: readonly UsageHistoryPoint[],
  options?: { readonly anchorDate?: string; readonly nowMs?: number },
): UsageSummaryKpis {
  if (history.length === 0) {
    return { todayTokens: 0, last7dTokens: 0, last30dTokens: 0, topModel: null };
  }
  const endUtc = resolveAnchorDayUtc(history, options?.anchorDate, options?.nowMs);
  const start7Utc = endUtc - 6 * DAY_MS;
  const start30Utc = endUtc - 29 * DAY_MS;

  let todayTokens = 0;
  let last7dTokens = 0;
  let last30dTokens = 0;
  const dates30 = new Set<string>();

  for (const point of history) {
    const dayUtc = parseIsoDayUtc(point.date);
    if (dayUtc == null || dayUtc > endUtc || dayUtc < start30Utc) continue;
    const total =
      Math.max(0, Number.isFinite(point.inputTokens) ? point.inputTokens : 0) +
      Math.max(0, Number.isFinite(point.outputTokens) ? point.outputTokens : 0);
    dates30.add(point.date);
    last30dTokens += total;
    if (dayUtc >= start7Utc) last7dTokens += total;
    if (dayUtc === endUtc) todayTokens += total;
  }

  const ranked = buildModelBreakdown(history, dates30);
  const lead = ranked[0];
  return {
    todayTokens,
    last7dTokens,
    last30dTokens,
    topModel: lead
      ? { modelId: lead.modelId, providerId: lead.providerId, sharePct: lead.sharePct }
      : null,
  };
}

/** Short hover tooltip describing when a quota card was last updated. */
export function formatUpdatedTooltip(
  updatedAt: number | undefined,
  nowMs: number,
  stale?: boolean,
): string {
  const prefix = stale ? "Last snapshot" : "Updated";
  if (!updatedAt || !Number.isFinite(updatedAt) || updatedAt <= 0) {
    return "Refresh quota";
  }
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000));
  if (diffSec < 60) return `${prefix} just now · Refresh`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${prefix} ${mins}m ago · Refresh`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${prefix} ${hours}h ago · Refresh`;
  const days = Math.floor(hours / 24);
  return `${prefix} ${days}d ago · Refresh`;
}
