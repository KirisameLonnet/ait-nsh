// The wording of the access rules, as the original app words them.

import type { AccessRule, AccessSubject, HostShares, RecentDenial, ShareSetting } from "@/contracts/host-settings";

export const SUBJECTS = ["everyone", "group", "user", "device", "kind"] as const;
export const OPERATIONS = ["read", "write", "terminal", "files", "download", "approve"] as const;
export const TIMES = ["always", "night", "weekend"] as const;
export const KINDS = ["web", "desktop", "mobile"] as const;
/** The protocol's limit of rules. */
export const MAX_RULES = 64;
/** The select's value for every share; a rule names it `null`. */
export const ALL_SHARES = "all";

export type Target = (typeof SUBJECTS)[number];
export type ClientKind = (typeof KINDS)[number];

export const LABELS: Record<string, string> = {
  everyone: "All guests",
  group: "Group",
  user: "User",
  device: "Device",
  kind: "Client",
  read: "Read",
  write: "Write",
  terminal: "Use terminal",
  files: "Edit files",
  download: "Download",
  approve: "Approve",
  always: "Always",
  night: "Daily 22:00–08:00",
  weekend: "On weekends",
  allow: "Allow",
  deny: "Deny",
  web: "Browser",
  desktop: "Desktop",
  mobile: "Mobile",
};

/** Sentence-form labels for the inline fill-in-the-blank rule builder. */
export const BLANK_EFFECTS: Record<"deny" | "allow", string> = {
  deny: "can’t",
  allow: "can",
};

export const BLANK_OPERATIONS: Record<AccessRule["operation"], string> = {
  read: "read",
  write: "write",
  terminal: "use terminal",
  files: "edit files",
  download: "download",
  approve: "approve",
};

export const BLANK_TIMES: Record<AccessRule["when"], string> = {
  always: "always",
  night: "daily 22:00–08:00",
  weekend: "on weekends",
};

const ACTIONS: Record<AccessRule["operation"], readonly [string, string]> = {
  read: ["read", "reads"],
  write: ["write", "writes"],
  terminal: ["use the terminal", "uses the terminal"],
  files: ["edit files", "edits files"],
  download: ["download files", "downloads files"],
  approve: ["approve requests", "approves requests"],
};

const CLIENTS: Record<ClientKind, string> = {
  web: "Browser clients",
  desktop: "Desktop clients",
  mobile: "Mobile clients",
};

const SCOPES: Record<ShareSetting["resourceKind"], string> = {
  agent: "Session",
  node: "Node",
  project: "Project",
  workspace: "Workspace",
};

const PERMISSIONS: Record<string, string> = {
  viewer: "Viewer",
  submitter: "Submitter",
  collaborator: "Collaborator",
  operate: "Legacy access",
  custom: "Custom",
};

const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function buildSubject(target: Target, id: string, kind: ClientKind): AccessSubject | null {
  if (target === "everyone") return "everyone";
  if (target === "kind") return { kind };
  const trimmed = id.trim();
  if (!UUID.test(trimmed)) return null;
  if (target === "group") return { group: trimmed };
  if (target === "user") return { user: trimmed };
  return { device: trimmed };
}

export const permissionLabel = (permission: ShareSetting["permission"]): string | undefined =>
  PERMISSIONS[typeof permission === "string" ? permission : "custom"];

export const shareLabel = (share: ShareSetting | undefined): string =>
  share ? share.displayName || share.projectName || SCOPES[share.resourceKind] : "Access rules";

export const groupName = (data: HostShares, groupId: string | null | undefined): string =>
  data.groups.find((group) => group.groupId === groupId)?.name ?? (groupId ? "Group" : "Share with people");

export const shareHint = (data: HostShares, share: ShareSetting): string =>
  `${SCOPES[share.resourceKind]} · ${groupName(data, share.groupId)}`;

