// Reactive notification watchers & foreground visibility checker:
// - Host disconnect (> 15s steady grace, matching `src/settings/steady.ts`) & recovery + host removal cleanup
// - Workspace scripts abnormal exit / failure (per-workspace ready baseline, zero extra list requests)
// - File downloads progress / complete / failed (replaces standalone DownloadToast)
// - Foreground panel visibility check (suppresses toast card when user is already looking at the exact session/terminal)

import { cleanup, effect, lifecycle, untracked } from "nsh";
import { isAvailable as desktopAvailable, windowState } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  type HostConnectionStatus,
  type LoadState,
  type OpenWorkspacePanel,
  type PanelHostZone,
  type WorkspaceDescriptor,
  type WorkspaceScriptDescriptor,
  type WorkspaceTabTarget,
} from "@/contracts";
import {
  type FileDownloadEntry,
  FileDownloadPortContext,
  type FileDownloadStatus,
} from "@/desktop";

import { defaultNotificationStore, type NotificationStore } from "./store";
import type { NotificationRecord } from "./types";

/** Matches `GRACE_MS` in `src/settings/steady.ts`: transient drops under 15s are not reported. */
export const HOST_DISCONNECT_GRACE_MS = 15_000;

export interface VisibleContextSnapshot {
  readonly appActive: boolean;
  readonly windowFocused: boolean;
  readonly settingsOpen: boolean;
  readonly activeServerId: string | null;
  readonly activeWorkspaceId: string | null;
  readonly visiblePanels: readonly OpenWorkspacePanel[];
  /** Resolves the active terminal id displayed inside a terminal panel (e.g. `"main"` dock). */
  readonly resolveShownTerminalId?: (panel: OpenWorkspacePanel) => string | undefined;
}

/**
 * Pure foreground suppression predicate: returns `true` when the window is active/focused AND
 * the notification's target session or exact terminal is currently visible on screen.
 */
export function isTargetCurrentlyVisible(
  record: NotificationRecord,
  view: VisibleContextSnapshot,
): boolean {
  if (!view.appActive || !view.windowFocused || view.settingsOpen) return false;
  const scope = record.scope;
  if (!scope) return false;
  if (scope.serverId && view.activeServerId && scope.serverId !== view.activeServerId) {
    return false;
  }
  if (scope.workspaceId && view.activeWorkspaceId !== scope.workspaceId) {
    return false;
  }
  if (scope.agentId) {
    return view.visiblePanels.some(
      (panel) =>
        panel.target.kind === "agent" &&
        panel.target.agentId === scope.agentId &&
        (!scope.serverId || panel.serverId === scope.serverId),
    );
  }
  if (scope.terminalId) {
    const bare = scope.terminalId.slice(scope.terminalId.lastIndexOf("/") + 1);
    return view.visiblePanels.some((panel) => {
      if (panel.target.kind !== "terminal") return false;
      if (scope.serverId && panel.serverId !== scope.serverId) return false;
      if (scope.workspaceId && panel.workspaceId !== scope.workspaceId) return false;
      const shownId = view.resolveShownTerminalId?.(panel);
      if (shownId !== undefined) {
        const shownBare = shownId.slice(shownId.lastIndexOf("/") + 1);
        return shownId === scope.terminalId || shownBare === bare;
      }
      // Without a resolved active terminal id, the multi-terminal "main" dock must not suppress every terminal.
      if (panel.target.terminalId === "main") return false;
      const panelBare = panel.target.terminalId.slice(panel.target.terminalId.lastIndexOf("/") + 1);
      return panel.target.terminalId === scope.terminalId || panelBare === bare;
    });
  }
  return false;
}

export interface HostConnectionTrackerDeps {
  readonly store: NotificationStore;
  readonly graceMs?: number;
  readonly schedule?: (fn: () => void, ms: number) => unknown;
  readonly cancel?: (handle: unknown) => void;
}

export interface HostConnectionSample {
  readonly id: string;
  readonly name: string;
  readonly status: HostConnectionStatus | undefined;
  readonly errorMessage?: string;
}

