// Desktop status bar matching upstream item set and grouping.
// Right-clicking toggles individual items (host stays always on) and persists to Storage.
// Host statistics follow the upstream state machine (offline / upgrade / failed / loading / live),
// leave out a metric without a reading, and expose a Retry action inside the host details popover.

import type { JSX } from "nsh";
import { appInfo, computed, openUrl, signal, Storage, Text, token, View, windowSize } from "nsh";

import type {
  HostConnectionStatus,
  HostDiskMetrics,
  HostSystemMetrics,
  StatusBarUsageMode,
} from "@/contracts";
import { HostColorDot } from "@/hosts";
import {
  Button,
  CheckIcon,
  CloseIcon,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuSeparator,
  ContextMenuTrigger,
  GitPullRequestIcon,
  Icon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  MemoryStickIcon,
  HardDriveIcon,
  CpuIcon,
  GitBranchIcon,
  ArrowUpIcon,
  ArrowDownIcon,
} from "@/ui";

import { useShell } from "./actions";
import { sidebarVisible } from "./state";

// ============================================================================
// Status Bar Items & Defaults (matching upstream status-bar/items.ts)
// ============================================================================

export const STATUS_BAR_ITEM_IDS = [
  "host",
  "cpu",
  "memory",
  "disk",
  "network",
  "branch",
  "sync",
  "diff",
  "pr",
  "tasks",
  "usage",
  "appVersion",
] as const;

export type StatusBarItemKey = (typeof STATUS_BAR_ITEM_IDS)[number];

export type StatusBarItemsMap = Record<StatusBarItemKey, boolean>;

export const DEFAULT_STATUS_BAR_ITEMS: StatusBarItemsMap = {
  host: true,
  cpu: true,
  memory: true,
  disk: true,
  network: false,
  branch: true,
  sync: true,
  diff: true,
  pr: true,
  tasks: true,
  usage: true,
  appVersion: false,
};

const STATUS_BAR_ITEM_GROUPS: readonly {
  readonly group: string;
  readonly items: readonly { readonly id: StatusBarItemKey; readonly label: string }[];
}[] = [
  {
    group: "Host",
    items: [
      { id: "host", label: "Host" },
      { id: "cpu", label: "CPU" },
      { id: "memory", label: "Memory" },
      { id: "disk", label: "Disk" },
      { id: "network", label: "Network" },
    ],
  },
  {
    group: "Current workspace",
    items: [
      { id: "branch", label: "Branch" },
      { id: "sync", label: "Ahead and behind" },
      { id: "diff", label: "Changed lines" },
      { id: "pr", label: "Pull request" },
    ],
  },
  {
    group: "Global",
    items: [
      { id: "tasks", label: "Tasks" },
      { id: "usage", label: "Plan usage" },
      { id: "appVersion", label: "App version" },
    ],
  },
];

const STATUS_ITEMS_KEY = "ait.shell.statusBarItems.v2";
const statusItemsMapSig = signal<StatusBarItemsMap>(DEFAULT_STATUS_BAR_ITEMS);
let statusItemsRestored = false;

function restoreStatusBarItems() {
  if (statusItemsRestored) return;
  statusItemsRestored = true;
  void Storage.getItem(STATUS_ITEMS_KEY).then((raw) => {
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<StatusBarItemsMap> | null;
      if (!parsed || typeof parsed !== "object") return;
      const merged: StatusBarItemsMap = { ...DEFAULT_STATUS_BAR_ITEMS };
      for (const id of STATUS_BAR_ITEM_IDS) {
        if (typeof parsed[id] === "boolean") merged[id] = parsed[id]!;
      }
      merged.host = true;
      statusItemsMapSig.set(merged);
    } catch {
      // Keep defaults on corrupt storage.
    }
  });
}

function toggleStatusBarItem(id: StatusBarItemKey) {
  if (id === "host") return;
  statusItemsMapSig.update((prev) => {
    const next = { ...prev, [id]: !prev[id], host: true };
    void Storage.setItem(STATUS_ITEMS_KEY, JSON.stringify(next));
    return next;
  });
}

