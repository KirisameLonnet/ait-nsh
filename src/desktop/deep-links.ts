// Deep-link parsing, redaction, cold-start inbox queueing, and navigation-only routing for
// `ait://` URLs and share invitation links. Never executes write actions and never logs tokens.

export const APP_SCHEME = "ait";
export const AUTH_CALLBACK_PREFIX = "ait://auth/callback";

const MAX_DEEP_LINK_LENGTH = 4_096;

export type DeepLinkRoute =
  | { readonly kind: "auth_callback"; readonly url: string }
  | { readonly kind: "agent"; readonly serverId: string; readonly agentId: string }
  | { readonly kind: "workspace"; readonly serverId: string; readonly workspaceId: string }
  | { readonly kind: "usage" }
  | { readonly kind: "share_invitation"; readonly invitation: ShareInvitationLink };

export interface ShareInvitationLink {
  /** Normalized invitation URL handed strictly to `openShareInvitation` (never logged). */
  readonly url: string;
  /** Origin of the account center or `null` when received via `ait://share/invite`. */
  readonly origin: string | null;
  /** Extracted invite token (never logged). */
  readonly token: string;
}

export interface ShareInvitationDispatchResult {
  readonly handled: boolean;
  readonly reason?: "no_handler";
}

export type ShareInvitationHandler = (
  invitation: ShareInvitationLink,
) => void | Promise<void>;

let shareInvitationHandler: ShareInvitationHandler | null = null;

/** Registers the single entry point that handles parsed share invitations. */
export function registerShareInvitationHandler(
  handler: ShareInvitationHandler | null,
): void {
  shareInvitationHandler = handler;
}

/** Single entry point for share invitations; does nothing fake when no receiver is registered. */
export function openShareInvitation(
  invitation: ShareInvitationLink,
  handler: ShareInvitationHandler | null = shareInvitationHandler,
): ShareInvitationDispatchResult {
  if (!handler) return { handled: false, reason: "no_handler" };
  void handler(invitation);
  return { handled: true };
}

function hasUnsafeControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeIdSegment(raw: string | undefined): string | null {
  if (!raw) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  if (!decoded || decoded === "." || decoded === "..") return null;
  // A slash is part of an id as in upstream: ids are only looked up, never used as paths.
  if (hasUnsafeControlChars(decoded)) {
    return null;
  }
  return decoded;
}

/** Strips query strings, fragments, and secrets so deep links are safe for logs and errors. */
export function redactDeepLinkForLog(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol === `${APP_SCHEME}:`) {
      if (url.hostname === "auth") return "ait://auth/callback?[redacted]";
      if (url.hostname === "share" || url.hostname === "invite") return "ait://share/invite#[redacted]";
      return `${url.protocol}//${url.hostname}${url.pathname}`;
    }
    if (url.pathname === "/dash/share-invite") {
      return `${url.origin}/dash/share-invite#[redacted]`;
    }
    return `${url.origin}${url.pathname}`;
  } catch {
    return "[invalid-url]";
  }
}

/** Builds a canonical `ait://h/<serverId>/agent/<agentId>` URL. */
export function buildAgentDeepLink(serverId: string, agentId: string): string {
  const s = serverId.trim();
  const a = agentId.trim();
  if (!s || !a) throw new Error("Agent deep links require a server ID and agent ID.");
  return `${APP_SCHEME}://h/${encodeURIComponent(s)}/agent/${encodeURIComponent(a)}`;
}

/** Builds a canonical `ait://h/<serverId>/workspace/<workspaceId>` URL. */
export function buildWorkspaceDeepLink(serverId: string, workspaceId: string): string {
  const s = serverId.trim();
  const w = workspaceId.trim();
  if (!s || !w) throw new Error("Workspace deep links require a server ID and workspace ID.");
  return `${APP_SCHEME}://h/${encodeURIComponent(s)}/workspace/${encodeURIComponent(w)}`;
}

function parseShareInvitationUrl(url: URL): ShareInvitationLink | null {
  // Upstream account center share invite: https://<center>/dash/share-invite#<token>
  if (
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password &&
    url.pathname === "/dash/share-invite"
  ) {
    const token = url.hash.startsWith("#") ? url.hash.slice(1).trim() : "";
    if (!token || hasUnsafeControlChars(token) || /\s/.test(token)) return null;
    if (url.protocol === "http:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      return null;
    }
    return {
      url: `${url.origin}/dash/share-invite#${token}`,
      origin: url.origin,
      token,
    };
  }
  // Custom scheme invite: ait://share/invite#<token> or ait://share/invite?token=<token>
  if (url.protocol === `${APP_SCHEME}:` && url.hostname === "share" && !url.username && !url.password && !url.port) {
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length !== 1 || segments[0] !== "invite") return null;
    const hashToken = url.hash.startsWith("#") ? url.hash.slice(1).trim() : "";
    const queryTokens = url.searchParams.getAll("token");
    if (queryTokens.length > 1) return null;
    const token = hashToken || (queryTokens[0]?.trim() ?? "");
    if (!token || hasUnsafeControlChars(token) || /\s/.test(token)) return null;
    return {
      url: `${APP_SCHEME}://share/invite#${token}`,
      origin: null,
      token,
    };
  }
  return null;
}

