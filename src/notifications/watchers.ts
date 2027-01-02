// Reactive notification watchers & foreground visibility checker:
// - Host disconnect (> 15s steady grace, matching `src/settings/steady.ts`) & recovery + host removal cleanup
// - Workspace scripts abnormal exit / failure
// - File downloads complete / failed
// - Foreground panel visibility check (suppresses toast card when user is already looking at the session)

import { cleanup, effect, lifecycle } from "nsh";
import { isAvailable as desktopAvailable, windowState } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  type HostConnectionStatus,
  type OpenWorkspacePanel,
  type PanelHostZone,
  type WorkspaceTabTarget,
} from "@/contracts";
import { FileDownloadPortContext, type FileDownloadStatus } from "@/desktop";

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
}

/**
 * Pure foreground suppression predicate: returns `true` when the window is active/focused AND
 * the notification's target session/panel is currently visible on screen.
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
    return view.visiblePanels.some(
      (panel) =>
        panel.target.kind === "terminal" &&
        (panel.target.terminalId === scope.terminalId ||
          panel.target.terminalId === bare ||
          panel.target.terminalId === "main"),
    );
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

export interface NotificationWatchersProps {
  readonly store?: NotificationStore;
  readonly getVisiblePanels: () => readonly OpenWorkspacePanel[];
  readonly onOpenTarget: (
    target: WorkspaceTabTarget,
    zone?: PanelHostZone,
    at?: { readonly serverId: string; readonly workspaceId: string },
  ) => void;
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

/**
 * Mount inside `AppShell` (has access to `AitStoreContext` and `FileDownloadPortContext`).
 * Wires navigation, foreground visibility suppression, host disconnect/recovery, script failures,
 * and download completions/failures into the Notification Store.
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
    hostWatcher.update(samples);
  });

  // 2. Workspace scripts abnormal exit / failure
  let scriptsInitialized = false;
  const prevScripts = new Map<string, ScriptSnap>();
  effect(() => {
    const nextScripts = new Map<string, ScriptSnap>();
    for (const ws of appStore.workspaces()) {
      for (const script of appStore.workspaceScripts(ws.id, ws.serverId)) {
        const key = `${ws.serverId}:${ws.id}:${script.id}`;
        const snap: ScriptSnap = { status: script.status, exitCode: script.exitCode };
        nextScripts.set(key, snap);
        if (!scriptsInitialized) continue;
        const prev = prevScripts.get(key);
        const notifId = `script-fail:${key}`;
        if (isScriptActive(script.status)) {
          if (prev && isScriptFailed(prev.status, prev.exitCode)) {
            notificationStore.dismiss(notifId);
          }
          continue;
        }
        const newlyFailed =
          isScriptFailed(script.status, script.exitCode) &&
          (!prev || !isScriptFailed(prev.status, prev.exitCode));
        if (newlyFailed) {
          notificationStore.notify({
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
          });
        }
      }
    }
    prevScripts.clear();
    for (const [k, v] of nextScripts) prevScripts.set(k, v);
    scriptsInitialized = true;
  });

  // 3. Downloads complete / failed
  const prevDownloads = new Map<string, FileDownloadStatus>();
  effect(() => {
    if (!downloads) return;
    const list = downloads.downloads();
    const seen = new Set<string>();
    for (const entry of list) {
      seen.add(entry.id);
      const prev = prevDownloads.get(entry.id);
      prevDownloads.set(entry.id, entry.status);
      if (prev === entry.status) continue;
      if (entry.status === "complete") {
        notificationStore.notify({
          id: `download:${entry.id}`,
          source: "download",
          level: "success",
          title: `Downloaded ${entry.fileName}`,
          body: "Download complete.",
          scope: { serverId: entry.serverId, downloadId: entry.id },
        });
      } else if (entry.status === "error" || entry.status === "unknown") {
        notificationStore.notify({
          id: `download:${entry.id}`,
          source: "download",
          level: "error",
          title: `Download failed: ${entry.fileName}`,
          body: entry.message ?? "Download failed.",
          scope: { serverId: entry.serverId, downloadId: entry.id },
        });
      }
    }
    for (const oldId of [...prevDownloads.keys()]) {
      if (!seen.has(oldId)) prevDownloads.delete(oldId);
    }
  });

  return null;
}
