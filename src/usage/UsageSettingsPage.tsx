import { cleanup, computed, effect, signal, Text, token, View } from "nsh";
import { Bar, Grid, Line, Plot, PlotAxis } from "nsh/base/plot";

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
  Badge,
  Button,
  Progress,
  ReadingCanvas,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Spinner,
  SpringPress,
} from "@/ui";

// ============================================================================
// Formatting Helpers
// ============================================================================

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

export function formatDurationCountdown(targetMs: number, nowMs: number): string {
  const diff = targetMs - nowMs;
  if (diff <= 0) return "now";
  const totalMinutes = Math.ceil(diff / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function usageWindowPercent(win: UsageWindow): number {
  if (win.limit <= 0) return 0;
  return Math.max(0, Math.min(100, (win.used / win.limit) * 100));
}

export function formatWindowMetric(win: UsageWindow, showRemaining: boolean): string {
  const amount = showRemaining ? Math.max(0, win.limit - win.used) : win.used;
  const suffix = showRemaining ? "left" : "used";
  if (win.unit === "percent") {
    return `${Math.round(amount)}% ${suffix}`;
  }
  return `${formatCompactNumber(amount)} / ${formatCompactNumber(win.limit)} ${win.unit} ${suffix}`;
}

// ============================================================================
// UsageWindowBar
// ============================================================================

export interface UsageWindowBarProps {
  readonly window: UsageWindow;
  readonly showRemaining?: boolean;
  readonly nowMs?: number;
  readonly onToggleDisplayMode?: () => void;
  readonly onTogglePin?: () => void;
}

/**
 * Single usage limit bar with used/remaining mode toggle, reset countdown,
 * projected depletion (`runsOutAt`) warning, and one-click pin to status bar/sidebar.
 */
export function UsageWindowBar(props: UsageWindowBarProps) {
  const localShowRemainingSig = signal(false);

  const showRemaining = computed(() =>
    props.showRemaining !== undefined ? props.showRemaining : localShowRemainingSig(),
  );

  const now = computed(() => props.nowMs ?? Date.now());
  const usedPct = computed(() => usageWindowPercent(props.window));
  const displayPct = computed(() => (showRemaining() ? 100 - usedPct() : usedPct()));

  const isDepletionWarning = computed(() => {
    const runsOut = props.window.runsOutAt;
    if (!runsOut) return false;
    const resets = props.window.resetsAt;
    return resets ? runsOut < resets : runsOut - now() < 6 * 3600 * 1000;
  });

  const indicatorToneClass = computed(() => {
    if (usedPct() >= 90 || isDepletionWarning()) return "bg-destructive";
    if (usedPct() >= 75) return "bg-warning";
    return "bg-primary";
  });

  return (
    <SpringPress
      compact
      onPress={() => props.onTogglePin?.()}
      accessibilityLabel={`${props.window.label}: ${formatWindowMetric(props.window, showRemaining())}. Press to ${props.window.pinned ? "unpin" : "pin"}.`}
      class="gap-2 rounded-md bg-muted px-3 py-2.5 active:opacity-90"
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <Text class="truncate text-sm font-medium text-foreground">{props.window.label}</Text>
          <If when={props.window.pinned}>
            <Badge size="sm" variant="outline">
              Pinned
            </Badge>
          </If>
        </View>

        <View class="flex-row items-center gap-2">
          <SpringPress
            compact
            accessibilityLabel="Toggle used or remaining display"
            onPress={() => {
              if (props.onToggleDisplayMode) {
                props.onToggleDisplayMode();
              } else {
                localShowRemainingSig.update((v) => !v);
              }
            }}
            class="rounded px-1.5 py-0.5 hover:bg-ait-hover active:bg-ait-hover"
          >
            <Text class="text-xs font-medium text-foreground">
              {formatWindowMetric(props.window, showRemaining())}
            </Text>
          </SpringPress>
        </View>
      </View>

      <Progress
        value={displayPct()}
        trackClass="h-1.5 rounded-full bg-border"
        indicatorClass={`h-1.5 rounded-full ${indicatorToneClass()}`}
      />

      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <If
          when={props.window.resetsAt}
          else={<Text class="text-xs text-muted-foreground">Click bar to pin to status bar</Text>}
        >
          {(resetsAt) => (
            <Text class="text-xs text-muted-foreground">
              Resets in {formatDurationCountdown(resetsAt(), now())}
            </Text>
          )}
        </If>

        <If when={props.window.runsOutAt}>
          {(runsOutAt) => (
            <Text
              class={`text-xs font-medium ${isDepletionWarning() ? "text-destructive" : "text-warning"}`}
            >
              Runs out in {formatDurationCountdown(runsOutAt(), now())}
            </Text>
          )}
        </If>
      </View>
    </SpringPress>
  );
}

// ============================================================================
// UsageBalanceBar
// ============================================================================

export interface UsageBalanceBarProps {
  readonly balance: UsageBalance;
}

export function UsageBalanceBar(props: UsageBalanceBarProps) {
  const pct = computed(() => {
    const total = props.balance.total;
    if (!total || total <= 0) return 100;
    return Math.max(0, Math.min(100, (props.balance.remaining / total) * 100));
  });

  const formattedRemaining = computed(
    () => `${props.balance.currency} ${props.balance.remaining.toFixed(2)}`,
  );

  return (
    <View class="gap-1.5 rounded-md bg-muted px-3 py-2.5">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs font-medium text-muted-foreground">Credit Balance</Text>
        <Text class="text-xs font-semibold text-foreground">
          {props.balance.total != null
            ? `${formattedRemaining()} / ${props.balance.currency} ${props.balance.total.toFixed(2)}`
            : formattedRemaining()}
        </Text>
      </View>
      <If when={props.balance.total != null && props.balance.total > 0}>
        <Progress
          value={pct()}
          trackClass="h-1.5 rounded-full bg-border"
          indicatorClass={`h-1.5 rounded-full ${pct() < 15 ? "bg-warning" : "bg-success"}`}
        />
      </If>
    </View>
  );
}

// ============================================================================
// UsageCard
// ============================================================================

export interface UsageCardProps {
  readonly report: UsageReport;
  readonly showRemaining: boolean;
  readonly nowMs: number;
  readonly refreshing?: boolean;
  readonly onRefresh: () => void;
  readonly onToggleDisplayMode: () => void;
  readonly onTogglePin: (windowId: string) => void;
}

export function UsageCard(props: UsageCardProps) {
  const updatedLabel = computed(() => {
    const diffSec = Math.max(0, Math.floor((props.nowMs - props.report.updatedAt) / 1000));
    if (diffSec < 60) return "Updated just now";
    return `Updated ${Math.floor(diffSec / 60)}m ago`;
  });

  return (
    <View class="gap-4 rounded-lg border border-border bg-card p-5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="truncate text-sm font-semibold text-foreground">
              {props.report.providerName}
            </Text>
            <If when={props.report.planBadge}>
              {(plan) => (
                <Badge size="sm" variant="outline">
                  {plan()}
                </Badge>
              )}
            </If>
          </View>
          <Text class="text-xs text-muted-foreground">
            {props.report.accountLabel
              ? `${props.report.accountLabel} · ${updatedLabel()}`
              : updatedLabel()}
          </Text>
        </View>

        <Button
          size="sm"
          variant="ghost"
          pending={props.refreshing}
          onPress={() => props.onRefresh()}
        >
          Refresh
        </Button>
      </View>

      <If
        when={props.report.windows.length > 0}
        else={<Text class="text-xs text-muted-foreground">No active quota windows reported.</Text>}
      >
        <View class="gap-2">
          <Each of={props.report.windows} key={(w) => w.id}>
            {(win) => (
              <UsageWindowBar
                window={win()}
                showRemaining={props.showRemaining}
                nowMs={props.nowMs}
                onToggleDisplayMode={props.onToggleDisplayMode}
                onTogglePin={() => props.onTogglePin(win().id)}
              />
            )}
          </Each>
        </View>
      </If>

      <If when={props.report.balance}>
        {(bal) => <UsageBalanceBar balance={bal()} />}
      </If>
    </View>
  );
}

// ============================================================================
// Daily Token Plot (`nsh/base/plot`) + Model Breakdown
// ============================================================================

interface DailyPlotRow {
  readonly date: string;
  readonly shortDate: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
}

interface ModelBreakdownRow {
  readonly key: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

export interface UsageHistoryChartProps {
  readonly history: readonly UsageHistoryPoint[];
}

export function UsageHistoryChart(props: UsageHistoryChartProps) {
  const hoveredIdxSig = signal<number | null>(null);

  const dailyRows = computed<DailyPlotRow[]>(() => {
    const byDate = new Map<string, { input: number; output: number }>();
    for (const point of props.history) {
      const prev = byDate.get(point.date) ?? { input: 0, output: 0 };
      byDate.set(point.date, {
        input: prev.input + point.inputTokens,
        output: prev.output + point.outputTokens,
      });
    }
    return Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, totals]) => ({
        date,
        shortDate: date.length >= 10 ? date.slice(5) : date,
        inputTokens: totals.input,
        outputTokens: totals.output,
        totalTokens: totals.input + totals.output,
      }));
  });

  const modelRows = computed<ModelBreakdownRow[]>(() => {
    const byModel = new Map<string, ModelBreakdownRow>();
    for (const point of props.history) {
      const key = `${point.providerId}::${point.modelId}`;
      const prev = byModel.get(key);
      if (prev) {
        byModel.set(key, {
          ...prev,
          inputTokens: prev.inputTokens + point.inputTokens,
          outputTokens: prev.outputTokens + point.outputTokens,
          totalTokens: prev.totalTokens + point.inputTokens + point.outputTokens,
          costUsd: prev.costUsd + (point.costUsd ?? 0),
        });
      } else {
        byModel.set(key, {
          key,
          providerId: point.providerId,
          modelId: point.modelId,
          inputTokens: point.inputTokens,
          outputTokens: point.outputTokens,
          totalTokens: point.inputTokens + point.outputTokens,
          costUsd: point.costUsd ?? 0,
        });
      }
    }
    return Array.from(byModel.values()).sort((a, b) => b.totalTokens - a.totalTokens);
  });

  const hoveredRow = computed(() => {
    const idx = hoveredIdxSig();
    if (idx == null) return null;
    return dailyRows()[idx] ?? null;
  });

  const totalTokens = computed(() =>
    dailyRows().reduce((sum, r) => sum + r.totalTokens, 0),
  );

  // Reactive theme tokens so plot colors hot-swap on theme change.
  const chartInputColor = computed(() => token("chart-1"));
  const chartOutputColor = computed(() => token("chart-2"));
  const chartTrendColor = computed(() => token("chart-3"));
  const gridColor = computed(() => token("border"));

  return (
    <View class="gap-5 rounded-lg border border-border bg-card p-5">
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">Daily Token Usage</Text>
          <Text class="text-xs text-muted-foreground">
            Total {formatCompactNumber(totalTokens())} tokens across {dailyRows().length} day(s)
          </Text>
        </View>

        <View class="flex-row items-center gap-3">
          <View class="flex-row items-center gap-1.5">
            <View
              class="h-2 w-2 rounded-full"
              style={{ backgroundColor: chartInputColor() }}
            />
            <Text class="text-xs text-muted-foreground">Input</Text>
          </View>
          <View class="flex-row items-center gap-1.5">
            <View
              class="h-2 w-2 rounded-full"
              style={{ backgroundColor: chartOutputColor() }}
            />
            <Text class="text-xs text-muted-foreground">Output</Text>
          </View>
          <View class="flex-row items-center gap-1.5">
            <View
              class="h-2 w-2 rounded-full"
              style={{ backgroundColor: chartTrendColor() }}
            />
            <Text class="text-xs text-muted-foreground">Total</Text>
          </View>
        </View>
      </View>

      <If
        when={dailyRows().length > 0}
        else={
          <View class="items-center justify-center py-8">
            <Text class="text-xs text-muted-foreground">No historical token data yet.</Text>
          </View>
        }
      >
        <View class="gap-2">
          <View class="h-52 w-full pl-10 pr-2 pb-6 pt-2">
            <Plot
              data={dailyRows()}
              xScale={{ type: "band", paddingInner: 0.3, paddingOuter: 0.15 }}
              yScale={{ type: "linear" }}
              class="h-full w-full"
              accessibilityLabel="Daily input, output, and total token usage"
              crossLineClass="w-full bg-accent opacity-40"
              onHoverChange={(e) => hoveredIdxSig.set(e.index)}
            >
              <Grid
                ticks={4}
                style={{ stroke: gridColor(), strokeWidth: 1 }}
              />
              <Bar
                value="inputTokens"
                stack="tokens"
                cornerRadii={{ topLeft: 2, topRight: 2 }}
                style={{ fill: chartInputColor() }}
              />
              <Bar
                value="outputTokens"
                stack="tokens"
                cornerRadii={{ topLeft: 4, topRight: 4 }}
                style={{ fill: chartOutputColor() }}
              />
              <Line
                y="totalTokens"
                curve="natural"
                dot
                style={{ stroke: chartTrendColor(), strokeWidth: 2 }}
                dotClass="h-2 w-2 rounded-full bg-card border border-foreground"
              />
              <PlotAxis
                placement="left"
                ticks={4}
                format={(v) => formatCompactNumber(v)}
                labelClass="text-xs text-muted-foreground pr-2"
              />
              <PlotAxis
                placement="bottom"
                format={(_, i) => dailyRows()[i]?.shortDate ?? ""}
                labelClass="text-xs text-muted-foreground pt-1.5"
              />
            </Plot>
          </View>

          <If when={hoveredRow()}>
            {(row) => (
              <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-1.5">
                <Text class="text-xs font-medium text-foreground">{row().date}</Text>
                <Text class="text-xs text-muted-foreground">
                  In {formatCompactNumber(row().inputTokens)} · Out{" "}
                  {formatCompactNumber(row().outputTokens)} · Total{" "}
                  {formatCompactNumber(row().totalTokens)}
                </Text>
              </View>
            )}
          </If>
        </View>
      </If>

      <If when={modelRows().length > 0}>
        <Separator />
        <View class="gap-2">
          <Text class="text-xs font-medium text-muted-foreground">Provider / Model Breakdown</Text>
          <Each of={modelRows()} key={(r) => r.key}>
            {(row) => (
              <View class="flex-row items-center justify-between gap-2 py-1">
                <View class="min-w-0 flex-1">
                  <Text class="truncate text-xs font-medium text-foreground">{row().modelId}</Text>
                  <Text class="truncate text-xs text-muted-foreground">{row().providerId}</Text>
                </View>
                <View class="items-end">
                  <Text class="text-xs font-medium text-foreground">
                    {formatCompactNumber(row().totalTokens)} tokens
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    In {formatCompactNumber(row().inputTokens)} · Out{" "}
                    {formatCompactNumber(row().outputTokens)}
                  </Text>
                </View>
              </View>
            )}
          </Each>
        </View>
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

const STATUS_BAR_USAGE_OPTIONS: readonly { readonly value: StatusBarUsageMode; readonly label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "percent", label: "Percentage only" },
  { value: "meter", label: "Progress bar only" },
  { value: "both", label: "Both" },
];

/**
 * Complete Provider Usage monitoring page:
 * - Offline / loading / load-error / refresh-error states with retry
 * - Provider quota cards with `UsageWindowBar` (used/remaining toggle, countdown, depletion warning, pin)
 * - `UsageBalanceBar`
 * - `nsh/base/plot` daily token chart + model breakdown
 * - Display settings: Used/Remaining, Status bar usage mode, Sidebar summary host
 */
export function UsageSettingsPage(props: UsageSettingsPageProps) {
  const store = AitStoreContext();
  const client = DaemonClientContext();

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

  const displayModeSig = signal<"used" | "remaining">("used");
  const refreshingAllSig = signal(false);
  const refreshingProviderSig = signal<string | null>(null);
  const refreshErrorSig = signal<string | null>(null);
  const nowSig = signal(Date.now());

  const statusBarMode = computed<StatusBarUsageMode>(
    () => store.settings().statusBarUsageMode ?? "auto",
  );
  const sidebarHostId = computed(
    () => store.settings().usageSidebarHostId ?? store.hosts()[0]?.id ?? null,
  );
  const hasMultipleHosts = computed(() => store.hosts().length > 1);

  // Tick every 30s so countdowns stay fresh without noisy churn.
  effect(() => {
    const timer = setInterval(() => nowSig.set(Date.now()), 30_000);
    cleanup(() => clearInterval(timer));
  });

  const allHistory = computed<UsageHistoryPoint[]>(() =>
    reports().flatMap((r) => [...r.history]),
  );

  const handleRefreshAll = async () => {
    const sid = targetServerId();
    if (!sid || isOffline()) return;
    refreshErrorSig.set(null);
    refreshingAllSig.set(true);
    try {
      await client.refreshUsage(sid);
      store.reloadResource?.("usage", sid);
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
      store.reloadResource?.("usage", sid);
    } catch (err) {
      refreshErrorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      refreshingProviderSig.set(null);
      nowSig.set(Date.now());
    }
  };

  return (
    <ReadingCanvas class="flex-1 gap-7">
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <View class="gap-0.5">
          <Text class="text-base font-semibold text-foreground">Plan usage</Text>
          <Text class="text-xs text-muted-foreground">
            Click a window to pin it to the status bar.
          </Text>
        </View>

        <View class="flex-row items-center gap-2">
          <SegmentedControl
            size="sm"
            value={displayModeSig()}
            onValueChange={(v) => displayModeSig.set(v as "used" | "remaining")}
          >
            <SegmentedControlItem value="used">Used</SegmentedControlItem>
            <SegmentedControlItem value="remaining">Remaining</SegmentedControlItem>
          </SegmentedControl>

          <Button
            size="sm"
            variant="outline"
            disabled={isOffline()}
            pending={refreshingAllSig()}
            onPress={() => {
              void handleRefreshAll();
            }}
          >
            Refresh All
          </Button>
        </View>
      </View>

      <If when={refreshErrorSig()}>
        {(err) => (
          <View class="flex-row items-center justify-between gap-3 rounded-lg border border-destructive bg-card p-3.5">
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="text-xs font-semibold text-destructive">Unable to refresh usage</Text>
              <Text class="text-xs text-muted-foreground">{err()}</Text>
            </View>
            <Button
              size="sm"
              variant="outline"
              disabled={isOffline()}
              onPress={() => {
                void handleRefreshAll();
              }}
            >
              Try again
            </Button>
          </View>
        )}
      </If>

      <If when={isOffline() && reports().length === 0}>
        <View class="items-center justify-center gap-2 rounded-lg border border-border bg-card p-8">
          <Text class="text-sm font-medium text-foreground">
            {targetHost()
              ? `Connect to ${targetHost()!.name} to see usage`
              : "Connect to this host to see provider usage"}
          </Text>
        </View>
      </If>

      <If when={!isOffline() && loadState()?.status === "error" && reports().length === 0}>
        <View class="items-center justify-center gap-3 rounded-lg border border-destructive bg-card p-8">
          <Text class="text-sm font-semibold text-destructive">Unable to load usage</Text>
          <If when={loadState()?.error}>
            {(msg) => <Text class="text-xs text-muted-foreground">{msg()}</Text>}
          </If>
          <Button
            size="sm"
            variant="outline"
            onPress={() => {
              const sid = targetServerId();
              if (sid) store.reloadResource?.("usage", sid);
              void handleRefreshAll();
            }}
          >
            Try again
          </Button>
        </View>
      </If>

      <If
        when={
          !isOffline() &&
          (loadState()?.status === "loading" || refreshingAllSig()) &&
          reports().length === 0
        }
      >
        <View class="items-center justify-center gap-2 rounded-lg border border-border bg-card p-8">
          <Spinner tint={token("muted-foreground")} />
          <Text class="text-sm font-medium text-foreground">Loading usage...</Text>
        </View>
      </If>

      <If
        when={reports().length > 0}
        else={
          <If
            when={
              !isOffline() &&
              loadState()?.status !== "error" &&
              loadState()?.status !== "loading" &&
              !refreshingAllSig()
            }
          >
            <View class="items-center justify-center gap-2 rounded-lg border border-border bg-card p-8">
              <Text class="text-sm font-medium text-foreground">No usage data</Text>
            </View>
          </If>
        }
      >
        <View class="gap-4">
          <Each of={reports()} key={(r) => `${r.serverId}:${r.providerId}`}>
            {(report) => (
              <UsageCard
                report={report()}
                showRemaining={displayModeSig() === "remaining"}
                nowMs={nowSig()}
                refreshing={refreshingProviderSig() === report().providerId}
                onRefresh={() => {
                  void handleRefreshProvider(report().providerId);
                }}
                onToggleDisplayMode={() =>
                  displayModeSig.update((m) => (m === "used" ? "remaining" : "used"))
                }
                onTogglePin={(windowId) =>
                  store.toggleUsageWindowPin(report().serverId, report().providerId, windowId)
                }
              />
            )}
          </Each>
        </View>
      </If>

      <UsageHistoryChart history={allHistory()} />

      {/* Display preferences */}
      <View class="gap-4 rounded-lg border border-border bg-card p-5">
        <Text class="text-sm font-semibold text-foreground">Display</Text>

        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">Status bar usage</Text>
            <Text class="text-xs text-muted-foreground">
              Auto hides progress bars when the status bar is narrow.
            </Text>
          </View>
          <View class="w-44">
            <Select
              value={statusBarMode()}
              onValueChange={(next) => {
                if (!next) return;
                store.updateSettings({ statusBarUsageMode: next as StatusBarUsageMode });
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Auto" />
              </SelectTrigger>
              <SelectContent>
                <Each of={STATUS_BAR_USAGE_OPTIONS} key={(o) => o.value}>
                  {(opt) => <SelectItem value={opt().value}>{opt().label}</SelectItem>}
                </Each>
              </SelectContent>
            </Select>
          </View>
        </View>

        <If when={hasMultipleHosts()}>
          <Separator />
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">Sidebar summary host</Text>
              <Text class="text-xs text-muted-foreground">
                The sidebar summary shows one host's plan usage
              </Text>
            </View>
            <If
              when={sidebarHostId() === targetServerId()}
              else={
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => {
                    const sid = targetServerId();
                    if (sid) store.updateSettings({ usageSidebarHostId: sid });
                  }}
                >
                  Show this host
                </Button>
              }
            >
              <Text class="text-xs font-medium text-muted-foreground">This host</Text>
            </If>
          </View>
        </If>
      </View>
    </ReadingCanvas>
  );
}
