// Desktop status bar: host status + reconnect, workspace Git / Scripts / Sharing action cards,
// optional session context ring, and global tasks / usage / app version.
// Right-clicking toggles individual items without closing the menu and persists to Storage.

import { appInfo, computed, signal, Storage, Text, token, View, windowSize } from "nsh";

import {
  APP_SCOPE,
  type HostConnectionStatus,
  type HostDiskMetrics,
  type HostSystemMetrics,
  type StatusBarUsageMode,
} from "@/contracts";
import { unreadNotificationCount } from "@/notifications";
import { isReadOnly } from "@/panels/files";
import { ScriptsPopoverBody, summarizeWorkspaceScripts } from "@/panels/terminal";
import {
  BellIcon,
  Button,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuSeparator,
  ContextMenuTrigger,
  CpuIcon,
  HardDriveIcon,
  Icon,
  MemoryStickIcon,
  PlayIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  RotateCwIcon,
  tooltipBubble,
} from "@/ui";
import { newWorkspaceOpen } from "@/sidebar";

import { useShell } from "./actions";
import { displayedPanels } from "./dock-layout";
import { getDockLayout, setDockLayout, sidebarVisible } from "./state";
import { StatusBarContext } from "./StatusBarContext";
import { StatusBarGit } from "./StatusBarGit";
import { StatusBarSharing } from "./StatusBarSharing";

// ============================================================================
// Status Bar Items & Defaults (compatible with persisted v2 Storage entries)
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
  "scripts",
  "sharing",
  "context",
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
  scripts: true,
  sharing: true,
  context: false,
  tasks: true,
  usage: true,
  appVersion: false,
};