/**
 * Tracks host connection transitions: ignores transient drops shorter than `graceMs` (15s),
 * emits a sticky warning when a previously online host stays down past `graceMs`, merges it into
 * a success notice upon recovery, and clears host notifications when a host is removed.
 */
export class HostConnectionWatcher {
  private readonly store: NotificationStore;
  private readonly graceMs: number;
  private readonly scheduleFn: (fn: () => void, ms: number) => unknown;
  private readonly cancelFn: (handle: unknown) => void;
  private readonly seenOnline = new Set<string>();
  private readonly announcedDown = new Set<string>();
  private readonly timers = new Map<string, unknown>();
  private readonly knownHosts = new Set<string>();
  private readonly lastNames = new Map<string, string>();
  private readonly lastErrors = new Map<string, string | undefined>();

  constructor(deps: HostConnectionTrackerDeps) {
    this.store = deps.store;
    this.graceMs = deps.graceMs ?? HOST_DISCONNECT_GRACE_MS;
    this.scheduleFn = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelFn = deps.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  private cancelTimer(hostId: string) {
    const existing = this.timers.get(hostId);
    if (existing !== undefined) {
      this.cancelFn(existing);
      this.timers.delete(hostId);
    }
  }

  update(samples: readonly HostConnectionSample[]): void {
    const activeIds = new Set(samples.map((s) => s.id));
    // Clean up notifications for removed hosts.
    for (const prevId of this.knownHosts) {
      if (!activeIds.has(prevId)) {
        this.cancelTimer(prevId);
        this.seenOnline.delete(prevId);
        this.announcedDown.delete(prevId);
        this.lastNames.delete(prevId);
        this.lastErrors.delete(prevId);
        this.store.clearForHost(prevId);
      }
    }
    this.knownHosts.clear();

    for (const sample of samples) {
      this.knownHosts.add(sample.id);
      this.lastNames.set(sample.id, sample.name);
      this.lastErrors.set(sample.id, sample.errorMessage);
      const isUp = sample.status === "online";
      const isDown = sample.status === "offline" || sample.status === "error";

      if (isUp) {
        this.cancelTimer(sample.id);
        this.seenOnline.add(sample.id);
        if (this.announcedDown.has(sample.id)) {
          this.announcedDown.delete(sample.id);
          this.store.notify({
            id: `host-status:${sample.id}`,
            source: "host",
            level: "success",
            sticky: false,
            title: `${sample.name} reconnected`,
            body: "Host connection restored.",
            scope: { serverId: sample.id },
          });
        }
        continue;
      }

      if (isDown && this.seenOnline.has(sample.id) && !this.announcedDown.has(sample.id)) {
        if (!this.timers.has(sample.id)) {
          const hostId = sample.id;
          const timer = this.scheduleFn(() => {
            this.timers.delete(hostId);
            if (!this.knownHosts.has(hostId) || this.announcedDown.has(hostId)) return;
            this.announcedDown.add(hostId);
            const name = this.lastNames.get(hostId) ?? hostId;
            const err = this.lastErrors.get(hostId);
            this.store.notify({
              id: `host-status:${hostId}`,
              source: "host",
              level: "warning",
              sticky: true,
              title: `${name} disconnected`,
              body: err ?? "Unable to reach host for over 15 seconds.",
              scope: { serverId: hostId },
            });
          }, this.graceMs);
          this.timers.set(hostId, timer);
        }
      }
    }
  }

  dispose(): void {
    for (const timer of this.timers.values()) this.cancelFn(timer);
    this.timers.clear();
  }
}

interface ScriptSnap {
  readonly status: string;
  readonly exitCode?: number;
}

function isScriptActive(status: string): boolean {
  return status === "running" || status === "healthy" || status === "starting";
}

function isScriptFailed(status: string, exitCode?: number): boolean {
  return status === "error" || status === "failed" || (exitCode != null && exitCode !== 0 && !isScriptActive(status));
}

export interface WorkspaceScriptsReader {
  readonly workspaces: () => readonly Pick<WorkspaceDescriptor, "id" | "serverId" | "title">[];
  readonly workspaceScripts: (workspaceId: string, serverId?: string) => readonly WorkspaceScriptDescriptor[];
  readonly resourceState?: (name: string, scopeId: string) => LoadState | undefined;
}

/**
 * Watches already-loaded workspace scripts without issuing extra `workspace.script.list.request`
 * fetches. Records the first `ready` snapshot per workspace as a baseline so pre-existing failures
 * (initial async load or newly appearing workspaces) never fire spurious toast cards.
 */
export class WorkspaceScriptsWatcher {
  private readonly store: NotificationStore;
  private readonly baselines = new Map<string, Map<string, ScriptSnap>>();