/** The name the Host saw; part of the account's id tells apart guests who share one. */
function guestName(
  guest: { userId: string; displayName?: string | null },
  seen: readonly { userId: string; displayName?: string | null }[],
): string {
  const name = guest.displayName?.trim();
  if (!name) return "Guest";
  const shared = seen.some((one) => one.userId !== guest.userId && one.displayName?.trim() === name);
  return shared ? `${name} · ${guest.userId.slice(0, 8)}` : name;
}

export function describe(data: HostShares, denials: readonly RecentDenial[], who: AccessSubject): string {
  if (who === "everyone") return "All guests";
  if ("group" in who) return groupName(data, who.group);
  if ("kind" in who) return CLIENTS[who.kind];
  if ("device" in who) {
    return data.recentDevices.find((one) => one.deviceId === who.device)?.deviceName || "Unnamed device";
  }
  const guest =
    data.recentDevices.find((one) => one.userId === who.user) ?? denials.find((one) => one.userId === who.user);
  return guest ? guestName(guest, [...data.recentDevices, ...denials]) : "Guest";
}

export function ruleSentence(
  data: HostShares,
  denials: readonly RecentDenial[],
  who: AccessSubject | null,
  target: Target,
  operation: AccessRule["operation"],
  shareId: string | null,
): string {
  const plural = who === "everyone" || (who !== null && typeof who === "object" && "kind" in who);
  const name = who ? describe(data, denials, who) : (LABELS[target] ?? target);
  const action = ACTIONS[operation][plural ? 0 : 1];
  if (!shareId) return `${name} ${action} in all shares`;
  return `${name} ${action} in ${shareLabel(data.shares.find((one) => one.shareId === shareId))}`;
}

/** One natural sentence for an existing rule, e.g. "All guests can’t write in all shares". */
export function ruleHumanSentence(
  data: HostShares,
  denials: readonly RecentDenial[],
  rule: AccessRule,
): string {
  const name = describe(data, denials, rule.subject);
  const verb = rule.allow ? "can" : "can’t";
  const action = ACTIONS[rule.operation][0];
  const where = rule.shareId
    ? `in ${shareLabel(data.shares.find((one) => one.shareId === rule.shareId))}`
    : "in all shares";
  return `${name} ${verb} ${action} ${where}`;
}

/** What a rule does to what the share already allows. */
export function ruleEffect(data: HostShares, rule: AccessRule): string {
  const share = data.shares.find((one) => one.shareId === rule.shareId);
  if (!rule.allow) return "Restricts access";
  if (typeof share?.permission === "object") return "Global rules can only restrict custom permissions.";
  return share?.permission === "viewer" && rule.operation === "write" ? "Extends read-only access" : "Expands access";
}

function actionLabel(method: string): string {
  if (method === "agent.message.send.request") return "sent a message";
  if (method === "share.task.submit.request") return "submitted a task";
  if (method === "agent.permission.resolve.request") return "approved a request";
  if (method === "terminal.input" || method === "terminal.input.request") return "typed in the terminal";
  if (method.startsWith("terminal.")) return "used the terminal";
  if (method === "fs.file.download_token.request" || method === "agent.timeline.export.request") {
    return "downloaded a file";
  }
  if (method.includes("upload")) return "uploaded a file";
  if (method === "fs.file.write.request" || method.startsWith("fs.entry.")) return "edited files";
  return "accessed a resource";
}

export function denialLine(denial: RecentDenial, denials: readonly RecentDenial[]): string {
  const at = new Date(denial.at);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return `${time}　${guestName(denial, denials)} · ${denial.deviceName || "Unnamed device"} ${actionLabel(denial.method)}`;
}

export function denialContext(data: HostShares, denial: RecentDenial): string {
  const share = data.shares.find((one) => one.shareId === denial.shareId);
  return share ? `${shareLabel(share)} · ${permissionLabel(share.permission) ?? ""}` : "Access rules";
}
