// Host monitor popover opened from the desktop status bar.
// Shows host selector (Follow workspace or specific host), live/offline status & latency,
// side-by-side CPU & Memory stats + sparklines, Network down/up dual-line chart,
// per-disk progress bars, and a compact host metadata footer.

import { computed, Scroll, signal, Text, token, View } from "nsh";

import type { HostConnectionStatus, HostMetricsSample } from "@/contracts";
import {
  Area,
  Button,
  CloseIcon,
  createScrollEdgeBounds,
  Grid,
  HardDriveIcon,
  Icon,
  IconButton,
  Legend,
  Line,
  MonitorIcon,
  Plot,
  plotWash,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  RotateCwIcon,
  ScrollEdgeFade,
  Select,
  SelectContent,
  SelectItem,
  SelectOption,
  SelectTrigger,
  seriesColor,
  Stat,
  tooltipBubble,
} from "@/ui";

import { useShell } from "./actions";
import {
  buildSeriesSegments,
  computeNetworkScaleMax,
  formatBytes,
  formatPercentParts,
  formatPlatformName,
  formatRate,
  formatSampleClock,
  formatUptime,
  HOST_MONITOR_FOLLOW_WORKSPACE,
  hostMonitorHistoryFor,
  type NormalizedDiskRow,
  normalizeDisks,
  resolveHostMonitorState,
  resolveMonitorHostId,
  sameNormalizedDisks,
  sampleMemoryPercent,
} from "./host-monitor-model";

const POPOVER_WIDTH = 380;
const DISK_SCROLL_THRESHOLD = 4;
const DISK_LIST_MAX_HEIGHT = 134;

const HOST_DOT: Record<HostConnectionStatus, string> = {
  online: "size-2 rounded-full bg-success",
  connecting: "size-2 rounded-full bg-warning",
  idle: "size-2 rounded-full bg-muted-foreground",
  offline: "size-2 rounded-full bg-destructive",
  error: "size-2 rounded-full bg-destructive",
};

const SMALL_STATUS_DOT: Record<HostConnectionStatus, string> = {
  online: "size-1.5 rounded-full bg-success",
  connecting: "size-1.5 rounded-full bg-warning",
  idle: "size-1.5 rounded-full bg-muted-foreground",
  offline: "size-1.5 rounded-full bg-destructive",
  error: "size-1.5 rounded-full bg-destructive",
};

export interface HostMonitorProps {
  readonly hostMaxWidth: number;
}

/**
 * Status bar host trigger + rich host monitor popover.
 * Only mounts the charts while the popover is open; closing immediately disposes chart subscriptions.
 */
