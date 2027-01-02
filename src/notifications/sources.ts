// Extensible notification source registry. Add any future source in one place via `registerNotificationSource`.

import { signal } from "nsh";

import {
  BotIcon,
  CalendarClockIcon,
  DownloadIcon,
  GitBranchIcon,
  InfoIcon,
  PlayIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldAlertIcon,
  TerminalIcon,
} from "@/ui";

import type { NotificationNavigateContext, NotificationRecord, NotificationSourceSpec } from "./types";

const sourcesSig = signal<ReadonlyMap<string, NotificationSourceSpec>>(new Map());

/** Registers or replaces a notification source (name, icon, default level, click destination). */
export function registerNotificationSource(spec: NotificationSourceSpec): void {
  sourcesSig.update((prev) => {
    const next = new Map(prev);
    next.set(spec.id, spec);
    return next;
  });
}

/** Removes a source registration (primarily for tests). */
export function unregisterNotificationSource(id: string): void {
  sourcesSig.update((prev) => {
    if (!prev.has(id)) return prev;
    const next = new Map(prev);
    next.delete(id);
    return next;
  });
}

/** Looks up a registered source by id. */
export function getNotificationSource(id: string): NotificationSourceSpec | undefined {
  return sourcesSig().get(id);
}

/** Reactive list of all registered notification sources in registration order. */
export function listNotificationSources(): readonly NotificationSourceSpec[] {
  return [...sourcesSig().values()];
}

function openWorkspaceIfPresent(record: NotificationRecord, nav: NotificationNavigateContext): boolean {
  const { serverId, workspaceId } = record.scope ?? {};
  if (serverId && workspaceId) {
    nav.selectWorkspace(serverId, workspaceId);
    return true;
  }
  if (workspaceId) {
    const ws = nav.store.workspaceById(workspaceId);
    if (ws) {
      nav.selectWorkspace(ws.serverId, ws.id);
      return true;
    }
  }
  return false;
}

function openAgentTarget(record: NotificationRecord, nav: NotificationNavigateContext): void {
  const scope = record.scope;
  if (!scope) return;
  const resolvedServer =
    scope.serverId ??
    (scope.workspaceId ? nav.store.workspaceById(scope.workspaceId)?.serverId : undefined) ??
    nav.store.activeServerId() ??
    undefined;
  const resolvedWorkspace =
    scope.workspaceId ??
    (scope.agentId ? nav.store.agentById(scope.agentId, resolvedServer)?.workspaceId : undefined);
  if (resolvedServer && resolvedWorkspace) {
    nav.selectWorkspace(resolvedServer, resolvedWorkspace);
    if (scope.agentId) {
      nav.openTarget(
        { kind: "agent", agentId: scope.agentId },
        "center",
        { serverId: resolvedServer, workspaceId: resolvedWorkspace },
      );
    }
    return;
  }
  if (scope.agentId) {
    nav.openTarget({ kind: "agent", agentId: scope.agentId }, "center");
  }
}

function openTerminalTarget(record: NotificationRecord, nav: NotificationNavigateContext): void {
  const scope = record.scope;
  openWorkspaceIfPresent(record, nav);
  const terminalId = scope?.terminalId
    ? scope.terminalId.slice(scope.terminalId.lastIndexOf("/") + 1)
    : "main";
  if (scope?.serverId && scope.workspaceId) {
    nav.openTarget(
      { kind: "terminal", terminalId },
      "bottom",
      { serverId: scope.serverId, workspaceId: scope.workspaceId },
    );
  } else {
    nav.openTarget({ kind: "terminal", terminalId }, "bottom");
  }
}

export const BUILTIN_NOTIFICATION_SOURCES: readonly NotificationSourceSpec[] = [
  {
    id: "approval",
    label: "Approval",
    icon: ShieldAlertIcon,
    defaultLevel: "attention",
    onOpen: openAgentTarget,
  },
  {
    id: "agent",
    label: "Agent",
    icon: BotIcon,
    defaultLevel: "info",
    onOpen: openAgentTarget,
  },
  {
    // What the composer could not do. It answers the conversation in front of the user.
    id: "composer",
    label: "Message",
    icon: BotIcon,
    defaultLevel: "error",
    opensFromCard: false,
    onOpen: openAgentTarget,
  },
  {
    id: "schedule",
    label: "Schedules",
    icon: CalendarClockIcon,
    defaultLevel: "error",
    onOpen: (_record, nav) => {
      nav.openTarget({ kind: "schedule" }, "center");
    },
  },
  {
    id: "script",
    label: "Scripts",
    icon: PlayIcon,
    defaultLevel: "error",
    onOpen: (record, nav) => {
      if (record.scope?.terminalId) {
        openTerminalTarget(record, nav);
      } else {
        openWorkspaceIfPresent(record, nav);
      }
    },
  },
  {
    id: "terminal",
    label: "Terminal",
    icon: TerminalIcon,
    defaultLevel: "error",
    onOpen: openTerminalTarget,
  },
  {
    id: "host",
    label: "Host",
    icon: ServerIcon,
    defaultLevel: "warning",
    onOpen: (record, nav) => {
      nav.openSettings("overview", record.scope?.serverId);
    },
  },
  {
    id: "download",
    label: "Downloads",
    icon: DownloadIcon,
    defaultLevel: "info",
    onOpen: (record, nav) => {
      openWorkspaceIfPresent(record, nav);
    },
  },
  {
    id: "git",
    label: "Git",
    icon: GitBranchIcon,
    defaultLevel: "error",
    onOpen: (record, nav) => {
      openWorkspaceIfPresent(record, nav);
      if (record.scope?.serverId && record.scope.workspaceId) {
        nav.openTarget(
          { kind: "changes_tree" },
          "right",
          { serverId: record.scope.serverId, workspaceId: record.scope.workspaceId },
        );
      } else {
        nav.openTarget({ kind: "changes_tree" }, "right");
      }
    },
  },
  {
    id: "update",
    label: "Updates",
    icon: RefreshCwIcon,
    defaultLevel: "info",
    onOpen: (_record, nav) => {
      nav.openSettings("about");
    },
  },
  {
    id: "system",
    label: "General",
    icon: InfoIcon,
    defaultLevel: "info",
    onOpen: (record, nav) => {
      openWorkspaceIfPresent(record, nav);
    },
  },
];

/** Registers all built-in notification sources (idempotent). */
export function registerBuiltinNotificationSources(): void {
  for (const spec of BUILTIN_NOTIFICATION_SOURCES) {
    registerNotificationSource(spec);
  }
}

registerBuiltinNotificationSources();