const HOST_DOT: Record<HostConnectionStatus, string> = {
  online: "size-2 rounded-full bg-success",
  connecting: "size-2 rounded-full bg-warning",
  idle: "size-2 rounded-full bg-muted-foreground",
  offline: "size-2 rounded-full bg-destructive",
  error: "size-2 rounded-full bg-destructive",
};

const USAGE_METERS_MIN_WIDTH = 860;

export interface StatusBarDensity {
  readonly usageMode: Exclude<StatusBarUsageMode, "auto">;
  readonly showNetwork: boolean;
  readonly showAppVersion: boolean;
  readonly showDisk: boolean;
  readonly showSync: boolean;
  readonly showPr: boolean;
  readonly showDiff: boolean;
  readonly showCpuMem: boolean;
  readonly showBranch: boolean;
  readonly branchMaxWidth: number;
  readonly hostMaxWidth: number;
}

/**
 * Priority-based visibility for the desktop status bar as its container narrows.
 * Always keeps host (left) and tasks/pinned usage (right) unclipped; hides lower-priority
 * metrics first so right-end controls stay intact at 900px and narrower widths.
 */
export function resolveStatusBarDensity(
  width: number,
  setting: StatusBarUsageMode | undefined,
): StatusBarDensity {
  const w = width > 0 ? width : 1280;
  const autoUsage: "percent" | "both" = w >= USAGE_METERS_MIN_WIDTH ? "both" : "percent";
  return {
    usageMode: setting && setting !== "auto" ? setting : autoUsage,
    showNetwork: w >= 780,
    showAppVersion: w >= 760,
    showDisk: w >= 700,
    showSync: w >= 660,
    showPr: w >= 620,
    showDiff: w >= 580,
    showCpuMem: w >= 500,
    showBranch: w >= 400,
    branchMaxWidth: w >= 760 ? 180 : w >= 600 ? 120 : 90,
    hostMaxWidth: w >= 600 ? 160 : 120,
  };
}

function formatPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const bounded = Math.min(100, Math.max(0, value));
  return `${bounded < 10 ? Number(bounded.toFixed(1)) : Math.round(bounded)}%`;
}

function formatBytes(bytes: number | null | undefined): string {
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

function formatRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec == null || !Number.isFinite(bytesPerSec)) return "—";
  return `${formatBytes(bytesPerSec)}/s`;
}

function systemDisk(metrics: HostSystemMetrics | undefined): HostDiskMetrics | null {
  if (!metrics) return null;
  if (metrics.disks && metrics.disks.length > 0) {
    return metrics.disks.find((d) => d.mount === "/") ?? metrics.disks[0] ?? null;
  }
  if (metrics.diskTotalBytes != null && metrics.diskTotalBytes > 0) {
    const avail =
      metrics.diskAvailableBytes ??
      Math.max(0, metrics.diskTotalBytes - (metrics.diskUsedBytes ?? 0));
    return { mount: "/", totalBytes: metrics.diskTotalBytes, availableBytes: avail };
  }
  return null;
}

function diskUsedPercent(disk: HostDiskMetrics | null): number | null {
  if (!disk || disk.totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, (1 - disk.availableBytes / disk.totalBytes) * 100));
}

function memoryPercent(metrics: HostSystemMetrics | undefined): number | null {
  if (!metrics) return null;
  if (typeof metrics.memoryPressurePercent === "number") return metrics.memoryPressurePercent;
  if (metrics.memoryTotalBytes <= 0) return null;
  return (metrics.memoryUsedBytes / metrics.memoryTotalBytes) * 100;
}

type MonitorState = "offline" | "upgrade" | "failed" | "loading" | null;