export const STATUS_BAR_ITEM_GROUPS: readonly {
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
      { id: "scripts", label: "Scripts" },
      { id: "sharing", label: "Sharing" },
    ],
  },
  {
    group: "Session",
    items: [{ id: "context", label: "Context" }],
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

export const STATUS_ITEMS_STORAGE_KEY = "ait.shell.statusBarItems.v2";

/**
 * Merges a persisted v2 config JSON string over `DEFAULT_STATUS_BAR_ITEMS`, preserving existing
 * user choices while filling in newly added items (`scripts`, `sharing`, `context`) with defaults.
 */
export function mergeStatusBarItems(raw: string | null | undefined): StatusBarItemsMap {
  const merged: StatusBarItemsMap = { ...DEFAULT_STATUS_BAR_ITEMS };
  if (!raw) return merged;
  try {
    const parsed = JSON.parse(raw) as Partial<StatusBarItemsMap> | null;
    if (!parsed || typeof parsed !== "object") return merged;
    for (const id of STATUS_BAR_ITEM_IDS) {
      if (typeof parsed[id] === "boolean") merged[id] = parsed[id]!;
    }
    merged.host = true;
  } catch {
    // Keep defaults on corrupt storage.
  }
  return merged;
}

const statusItemsMapSig = signal<StatusBarItemsMap>({ ...DEFAULT_STATUS_BAR_ITEMS });
let statusItemsRestored = false;

function restoreStatusBarItems() {
  if (statusItemsRestored) return;
  statusItemsRestored = true;
  void Storage.getItem(STATUS_ITEMS_STORAGE_KEY).then((raw) => {
    if (!raw) return;
    statusItemsMapSig.set(mergeStatusBarItems(raw));
  });
}

function toggleStatusBarItem(id: StatusBarItemKey) {
  if (id === "host") return;
  statusItemsMapSig.update((prev) => {
    const next = { ...prev, [id]: !prev[id], host: true };
    void Storage.setItem(STATUS_ITEMS_STORAGE_KEY, JSON.stringify(next));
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
  readonly showScriptsLabel: boolean;
  readonly showSharingLabel: boolean;
  readonly showContextLabel: boolean;
  readonly branchMaxWidth: number;
  readonly hostMaxWidth: number;
}

/**
 * Priority-based visibility for the desktop status bar as its container narrows.
 * Always keeps host (left) and scripts (when running/failed), sharing, tasks & pinned usage (right)
 * unclipped; collapses text labels to icons first so right-end controls stay intact at 900px.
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
    showScriptsLabel: w >= 680,
    showSync: w >= 660,
    showContextLabel: w >= 660,
    showSharingLabel: w >= 640,
    showPr: w >= 620,
    showDiff: w >= 580,
    showCpuMem: w >= 500,
    showBranch: w >= 400,
    branchMaxWidth: w >= 760 ? 180 : w >= 600 ? 110 : 84,
    hostMaxWidth: w >= 600 ? 150 : 112,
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
  const status = computed<HostConnectionStatus>(() => snapshot()?.status ?? "offline");
  const connected = computed(() => status() === "online");
  const isOffline = computed(() => status() === "offline" || status() === "error");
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

  // The New workspace page is about no workspace yet: only the Host's own items stay.
  const workspace = computed(() => (newWorkspaceOpen() ? undefined : store.activeWorkspace()));
  const scriptsOpen = signal(false);

  const scripts = computed(() => {
    const ws = workspace();
    return ws ? store.workspaceScripts(ws.id, ws.serverId) : [];
  });
  const scriptsSummary = computed(() => summarizeWorkspaceScripts(scripts()));
  const scriptsReadOnly = computed(() => {
    const ws = workspace();
    if (!ws || !connected()) return true;
    return isReadOnly(store, ws.id, "workspace.script.start.request");
  });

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

  const reconnectHost = () => {
    const id = serverId();
    if (id) store.retryHostConnection?.(id);
  };

  const openTaskBoard = () => {
    store.openWorkspaceTarget({ kind: "taskboard" }, "center");
  };

  const unreadNotifications = computed(() => unreadNotificationCount());

  const toggleNotifications = () => {
    const wsId = store.activeWorkspaceId();
    const sid = store.activeServerId() ?? undefined;
    if (!wsId) {
      const existingApp = store.openPanels(APP_SCOPE).find((p) => p.target.kind === "notifications");
      if (existingApp) store.closeWorkspacePanel(APP_SCOPE, existingApp.panelId);
      else store.openWorkspaceTarget({ kind: "notifications" }, "center");
      return;
    }
    const existing = store.openPanels(wsId, sid).find((p) => p.target.kind === "notifications");
    const layout = getDockLayout(wsId, sid);
    const rightOpen = layout?.right ? (layout.right.open ?? true) : false;
    const isVisibleInRight =
      existing != null &&
      layout != null &&
      rightOpen &&
      displayedPanels({ center: layout.center, right: layout.right }).includes(existing.panelId);
    if (isVisibleInRight && existing) {
      store.closeWorkspacePanel(wsId, existing.panelId, sid);
      return;
    }
    if (existing && layout?.right && !rightOpen) {
      setDockLayout(wsId, { ...layout, right: { ...layout.right, open: true } }, sid);
    }
    shell.open({ kind: "notifications" }, "right");
  };

  const openUsageSettings = () => {
    store.openSettings("usage", serverId() ?? undefined);
  };

  const openChanges = () => {
    shell.open({ kind: "changes_tree" }, "right");
  };

  const openScriptTerminal = (terminalId: string) => {
    const bare = terminalId.slice(terminalId.lastIndexOf("/") + 1);
    shell.open({ kind: "terminal", terminalId: bare }, "bottom");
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
        class="min-h-[30px] flex-row items-center gap-2 overflow-hidden bg-transparent py-0.5 pr-2 pl-1"
      >
        <View class="min-w-0 flex-1 flex-row items-center gap-2.5 overflow-hidden">
          {/* Host group: single status dot, click reconnects when offline */}
          <Popover
            onOpenChange={(next) => {
              if (next && isOffline()) reconnectHost();
            }}
          >
            <PopoverTrigger>
              <View
                role="button"
                accessibilityLabel={
                  isOffline()
                    ? `Host offline: ${host()?.name ?? "No host"}. Click to reconnect`
                    : `Host status: ${host()?.name ?? "No host"}`
                }
                tooltip={tooltipBubble(
                  isOffline()
                    ? `${host()?.name ?? "No host"} · Offline — click to reconnect`
                    : `${host()?.name ?? "No host"} · ${status()}`,
                )}
                class="min-h-[26px] shrink-0 flex-row items-center gap-1.5 rounded-md px-2 hover:bg-ait-hover"
              >
                <View class={HOST_DOT[status()]} />
                <Text
                  class={`line-clamp-1 text-xs font-medium ${
                    isOffline() ? "text-destructive" : "text-foreground"
                  }`}
                  style={{ maxWidth: density().hostMaxWidth }}
                >
                  {host()?.name ?? "No host"}
                </Text>
                <If when={isOffline()}>
                  <Icon icon={RotateCwIcon} size={11} tint={token("destructive")} />
                </If>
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
                  <Text
                    class={`text-xs ${isOffline() ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {monitorState() === "offline"
                      ? "Offline"
                      : monitorState()
                        ? "Paused"
                        : "Live"}
                  </Text>
                </View>

                <Detail label="Status" value={status()} />
                <If when={snapshot()?.latencyMs != null}>
                  <Detail label="Latency" value={`${snapshot()?.latencyMs} ms`} />
                </If>

                <If when={isOffline() && serverId() != null}>
                  <View class="items-start gap-2 rounded-md bg-foreground/5 p-2">
                    <Text class="text-xs text-muted-foreground">
                      {snapshot()?.errorMessage ?? "Unable to reach this host."}
                    </Text>
                    <Button size="sm" variant="outline" onPress={reconnectHost}>
                      Reconnect
                    </Button>
                  </View>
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
                  <View class="gap-2 rounded-md bg-foreground/5 p-2">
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

          {/* Unified Git workspace group: branch / sync / diff / PR */}
          <If when={workspace()}>
            {(ws) => (
              <StatusBarGit
                workspaceId={ws().id}
                showBranch={shows("branch") && density().showBranch}
                showSync={shows("sync") && density().showSync}
                showDiff={shows("diff") && density().showDiff}
                showPr={shows("pr") && density().showPr}
                branchMaxWidth={density().branchMaxWidth}
                onOpenChanges={openChanges}
              />
            )}
          </If>
        </View>

        {/* Right group: Scripts, Sharing, Context (optional), Tasks, Usage, AppVersion — never clipped */}
        <View class="shrink-0 flex-row items-center gap-1.5">
          {/* Scripts: shown only when workspace defines scripts; running/failed never hidden when narrow */}
          <If when={workspace() && shows("scripts") && scripts().length > 0}>
            <Popover open={scriptsOpen()} onOpenChange={(next) => scriptsOpen.set(next)}>
              <PopoverTrigger>
                <View
                  role="button"
                  accessibilityLabel={scriptsSummary().accessibilityLabel}
                  tooltip={tooltipBubble(scriptsSummary().accessibilityLabel)}
                  class="min-h-[26px] shrink-0 flex-row items-center gap-1.5 rounded-md px-1.5 hover:bg-ait-hover"
                >
                  <If
                    when={scriptsSummary().hasRunningOrFailed}
                    else={<Icon icon={PlayIcon} size={12} tint={token("muted-foreground")} />}
                  >
                    <If when={scriptsSummary().dotClass}>
                      {(dot) => <View class={`size-1.5 shrink-0 rounded-full ${dot()}`} />}
                    </If>
                    <If
                      when={density().showScriptsLabel && scriptsSummary().label != null}
                      else={
                        <Icon
                          icon={PlayIcon}
                          size={12}
                          tint={
                            scriptsSummary().tone === "error"
                              ? token("destructive")
                              : token("muted-foreground")
                          }
                        />
                      }
                    >
                      <Text
                        class={`max-w-[140px] truncate text-xs ${
                          scriptsSummary().tone === "error"
                            ? "font-medium text-destructive"
                            : "text-foreground"
                        }`}
                      >
                        {scriptsSummary().label ?? ""}
                      </Text>
                    </If>
                  </If>
                </View>
              </PopoverTrigger>
              <PopoverContent side="top" align="end" width={360}>
                <If when={workspace()}>
                  {(ws) => (
                    <ScriptsPopoverBody
                      workspaceId={ws().id}
                      serverId={ws().serverId}
                      readOnly={scriptsReadOnly()}
                      hostOnline={connected()}
                      onOpenTerminal={openScriptTerminal}
                      onClose={() => scriptsOpen.set(false)}
                    />
                  )}
                </If>
              </PopoverContent>
            </Popover>
          </If>

          {/* Sharing: active shares (owner) or read-only/writable identity (guest) */}
          <StatusBarSharing visible={shows("sharing")} showLabel={density().showSharingLabel} />

          {/* Session context occupancy (default off, enabled in right-click menu) */}
          <StatusBarContext visible={shows("context")} showLabel={density().showContextLabel} />

          <If when={shows("tasks")}>
            <View
              role="button"
              accessibilityLabel={
                taskCounts().total === 0
                  ? "No tasks running"
                  : `${taskCounts().running} running, ${taskCounts().attention} attention, ${taskCounts().failed} failed`
              }
              tooltip={tooltipBubble(
                taskCounts().total === 0
                  ? "Tasks"
                  : `${taskCounts().running} running · ${taskCounts().attention} attention · ${taskCounts().failed} failed`,
              )}
              onPress={openTaskBoard}
              class="min-h-[26px] flex-row items-center gap-2 rounded-md px-1.5 hover:bg-ait-hover"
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

          {/* Notification Center bell next to Tasks count; subtle dot when unread > 0 */}
          <View
            role="button"
            accessibilityLabel={
              unreadNotifications() > 0
                ? `Notifications (${unreadNotifications()} unread)`
                : "Notifications"
            }
            tooltip={tooltipBubble(
              unreadNotifications() > 0
                ? `Notifications · ${unreadNotifications()} unread`
                : "Notifications",
            )}
            testID="statusbar-notifications-button"
            onPress={toggleNotifications}
            class="relative min-h-[26px] min-w-[26px] shrink-0 items-center justify-center rounded-md px-1.5 hover:bg-ait-hover"
          >
            <Icon
              icon={BellIcon}
              size={13}
              tint={unreadNotifications() > 0 ? token("foreground") : token("muted-foreground")}
            />
            <If when={unreadNotifications() > 0}>
              <View
                testID="statusbar-notifications-dot"
                class="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
              />
            </If>
          </View>

          {/* The sidebar's footer shows the same quota; the bar takes over while it is hidden. */}
          <If when={shows("usage") && !sidebarVisible() && pinned().length > 0}>
            <View class="flex-row items-center gap-1.5">
              <Each of={pinned()} key={(entry) => entry.key}>
                {(entry) => (
                  <View
                    role="button"
                    accessibilityLabel={`${entry().label} ${entry().percent}%`}
                    tooltip={tooltipBubble(`${entry().label} · ${entry().percent}%`)}
                    onPress={openUsageSettings}
                    class="min-h-[26px] flex-row items-center gap-1.5 rounded-md px-1.5 hover:bg-ait-hover"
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
            <Text class="px-1 text-xs text-muted-foreground">{version()}</Text>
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
              <ContextMenuGroup label={group().group}>
                <Each of={group().items} key={(item) => item.id}>
                  {(item) => (
                    <ContextMenuCheckboxItem
                      closeOnSelect={false}
                      checked={shows(item().id)}
                      disabled={item().id === "host"}
                      onCheckedChange={() => toggleStatusBarItem(item().id)}
                    >
                      {item().label}
                    </ContextMenuCheckboxItem>
                  )}
                </Each>
              </ContextMenuGroup>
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