/** Validates and parses an untrusted deep link into a navigation-only route, or `null`. */
export function parseDeepLink(input: string): DeepLinkRoute | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_DEEP_LINK_LENGTH || hasUnsafeControlChars(input)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const invitation = parseShareInvitationUrl(url);
  if (invitation) {
    return { kind: "share_invitation", invitation };
  }

  if (url.protocol !== `${APP_SCHEME}:`) return null;
  if (url.username || url.password || url.port) return null;

  // Auth callback retains raw URL strictly for `Account.completeLogin` (which checks state & code).
  if (url.hostname === "auth" && url.pathname === "/callback" && !url.hash) {
    return { kind: "auth_callback", url: trimmed };
  }

  // Usage shortcut (matches upstream `ait://usage` / `ait://usage/`).
  if (url.hostname === "usage" && (url.pathname === "" || url.pathname === "/") && !url.search && !url.hash) {
    return { kind: "usage" };
  }

  // Host-scoped routes forbid query/hash so external links cannot inject extra commands.
  if (url.hostname === "h" && !url.search && !url.hash) {
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length !== 3) return null;
    const serverId = normalizeIdSegment(segments[0]);
    const kind = segments[1];
    const targetId = normalizeIdSegment(segments[2]);
    if (!serverId || !targetId) return null;
    if (kind === "agent") {
      return { kind: "agent", serverId, agentId: targetId };
    }
    if (kind === "workspace") {
      return { kind: "workspace", serverId, workspaceId: targetId };
    }
  }

  return null;
}

/** Extracts the first valid deep link from a launch or second-instance argv array. */
export function parseDeepLinkFromArgv(argv: readonly string[]): DeepLinkRoute | null {
  for (const arg of argv) {
    const parsed = parseDeepLink(arg);
    if (parsed) return parsed;
  }
  return null;
}

/**
 * Queues navigation links received before the UI is ready and dispatches them immediately once
 * ready (after upstream `AgentNavigationInbox`). Auth callbacks are not queued because
 * `Account.completeLogin` validates the pending login session directly.
 */
export class DeepLinkInbox {
  private ready = false;
  private readonly pending: DeepLinkRoute[] = [];
  private readonly maxPending: number;

  constructor(maxPending = 16) {
    this.maxPending = maxPending;
  }

  /** Accepts a route now if ready, or queues it for `markReady()`. Returns immediate routes. */
  receive(route: DeepLinkRoute): DeepLinkRoute | null {
    if (route.kind === "auth_callback") return route;
    if (this.ready) return route;
    if (this.pending.length >= this.maxPending) this.pending.shift();
    this.pending.push(route);
    return null;
  }

  /** Marks the UI ready and drains queued routes in arrival order. */
  markReady(): DeepLinkRoute[] {
    this.ready = true;
    const drained = this.pending.splice(0, this.pending.length);
    return drained;
  }

  /** Resets readiness (e.g., on window reload or tests). */
  reset(): void {
    this.ready = false;
    this.pending.length = 0;
  }
}

export interface DeepLinkRouterHandlers {
  readonly onAuthCallback: (url: string) => void;
  readonly onAgent: (serverId: string, agentId: string) => void;
  readonly onWorkspace: (serverId: string, workspaceId: string) => void;
  readonly onUsage: () => void;
  readonly onShareInvitation?: ShareInvitationHandler;
}

/** Routes a validated `DeepLinkRoute` strictly to navigation or the auth/share single entries. */
export function dispatchDeepLinkRoute(
  route: DeepLinkRoute,
  handlers: DeepLinkRouterHandlers,
): boolean {
  switch (route.kind) {
    case "auth_callback":
      handlers.onAuthCallback(route.url);
      return true;
    case "agent":
      handlers.onAgent(route.serverId, route.agentId);
      return true;
    case "workspace":
      handlers.onWorkspace(route.serverId, route.workspaceId);
      return true;
    case "usage":
      handlers.onUsage();
      return true;
    case "share_invitation":
      return openShareInvitation(route.invitation, handlers.onShareInvitation).handled;
  }
}
