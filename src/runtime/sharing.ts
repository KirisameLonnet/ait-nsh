// `SharingPort` over `CorePort` and `AccountPort`.
// Follows ADR-315 / ADR-316 strictly:
// - Host RPC writes are sent once and never retried on disconnect or timeout.
// - Node shares require `resourceKey === ""` (`vendor/ait/crates/model/src/share.rs:196`).
// - Invitation issuance uses the current signed-in account session, verifies center + stable
//   account ID (from `/v1/me`) did not change while the request was in flight, and returns a URL
//   with the one-time token in the fragment (`#token`).

import type { AccountView, HostView } from "ait-client-core";
import { signal } from "nsh";

import type { AccountPort } from "../settings/account";
import { INVITE_TOKEN_PATTERN, normalizeCenterUrl, parseInvitationInput } from "../sharing/invite-link";
import type * as T from "../sharing/port";
import { failure, type CorePort, request } from "./host";
import { key } from "./keys";
import { list, num, obj, str } from "./wire";

export { normalizeCenterUrl, parseInvitationInput };

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function sameCenter(a: string, b: string): boolean {
  return normalizeCenterUrl(a) === normalizeCenterUrl(b);
}

function assertValidResourceKey(kind: T.ShareResourceKind, key: string): void {
  if (kind === "node" && key !== "") {
    throw failure("invalid_resource_key", "Node shares must use an empty resourceKey.");
  }
  if (kind !== "node" && key.trim().length === 0) {
    throw failure("invalid_resource_key", "Resource key must not be empty.");
  }
}

// The UI names a resource by the core's `serverId/id`; the Host knows only `id`, which for a
// project may itself contain `/`. A node's key is `""` on both sides.
function hostKey(serverId: string, kind: T.ShareResourceKind, resourceKey: string): string {
  const prefix = key(serverId, "");
  return kind !== "node" && resourceKey.startsWith(prefix) ? resourceKey.slice(prefix.length) : resourceKey;
}

function listedSetting(serverId: string, setting: T.ShareSetting): T.ShareSetting {
  return setting.resourceKind === "node"
    ? setting
    : { ...setting, resourceKey: key(serverId, setting.resourceKey) };
}

function sharedEntry(value: unknown): T.SharedEntry {
  const row = obj(value);
  const item = obj(row.item);
  const author = obj(item.author);
  const kind = item.type === "user_message" ? "user" : item.type === "assistant_message" ? "assistant" : "other";
  return {
    seqStart: num(row.seqStart) ?? 0,
    kind,
    text: str(item.text) ?? "",
    ...(author.kind === "owner" || author.kind === "guest" || author.kind === "agent"
      ? { author: author as unknown as T.SharedAuthor }
      : {}),
  };
}

export interface SharingPortHooks {
  /** Optional listener synced whenever the resolved account key changes (used by host visibility). */
  onAccountKey?: (account: { readonly centerUrl: string | null; readonly accountId: string | null }) => void;
}

