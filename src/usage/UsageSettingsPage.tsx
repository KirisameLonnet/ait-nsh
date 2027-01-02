// Provider Usage settings page:
// - Top KPI summary (Today, Last 7d, Last 30d, Top model) in body font + tabular-nums
// - Adaptive 1–3 column provider quota grid (height hugs content, tightest window highlighted,
//   masked email accounts, hover-tooltip icon refresh, missing usedPct never treated as 0)
// - Compact unavailable/failed provider rows with clear remediation reasons
// - Continuous zero-filled Daily Token Usage stacked bar chart (7d/30d, width-thinned dates,
//   rich hover readout with top models, no total curve, no orange)
// - Ranked Provider/Model breakdown with share bars (top 8 + expand, no borders/dividers)
// - Display settings reusing `src/settings/settings-ui.tsx`

import { cleanup, computed, effect, signal, Text, token, View, windowSize } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type StatusBarUsageMode,
  type UsageBalance,
  type UsageHistoryPoint,
  type UsageReport,
  type UsageWindow,
} from "@/contracts";
import {
  SettingsAction,
  SettingsCard,
  SettingsChoiceRow,
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
} from "@/settings/settings-ui";
import {
  Badge,
  Bar,
  Button,
  Grid,
  hasProviderIcon,
  Icon,
  IconButton,
  Legend,
  PinIcon,
  Plot,
  PlotAxis,
  plotTooltip,
  Progress,
  ProviderIcon,
  RefreshCwIcon,
  SegmentedControl,
  SegmentedControlItem,
  seriesColor,
  Skeleton,
  SparklesIcon,
  SpringPress,
  tooltipBubble,
} from "@/ui";

import {
  buildDailyUsageSeries,
  buildModelBreakdown,
  chunkGridRows,
  computeDateTickIndices,
  computeUsageKpis,
  type DailyUsageRow,
  describeUsageProblem,
  findTightestWindowId,
  formatUpdatedTooltip,
  isWindowDepletionAtRisk,
  maskAccountLabel,
  type ModelBreakdownRow,
  partitionUsageReports,
  usageGridColumns,
  type UsageRange,
  usageWindowPercentOrNull,
} from "./usage-model";

const TABULAR_NUMS = { fontVariant: ["tabular-nums" as const] };
const MODEL_PREVIEW_LIMIT = 8;