  constructor(store: NotificationStore) {
    this.store = store;
  }

  sync(reader: WorkspaceScriptsReader): void {
    const activeWorkspaceKeys = new Set<string>();
    for (const ws of reader.workspaces()) {
      const wsKey = `${ws.serverId}:${ws.id}`;
      activeWorkspaceKeys.add(wsKey);

      // Never trigger lazy fetches for workspaces whose scripts were not loaded elsewhere.
      if (reader.resourceState) {
        const loadState = reader.resourceState("scripts", ws.id);
        if (!loadState || loadState.status !== "ready") continue;
      }

      const list = reader.workspaceScripts(ws.id, ws.serverId);
      const nextMap = new Map<string, ScriptSnap>();
      for (const script of list) {
        nextMap.set(script.id, { status: script.status, exitCode: script.exitCode });
      }

      const prevMap = this.baselines.get(wsKey);
      this.baselines.set(wsKey, nextMap);
      // First ready snapshot for this workspace only establishes the baseline.
      if (!prevMap) continue;

      for (const script of list) {
        const prev = prevMap.get(script.id);
        const notifId = `script-fail:${wsKey}:${script.id}`;
        if (isScriptActive(script.status)) {
          if (prev && isScriptFailed(prev.status, prev.exitCode)) {
            untracked(() => this.store.dismiss(notifId));
          }
          continue;
        }
        const newlyFailed =
          isScriptFailed(script.status, script.exitCode) &&
          (!prev || !isScriptFailed(prev.status, prev.exitCode));
        if (newlyFailed) {
          untracked(() =>
            this.store.notify({
              id: notifId,
              source: "script",
              level: "error",
              title: `${script.name} failed`,
              body:
                script.exitCode != null && script.exitCode !== 0
                  ? `Exited with code ${script.exitCode}.`
                  : `Command "${script.command}" stopped unexpectedly.`,
              scope: {
                serverId: ws.serverId,
                workspaceId: ws.id,
                workspaceName: ws.title,
                terminalId: script.terminalId,
              },
            }),
          );
        }
      }
    }

    for (const staleKey of [...this.baselines.keys()]) {
      if (!activeWorkspaceKeys.has(staleKey)) this.baselines.delete(staleKey);
    }
  }
}

function formatDownloadSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatDownloadEta(seconds: number): string {
  if (seconds < 1) return "< 1s";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function downloadProgressBody(entry: FileDownloadEntry): string {
  const progress = entry.progress;
  if (!progress) return "Starting download…";
  return `${Math.round(progress.percent * 100)}% · ${formatDownloadSpeed(progress.speed)} · ${formatDownloadEta(progress.eta)}`;
}

export interface NotificationWatchersProps {
  readonly store?: NotificationStore;
  readonly getVisiblePanels: () => readonly OpenWorkspacePanel[];
  readonly resolveShownTerminalId?: (panel: OpenWorkspacePanel) => string | undefined;
  readonly onOpenTarget: (
    target: WorkspaceTabTarget,
    zone?: PanelHostZone,
    at?: { readonly serverId: string; readonly workspaceId: string },
  ) => void;
}

/**
 * Mount inside `AppShell` (has access to `AitStoreContext` and `FileDownloadPortContext`).
 * Wires navigation, foreground visibility suppression, host disconnect/recovery, script failures,
 * and unified download notifications into the Notification Store.
 */
export function NotificationWatchers(props: NotificationWatchersProps) {
  const appStore: AitStorePort = AitStoreContext();
  const downloads = FileDownloadPortContext();
  const notificationStore = props.store ?? defaultNotificationStore;

  cleanup(
    notificationStore.setNavigator({
      store: appStore,
      openTarget: (target, zone, at) => props.onOpenTarget(target, zone, at),
      selectWorkspace: (serverId, workspaceId) => appStore.selectWorkspace(serverId, workspaceId),
      openSettings: (section, serverId) => appStore.openSettings(section, serverId),
    }),
  );

  cleanup(
    notificationStore.setVisibilityChecker((record) => {
      const appActive = lifecycle() !== "background";
      const win = desktopAvailable ? windowState() : null;
      const windowFocused = win ? win.focused : appActive;
      return isTargetCurrentlyVisible(record, {
        appActive,
        windowFocused,
        settingsOpen: appStore.settingsRoute() != null,
        activeServerId: appStore.activeServerId(),
        activeWorkspaceId: appStore.activeWorkspaceId(),
        visiblePanels: props.getVisiblePanels(),
        resolveShownTerminalId: props.resolveShownTerminalId,
      });
    }),
  );

  // 1. Host disconnect (> 15s grace) & recovery + removed-host cleanup
  const hostWatcher = new HostConnectionWatcher({ store: notificationStore });
  cleanup(() => hostWatcher.dispose());
  effect(() => {
    const samples: HostConnectionSample[] = appStore.hosts().map((host) => {
      const snap = appStore.hostSnapshot(host.id);
      return {
        id: host.id,
        name: host.name,
        status: snap?.status,
        errorMessage: snap?.errorMessage,
      };
    });
    untracked(() => hostWatcher.update(samples));
  });

  // 2. Workspace scripts abnormal exit / failure (per-workspace ready baseline, zero extra fetches)
  const scriptsWatcher = new WorkspaceScriptsWatcher(notificationStore);
  effect(() => {
    scriptsWatcher.sync(appStore);
  });

  // 3. Downloads progress / complete / failed (single unified notification surface)
  const prevDownloads = new Map<string, { status: FileDownloadStatus; percent?: number }>();
  effect(() => {
    if (!downloads) return;
    const list = downloads.downloads();
    const seen = new Set<string>();
    for (const entry of list) {
      seen.add(entry.id);
      const prev = prevDownloads.get(entry.id);
      const percent = entry.progress?.percent;
      prevDownloads.set(entry.id, { status: entry.status, percent });
      const id = `download:${entry.id}`;

      if (entry.status === "downloading") {
        const body = downloadProgressBody(entry);
        if (!prev) {
          untracked(() =>
            notificationStore.notify({
              id,
              source: "download",
              level: "info",
              sticky: true,
              progress: percent ?? 0,
              title: entry.fileName,
              body,
              actions: [
                {
                  label: "Cancel",
                  onPress: () => downloads.cancelDownload(entry.id),
                },
              ],
              scope: { serverId: entry.serverId, downloadId: entry.id },
            }),
          );
        } else if (prev.percent !== percent) {
          untracked(() =>
            notificationStore.update(id, {
              title: entry.fileName,
              body,
              progress: percent ?? 0,
            }),
          );
        }
        continue;
      }

      if (prev?.status === entry.status) continue;
      if (entry.status === "complete") {
        untracked(() =>
          notificationStore.notify({
            id,
            source: "download",
            level: "success",
            sticky: false,
            progress: null,
            actions: [],
            title: `Downloaded ${entry.fileName}`,
            body: "Download complete.",
            scope: { serverId: entry.serverId, downloadId: entry.id },
          }),
        );
      } else if (entry.status === "cancelled") {
        untracked(() => {
          notificationStore.dismiss(id);
          notificationStore.remove(id);
        });
      } else if (entry.status === "error" || entry.status === "unknown") {
        untracked(() =>
          notificationStore.notify({
            id,
            source: "download",
            level: "error",
            sticky: true,
            progress: null,
            actions: [],
            title: `Download failed: ${entry.fileName}`,
            body: entry.message ?? "Download failed.",
            scope: { serverId: entry.serverId, downloadId: entry.id },
          }),
        );
      }
    }
    for (const oldId of [...prevDownloads.keys()]) {
      if (!seen.has(oldId)) prevDownloads.delete(oldId);
    }
  });

  return null;
}
