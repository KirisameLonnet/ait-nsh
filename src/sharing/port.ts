// Contract for ADR-315 / ADR-316 sharing, invitations, and guest task submission.
// Field names match `vendor/ait/packages/protocol/src/messages.ts` verbatim.
// A write is sent once: a lost connection or timeout never retries it automatically.

import { context } from "nsh";

export type ShareResourceKind = "workspace" | "project" | "node" | "agent";
export type ShareAudience = "group" | "members" | "people";
export type ShareState = "pending" | "accepted" | "rejected" | "revoked";
export type SharePreset = "viewer" | "submitter" | "collaborator" | "operate";
export type SharePermission = SharePreset | "custom";
export type ShareAccessLevel = "disabled" | "view" | "edit";

export interface CustomAccess {
  readonly files: ShareAccessLevel;
  readonly download: boolean;
  readonly agents: "disabled" | "own" | "all";
  readonly control: "disabled" | "own";
  readonly create: boolean;
  readonly approve: boolean;
  readonly terminal: ShareAccessLevel;
  readonly git: "disabled" | "view" | "local" | "push";
}

export type ShareGrant = SharePreset | { readonly custom: CustomAccess };

export interface ShareGroup {
  readonly groupId: string;
  readonly name: string;
  readonly status: string;
  readonly myRole: string;
}

export interface ShareSetting {
  readonly resourceKind: ShareResourceKind;
  readonly resourceKey: string;
  /** Absent for a direct share (`audience: "people"`). */
  readonly groupId?: string | null;
  readonly permission: ShareGrant;
  readonly requiredDeviceId?: string | null;
  readonly audience: ShareAudience;
  readonly recipients: readonly string[];
  readonly displayName?: string | null;
  readonly projectName?: string | null;
  readonly settingId: string;
  readonly shareId?: string | null;
  readonly state: ShareState;
  readonly code?: string | null;
  readonly missingRecipients: readonly string[];
}

export interface ShareVisitor {
  readonly shareId: string;
  readonly userId: string;
  readonly displayName?: string | null;
  readonly deviceName?: string | null;
}

export interface ShareTimelineVisit extends ShareVisitor {
  readonly deviceId?: string | null;
  readonly openedAt: string;
}

export interface ShareRecentDevice extends ShareVisitor {
  readonly deviceId: string;
  readonly lastSeenAt: string;
}

export interface ShareListResult {
  readonly shares: readonly ShareSetting[];
  readonly groups: readonly ShareGroup[];
  readonly verifiedClients?: boolean;
  readonly timelineVisits?: readonly ShareTimelineVisit[];
  readonly recentDevices?: readonly ShareRecentDevice[];
}

export interface ShareSetInput {
  readonly resourceKind: ShareResourceKind;
  readonly resourceKey: string;
  /** Omitted for a direct share (`audience: "people"`). */
  readonly groupId?: string;
  readonly permission: ShareGrant;
  readonly requiredDeviceId?: string | null;
  readonly audience: ShareAudience;
  readonly recipients?: readonly string[];
  readonly displayName?: string;
  readonly projectName?: string;
}

export interface ShareRemoveInput {
  readonly resourceKind: ShareResourceKind;
  readonly resourceKey: string;
  /** Omitted for the resource's direct share. */
  readonly groupId?: string;
}

export interface ShareTask {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly createdAt?: string;
}

export interface ShareTaskSubmitInput {
  readonly prompt: string;
  readonly provider: "codex" | "claude";
  readonly workspaceId?: string;
}

export interface ShareResourceTarget {
  readonly serverId: string;
  readonly resourceKind: ShareResourceKind;
  /** Empty string `""` for `resourceKind === "node"` (required by daemon protocol). */
  readonly resourceKey: string;
  readonly displayName: string;
  readonly projectName?: string;
}

export interface ShareHostInfo {
  readonly online: boolean;
  /** True when the user is a guest viewing a shared Host rather than the owner. */
  readonly isGuest: boolean;
  /** Real share permission reported by core (`"view"` | `"edit"` | `null`). */
  readonly sharePermission?: "view" | "edit" | null;
  /** Whether the Host advertises `share.list.request` / `share.set.request`. */
  readonly supportsSharing: boolean;
  /** Whether the Host advertises `share.task.list.request`. */
  readonly supportsTasks?: boolean;
}

export interface ShareAccountInfo {
  readonly signedIn: boolean;
  readonly centerUrl: string | null;
  readonly userName: string | null;
  /** Stable account identifier resolved from `/v1/me` (never just display name). */
  readonly accountId: string | null;
}

export type SharedAuthor =
  | { readonly kind: "owner" }
  | { readonly kind: "agent"; readonly shortId: string }
  | { readonly kind: "guest"; readonly userId: string; readonly displayName?: string };

export interface SharedEntry {
  readonly seqStart: number;
  /** `other` rows (tool calls, thoughts) are not shown to a guest, but keep pages continuous. */
  readonly kind: "user" | "assistant" | "other";
  readonly text: string;
  readonly author?: SharedAuthor;
}

export interface SharedTimelinePage {
  readonly entries: readonly SharedEntry[];
  readonly epoch: string;
  readonly reset: boolean;
  readonly hasOlder: boolean;
  readonly startCursor: { readonly epoch: string; readonly seq: number } | null;
  readonly running: boolean;
}

export interface SharingPort {
  /** The newest page of a shared session, or the one before a cursor. Guests cannot subscribe. */
  sharedTimeline(
    serverId: string,
    agentId: string,
    before?: SharedTimelinePage["startCursor"],
  ): Promise<SharedTimelinePage>;
  sendShared(serverId: string, agentId: string, text: string, messageId: string): Promise<void>;

  host(serverId: string): ShareHostInfo;
  account(): ShareAccountInfo;

  listShares(serverId: string): Promise<ShareListResult>;
  listGroups(serverId: string): Promise<readonly ShareGroup[]>;
  setShare(serverId: string, input: ShareSetInput): Promise<ShareSetting>;
  removeShare(serverId: string, input: ShareRemoveInput): Promise<{ readonly removed: boolean }>;

  listTasks(serverId: string): Promise<readonly ShareTask[]>;
  submitTask(serverId: string, input: ShareTaskSubmitInput): Promise<{ readonly id: string }>;

  /** ADR-316: issue a one-time invitation link using the current account session. */
  createInvitation(center: string, shareId: string, recipient: string): Promise<string>;
  /** Direct shares keep accepted recipients at the center, not on the publishing Host. */
  soleRecipient(center: string, shareId: string): Promise<string | null>;
}

export const SharingPortContext = context<SharingPort | undefined>(undefined);