// ============================================================================
// Formatting Helpers (shared with UsageWidgets & tests)
// ============================================================================

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000_000) return `${Number((value / 1_000_000_000).toFixed(1))}B`;
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}K`;
  return String(Math.round(value));
}

export function formatDurationCountdown(targetMs: number, nowMs: number): string {
  const diff = targetMs - nowMs;
  if (diff <= 0) return "now";
  const totalMinutes = Math.ceil(diff / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

export function usageWindowPercent(win: UsageWindow): number {
  return usageWindowPercentOrNull(win) ?? 0;
}

export function formatWindowMetric(win: UsageWindow, showRemaining: boolean): string {
  if (win.unknown || win.limit <= 0 || !Number.isFinite(win.used)) return "—";
  const amount = showRemaining ? Math.max(0, win.limit - win.used) : win.used;
  const suffix = showRemaining ? "left" : "used";
  if (win.unit === "percent") {
    return `${Math.round(amount)}% ${suffix}`;
  }
  return `${formatCompactNumber(amount)} / ${formatCompactNumber(win.limit)} ${win.unit} ${suffix}`;
}

function niceYAxisMax(maxValue: number): { readonly max: number; readonly ticks: number[] } {
  if (!Number.isFinite(maxValue) || maxValue <= 0) {
    return { max: 100, ticks: [0, 50, 100] };
  }
  const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const power = 10 ** Math.floor(Math.log10(maxValue));
  const ratio = maxValue / power;
  const ceil = (steps.find((s) => ratio <= s) ?? 10) * power;
  return { max: ceil, ticks: [0, ceil / 2, ceil] };
}

function formatBalanceAmount(balance: UsageBalance): string {
  const unit = balance.currency.toUpperCase();
  if (unit === "USD") return `$${balance.remaining.toFixed(2)}`;
  if (unit === "CNY") return `¥${balance.remaining.toFixed(2)}`;
  if (unit === "CREDITS" || unit === "REQUESTS" || unit === "TOKENS") {
    return `${formatCompactNumber(balance.remaining)} ${unit.toLowerCase()}`;
  }
  return `${unit} ${balance.remaining.toFixed(2)}`;
}

function formatBalanceTotal(balance: UsageBalance): string {
  const total = balance.total ?? 0;
  const unit = balance.currency.toUpperCase();
  if (unit === "USD") return `$${total.toFixed(2)}`;
  if (unit === "CNY") return `¥${total.toFixed(2)}`;
  if (unit === "CREDITS" || unit === "REQUESTS" || unit === "TOKENS") {
    return formatCompactNumber(total);
  }
  return `${unit} ${total.toFixed(2)}`;
}

// ============================================================================
// Provider Glyph Helper
// ============================================================================

function UsageProviderGlyph(props: {
  readonly providerId: string;
  readonly size: number;
  readonly muted?: boolean;
}) {
  const tint = () => (props.muted ? token("muted-foreground") : token("foreground"));
  return (
    <View class="shrink-0 items-center justify-center" style={{ width: props.size, height: props.size }}>
      <If
        when={hasProviderIcon(props.providerId)}
        else={<Icon icon={SparklesIcon} size={props.size - 1} tint={tint()} />}
      >
        <ProviderIcon providerId={props.providerId} size={props.size} tint={tint()} />
      </If>
    </View>
  );
}

// ============================================================================
// UsageWindowBar
// ============================================================================

export interface UsageWindowBarProps {
  readonly window: UsageWindow;
  readonly showRemaining?: boolean;
  readonly nowMs?: number;
  /** Emphasizes the tightest window when a provider reports multiple windows. */
  readonly prominent?: boolean;
  readonly stale?: boolean;
  readonly onToggleDisplayMode?: () => void;
  readonly onTogglePin?: () => void;
}

/**
 * Frameless quota window row: label + tabular metric + thin progress bar + reset/depletion
 * countdown. Clicking pins or unpins the window on the status bar.
 */
export function UsageWindowBar(props: UsageWindowBarProps) {
  const localShowRemainingSig = signal(false);

  const showRemaining = computed(() =>
    props.showRemaining !== undefined ? props.showRemaining : localShowRemainingSig(),
  );
  const now = computed(() => props.nowMs ?? Date.now());
  const usedPct = computed(() => usageWindowPercentOrNull(props.window));
  const isUnknown = computed(() => usedPct() == null);
  const displayPct = computed(() => {
    const u = usedPct();
    if (u == null) return 0;
    return showRemaining() ? 100 - u : u;
  });
  const isAtRisk = computed(() => isWindowDepletionAtRisk(props.window, now()));
  const isCritical = computed(
    () =>
      !props.stale &&
      (isAtRisk() ||
        props.window.tone === "danger" ||
        (usedPct() != null && usedPct()! >= 90)),
  );
  const prominent = computed(() => props.prominent !== false);

  const barTone = computed(() => {
    if (isCritical()) return "destructive" as const;
    return undefined;
  });

  const barIndicatorStyle = computed(() => {
    if (isUnknown() || isCritical()) return undefined;
    if (props.stale) return { backgroundImage: "none", backgroundColor: token("muted-foreground") };
    if (prominent()) return { backgroundImage: "none", backgroundColor: seriesColor(0) };
    return { backgroundImage: "none", backgroundColor: token("muted-foreground") };
  });

  return (
    <SpringPress
      compact
      onPress={() => props.onTogglePin?.()}
      accessibilityLabel={`${props.window.label}: ${formatWindowMetric(props.window, showRemaining())}. Press to ${props.window.pinned ? "unpin" : "pin"}.`}
      class="-mx-2 gap-1.5 rounded-xl px-2 py-1.5 hover:bg-foreground/[0.04]"
    >
      <View class="flex-row items-baseline justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
          <Text
            class={`truncate ${
              prominent()
                ? "text-sm font-medium text-foreground"
                : "text-xs text-muted-foreground"
            }`}
          >
            {props.window.label}
          </Text>
          <If when={props.window.pinned}>
            <View
              accessible
              accessibilityLabel="Pinned"
              tooltip={tooltipBubble("Pinned to status bar")}
              class="shrink-0"
            >
              <Icon icon={PinIcon} size={11} tint={token("foreground")} />
            </View>
          </If>
        </View>

        <Text
          class={`shrink-0 ${
            prominent() ? "text-base font-semibold" : "text-xs font-medium"
          } ${
            props.stale || isUnknown()
              ? "text-muted-foreground"
              : isCritical()
                ? "text-destructive"
                : "text-foreground"
          }`}
          style={TABULAR_NUMS}
        >
          {formatWindowMetric(props.window, showRemaining())}
        </Text>
      </View>

      <Progress
        value={displayPct()}
        height={prominent() ? 5 : 3.5}
        tone={barTone()}
        trackClass="bg-foreground/10"
        indicatorStyle={barIndicatorStyle()}
        accessibilityLabel={`${props.window.label} progress`}
      />

      <If when={props.window.resetsAt != null || isAtRisk()}>
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <If when={props.window.resetsAt}>
            {(resetsAt) => (
              <Text class="text-xs text-muted-foreground" style={TABULAR_NUMS}>
                Resets in {formatDurationCountdown(resetsAt(), now())}
              </Text>
            )}
          </If>

          <If when={isAtRisk() && props.window.runsOutAt != null}>
            <Text class="text-xs font-medium text-destructive" style={TABULAR_NUMS}>
              Runs out in {formatDurationCountdown(props.window.runsOutAt!, now())}
            </Text>
          </If>
        </View>
      </If>
    </SpringPress>
  );
}

// ============================================================================
// UsageBalanceBar
// ============================================================================

export interface UsageBalanceBarProps {
  readonly balance: UsageBalance;
  readonly stale?: boolean;
}

export function UsageBalanceBar(props: UsageBalanceBarProps) {
  const pct = computed(() => {
    const total = props.balance.total;
    if (!total || total <= 0) return 100;
    return Math.max(0, Math.min(100, (props.balance.remaining / total) * 100));
  });
  const isLow = computed(() => props.balance.total != null && props.balance.total > 0 && pct() < 15);

  return (
    <View class="gap-1.5 pt-0.5">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="truncate text-xs text-muted-foreground">
          {props.balance.label ?? "Credit balance"}
        </Text>
        <Text
          class={`shrink-0 text-xs font-medium ${
            props.stale ? "text-muted-foreground" : "text-foreground"
          }`}
          style={TABULAR_NUMS}
        >
          {props.balance.total != null
            ? `${formatBalanceAmount(props.balance)} / ${formatBalanceTotal(props.balance)}`
            : formatBalanceAmount(props.balance)}
        </Text>
      </View>
      <If when={props.balance.total != null && props.balance.total > 0}>
        <Progress
          value={pct()}
          height={4}
          tone={isLow() ? "destructive" : undefined}
          trackClass="bg-foreground/10"
          indicatorStyle={
            isLow()
              ? undefined
              : {
                  backgroundImage: "none",
                  backgroundColor: props.stale ? token("muted-foreground") : seriesColor(1),
                }
          }
          accessibilityLabel={`${props.balance.label ?? "Credit balance"} remaining`}
        />
      </If>
    </View>
  );
}

// ============================================================================
// UsageCard (Active Provider Card)
// ============================================================================

export interface UsageCardProps {
  readonly report: UsageReport;
  readonly showRemaining: boolean;
  readonly nowMs: number;
  readonly refreshing?: boolean;
  readonly offline?: boolean;
  readonly onRefresh: () => void;
  readonly onToggleDisplayMode: () => void;
  readonly onTogglePin: (windowId: string) => void;
}

export function UsageCard(props: UsageCardProps) {
  const maskedAccount = computed(() => maskAccountLabel(props.report.accountLabel));
  const tightestId = computed(() => findTightestWindowId(props.report.windows, props.nowMs));
  const balances = computed<readonly UsageBalance[]>(() => {
    if (props.report.balances && props.report.balances.length > 0) return props.report.balances;
    return props.report.balance ? [props.report.balance] : [];
  });
  const staleNotice = computed(() => {
    if (!props.report.stale) return null;
    return describeUsageProblem(props.report);
  });
  const refreshTooltip = computed(() =>
    formatUpdatedTooltip(props.report.updatedAt, props.nowMs, props.report.stale),
  );

  return (
    <View
      testID={`usage-card-${props.report.providerId}`}
      class="gap-3.5 rounded-2xl bg-ait-card-header p-4"
    >
      {/* Header: provider icon, name, plan badge, masked email, icon-only refresh */}
      <View class="flex-row items-start justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
          <UsageProviderGlyph
            providerId={props.report.providerId}
            size={18}
            muted={props.report.stale}
          />
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="flex-row items-center gap-1.5">
              <Text class="min-w-0 shrink truncate text-sm font-semibold text-foreground">
                {props.report.providerName}
              </Text>
              <If when={props.report.planBadge}>
                {(plan) => <Badge size="sm">{plan()}</Badge>}
              </If>
            </View>
            <If when={maskedAccount()}>
              {(acct) => (
                <Text class="truncate text-xs text-muted-foreground">{acct()}</Text>
              )}
            </If>
          </View>
        </View>

        <IconButton
          size="sm"
          variant="ghost"
          icon={RefreshCwIcon}
          pending={props.refreshing}
          disabled={props.offline}
          accessibilityLabel={`Refresh ${props.report.providerName} usage`}
          tooltip={tooltipBubble(refreshTooltip())}
          onPress={() => props.onRefresh()}
          class="size-7 shrink-0"
        />
      </View>

      {/* Retained snapshot warning when the latest refresh failed */}
      <If when={staleNotice()}>
        {(notice) => (
          <Text
            class={`text-xs ${
              notice().tone === "destructive" ? "text-destructive" : "text-muted-foreground"
            }`}
          >
            {`Last snapshot · ${notice().reason}`}
          </Text>
        )}
      </If>

      {/* Quota windows: tightest window stands out most */}
      <If when={props.report.windows.length > 0}>
        <View class="gap-2">
          <Each of={props.report.windows} key={(w) => w.id}>
            {(win) => (
              <UsageWindowBar
                window={win()}
                showRemaining={props.showRemaining}
                nowMs={props.nowMs}
                prominent={props.report.windows.length === 1 || win().id === tightestId()}
                stale={props.report.stale}
                onToggleDisplayMode={props.onToggleDisplayMode}
                onTogglePin={() => props.onTogglePin(win().id)}
              />
            )}
          </Each>
        </View>
      </If>

      {/* Balances */}
      <If when={balances().length > 0}>
        <View class="gap-2">
          <Each of={balances()} key={(b, idx) => b.id ?? `${b.currency}-${idx}`}>
            {(bal) => <UsageBalanceBar balance={bal()} stale={props.report.stale} />}
          </Each>
        </View>
      </If>

      {/* Optional protocol details */}
      <If when={props.report.details != null && props.report.details.length > 0}>
        <View class="gap-1">
          <Each of={props.report.details!} key={(d) => d.id}>
            {(detail) => (
              <View class="flex-row items-center justify-between gap-2">
                <Text class="truncate text-xs text-muted-foreground">{detail().label}</Text>
                <Text
                  class={`shrink-0 text-xs font-medium ${
                    detail().tone === "danger" ? "text-destructive" : "text-foreground"
                  }`}
                  style={TABULAR_NUMS}
                >
                  {detail().value}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

// ============================================================================
// Compact Row for Unavailable / Failed / No-Quota Providers
// ============================================================================

function CompactProviderRow(props: {
  readonly report: UsageReport;
  readonly nowMs: number;
  readonly refreshing?: boolean;
  readonly offline?: boolean;
  readonly onRefresh: () => void;
}) {
  const status = computed(() => describeUsageProblem(props.report));
  const maskedAccount = computed(() => maskAccountLabel(props.report.accountLabel));
  const tooltip = computed(() => formatUpdatedTooltip(props.report.updatedAt, props.nowMs));

  return (
    <View
      testID={`usage-compact-${props.report.providerId}`}
      class="min-h-[42px] flex-row items-center justify-between gap-3 py-2"
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
        <UsageProviderGlyph providerId={props.report.providerId} size={15} muted />
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="truncate text-sm font-medium text-foreground">
              {props.report.providerName}
            </Text>
            <If when={maskedAccount()}>
              {(acct) => (
                <Text class="truncate text-xs text-muted-foreground">{acct()}</Text>
              )}
            </If>
          </View>
          <Text
            class={`text-xs ${
              status().tone === "destructive" ? "text-destructive" : "text-muted-foreground"
            }`}
          >
            {status().reason}
          </Text>
        </View>
      </View>

      <IconButton
        size="sm"
        variant="ghost"
        icon={RefreshCwIcon}
        pending={props.refreshing}
        disabled={props.offline}
        accessibilityLabel={`Refresh ${props.report.providerName} usage`}
        tooltip={tooltipBubble(tooltip())}
        onPress={() => props.onRefresh()}
        class="size-7 shrink-0"
      />
    </View>
  );
}

// ============================================================================
// Top Summary KPI Strip (Today · Last 7d · Last 30d · Top Model)
// ============================================================================

function UsageKpiStrip(props: {
  readonly history: readonly UsageHistoryPoint[];
  readonly width: number;
}) {
  const kpis = computed(() => computeUsageKpis(props.history));
  const fourCol = computed(() => props.width >= 720);

  const items = computed(() => {
    const k = kpis();
    return [
      {
        id: "today",
        label: "Today",
        value: formatCompactNumber(k.todayTokens),
        note: "tokens",
      },
      {
        id: "7d",
        label: "Last 7 days",
        value: formatCompactNumber(k.last7dTokens),
        note: "tokens",
      },
      {
        id: "30d",
        label: "Last 30 days",
        value: formatCompactNumber(k.last30dTokens),
        note: "tokens",
      },
      {
        id: "top",
        label: "Top model",
        value: k.topModel?.modelId ?? "—",
        note: k.topModel ? `${Math.round(k.topModel.sharePct)}% of 30d` : "no activity",
      },
    ] as const;
  });

  const rows = computed(() => chunkGridRows(items(), fourCol() ? 4 : 2));

  return (
    <View testID="usage-kpi-strip" class="gap-2.5">
      <Each of={rows()} key={(_, idx) => `kpi-row-${idx}`}>
        {(row) => (
          <View class="flex-row gap-2.5">
            <Each of={row()} key={(cell, idx) => cell?.id ?? `empty-${idx}`}>
              {(cell) => (
                <If when={cell()} else={<View class="min-w-0 flex-1" />}>
                  {(item) => (
                    <View class="min-w-0 flex-1 gap-0.5 rounded-2xl bg-ait-card-header px-4 py-3">
                      <Text class="truncate text-xs text-muted-foreground">{item().label}</Text>
                      <Text
                        class="truncate text-lg font-semibold text-foreground"
                        style={TABULAR_NUMS}
                      >
                        {item().value}
                      </Text>
                      <Text class="truncate text-xs text-muted-foreground" style={TABULAR_NUMS}>
                        {item().note}
                      </Text>
                    </View>
                  )}
                </If>
              )}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}

// ============================================================================
// Loading Skeletons (Adaptive Grid + Chart Placeholder)
// ============================================================================

function UsageLoadingSkeleton(props: { readonly columns: number }) {
  const placeholders = computed(() =>
    Array.from({ length: Math.max(1, props.columns) }, (_, i) => `sk-${i}`),
  );
  return (
    <View testID="usage-loading-skeleton" class="gap-4">
      <View class="flex-row gap-3">
        <Each of={placeholders()} key={(id) => id}>
          {() => (
            <View class="min-w-0 flex-1 gap-3.5 rounded-2xl bg-ait-card-header p-4">
              <View class="flex-row items-center gap-2.5">
                <Skeleton class="size-5 rounded-full" />
                <View class="flex-1 gap-1.5">
                  <Skeleton class="h-3.5 w-24 rounded" />
                  <Skeleton class="h-2.5 w-32 rounded" />
                </View>
              </View>
              <View class="gap-2">
                <View class="flex-row justify-between">
                  <Skeleton class="h-3 w-16 rounded" />
                  <Skeleton class="h-3.5 w-14 rounded" />
                </View>
                <Skeleton class="h-1.5 w-full rounded-full" />
              </View>
              <View class="gap-2">
                <View class="flex-row justify-between">
                  <Skeleton class="h-2.5 w-20 rounded" />
                  <Skeleton class="h-2.5 w-12 rounded" />
                </View>
                <Skeleton class="h-1 w-full rounded-full" />
              </View>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

// ============================================================================
// Daily Token Usage Chart (`@/ui` Plot) + Ranked Model Breakdown
// ============================================================================

export interface UsageHistoryChartProps {
  readonly history: readonly UsageHistoryPoint[];
  readonly anchorDate?: string;
}

export function UsageHistoryChart(props: UsageHistoryChartProps) {
  const rangeSig = signal<UsageRange>("30d");
  const hoveredIdxSig = signal<number | null>(null);
  const chartWidthSig = signal(0);
  const showAllModelsSig = signal(false);

  const rangeDays = computed<7 | 30>(() => (rangeSig() === "7d" ? 7 : 30));
  const dailyRows = computed<readonly DailyUsageRow[]>(() =>
    buildDailyUsageSeries(props.history, rangeDays(), { anchorDate: props.anchorDate }),
  );
  const allowedDates = computed(() => new Set(dailyRows().map((r) => r.date)));
  const modelRows = computed<readonly ModelBreakdownRow[]>(() =>
    buildModelBreakdown(props.history, allowedDates()),
  );
  const visibleModelRows = computed(() =>
    showAllModelsSig() ? modelRows() : modelRows().slice(0, MODEL_PREVIEW_LIMIT),
  );
  const hasMoreModels = computed(() => modelRows().length > MODEL_PREVIEW_LIMIT);

  const effectiveChartWidth = computed(() =>
    chartWidthSig() > 0 ? chartWidthSig() : Math.max(280, windowSize().width - 120),
  );
  const xTickIndices = computed(() =>
    computeDateTickIndices(dailyRows().length, effectiveChartWidth(), 64),
  );

  const yScaleInfo = computed(() => {
    let peak = 0;
    for (const row of dailyRows()) {
      if (row.totalTokens > peak) peak = row.totalTokens;
    }
    return niceYAxisMax(peak);
  });

  const hoveredRow = computed(() => {
    const idx = hoveredIdxSig();
    if (idx == null) return null;
    return dailyRows()[idx] ?? null;
  });

  const rangeTotal = computed(() =>
    dailyRows().reduce((sum, r) => sum + r.totalTokens, 0),
  );

  // Theme chart palette: Blue (chart-1) for input, Teal (chart-2) for output — NO orange.
  const chartInputColor = computed(() => seriesColor(0));
  const chartOutputColor = computed(() => seriesColor(1));
  const gridColor = computed(() => token("border"));

  return (
    <View class="gap-6">
      <SettingsGroup
        title="Daily Token Usage"
        action={
          <SegmentedControl
            size="sm"
            value={rangeSig()}
            onValueChange={(v) => {
              rangeSig.set(v as UsageRange);
              hoveredIdxSig.set(null);
            }}
          >
            <SegmentedControlItem value="7d">7d</SegmentedControlItem>
            <SegmentedControlItem value="30d">30d</SegmentedControlItem>
          </SegmentedControl>
        }
        cardClass="py-4"
      >
        <View class="gap-4">
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Text class="text-xs text-muted-foreground" style={TABULAR_NUMS}>
              {dailyRows().length > 0
                ? `${formatCompactNumber(rangeTotal())} tokens · Last ${rangeDays()} days`
                : "No historical token data yet"}
            </Text>

            <View class="flex-row items-center gap-4">
              <Legend color={chartInputColor()} label="Input" />
              <Legend color={chartOutputColor()} label="Output" />
            </View>
          </View>

          <If
            when={dailyRows().length > 0}
            else={
              <View class="items-center justify-center py-6">
                <Text class="text-xs text-muted-foreground">No historical token data yet.</Text>
              </View>
            }
          >
            <View class="gap-2">
              <View
                testID="usage-daily-chart"
                class="h-48 w-full pb-6 pl-10 pr-2 pt-2"
                onLayout={(event) => {
                  const w = Math.round(event.bounds.size.width);
                  if (w > 0) chartWidthSig.set(w);
                }}
              >
                <Plot
                  data={[...dailyRows()]}
                  xScale={{ type: "band", paddingInner: 0.28, paddingOuter: 0.12 }}
                  yScale={{ type: "linear", domain: [0, yScaleInfo().max] }}
                  crossLine="band"
                  class="h-full w-full"
                  accessibilityLabel="Daily input and output token usage"
                  tooltipPlacement="pointer"
                  tooltipOffset={10}
                  tooltipContent={
                    <If when={hoveredRow()}>
                      {(row) => (
                        <View style={plotTooltip()}>
                          <Text class="text-xs font-semibold text-foreground" style={TABULAR_NUMS}>
                            {row().shortDate}
                          </Text>
                          <Text class="text-xs text-muted-foreground" style={TABULAR_NUMS}>
                            {`In ${formatCompactNumber(row().inputTokens)} · Out ${formatCompactNumber(row().outputTokens)} · Total ${formatCompactNumber(row().totalTokens)}`}
                          </Text>
                          <If when={row().topModels.length > 0}>
                            <View class="gap-0.5 pt-0.5">
                              <Each of={row().topModels} key={(m) => `${m.providerId}:${m.modelId}`}>
                                {(m) => (
                                  <View class="flex-row items-center justify-between gap-3">
                                    <Text class="truncate text-xs text-foreground">
                                      {m().modelId}
                                    </Text>
                                    <Text
                                      class="shrink-0 text-xs text-muted-foreground"
                                      style={TABULAR_NUMS}
                                    >
                                      {formatCompactNumber(m().totalTokens)}
                                    </Text>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>
                        </View>
                      )}
                    </If>
                  }
                  onHoverChange={(e) => hoveredIdxSig.set(e.index)}
                >
                  <Grid
                    y={yScaleInfo().ticks}
                    style={{ stroke: gridColor(), strokeWidth: 0.75, strokeDasharray: "3 4" }}
                  />
                  <Bar
                    value="inputTokens"
                    stack="tokens"
                    cornerRadii={{ bottomLeft: 2, bottomRight: 2 }}
                    style={{ fill: chartInputColor() }}
                  />
                  <Bar
                    value="outputTokens"
                    stack="tokens"
                    cornerRadii={{ topLeft: 3, topRight: 3 }}
                    style={{ fill: chartOutputColor() }}
                  />
                  <PlotAxis
                    placement="left"
                    tickValues={yScaleInfo().ticks}
                    format={(v) => formatCompactNumber(v)}
                    labelClass="pr-2 text-[11px] text-muted-foreground"
                  />
                  <PlotAxis
                    placement="bottom"
                    tickValues={xTickIndices()}
                    format={(v) => dailyRows()[Math.round(v)]?.shortDate ?? ""}
                    labelClass="pt-1.5 text-[11px] text-muted-foreground"
                  />
                </Plot>
              </View>

              {/* Inline hover summary (also visible on keyboard focus / narrow screens) */}
              <If when={hoveredRow()}>
                {(row) => (
                  <View
                    testID="usage-daily-hover"
                    class="flex-row flex-wrap items-center justify-between gap-2 rounded-xl bg-foreground/[0.04] px-3 py-2"
                  >
                    <Text class="text-xs font-medium text-foreground" style={TABULAR_NUMS}>
                      {`${row().shortDate} · In ${formatCompactNumber(row().inputTokens)} · Out ${formatCompactNumber(row().outputTokens)} · Total ${formatCompactNumber(row().totalTokens)}`}
                    </Text>
                    <If when={row().topModels.length > 0}>
                      <Text class="truncate text-xs text-muted-foreground" style={TABULAR_NUMS}>
                        {row()
                          .topModels.map((m) => `${m.modelId} ${formatCompactNumber(m.totalTokens)}`)
                          .join(" · ")}
                      </Text>
                    </If>
                  </View>
                )}
              </If>
            </View>
          </If>
        </View>
      </SettingsGroup>

      {/* Provider / Model Breakdown: ranked compact list with share bars, top 8 + expand */}
      <If when={modelRows().length > 0}>
        <SettingsGroup title="Provider / Model Breakdown" cardClass="py-3">
          <View testID="usage-model-breakdown" class="gap-2">
            <Each of={visibleModelRows()} key={(r) => r.key}>
              {(row) => (
                <View class="gap-1.5 py-1">
                  <View class="flex-row items-center justify-between gap-3">
                    <View class="min-w-0 flex-1 flex-row items-center gap-2">
                      <UsageProviderGlyph providerId={row().providerId} size={13} muted />
                      <Text class="min-w-0 shrink truncate text-xs font-medium text-foreground">
                        {row().modelId}
                      </Text>
                      <Text class="shrink-0 text-xs text-muted-foreground">
                        {row().providerId}
                      </Text>
                    </View>

                    <View class="shrink-0 flex-row items-center gap-2">
                      <Text
                        class="text-xs font-medium text-foreground"
                        style={TABULAR_NUMS}
                      >
                        {formatCompactNumber(row().totalTokens)}
                      </Text>
                      <Text
                        class="w-8 text-right text-xs text-muted-foreground"
                        style={TABULAR_NUMS}
                      >
                        {`${Math.round(row().sharePct)}%`}
                      </Text>
                    </View>
                  </View>

                  <Progress
                    value={row().sharePct}
                    height={3}
                    trackClass="bg-foreground/10"
                    indicatorStyle={{
                      backgroundImage: "none",
                      backgroundColor: chartInputColor(),
                    }}
                    accessibilityLabel={`${row().modelId} token share`}
                  />
                </View>
              )}
            </Each>

            <If when={hasMoreModels()}>
              <View class="flex-row pt-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => showAllModelsSig.update((v) => !v)}
                >
                  {showAllModelsSig()
                    ? "Show top 8"
                    : `Show all ${modelRows().length} models`}
                </Button>
              </View>
            </If>
          </View>
        </SettingsGroup>
      </If>
    </View>
  );
}

// ============================================================================
// UsageSettingsPage
// ============================================================================

export interface UsageSettingsPageProps {
  readonly serverId?: string | null;
}

const STATUS_BAR_USAGE_OPTIONS: readonly {
  readonly value: StatusBarUsageMode;
  readonly label: string;
}[] = [
  { value: "auto", label: "Auto" },
  { value: "percent", label: "Percentage only" },
  { value: "meter", label: "Progress bar only" },
  { value: "both", label: "Both" },
];

export function UsageSettingsPage(props: UsageSettingsPageProps) {
  const store = AitStoreContext();
  const client = DaemonClientContext();

  const pageWidthSig = signal(0);
  const displayModeSig = signal<"used" | "remaining">("used");
  const refreshingAllSig = signal(false);
  const refreshingProviderSig = signal<string | null>(null);
  const refreshErrorSig = signal<string | null>(null);
  const nowSig = signal(Date.now());

  const targetServerId = computed(
    () => props.serverId ?? store.activeServerId() ?? store.hosts()[0]?.id ?? "",
  );
  const targetHost = computed(() =>
    store.hosts().find((h) => h.id === targetServerId()),
  );
  const hostStatus = computed(() => {
    const id = targetServerId();
    return id ? store.hostSnapshot(id)?.status : undefined;
  });
  const loadState = computed(() => {
    const id = targetServerId();
    return id ? store.resourceState?.("usage", id) : undefined;
  });
  const isOffline = computed(() => {
    const hs = hostStatus();
    const ls = loadState()?.status;
    return hs === "offline" || hs === "error" || ls === "offline";
  });
  const reports = computed(() => {
    const id = targetServerId();
    return id ? store.usageReports(id) : [];
  });

  // Auto-load usage once on first entry to an online host when nothing is loaded yet.
  const autoRequested = new Set<string>();
  effect(() => {
    const sid = targetServerId();
    if (!sid || isOffline() || autoRequested.has(sid)) return;
    if (loadState() == null && reports().length === 0 && store.reloadResource) {
      autoRequested.add(sid);
      queueMicrotask(() => {
        void store.reloadResource?.("usage", sid);
      });
    }
  });

  // Tick every 30s so reset/depletion countdowns stay current without noisy churn.
  effect(() => {
    const timer = setInterval(() => nowSig.set(Date.now()), 30_000);
    cleanup(() => clearInterval(timer));
  });

  const effectiveWidth = computed(() =>
    pageWidthSig() > 0 ? pageWidthSig() : windowSize().width,
  );
  const partitioned = computed(() => partitionUsageReports(reports()));
  const activeReports = computed(() => partitioned().active);
  const compactReports = computed(() => partitioned().compact);

  const gridCols = computed(() =>
    usageGridColumns(effectiveWidth(), activeReports().length),
  );
  const activeRows = computed(() => chunkGridRows(activeReports(), gridCols()));

  const allHistory = computed<UsageHistoryPoint[]>(() =>
    reports().flatMap((r) => [...r.history]),
  );

  const latestUpdatedAt = computed(() => {
    let latest = 0;
    for (const r of reports()) {
      if (r.updatedAt > latest) latest = r.updatedAt;
    }
    return latest;
  });

  const statusBarMode = computed<StatusBarUsageMode>(
    () => store.settings().statusBarUsageMode ?? "auto",
  );
  const sidebarHostId = computed(
    () => store.settings().usageSidebarHostId ?? store.hosts()[0]?.id ?? null,
  );
  const hasMultipleHosts = computed(() => store.hosts().length > 1);

  const isInitialLoading = computed(
    () =>
      !isOffline() &&
      (loadState()?.status === "loading" || refreshingAllSig()) &&
      reports().length === 0,
  );

  const handleRefreshAll = async () => {
    const sid = targetServerId();
    if (!sid || isOffline()) return;
    refreshErrorSig.set(null);
    refreshingAllSig.set(true);
    try {
      await client.refreshUsage(sid);
      await store.reloadResource?.("usage", sid);
    } catch (err) {
      refreshErrorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      refreshingAllSig.set(false);
      nowSig.set(Date.now());
    }
  };

  const handleRefreshProvider = async (providerId: string) => {
    const sid = targetServerId();
    if (!sid || isOffline()) return;
    refreshErrorSig.set(null);
    refreshingProviderSig.set(providerId);
    try {
      await client.refreshUsage(sid, providerId);
      await store.reloadResource?.("usage", sid);
    } catch (err) {
      refreshErrorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      refreshingProviderSig.set(null);
      nowSig.set(Date.now());
    }
  };

  return (
    <View
      class="w-full"
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0) pageWidthSig.set(w);
      }}
    >
      <SettingsPageBody>
        {/* Top KPI strip: Today, Last 7d, Last 30d, Top model */}
        <If when={allHistory().length > 0}>
          <UsageKpiStrip history={allHistory()} width={effectiveWidth()} />
        </If>

        {/* Plan usage header + adaptive quota grid */}
        <View class="gap-3">
          <View class="flex-row flex-wrap items-center justify-between gap-2 px-1">
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="text-xs font-medium text-muted-foreground">Plan usage</Text>
              <Text class="text-xs text-muted-foreground">
                Click a window to pin it to the status bar.
              </Text>
            </View>

            <View class="shrink-0 flex-row items-center gap-2">
              <SegmentedControl
                size="sm"
                value={displayModeSig()}
                onValueChange={(v) => displayModeSig.set(v as "used" | "remaining")}
              >
                <SegmentedControlItem value="used">Used</SegmentedControlItem>
                <SegmentedControlItem value="remaining">Remaining</SegmentedControlItem>
              </SegmentedControl>

              <IconButton
                size="sm"
                variant="ghost"
                icon={RefreshCwIcon}
                disabled={isOffline()}
                pending={refreshingAllSig()}
                accessibilityLabel="Refresh all usage"
                tooltip={tooltipBubble(formatUpdatedTooltip(latestUpdatedAt(), nowSig()))}
                onPress={() => {
                  void handleRefreshAll();
                }}
                class="size-8"
              />
            </View>
          </View>

          {/* Refresh error banner (frameless, no border) */}
          <If when={refreshErrorSig()}>
            {(err) => (
              <View class="flex-row items-center justify-between gap-3 rounded-2xl bg-destructive/10 px-4 py-3">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Text class="text-xs font-semibold text-destructive">
                    Unable to refresh usage
                  </Text>
                  <Text class="text-xs text-muted-foreground">{err()}</Text>
                </View>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isOffline()}
                  onPress={() => {
                    void handleRefreshAll();
                  }}
                >
                  Retry
                </Button>
              </View>
            )}
          </If>

          {/* Offline empty state */}
          <If when={isOffline() && reports().length === 0}>
            <SettingsEmpty
              message={
                targetHost()
                  ? `Connect to ${targetHost()!.name} to see usage`
                  : "Connect to this host to see provider usage"
              }
            />
          </If>

          {/* Load error empty state */}
          <If when={!isOffline() && loadState()?.status === "error" && reports().length === 0}>
            <View class="items-start gap-2.5 rounded-2xl bg-destructive/10 px-4 py-4">
              <Text class="text-sm font-semibold text-destructive">Unable to load usage</Text>
              <If when={loadState()?.error}>
                {(msg) => <Text class="text-xs text-muted-foreground">{msg()}</Text>}
              </If>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  const sid = targetServerId();
                  if (sid) void store.reloadResource?.("usage", sid);
                  void handleRefreshAll();
                }}
              >
                Retry
              </Button>
            </View>
          </If>

          {/* Initial loading skeleton */}
          <If when={isInitialLoading()}>
            <UsageLoadingSkeleton columns={usageGridColumns(effectiveWidth(), 3)} />
          </If>

          {/* Active provider quota cards in adaptive 1–3 column grid */}
          <If when={activeReports().length > 0}>
            <View testID="usage-provider-grid" class="gap-3">
              <Each of={activeRows()} key={(_, idx) => `grid-row-${idx}`}>
                {(row) => (
                  <View class="flex-row items-start gap-3">
                    <Each
                      of={row()}
                      key={(cell, idx) =>
                        cell ? `${cell.serverId}:${cell.providerId}` : `pad-${idx}`
                      }
                    >
                      {(cell) => (
                        <If when={cell()} else={<View class="min-w-0 flex-1" />}>
                          {(report) => (
                            <View class="min-w-0 flex-1">
                              <UsageCard
                                report={report()}
                                showRemaining={displayModeSig() === "remaining"}
                                nowMs={nowSig()}
                                refreshing={
                                  refreshingAllSig() ||
                                  refreshingProviderSig() === report().providerId
                                }
                                offline={isOffline()}
                                onRefresh={() => {
                                  void handleRefreshProvider(report().providerId);
                                }}
                                onToggleDisplayMode={() =>
                                  displayModeSig.update((m) =>
                                    m === "used" ? "remaining" : "used",
                                  )
                                }
                                onTogglePin={(windowId) =>
                                  store.toggleUsageWindowPin(
                                    report().serverId,
                                    report().providerId,
                                    windowId,
                                  )
                                }
                              />
                            </View>
                          )}
                        </If>
                      )}
                    </Each>
                  </View>
                )}
              </Each>
            </View>
          </If>

          {/* Compact unavailable / failed / no-quota provider rows */}
          <If when={compactReports().length > 0}>
            <SettingsCard class="px-4 py-1.5">
              <View testID="usage-compact-providers" class="gap-0.5">
                <Each of={compactReports()} key={(r) => `${r.serverId}:${r.providerId}`}>
                  {(report) => (
                    <CompactProviderRow
                      report={report()}
                      nowMs={nowSig()}
                      refreshing={
                        refreshingAllSig() ||
                        refreshingProviderSig() === report().providerId
                      }
                      offline={isOffline()}
                      onRefresh={() => {
                        void handleRefreshProvider(report().providerId);
                      }}
                    />
                  )}
                </Each>
              </View>
            </SettingsCard>
          </If>

          {/* True empty state */}
          <If
            when={
              reports().length === 0 &&
              !isOffline() &&
              loadState()?.status !== "error" &&
              !isInitialLoading()
            }
          >
            <SettingsEmpty message="No provider usage data reported yet." />
          </If>
        </View>

        {/* Daily Token Usage chart + ranked Model Breakdown */}
        <UsageHistoryChart history={allHistory()} />

        {/* Display preferences (reusing settings-ui) */}
        <SettingsGroup title="Display">
          <SettingsChoiceRow
            title="Status bar usage"
            description="Auto hides progress bars when the status bar is narrow."
            value={statusBarMode()}
            options={STATUS_BAR_USAGE_OPTIONS}
            onChange={(next) => {
              store.updateSettings({ statusBarUsageMode: next as StatusBarUsageMode });
            }}
          />

          <If when={hasMultipleHosts()}>
            <SettingsRow
              title="Sidebar summary host"
              description="The sidebar summary shows one host's plan usage."
              trailing={
                <If
                  when={sidebarHostId() === targetServerId()}
                  else={
                    <SettingsAction
                      label="Show this host"
                      onPress={() => {
                        const sid = targetServerId();
                        if (sid) store.updateSettings({ usageSidebarHostId: sid });
                      }}
                    />
                  }
                >
                  <Text class="text-xs font-medium text-muted-foreground">This host</Text>
                </If>
              }
            />
          </If>
        </SettingsGroup>
      </SettingsPageBody>
    </View>
  );
}