export function HostMonitor(props: HostMonitorProps) {
  const { store } = useShell();
  const open = signal(false);
  const pickedServerId = signal<string | null>(null);

  const activeServerId = computed(() => store.activeServerId());
  const activeHost = computed(() => {
    const id = activeServerId();
    return id ? store.hosts().find((h) => h.id === id) : undefined;
  });
  const activeSnapshot = computed(() => {
    const id = activeServerId();
    return id ? store.hostSnapshot(id) : undefined;
  });
  const activeStatus = computed<HostConnectionStatus>(() => activeSnapshot()?.status ?? "offline");
  const activeOffline = computed(
    () => activeStatus() === "offline" || activeStatus() === "error",
  );

  const reconnectActiveHost = () => {
    const id = activeServerId();
    if (id) store.retryHostConnection?.(id);
  };

  return (
    <Popover
      open={open()}
      onOpenChange={(next) => {
        open.set(next);
        if (next && activeOffline()) reconnectActiveHost();
      }}
    >
      <PopoverTrigger>
        <View
          role="button"
          accessibilityLabel={
            activeOffline()
              ? `Host offline: ${activeHost()?.name ?? "No host"}. Click to reconnect`
              : `Host status: ${activeHost()?.name ?? "No host"}`
          }
          tooltip={tooltipBubble(
            activeOffline()
              ? `${activeHost()?.name ?? "No host"} · Offline — click to reconnect`
              : `${activeHost()?.name ?? "No host"} · ${activeStatus()}`,
          )}
          class="min-h-[26px] shrink-0 flex-row items-center gap-1.5 rounded-md px-2 hover:bg-foreground/6"
        >
          <View class={HOST_DOT[activeStatus()]} />
          <Text
            class={`line-clamp-1 text-xs font-medium ${
              activeOffline() ? "text-destructive" : "text-foreground"
            }`}
            style={{ maxWidth: props.hostMaxWidth }}
          >
            {activeHost()?.name ?? "No host"}
          </Text>
          <If when={activeOffline()}>
            <Icon icon={RotateCwIcon} size={11} tint={token("destructive")} />
          </If>
        </View>
      </PopoverTrigger>

      <PopoverContent testID="host-monitor-panel" side="top" align="start" width={POPOVER_WIDTH}>
        <HostMonitorBody
          pickedServerId={pickedServerId()}
          onSelectServer={(next) => pickedServerId.set(next)}
          onClose={() => open.set(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

export interface HostMonitorBodyProps {
  readonly pickedServerId: string | null;
  readonly onSelectServer: (serverId: string | null) => void;
  readonly onClose?: () => void;
}

/**
 * Interior of the HostMonitor popover. Mounted only while open so sampling updates
 * incur zero chart work when the popover is closed.
 */
export function HostMonitorBody(props: HostMonitorBodyProps) {
  const { store } = useShell();
  const history = hostMonitorHistoryFor(store);

  const hosts = computed(() => store.hosts());
  const activeServerId = computed(() => store.activeServerId());
  const activeHost = computed(() => {
    const id = activeServerId();
    return id ? hosts().find((h) => h.id === id) : undefined;
  });

  const targetServerId = computed(() =>
    resolveMonitorHostId(hosts(), props.pickedServerId, activeServerId()),
  );
  const targetHost = computed(() => {
    const id = targetServerId();
    return id ? hosts().find((h) => h.id === id) : undefined;
  });
  const snapshot = computed(() => {
    const id = targetServerId();
    return id ? store.hostSnapshot(id) : undefined;
  });
  const statsState = computed(() => {
    const id = targetServerId();
    return id ? store.resourceState?.("hostStats", id) : undefined;
  });

  const status = computed<HostConnectionStatus>(() => snapshot()?.status ?? "offline");
  const supported = computed(() => snapshot()?.features.hostStats !== false);
  const metrics = computed(() => snapshot()?.metrics);

  const monitor = computed(() =>
    resolveHostMonitorState({
      status: status(),
      supported: supported(),
      statsState: statsState(),
      hasMetrics: metrics() != null,
    }),
  );
  const state = computed(() => monitor().state);
  const stale = computed(() => monitor().stale);

  // Per-host buffered samples (up to 60 per host; switching hosts reads an isolated ring).
  const samples = computed<readonly HostMetricsSample[]>(() => {
    const id = targetServerId();
    if (!id) return [];
    const current = metrics();
    if (current) {
      return history.pushMetrics(id, current);
    }
    return history.samples(id);
  });

  const latestSample = computed<HostMetricsSample | undefined>(() => {
    const list = samples();
    return list.length > 0 ? list[list.length - 1] : undefined;
  });

  // Fine-grained derived values so unchanged sub-parts do not re-render on every sample.
  const cpuPct = computed<number | null>(() => {
    const m = metrics();
    if (!m) return null;
    if (m.cpuPercentRaw === undefined) return Number.isFinite(m.cpuPercent) ? m.cpuPercent : null;
    return m.cpuPercentRaw != null && Number.isFinite(m.cpuPercentRaw) ? m.cpuPercentRaw : null;
  });
  const cpuParts = computed(() => formatPercentParts(cpuPct()));
  const cpuAlert = computed(() => !stale() && cpuPct() != null && cpuPct()! >= 90);

  const usesPressure = computed(() => typeof metrics()?.memoryPressurePercent === "number");
  const memPct = computed<number | null>(() => {
    const s = latestSample();
    if (s) return sampleMemoryPercent(s);
    const m = metrics();
    if (!m) return null;
    return sampleMemoryPercent({
      memoryPressurePercent: m.memoryPressurePercent ?? null,
      memoryUsedBytes: m.memoryUsedBytes,
      memoryTotalBytes: m.memoryTotalBytes,
    });
  });
  const memParts = computed(() => formatPercentParts(memPct()));
  const memSubtitle = computed(() => {
    const m = metrics();
    if (!m) return "—";
    return `${formatBytes(m.memoryUsedBytes)} / ${formatBytes(m.memoryTotalBytes)}`;
  });

  const cpuSeries = computed(() =>
    buildSeriesSegments(samples(), (s) => s.cpuPercent, { clampMin: 0, clampMax: 100 }),
  );
  const memSeries = computed(() =>
    buildSeriesSegments(samples(), (s) => sampleMemoryPercent(s), { clampMin: 0, clampMax: 100 }),
  );

  const networkScaleMax = computed(() => computeNetworkScaleMax(samples()));
  const rxSeries = computed(() =>
    buildSeriesSegments(samples(), (s) => s.rxBytesPerSec, { clampMin: 0 }),
  );
  const txSeries = computed(() =>
    buildSeriesSegments(samples(), (s) => s.txBytesPerSec, { clampMin: 0 }),
  );
  const hasNetworkLine = computed(() => rxSeries().hasLine || txSeries().hasLine);
  const currentRx = computed(() => formatRate(metrics()?.netRxBytesPerSec));
  const currentTx = computed(() => formatRate(metrics()?.netTxBytesPerSec));

  // Chart colors: blue (chart-1), teal (chart-2), violet (chart-4) — no orange.
  const cpuColor = computed(() =>
    stale() ? token("muted-foreground") : cpuAlert() ? token("destructive") : seriesColor(0),
  );
  const memColor = computed(() => (stale() ? token("muted-foreground") : seriesColor(1)));
  const rxColor = computed(() => (stale() ? token("muted-foreground") : seriesColor(0)));
  const txColor = computed(() => (stale() ? token("muted-foreground") : seriesColor(3)));

  const disks = computed<readonly NormalizedDiskRow[]>(() => normalizeDisks(metrics()), {
    equals: sameNormalizedDisks,
  });
  const scrollDisks = computed(() => disks().length > DISK_SCROLL_THRESHOLD);

  const statusLabel = computed(() => {
    const s = state();
    if (s === "offline") return "Offline";
    if (s === "loading") return "Loading";
    if (s) return "Paused";
    return "Live";
  });

  const statusDotClass = computed(() => {
    const s = state();
    if (s === "offline") return "size-1.5 rounded-full bg-destructive";
    if (s) return "size-1.5 rounded-full bg-muted-foreground";
    return "size-1.5 rounded-full bg-success";
  });

  const latencyLabel = computed(() => {
    const ms = snapshot()?.latencyMs;
    if (state() === "offline" || ms == null || !Number.isFinite(ms)) return null;
    return `${Math.round(ms)} ms`;
  });

  const footerText = computed(() => {
    const m = metrics();
    const h = targetHost();
    const parts: string[] = [];
    const plat = formatPlatformName(m?.platform ?? h?.platformOs);
    if (plat) parts.push(plat);
    if (m?.cpuCount != null && m.cpuCount > 0) {
      parts.push(`${m.cpuCount} ${m.cpuCount === 1 ? "core" : "cores"}`);
    }
    const up = formatUptime(m?.uptimeSeconds);
    if (up) parts.push(`Up ${up}`);
    if (h?.daemonVersion) {
      const ver = h.daemonVersion.startsWith("v") ? h.daemonVersion : `v${h.daemonVersion}`;
      parts.push(ver);
    }
    return parts.join(" · ");
  });

  const sampleClock = computed(() => formatSampleClock(latestSample()?.at ?? metrics()?.sampledAt));
  const recentCaption = computed(() => {
    const secs = Math.max(cpuSeries().windowSeconds, memSeries().windowSeconds);
    return secs > 0 ? `Last ${secs}s` : "Collecting…";
  });

  const selectValue = computed(() => {
    const picked = props.pickedServerId;
    if (picked && hosts().some((h) => h.id === picked)) return picked;
    return HOST_MONITOR_FOLLOW_WORKSPACE;
  });

  const reconnectTarget = () => {
    const id = targetServerId();
    if (id) store.retryHostConnection?.(id);
  };

  const retryTargetStats = () => {
    const id = targetServerId();
    if (id) store.retryHostStats?.(id);
  };

  return (
    <View testID="host-monitor-popover" class="min-w-0 gap-3 overflow-hidden">
      {/* Row 1: Host switcher, live/offline state, latency, close */}
      <View class="min-w-0 flex-row items-center justify-between gap-2 overflow-hidden">
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden">
          <If
            when={hosts().length > 1}
            else={
              <View class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden px-0.5">
                <Icon icon={MonitorIcon} size={14} tint={token("muted-foreground")} class="shrink-0" />
                <Text
                  testID="host-monitor-title"
                  class="min-w-0 flex-1 shrink line-clamp-1 text-sm font-semibold text-foreground"
                  style={{ minWidth: 0, flexShrink: 1 }}
                >
                  {targetHost()?.name ?? "No host"}
                </Text>
              </View>
            }
          >
            <Select
              value={selectValue()}
              placeholder={targetHost()?.name ?? "Select host"}
              onValueChange={(next) => {
                if (!next || next === HOST_MONITOR_FOLLOW_WORKSPACE) {
                  props.onSelectServer(null);
                } else {
                  props.onSelectServer(next);
                }
              }}
            >
              <SelectTrigger
                size="sm"
                variant="ghost"
                icon={MonitorIcon}
                accessibilityLabel="Select monitored host"
                class="min-w-0 max-w-full shrink border-0 bg-transparent px-1.5 font-semibold text-foreground hover:bg-foreground/6"
                style={{ minWidth: 0, flexShrink: 1 }}
              />
              <SelectContent
                side="bottom"
                align="start"
                minWidth={210}
                renderItem={(item) => {
                  if (item.value === HOST_MONITOR_FOLLOW_WORKSPACE) {
                    return (
                      <SelectOption
                        item={{ ...item, title: "Follow workspace" }}
                        note={activeHost()?.name}
                      />
                    );
                  }
                  const itemStatus: HostConnectionStatus =
                    store.hostSnapshot(item.value)?.status ?? "offline";
                  return (
                    <SelectOption
                      item={item}
                      leading={<View class={SMALL_STATUS_DOT[itemStatus]} />}
                      note={itemStatus === "online" ? undefined : "Offline"}
                    />
                  );
                }}
              >
                <SelectItem value={HOST_MONITOR_FOLLOW_WORKSPACE}>
                  {activeHost()?.name ?? hosts()[0]?.name ?? "Follow workspace"}
                </SelectItem>
                <Each of={hosts()} key={(h) => h.id}>
                  {(h) => <SelectItem value={h().id}>{h().name}</SelectItem>}
                </Each>
              </SelectContent>
            </Select>
          </If>
        </View>

        <View class="shrink-0 flex-row items-center gap-2">
          <If when={latencyLabel()}>
            {(ms) => (
              <Text
                class="text-xs text-muted-foreground"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {ms()}
              </Text>
            )}
          </If>

          <View class="flex-row items-center gap-1.5">
            <View class={statusDotClass()} />
            <Text
              testID="host-monitor-status"
              class={`text-xs ${
                state() === "offline"
                  ? "font-medium text-destructive"
                  : "text-muted-foreground"
              }`}
            >
              {statusLabel()}
            </Text>
          </View>

          <If when={props.onClose}>
            {(onClose) => (
              <IconButton
                size="sm"
                variant="ghost"
                icon={CloseIcon}
                accessibilityLabel="Close host monitor"
                onPress={onClose()}
                class="size-6"
              />
            )}
          </If>
        </View>
      </View>

      {/* Notice row for offline / upgrade / failed / loading */}
      <If when={state() === "offline" && targetServerId() != null}>
        <View class="flex-row items-center justify-between gap-2.5 rounded-lg bg-foreground/5 px-3 py-2">
          <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
            {snapshot()?.errorMessage ?? "Unable to reach this host."}
          </Text>
          <Button size="sm" variant="secondary" onPress={reconnectTarget}>
            Reconnect
          </Button>
        </View>
      </If>

      <If when={state() === "upgrade"}>
        <View class="rounded-lg bg-foreground/5 px-3 py-2">
          <Text class="text-xs text-muted-foreground">
            Update this host to view resource statistics.
          </Text>
        </View>
      </If>

      <If when={state() === "loading"}>
        <View class="rounded-lg bg-foreground/5 px-3 py-2.5">
          <Text class="text-xs text-muted-foreground">Reading host statistics…</Text>
        </View>
      </If>

      <If when={state() === "failed"}>
        <View class="flex-row items-center justify-between gap-2.5 rounded-lg bg-foreground/5 px-3 py-2">
          <Text class="min-w-0 flex-1 text-xs text-destructive">
            {statsState()?.error ?? "Refresh failed. Showing last sample."}
          </Text>
          <Button size="sm" variant="secondary" onPress={retryTargetStats}>
            Retry
          </Button>
        </View>
      </If>

      {/* Row 2 & 3 & 4: Metrics charts & disks (shown whenever metrics exist, muted when stale) */}
      <If when={metrics() != null}>
        <View class="gap-2.5">
          {/* CPU & Memory side by side */}
          <View class="min-w-0 gap-1.5">
            <View class="min-w-0 flex-row gap-2.5">
              {/* CPU card */}
              <View
                testID="host-monitor-cpu-card"
                class="min-w-0 flex-1 gap-2 overflow-hidden rounded-lg bg-foreground/[0.04] p-2.5"
              >
                <View class="min-w-0 gap-0.5 overflow-hidden">
                  <Legend color={cpuColor()} label="CPU" class="min-w-0 overflow-hidden" />
                  <View class="min-w-0 flex-row items-baseline gap-0.5 overflow-hidden">
                    <Text
                      testID="host-monitor-cpu-value"
                      class={`min-w-0 shrink line-clamp-1 text-2xl font-semibold tracking-tight ${
                        stale()
                          ? "text-muted-foreground"
                          : cpuAlert()
                            ? "text-destructive"
                            : "text-foreground"
                      }`}
                      style={{ minWidth: 0, flexShrink: 1, fontVariant: ["tabular-nums"] }}
                    >
                      {cpuParts().text}
                    </Text>
                    <If when={cpuParts().unit}>
                      {(u) => <Text class="shrink-0 text-xs text-muted-foreground">{u()}</Text>}
                    </If>
                  </View>
                  <Text
                    testID="host-monitor-cpu-note"
                    class="min-w-0 w-full line-clamp-1 text-[11px] text-muted-foreground"
                    style={{ minWidth: 0, flexShrink: 1 }}
                  >
                    {stale() ? "Last sample" : "Utilization"}
                  </Text>
                </View>

                <SparklinePlot
                  accessibilityLabel="CPU history"
                  segments={cpuSeries().segments}
                  hasLine={cpuSeries().hasLine}
                  xDomain={cpuSeries().domain}
                  yDomain={[0, 100]}
                  gridTicks={[0, 50, 100]}
                  color={cpuColor()}
                  height={40}
                />
              </View>

              {/* Memory card */}
              <View
                testID="host-monitor-mem-card"
                class="min-w-0 flex-1 gap-2 overflow-hidden rounded-lg bg-foreground/[0.04] p-2.5"
              >
                <View class="min-w-0 gap-0.5 overflow-hidden">
                  <Legend
                    color={memColor()}
                    label={usesPressure() ? "Pressure" : "Memory"}
                    class="min-w-0 overflow-hidden"
                  />
                  <View class="min-w-0 flex-row items-baseline gap-0.5 overflow-hidden">
                    <Text
                      testID="host-monitor-mem-value"
                      class={`min-w-0 shrink line-clamp-1 text-2xl font-semibold tracking-tight ${
                        stale() ? "text-muted-foreground" : "text-foreground"
                      }`}
                      style={{ minWidth: 0, flexShrink: 1, fontVariant: ["tabular-nums"] }}
                    >
                      {memParts().text}
                    </Text>
                    <If when={memParts().unit}>
                      {(u) => <Text class="shrink-0 text-xs text-muted-foreground">{u()}</Text>}
                    </If>
                  </View>
                  <Text
                    testID="host-monitor-mem-note"
                    tooltip={tooltipBubble(memSubtitle())}
                    class="min-w-0 w-full line-clamp-1 text-[11px] text-muted-foreground"
                    style={{ minWidth: 0, flexShrink: 1, fontVariant: ["tabular-nums"] }}
                  >
                    {memSubtitle()}
                  </Text>
                </View>

                <SparklinePlot
                  accessibilityLabel={usesPressure() ? "Memory pressure history" : "Memory history"}
                  segments={memSeries().segments}
                  hasLine={memSeries().hasLine}
                  xDomain={memSeries().domain}
                  yDomain={[0, 100]}
                  gridTicks={[0, 50, 100]}
                  color={memColor()}
                  height={40}
                />
              </View>
            </View>

            <View class="flex-row items-center justify-between gap-2 px-0.5">
              <Text class="min-w-0 shrink line-clamp-1 text-[11px] text-muted-foreground">
                {recentCaption()}
              </Text>
              <Text class="shrink-0 text-[11px] text-muted-foreground">0–100%</Text>
            </View>
          </View>

          {/* Row 3: Network — two numbers + dual-line chart */}
          <View
            testID="host-monitor-net-card"
            class="min-w-0 gap-2 overflow-hidden rounded-lg bg-foreground/[0.04] p-2.5"
          >
            <View class="min-w-0 flex-row items-center justify-between gap-2">
              <Text class="min-w-0 shrink line-clamp-1 text-xs font-medium text-muted-foreground">
                Network
              </Text>
              <Text
                testID="host-monitor-net-scale"
                class="shrink-0 text-[11px] text-muted-foreground"
                style={{ flexShrink: 0, fontVariant: ["tabular-nums"] }}
              >
                {`0–${formatRate(networkScaleMax())}`}
              </Text>
            </View>

            <View class="min-w-0 flex-row items-stretch gap-3">
              <View class="min-w-0 flex-1 flex-row items-stretch gap-2 overflow-hidden">
                <View
                  class="my-0.5 w-0.5 shrink-0 rounded-full"
                  style={{ backgroundColor: rxColor() }}
                />
                <Stat
                  testID="host-monitor-net-down"
                  label="Down"
                  value={currentRx()}
                  truncate
                  valueClass={stale() ? "text-muted-foreground" : undefined}
                  selectable={false}
                  class="min-w-0 flex-1 overflow-hidden"
                  style={{ paddingVertical: 0, minWidth: 0 }}
                />
              </View>
              <View class="min-w-0 flex-1 flex-row items-stretch gap-2 overflow-hidden">
                <View
                  class="my-0.5 w-0.5 shrink-0 rounded-full"
                  style={{ backgroundColor: txColor() }}
                />
                <Stat
                  testID="host-monitor-net-up"
                  label="Up"
                  value={currentTx()}
                  truncate
                  valueClass={stale() ? "text-muted-foreground" : undefined}
                  selectable={false}
                  class="min-w-0 flex-1 overflow-hidden"
                  style={{ paddingVertical: 0, minWidth: 0 }}
                />
              </View>
            </View>

            <View class="relative" style={{ height: 48 }}>
              <Plot
                data={samples() as HostMetricsSample[]}
                x="at"
                xScale={{ type: "linear", domain: [rxSeries().domain[0], rxSeries().domain[1]] }}
                yScale={{ type: "linear", domain: [0, networkScaleMax()] }}
                interactive={false}
                accessibilityLabel="Network download and upload history"
                style={{ height: 48 }}
              >
                <Grid
                  y={[0, networkScaleMax() / 2, networkScaleMax()]}
                  style={{
                    stroke: token("border"),
                    strokeWidth: 0.75,
                    strokeDasharray: "3 4",
                  }}
                />
                <Each of={rxSeries().segments} key={(seg) => `rx-${seg.id}`}>
                  {(seg) => (
                    <Area
                      data={[...seg().points]}
                      x="at"
                      y1="value"
                      y0={0}
                      curve="linear"
                      backgroundStyle={plotWash(rxColor(), 0.14)}
                      hoverDotClass="hidden"
                    />
                  )}
                </Each>
                <Each of={rxSeries().segments} key={(seg) => `rx-line-${seg.id}`}>
                  {(seg) => (
                    <Line
                      data={[...seg().points]}
                      x="at"
                      y="value"
                      curve="linear"
                      style={{ stroke: rxColor(), strokeWidth: 1.75 }}
                      hoverDotClass="hidden"
                    />
                  )}
                </Each>
                <Each of={txSeries().segments} key={(seg) => `tx-line-${seg.id}`}>
                  {(seg) => (
                    <Line
                      data={[...seg().points]}
                      x="at"
                      y="value"
                      curve="linear"
                      style={{ stroke: txColor(), strokeWidth: 1.5, strokeDasharray: "4 3" }}
                      hoverDotClass="hidden"
                    />
                  )}
                </Each>
              </Plot>
              <If when={!hasNetworkLine()}>
                <View class="absolute inset-0 items-center justify-center">
                  <Text class="text-[11px] text-muted-foreground">Collecting…</Text>
                </View>
              </If>
            </View>
          </View>

          {/* Row 4: Disks — each disk one compact row (middle-ellipsized path, fixed right size, thin bar); scrolls when > 4 */}
          <If when={disks().length > 0}>
            <If
              when={scrollDisks()}
              else={
                <View testID="host-monitor-disks" class="min-w-0 gap-2.5 px-0.5">
                  <Each of={disks()} key={(disk) => disk.mount}>
                    {(disk, idx) => (
                      <DiskMetricRow disk={disk()} index={idx()} stale={stale()} />
                    )}
                  </Each>
                </View>
              }
            >
              {(() => {
                const diskScroll = createScrollEdgeBounds();
                return (
                  <View class="relative min-w-0">
                    <Scroll
                      testID="host-monitor-disks"
                      class="min-w-0 px-0.5"
                      style={{ maxHeight: DISK_LIST_MAX_HEIGHT }}
                      onScroll={diskScroll.onScroll}
                      onLayout={diskScroll.onLayout}
                    >
                      <View class="min-w-0 gap-2.5 pb-1" onLayout={diskScroll.onContentLayout}>
                        <Each of={disks()} key={(disk) => disk.mount}>
                          {(disk, idx) => (
                            <DiskMetricRow disk={disk()} index={idx()} stale={stale()} />
                          )}
                        </Each>
                      </View>
                    </Scroll>
                    <ScrollEdgeFade
                      edge="bottom"
                      floating
                      blur={false}
                      surfaceToken="ait-sidebar"
                      active={!diskScroll.atBottom()}
                    />
                  </View>
                );
              })()}
            </If>
          </If>
        </View>
      </If>

      {/* Row 5: Compact metadata footer (OS · cores · uptime · version + sample clock) */}
      <If when={footerText().length > 0 || sampleClock() != null}>
        <View
          testID="host-monitor-footer"
          class="min-w-0 flex-row items-center justify-between gap-2 overflow-hidden px-0.5"
        >
          <Text
            testID="host-monitor-footer-meta"
            tooltip={tooltipBubble(footerText())}
            class="min-w-0 flex-1 shrink line-clamp-1 text-[11px] text-muted-foreground"
            style={{ minWidth: 0, flexShrink: 1 }}
          >
            {footerText()}
          </Text>
          <If when={sampleClock()}>
            {(clock) => (
              <Text
                testID="host-monitor-footer-clock"
                class="shrink-0 text-[11px] text-muted-foreground"
                style={{ flexShrink: 0, fontVariant: ["tabular-nums"] }}
              >
                {clock()}
              </Text>
            )}
          </If>
        </View>
      </If>
    </View>
  );
}

function DiskMetricRow(props: {
  readonly disk: NormalizedDiskRow;
  readonly index: number;
  readonly stale: boolean;
}) {
  return (
    <View testID={`host-monitor-disk-row-${props.index}`} class="min-w-0 gap-1.5 overflow-hidden">
      <View class="min-w-0 flex-row items-center gap-2 overflow-hidden">
        <View
          tooltip={tooltipBubble(props.disk.mount)}
          class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden"
        >
          <Icon
            icon={HardDriveIcon}
            size={12}
            tint={token("muted-foreground")}
            class="shrink-0"
          />
          <Text
            testID={`host-monitor-disk-path-${props.index}`}
            class="min-w-0 flex-1 shrink line-clamp-1 text-xs font-medium text-foreground"
            style={{ minWidth: 0, flexShrink: 1, textOverflow: "ellipsis-middle" }}
          >
            {props.disk.label}
          </Text>
        </View>
        <Text
          testID={`host-monitor-disk-size-${props.index}`}
          class="shrink-0 whitespace-nowrap text-xs text-muted-foreground"
          style={{ flexShrink: 0, fontVariant: ["tabular-nums"] }}
        >
          {`${formatBytes(props.disk.usedBytes)} / ${formatBytes(props.disk.totalBytes)}`}
        </Text>
      </View>
      <Progress
        value={props.disk.usedPercent}
        height={4}
        tone={props.disk.usedPercent >= 90 ? "destructive" : undefined}
        trackClass="bg-foreground/10"
        indicatorClass={
          props.stale && props.disk.usedPercent < 90 ? "bg-muted-foreground" : undefined
        }
        indicatorStyle={
          props.stale && props.disk.usedPercent < 90 ? { backgroundImage: "none" } : undefined
        }
        accessibilityLabel={`${props.disk.label} disk usage`}
      />
    </View>
  );
}

interface SparklinePlotProps {
  readonly accessibilityLabel: string;
  readonly segments: readonly { readonly id: string; readonly points: readonly { readonly at: number; readonly value: number }[] }[];
  readonly hasLine: boolean;
  readonly xDomain: readonly [number, number];
  readonly yDomain: readonly [number, number];
  readonly gridTicks: readonly number[];
  readonly color: string;
  readonly height: number;
}

function SparklinePlot(props: SparklinePlotProps) {
  return (
    <View class="relative" style={{ height: props.height }}>
      <Plot
        data={[]}
        x="at"
        xScale={{ type: "linear", domain: [props.xDomain[0], props.xDomain[1]] }}
        yScale={{ type: "linear", domain: [props.yDomain[0], props.yDomain[1]] }}
        interactive={false}
        accessibilityLabel={props.accessibilityLabel}
        style={{ height: props.height }}
      >
        <Grid
          y={[...props.gridTicks]}
          style={{
            stroke: token("border"),
            strokeWidth: 0.75,
            strokeDasharray: "3 4",
          }}
        />
        <Each of={props.segments} key={(seg) => `area-${seg.id}`}>
          {(seg) => (
            <Area
              data={[...seg().points]}
              x="at"
              y1="value"
              y0={props.yDomain[0]}
              curve="linear"
              backgroundStyle={plotWash(props.color, 0.16)}
              hoverDotClass="hidden"
            />
          )}
        </Each>
        <Each of={props.segments} key={(seg) => `line-${seg.id}`}>
          {(seg) => (
            <Line
              data={[...seg().points]}
              x="at"
              y="value"
              curve="linear"
              style={{ stroke: props.color, strokeWidth: 1.75 }}
              hoverDotClass="hidden"
            />
          )}
        </Each>
      </Plot>
      <If when={!props.hasLine}>
        <View class="absolute inset-0 items-center justify-center">
          <Text class="text-[11px] text-muted-foreground">Collecting…</Text>
        </View>
      </If>
    </View>
  );
}