export function createSharingPort(
  core: CorePort,
  account: AccountPort,
  hooks?: SharingPortHooks,
): T.SharingPort {
  const hosts = signal<HostView[]>([]);
  const accountSig = signal<AccountView>(account.view());
  const accountIdSig = signal<string | null>(null);
  let accountSeq = 0;
  let watching = false;

  const notifyAccountKey = () => {
    const current = accountSig();
    const signedIn = current.userName != null && current.phase !== "signedOut";
    hooks?.onAccountKey?.({
      centerUrl: signedIn ? (current.centerUrl ?? null) : null,
      accountId: signedIn ? accountIdSig() : null,
    });
  };

  const resolveAccountId = async (expected?: AccountView): Promise<string | null> => {
    const view = expected ?? account.view();
    if (view.userName == null || !view.centerUrl || view.phase === "signedOut") {
      accountIdSig.set(null);
      notifyAccountKey();
      return null;
    }
    const seq = accountSeq;
    const me = obj(await account.request("GET", "/v1/me", undefined));
    const id = str(me.id);
    if (!id) {
      throw failure("invalid_account", "The service returned invalid account information.");
    }
    if (seq === accountSeq) {
      accountIdSig.set(id);
      notifyAccountKey();
    }
    return id;
  };

  const handleAccountChange = (next: AccountView) => {
    const prev = accountSig();
    // Other phase changes (a reconnect) keep the account: its hidden Hosts stay hidden.
    const identityChanged =
      (prev.phase === "signedOut") !== (next.phase === "signedOut") ||
      prev.userName !== next.userName ||
      normalizeCenterUrl(prev.centerUrl ?? "") !== normalizeCenterUrl(next.centerUrl ?? "");
    accountSig.set(next);
    if (identityChanged) {
      accountSeq += 1;
      accountIdSig.set(null);
      notifyAccountKey();
    }
    // Also retried on a later change after a read that failed, such as while offline.
    if (accountIdSig() == null && next.userName != null && next.centerUrl && next.phase !== "signedOut") {
      void resolveAccountId(next).catch(() => {
        // Leave accountId null until explicitly resolved by an invitation call.
      });
    }
  };

  const watch = () => {
    if (watching) return;
    watching = true;
    // A read may come from a computation, which must not write.
    queueMicrotask(() => {
      core.onHosts((next) => hosts.set(next));
      hosts.set(core.hosts());
      account.onChange(handleAccountChange);
      const current = account.view();
      accountSig.set(current);
      notifyAccountKey();
      if (current.userName != null && current.centerUrl && current.phase !== "signedOut") {
        void resolveAccountId(current).catch(() => {
          // Best-effort warm-up for account-scoped visibility keys.
        });
      }
    });
  };

  const view = (serverId: string) => {
    watch();
    return hosts().find((one) => one.serverId === serverId);
  };

  const send = (serverId: string, method: string, params: Record<string, unknown> = {}) =>
    request(core, serverId, method, params);

  const shareAccount = async (center: string, shareId: string) => {
    const current = account.view();
    if (current.userName == null || !current.centerUrl || current.phase === "signedOut") {
      throw failure("signed_out", "Sign in to AIT to generate an invitation link.");
    }
    if (current.phase === "suspended") {
      throw failure("account_suspended", "Sign in first.");
    }
    if (!sameCenter(center, current.centerUrl)) {
      throw failure("center_changed", "The account service changed. Refresh and try again.");
    }
    if (shareId.length !== 36 || !UUID_PATTERN.test(shareId)) {
      throw failure("invalid_share_id", "Invalid share ID.");
    }
    const accountId = await resolveAccountId(current);
    if (!accountId) {
      throw failure("account_changed", "The account changed. Refresh and try again.");
    }
    return { centerUrl: current.centerUrl, accountId };
  };

  const ensureSameAccount = async (before: { centerUrl: string; accountId: string }) => {
    const after = account.view();
    if (
      after.phase === "signedOut" ||
      after.userName == null ||
      !after.centerUrl ||
      !sameCenter(after.centerUrl, before.centerUrl)
    ) {
      throw failure("account_changed", "The account changed. Refresh and try again.");
    }
    const afterId = await resolveAccountId(after);
    if (!afterId || afterId !== before.accountId) {
      throw failure("account_changed", "The account changed. Refresh and try again.");
    }
  };

  // Hidden shared Hosts are keyed by account ID, needed before any sharing view is opened.
  watch();

  return {
    host(serverId) {
      const one = view(serverId);
      const online = one?.status === "online";
      const isGuest = one?.sharePermission != null;
      const supportsSharing = online && core.host(serverId).implements("share.list.request");
      const supportsTasks = online && core.host(serverId).implements("share.task.list.request");
      return {
        online,
        isGuest,
        sharePermission: one?.sharePermission ?? null,
        supportsSharing,
        supportsTasks,
      };
    },
    account() {
      watch();
      const current = accountSig();
      const signedIn = current.userName != null && current.phase !== "signedOut";
      return {
        signedIn,
        centerUrl: current.centerUrl ?? null,
        userName: current.userName ?? null,
        accountId: signedIn ? accountIdSig() : null,
      };
    },

    async listShares(serverId) {
      const answer = await send(serverId, "share.list.request");
      return {
        shares: (list(answer.shares) as T.ShareSetting[]).map((one) => listedSetting(serverId, one)),
        groups: list(answer.groups) as T.ShareGroup[],
        verifiedClients:
          answer.verifiedClients === true
            ? true
            : answer.verifiedClients === false
              ? false
              : undefined,
        timelineVisits: Array.isArray(answer.timelineVisits)
          ? (answer.timelineVisits as T.ShareTimelineVisit[])
          : undefined,
        recentDevices: Array.isArray(answer.recentDevices)
          ? (answer.recentDevices as T.ShareRecentDevice[])
          : undefined,
      };
    },

    async listGroups(serverId) {
      const answer = await send(serverId, "share.groups.list.request");
      return list(answer.groups) as T.ShareGroup[];
    },

    async setShare(serverId, input) {
      const resourceKey = hostKey(serverId, input.resourceKind, input.resourceKey);
      assertValidResourceKey(input.resourceKind, resourceKey);
      const params: Record<string, unknown> = {
        resourceKind: input.resourceKind,
        resourceKey,
        permission: input.permission,
        audience: input.audience,
        recipients: input.audience === "people" ? [] : [...(input.recipients ?? [])],
      };
      if (input.audience !== "people" && input.groupId) params.groupId = input.groupId;
      if (input.requiredDeviceId !== undefined) params.requiredDeviceId = input.requiredDeviceId;
      if (input.displayName !== undefined) params.displayName = input.displayName;
      if (input.projectName !== undefined) params.projectName = input.projectName;
      const answer = await send(serverId, "share.set.request", params);
      return listedSetting(serverId, obj(answer.share) as unknown as T.ShareSetting);
    },

    async removeShare(serverId, input) {
      const resourceKey = hostKey(serverId, input.resourceKind, input.resourceKey);
      assertValidResourceKey(input.resourceKind, resourceKey);
      const params: Record<string, unknown> = {
        resourceKind: input.resourceKind,
        resourceKey,
      };
      if (input.groupId) params.groupId = input.groupId;
      const answer = await send(serverId, "share.remove.request", params);
      return { removed: answer.removed === true };
    },

    async listTasks(serverId) {
      const answer = await send(serverId, "share.task.list.request");
      return list(answer.tasks) as T.ShareTask[];
    },

    async submitTask(serverId, input) {
      const params: Record<string, unknown> = {
        prompt: input.prompt,
        provider: input.provider,
      };
      if (input.workspaceId !== undefined) params.workspaceId = input.workspaceId;
      const answer = await send(serverId, "share.task.submit.request", params);
      return { id: str(answer.id) ?? "" };
    },

    async sharedTimeline(serverId, agentId, before) {
      const answer = await send(serverId, "agent.timeline.get.request", {
        agentId,
        limit: 100,
        direction: before ? "before" : undefined,
        cursor: before,
      });
      const cursor = obj(answer.startCursor);
      const seq = num(cursor.seq);
      const epoch = str(cursor.epoch);
      return {
        epoch: str(answer.epoch) ?? "",
        reset: answer.reset === true,
        hasOlder: answer.hasOlder === true,
        startCursor: seq !== undefined && epoch ? { epoch, seq } : null,
        running: answer.agentRunning === true,
        entries: list(answer.entries).map(sharedEntry),
      };
    },

    async sendShared(serverId, agentId, text, messageId) {
      await send(serverId, "agent.message.send.request", { agentId, text, messageId });
    },

    async createInvitation(center, shareId, recipient) {
      const before = await shareAccount(center, shareId);
      const contact = recipient.trim();
      if (!contact || contact === "@" || contact.length > 320) {
        throw failure("invalid_recipient", "Enter an email address or username.");
      }
      const invitee =
        contact.includes("@") && !contact.startsWith("@")
          ? { email: contact }
          : { username: contact.replace(/^@/, "") };
      const issued = obj(
        await account.request("POST", `/v1/shares/${shareId}/invitations`, invitee),
      );
      await ensureSameAccount(before);
      const token = str(issued.token);
      if (!token || !INVITE_TOKEN_PATTERN.test(token)) {
        throw failure("invalid_invitation", "The service returned an invalid invitation.");
      }
      const url = new URL("/dash/share-invite", before.centerUrl);
      url.hash = token;
      return url.href;
    },

    async soleRecipient(center, shareId) {
      const before = await shareAccount(center, shareId);
      const result = obj(
        await account.request("GET", `/v1/shares/${shareId}/recipients`, undefined),
      );
      await ensureSameAccount(before);
      const recipients = result.recipients;
      if (!Array.isArray(recipients) || recipients.length !== 1) return null;
      const id = str(obj(recipients[0]).user_id);
      return id && UUID_PATTERN.test(id) ? id : null;
    },
  };
}
