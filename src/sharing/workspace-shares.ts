// Workspace-scoped sharing queries and guest access identity helpers for the status bar.
// Uses existing `SharingPort` and `HostProfile` data without introducing new protocol fields.

import type { HostProfile, WorkspaceDescriptor } from "@/contracts";
import { isGuestHost } from "@/hosts";

import type { ShareListResult, ShareSetting, ShareTimelineVisit } from "./port";
import { grantPermissionKey, PERMISSION_LABELS } from "./role";

export interface ActiveWorkspaceShare {
  readonly setting: ShareSetting;
  readonly groupName: string | null;
  readonly visits: readonly ShareTimelineVisit[];
}

export interface GuestAccessIdentity {
  readonly isGuest: boolean;
  readonly readOnly: boolean;
  /** Short status bar label: "Read-only" or "Writable". */
  readonly label: string;
  /** Human-readable role name (e.g. "Viewer", "Collaborator", "Submitter", "Custom"). */
  readonly roleLabel: string;
  readonly scopeName?: string;
  readonly scopeKind?: string;
}

/** Matches upstream `vendor/ait/apps/mobile/src/sharing/share-scope.ts:coversWorkspace`. */
export function coversWorkspace(
  share: Pick<ShareSetting, "resourceKind" | "resourceKey">,
  workspace: { readonly id?: string; readonly projectId?: string },
): boolean {
  switch (share.resourceKind) {
    case "workspace":
      return share.resourceKey === workspace.id;
    case "project":
      return share.resourceKey === workspace.projectId;
    case "node":
      return true;
    case "agent":
      return false;
  }
}

/** Active accepted shares covering the given workspace (or its currently focused session). */
export function filterWorkspaceShares(
  result: ShareListResult | null | undefined,
  workspace: { readonly id: string; readonly projectId?: string } | undefined,
  activeAgentId?: string | null,
): readonly ActiveWorkspaceShare[] {
  if (!result || !workspace) return [];
  const groupNames = new Map(result.groups.map((g) => [g.groupId, g.name]));
  return result.shares
    .filter(
      (setting) =>
        setting.state === "accepted" &&
        (setting.resourceKind === "agent"
          ? Boolean(activeAgentId && setting.resourceKey === activeAgentId)
          : coversWorkspace(setting, workspace)),
    )
    .map((setting) => ({
      setting,
      groupName: setting.groupId ? (groupNames.get(setting.groupId) ?? null) : null,
      visits:
        setting.shareId != null
          ? (result.timelineVisits ?? []).filter((v) => v.shareId === setting.shareId)
          : [],
    }));
}

/**
 * Counts how many people / audiences a workspace is currently shared with for the status bar badge.
 * Each active share contributes at least 1 (direct shares may keep recipients only at the center).
 */
export function countWorkspaceSharePeople(shares: readonly ActiveWorkspaceShare[]): number {
  let total = 0;
  for (const row of shares) {
    const people = new Set<string>();
    for (const recipient of row.setting.recipients) {
      if (recipient.trim()) people.add(recipient.trim());
    }
    for (const visit of row.visits) {
      if (visit.userId) people.add(visit.userId);
    }
    total += Math.max(1, people.size);
  }
  return total;
}

/** Resolves a guest's read-only / writable identity from the Host profile and active workspace. */
export function resolveGuestAccess(
  host: HostProfile | undefined,
  workspace: WorkspaceDescriptor | undefined,
): GuestAccessIdentity {
  if (!host || !isGuestHost(host)) {
    return { isGuest: false, readOnly: false, label: "", roleLabel: "" };
  }
  const roleKey = host.share?.role ? grantPermissionKey(host.share.role) : null;
  const hasWriteGrant =
    host.sharePermission === "edit" ||
    host.share?.canSendMessage === true ||
    (host.share?.allows != null && host.share.allows.length > 0 && roleKey !== "viewer");
  const readOnly =
    workspace?.viewerOnly === true ||
    workspace?.isolation === "readonly" ||
    host.sharePermission === "view" ||
    roleKey === "viewer" ||
    !hasWriteGrant;
  const roleLabel = roleKey
    ? PERMISSION_LABELS[roleKey]
    : readOnly
      ? PERMISSION_LABELS.viewer
      : PERMISSION_LABELS.collaborator;
  return {
    isGuest: true,
    readOnly,
    label: readOnly ? "Read-only" : "Writable",
    roleLabel,
    scopeName: host.share?.displayName || undefined,
    scopeKind: host.share?.resourceKind,
  };
}
