// Public types for the in-app notification cards and Notification Center.

import type {
  AitStorePort,
  PanelHostZone,
  WorkspaceTabTarget,
} from "@/contracts";
import type { IconNode } from "@/ui";

/** Semantic severity of a notification; governs default duration, stickiness, and icon tint. */
export type NotificationLevel = "info" | "success" | "warning" | "error" | "attention";

/** Optional entity target carried by a notification for jump-on-click and workspace tagging. */
export interface NotificationScope {
  readonly serverId?: string;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly agentId?: string;
  readonly terminalId?: string;
  readonly scheduleId?: string;
  readonly downloadId?: string;
  readonly path?: string;
}

/** Optional button rendered on a toast card (at most one action is shown per card). */
export interface NotificationAction {
  readonly label: string;
  readonly onPress?: () => void;
}

/** Input accepted by `notify(...)`. */
export interface NotificationInput {
  /** Stable identifier: passing an existing `id` merges and updates in place instead of stacking. */
  readonly id?: string;
  /** Registered source id (e.g. `"agent"`, `"approval"`, `"git"`, `"host"`). */
  readonly source: string;
  /** Severity level; defaults to the registered source's `defaultLevel` or `"info"`. */
  readonly level?: NotificationLevel;
  /** Short single-line heading. */
  readonly title: string;
  /** Optional short summary (at most two lines on the card; never full messages or secrets). */
  readonly body?: string;
  /** Target entity scope used for workspace label, foreground suppression, and click navigation. */
  readonly scope?: NotificationScope;
  /** Optional actions (at most the first action is displayed on the toast card). */
  readonly actions?: readonly NotificationAction[];
  /** Explicit progress bar value in `[0, 1]` (e.g. downloads), or `null` to clear. */
  readonly progress?: number | null;
  /** When `true`, the card does not auto-dismiss. Defaults to `true` for `error` and `attention`. */
  readonly sticky?: boolean;
  /** Override auto-dismiss duration in milliseconds. */
  readonly durationMs?: number;
  /** When `true`, records in Notification Center without showing a floating card. */
  readonly silent?: boolean;
  /** Optional timestamp in ms (defaults to `Date.now()`). */
  readonly createdAt?: number;
}

/** Partial update accepted by `update(id, patch)`. */
export interface NotificationUpdate {
  readonly level?: NotificationLevel;
  readonly title?: string;
  readonly body?: string | null;
  readonly scope?: NotificationScope;
  readonly actions?: readonly NotificationAction[] | null;
  readonly progress?: number | null;
  readonly sticky?: boolean;
  readonly durationMs?: number;
  readonly read?: boolean;
}

/** Stored record kept in the Notification Center. */
export interface NotificationRecord {
  readonly id: string;
  readonly source: string;
  readonly level: NotificationLevel;
  readonly title: string;
  readonly body?: string;
  readonly scope?: NotificationScope;
  readonly actions?: readonly NotificationAction[];
  readonly progress?: number;
  readonly sticky: boolean;
  readonly durationMs: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly read: boolean;
  /** Account scope key used to clear notifications on sign-out or account switch. */
  readonly accountKey?: string;
}

/** Navigation helpers passed to a registered source's `onOpen` handler. */
export interface NotificationNavigateContext {
  readonly store: AitStorePort;
  openTarget(
    target: WorkspaceTabTarget,
    zone?: PanelHostZone,
    at?: { readonly serverId: string; readonly workspaceId: string },
  ): void;
  selectWorkspace(serverId: string, workspaceId: string): void;
  openSettings(section?: string, serverId?: string): void;
}

/** Registration descriptor for one notification source (add future sources in one place). */
export interface NotificationSourceSpec {
  readonly id: string;
  readonly label: string;
  readonly icon: IconNode;
  readonly defaultLevel: NotificationLevel;
  readonly onOpen?: (record: NotificationRecord, nav: NotificationNavigateContext) => void;
  /** `false` leaves "Open" off the floating card; the notification center still opens it. */
  readonly opensFromCard?: boolean;
}

/** Returns `true` when the user is already viewing the notification's target in the foreground. */
export type NotificationVisibilityChecker = (record: NotificationRecord) => boolean;

/** Minimal async key/value storage interface matching NSH `Storage`. */
export interface NotificationStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem?(key: string): Promise<void>;
}

/** Sink connecting the headless notification store to the active `<Toaster />` host. */
export interface NotificationToastSink {
  present(record: NotificationRecord, options: { readonly open: () => void }): void;
  update(record: NotificationRecord, options: { readonly open: () => void }): void;
  dismiss(id?: string): void;
}
