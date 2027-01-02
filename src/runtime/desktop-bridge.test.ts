// Tests for startDesktopNotifications: in-app approval/error cards still notify when the OS
// notification switch (`notifications.enabled`) is off, while OS banners obey it.

import { batch, signal } from "nsh";
import { describe, expect, test } from "nsh/test";

import { createMockAitStore, type Agent, type PermissionRequest } from "@/contracts";
import type { DesktopNotificationClient } from "@/desktop";
import { notifications, resetNotificationStore } from "@/notifications";

import { startDesktopNotifications } from "./desktop-bridge";

describe("desktop-bridge in-app vs OS notifications", () => {
  test("delivers in-app approval and error cards even when OS notifications are turned off", async () => {
    resetNotificationStore();
    const base = createMockAitStore();
    const ws = base.workspaces()[0]!;
    const agentSig = signal<Agent>({
      id: "ag-bridge-1",
      serverId: ws.serverId,
      workspaceId: ws.id,
      title: "Refactor Agent",
      providerId: "claude",
      modelId: "sonnet",
      modeId: "default",
      status: "running",
      unread: false,
      subagents: [],
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const permsSig = signal<readonly PermissionRequest[]>([]);

    const store = {
      ...base,
      agentsForWorkspace: (workspaceId: string, serverId?: string) =>
        workspaceId === ws.id && (!serverId || serverId === ws.serverId) ? [agentSig()] : [],
      agentById: (id: string) => (id === agentSig().id ? agentSig() : undefined),
      pendingPermissions: (agentId: string) => (agentId === agentSig().id ? permsSig() : []),
    };

    // Disable OS notifications master switch while keeping granular toggles on.
    store.updateSettings({
      notifications: {
        ...store.settings().notifications,
        enabled: false,
        needsInput: true,
        failed: true,
        completed: true,
      },
    });

    const osShown: string[] = [];
    const fakeClient: DesktopNotificationClient = {
      permission: async () => "granted",
      show: async (opts) => {
        osShown.push(opts.title);
        return true;
      },
      setBadge: async () => {},
      on: () => () => {},
    };

    startDesktopNotifications(store, fakeClient);

    // 1. Permission request arrives -> OS notification suppressed, in-app approval card emitted.
    batch(() => {
      permsSig.set([
        {
          id: "perm-1",
          agentId: "ag-bridge-1",
          kind: "tool",
          title: "Run tests",
          reason: "Execute unit test suite",
          createdAt: 2_000,
          options: [],
          phase: "open",
        },
      ]);
      agentSig.update((a) => ({ ...a, status: "waiting_permission", updatedAt: 2_000 }));
    });
    await Promise.resolve();

    expect(osShown).toEqual([]);
    expect(notifications().some((n) => n.source === "approval" && n.sticky)).toBe(true);

    // 2. Agent fails -> OS notification still suppressed, in-app sticky error card emitted.
    batch(() => {
      permsSig.set([]);
      agentSig.update((a) => ({ ...a, status: "error", updatedAt: 3_000 }));
    });
    await Promise.resolve();

    expect(osShown).toEqual([]);
    expect(notifications().some((n) => n.source === "agent" && n.level === "error" && n.sticky)).toBe(true);

    resetNotificationStore();
  });
});