export function StatusBar() {
  const shell = useShell();
  const { store } = shell;
  restoreStatusBarItems();

  const serverId = computed(() => store.activeServerId());
  const host = computed(() => store.hosts().find((h) => h.id === serverId()));
  const snapshot = computed(() => {
    const id = serverId();
    return id ? store.hostSnapshot(id) : undefined;
  });
  const statsState = computed(() => {
    const id = serverId();
    return id ? store.resourceState?.("hostStats", id) : undefined;
  });
  const connected = computed(() => snapshot()?.status === "online");
  const supported = computed(() => snapshot()?.features.hostStats !== false);
  const failed = computed(() => statsState()?.status === "error");
  const metrics = computed(() => snapshot()?.metrics);
  const monitorState = computed<MonitorState>(() => {
    if (!connected()) return "offline";
    if (!supported()) return "upgrade";
    if (failed()) return "failed";
    if (!metrics()) return "loading";
    return null;
  });
  const stale = computed(() => !connected() || !supported() || failed());
  const liveMetrics = computed(() => (stale() ? undefined : metrics()));

  const cpuPct = computed(() => {
    const m = liveMetrics();
    if (!m) return null;
    return m.cpuPercentRaw === undefined ? m.cpuPercent : m.cpuPercentRaw;
  });
  const cpuAlert = computed(() => cpuPct() != null && cpuPct()! >= 90);
  const memPct = computed(() => memoryPercent(liveMetrics()));
  const sysDisk = computed(() => systemDisk(liveMetrics()));
  const diskPct = computed(() => diskUsedPercent(sysDisk()));

  const barWidth = signal(0);
  const effectiveWidth = computed(() => (barWidth() > 0 ? barWidth() : windowSize().width));
  const density = computed(() =>
    resolveStatusBarDensity(effectiveWidth(), store.settings().statusBarUsageMode),
  );
  const usageDrawMode = computed(() => density().usageMode);

  const shows = (id: StatusBarItemKey) => id === "host" || statusItemsMapSig()[id];

  const workspace = computed(() => store.activeWorkspace());

  // Count root tasks across all workspaces for the status bar task summary.
  const taskCounts = computed(() => {
    let running = 0;
    let attention = 0;
    let failedCount = 0;
    for (const ws of store.workspaces()) {
      for (const a of store.agentsForWorkspace(ws.id, ws.serverId)) {
        if (a.parentAgentId) continue;
        if (a.status === "running") running += 1;
        else if (a.status === "waiting_permission" || a.unread) attention += 1;
        else if (a.status === "error") failedCount += 1;
      }
    }
    return { running, attention, failed: failedCount, total: running + attention + failedCount };
  });

  const pinned = computed(() => {
    const id = serverId();
    if (!id) return [];
    return store.usageReports(id).flatMap((report) =>
      report.windows
        .filter((window) => window.pinned)
        .map((window) => ({
          key: `${report.providerId}:${window.id}`,
          label: `${report.providerName} · ${window.label}`,
          percent: window.limit > 0 ? Math.round((window.used / window.limit) * 100) : 0,
        })),
    );
  });

  const version = computed(() => `Ait ${appInfo().version}`);
  const ahead = computed(() => workspace()?.diffStats?.aheadOfOrigin ?? 0);
  const behind = computed(() => workspace()?.diffStats?.behindOrigin ?? 0);
  const hasDiff = computed(() => {
    const d = workspace()?.diffStats;
    return Boolean(d && (d.additions > 0 || d.deletions > 0));
  });

  const openTaskBoard = () => {
    store.openWorkspaceTarget({ kind: "taskboard" }, "center");
  };

  const openUsageSettings = () => {
    store.openSettings("usage", serverId() ?? undefined);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger
        role="toolbar"
        focusable={false}
        onLayout={(event) => {
          const w = Math.round(event.bounds.size.width);
          if (w > 0) barWidth.set(w);
        }}
        class="min-h-[30px] flex-row items-center gap-2 overflow-hidden bg-transparent py-1 pr-2 pl-1"
      >
        <View class="min-w-0 flex-1 flex-row items-center gap-3 overflow-hidden">
        {/* Host group: host (always on), cpu, memory, disk, network */}
        <Popover>
          <PopoverTrigger>
            <View
              role="button"
              accessibilityLabel={`Host status: ${host()?.name ?? "No host"}`}
              class="min-h-[24px] shrink-0 flex-row items-center gap-2 rounded-md px-2 py-0.5 hover:bg-ait-hover"
            >
              <View class={HOST_DOT[snapshot()?.status ?? "offline"]} />
              <If when={serverId()}>
                {(sid) => <HostColorDot serverId={sid()} size={7} />}
              </If>
              <Text
                class="line-clamp-1 text-xs font-medium text-foreground"
                style={{ maxWidth: density().hostMaxWidth }}
              >
                {host()?.name ?? "No host"}
              </Text>
            </View>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" width={290}>
            <View class="gap-2.5">
              <View class="flex-row items-center justify-between gap-2">
                <View class="min-w-0 flex-1">
                  <Text class="line-clamp-1 text-sm font-medium text-foreground">
                    {host()?.name ?? "No host"}
                  </Text>
                  <If when={metrics()?.platform}>
                    {(plat) => (
                      <Text class="text-xs text-muted-foreground">
                        {plat()}
                        {metrics()?.cpuCount != null ? ` · ${metrics()!.cpuCount} cores` : ""}
                      </Text>
                    )}
                  </If>
                </View>
                <Text class="text-xs text-muted-foreground">
                  {monitorState() === "offline"
                    ? "Offline"
                    : monitorState()
                      ? "Paused"
                      : "Live"}
                </Text>
              </View>

              <Detail label="Status" value={snapshot()?.status ?? "offline"} />
              <If when={snapshot()?.latencyMs != null}>
                <Detail label="Latency" value={`${snapshot()?.latencyMs} ms`} />
              </If>

              <If when={monitorState() === "upgrade"}>
                <Text class="text-xs text-muted-foreground">
                  Update this host to view resource statistics.
                </Text>
              </If>
              <If when={monitorState() === "loading"}>
                <Text class="text-xs text-muted-foreground">Reading host statistics…</Text>
              </If>
              <If when={monitorState() === "failed"}>
                <View class="gap-2 rounded-md bg-muted p-2.5">
                  <Text class="text-xs text-destructive">
                    {statsState()?.error ?? "Refresh failed. Showing the last sample."}
                  </Text>
                  <View class="flex-row">
                    <Button
                      size="sm"
                      variant="outline"
                      onPress={() => {
                        const id = serverId();
                        if (id) store.retryHostStats?.(id);
                      }}
                    >
                      Retry
                    </Button>
                  </View>
                </View>
              </If>

              <If when={metrics()}>
                {(m) => (
                  <View class="gap-1.5">
                    <Detail
                      label={stale() ? "CPU (last)" : "CPU"}
                      value={formatPercent(
                        m().cpuPercentRaw === undefined ? m().cpuPercent : m().cpuPercentRaw,
                      )}
                    />
                    <Detail
                      label={
                        typeof m().memoryPressurePercent === "number"
                          ? "Memory pressure"
                          : stale()
                            ? "Memory (last)"
                            : "Memory"
                      }
                      value={`${formatBytes(m().memoryUsedBytes)} / ${formatBytes(m().memoryTotalBytes)}`}
                    />
                    <If when={systemDisk(m())}>
                      {(disk) => (
                        <Detail
                          label="Disk"
                          value={`${formatBytes(disk().availableBytes)} free / ${formatBytes(disk().totalBytes)}`}
                        />
                      )}
                    </If>
                    <If when={m().netRxBytesPerSec != null || m().netTxBytesPerSec != null}>
                      <Detail
                        label="Network"
                        value={`↓ ${formatRate(m().netRxBytesPerSec)} · ↑ ${formatRate(m().netTxBytesPerSec)}`}
                      />
                    </If>
                    <If when={m().uptimeSeconds != null}>
                      <Detail
                        label="Uptime"
                        value={`${Math.floor((m().uptimeSeconds ?? 0) / 3600)} h`}
                      />
                    </If>
                  </View>
                )}
              </If>

              <If when={host()?.daemonVersion}>
                {(daemonVersion) => <Detail label="Host version" value={daemonVersion()} />}
              </If>
            </View>
          </PopoverContent>
        </Popover>

        <If when={shows("cpu") && (density().showCpuMem || cpuAlert()) && cpuPct() != null}>
          <View
            accessible
            accessibilityLabel={`CPU ${formatPercent(cpuPct())}`}
            class="shrink-0 flex-row items-center gap-1"
          >
            <Icon icon={CpuIcon} size={12} tint={token("muted-foreground")} />
            <Text
              class={`text-xs ${cpuAlert() ? "font-medium text-destructive" : "text-muted-foreground"}`}
            >
              {formatPercent(cpuPct())}
            </Text>
          </View>
        </If>

        <If when={shows("memory") && density().showCpuMem && memPct() != null}>
          <View
            accessible
            accessibilityLabel={`Memory ${formatPercent(memPct())}`}
            class="shrink-0 flex-row items-center gap-1"
          >
            <Icon icon={MemoryStickIcon} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">{formatPercent(memPct())}</Text>
          </View>
        </If>

        <If when={shows("disk") && density().showDisk && diskPct() != null}>
          <View
            accessible
            accessibilityLabel={`Disk ${formatPercent(diskPct())}`}
            class="shrink-0 flex-row items-center gap-1"
          >
            <Icon icon={HardDriveIcon} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">{formatPercent(diskPct())}</Text>
          </View>
        </If>

        <If when={shows("network") && density().showNetwork}>
          <Text
            accessibilityLabel={`Network download ${formatRate(liveMetrics()?.netRxBytesPerSec)} upload ${formatRate(liveMetrics()?.netTxBytesPerSec)}`}
            class="shrink-0 text-xs text-muted-foreground"
          >
            ↓{formatRate(liveMetrics()?.netRxBytesPerSec)} ↑
            {formatRate(liveMetrics()?.netTxBytesPerSec)}
          </Text>
        </If>

        {/* Workspace group: branch, sync, diff, pr */}
        <If when={shows("branch") && density().showBranch && workspace()?.branch}>
          <View class="min-w-0 shrink flex-row items-center gap-1">
            <Icon icon={GitBranchIcon} size={12} tint={token("muted-foreground")} />
            <Text
              class="min-w-0 shrink line-clamp-1 text-xs text-muted-foreground"
              style={{ maxWidth: density().branchMaxWidth, numberOfLines: 1, textOverflow: "ellipsis-middle" }}
            >
              {workspace()?.branch ?? ""}
            </Text>
          </View>
        </If>

        <If when={shows("sync") && density().showSync && (ahead() > 0 || behind() > 0)}>
          <View
            accessible
            accessibilityLabel={`${ahead()} ahead of remote, ${behind()} behind`}
            class="shrink-0 flex-row items-center gap-1"
          >
            <If when={ahead() > 0}>
              <Icon icon={ArrowUpIcon} size={11} tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">{ahead()}</Text>
            </If>
            <If when={behind() > 0}>
              <Icon icon={ArrowDownIcon} size={11} tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">{behind()}</Text>
            </If>
          </View>
        </If>

        <If when={shows("diff") && density().showDiff && hasDiff()}>
          <View class="shrink-0 flex-row items-center gap-1">
            <Text class="text-xs text-success">+{workspace()?.diffStats?.additions ?? 0}</Text>
            <Text class="text-xs text-destructive">−{workspace()?.diffStats?.deletions ?? 0}</Text>
          </View>
        </If>

        <If when={shows("pr") && density().showPr ? workspace()?.pr : undefined}>
          {(pr) => (
            <View
              role="link"
              accessibilityLabel={`Pull request #${pr().number}`}
              onPress={() => void openUrl(pr().url)}
              class="shrink-0 flex-row items-center gap-1 rounded px-1 py-0.5 hover:bg-ait-hover"
            >
              <Icon icon={GitPullRequestIcon} size={12} tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">#{pr().number}</Text>
              <If when={pr().checksStatus === "passing"}>
                <Icon icon={CheckIcon} size={11} tint={token("success")} />
              </If>
              <If when={pr().checksStatus === "failing"}>
                <Icon icon={CloseIcon} size={11} tint={token("destructive")} />
              </If>
              <If when={pr().checksStatus === "pending"}>
                <View class="size-1.5 rounded-full bg-warning" />
              </If>
            </View>
          )}
        </If>
        </View>

        {/* Global group: tasks, usage, appVersion — pinned right, never clipped */}
        <View class="shrink-0 flex-row items-center gap-2">
        <If when={shows("tasks")}>
          <View
            role="button"
            accessibilityLabel={
              taskCounts().total === 0
                ? "No tasks running"
                : `${taskCounts().running} running, ${taskCounts().attention} attention, ${taskCounts().failed} failed`
            }
            onPress={openTaskBoard}
            class="flex-row items-center gap-2 rounded px-1.5 py-0.5 hover:bg-ait-hover"
          >
            <If
              when={taskCounts().total > 0}
              else={
                <View class="flex-row items-center gap-1">
                  <View class="size-2 rounded-full border border-muted-foreground" />
                  <Text class="text-xs text-muted-foreground">0</Text>
                </View>
              }
            >
              <View class="flex-row items-center gap-2">
                <If when={taskCounts().running > 0}>
                  <View class="flex-row items-center gap-1">
                    <View class="size-1.5 rounded-full bg-primary" />
                    <Text class="text-xs text-foreground">{taskCounts().running}</Text>
                  </View>
                </If>
                <If when={taskCounts().attention > 0}>
                  <View class="flex-row items-center gap-1">
                    <View class="size-1.5 rounded-full bg-warning" />
                    <Text class="text-xs text-foreground">{taskCounts().attention}</Text>
                  </View>
                </If>
                <If when={taskCounts().failed > 0}>
                  <View class="flex-row items-center gap-1">
                    <View class="size-1.5 rounded-full bg-destructive" />
                    <Text class="text-xs text-destructive">{taskCounts().failed}</Text>
                  </View>
                </If>
              </View>
            </If>
          </View>
        </If>

        {/* The sidebar's footer shows the same quota; the bar takes over while it is hidden. */}
        <If when={shows("usage") && !sidebarVisible() && pinned().length > 0}>
          <View class="flex-row items-center gap-2">
            <Each of={pinned()} key={(entry) => entry.key}>
              {(entry) => (
                <View
                  role="button"
                  accessibilityLabel={`${entry().label} ${entry().percent}%`}
                  onPress={openUsageSettings}
                  class="flex-row items-center gap-1.5 rounded px-1 py-0.5 hover:bg-ait-hover"
                >
                  <If when={usageDrawMode() !== "percent"}>
                    <View class={usageDrawMode() === "meter" ? "w-12" : "w-7"}>
                      <Progress value={entry().percent} height={4} />
                    </View>
                  </If>
                  <If when={usageDrawMode() !== "meter"}>
                    <Text class="text-xs text-muted-foreground">{entry().percent}%</Text>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={shows("appVersion") && density().showAppVersion}>
          <Text class="text-xs text-muted-foreground">{version()}</Text>
        </If>
        </View>
      </ContextMenuTrigger>

      <ContextMenuContent>
        <Each of={STATUS_BAR_ITEM_GROUPS} key={(g) => g.group}>
          {(group, index) => (
            <View>
              <If when={index() > 0}>
                <ContextMenuSeparator />
              </If>
              <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">
                {group().group}
              </Text>
              <Each of={group().items} key={(item) => item.id}>
                {(item) => (
                  <ContextMenuCheckboxItem
                    checked={shows(item().id)}
                    disabled={item().id === "host"}
                    onCheckedChange={() => toggleStatusBarItem(item().id)}
                  >
                    {item().label}
                  </ContextMenuCheckboxItem>
                )}
              </Each>
            </View>
          )}
        </Each>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Detail(props: { label: string; value: string }) {
  return (
    <View class="flex-row items-center justify-between gap-4">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text class="text-xs text-foreground">{props.value}</Text>
    </View>
  );
}
