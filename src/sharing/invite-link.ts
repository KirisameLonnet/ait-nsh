// Pure ADR-316 share invitation deep-link normalization and validation helpers.
// Kept free of `nsh` and runtime imports so both views and Node wire checks can reuse them.
// Security: only accepts `https:` URLs on the exact same origin as the signed-in center.

export const INVITE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

/** Normalizes a center base URL for equality checks (strips trailing slashes). */
export function normalizeCenterUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/**
 * Validates a share invitation deep link against the currently signed-in center URL.
 * Accepts ONLY `https:` links whose origin matches `currentCenterUrl`, pathname is
 * `/dash/share-invite`, and fragment is a 64-character lowercase hex token.
 */
export function parseInvitationInput(
  raw: string,
  currentCenterUrl?: string | null,
): {
  readonly url: string;
  readonly host: string;
  readonly tokenPrefix: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed || !currentCenterUrl) return null;
  let center: URL;
  try {
    center = new URL(currentCenterUrl);
  } catch {
    return null;
  }
  if (center.protocol !== "https:") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.origin !== center.origin) return null;
    if (parsed.pathname !== "/dash/share-invite") return null;
    const token = parsed.hash.replace(/^#/, "");
    if (!INVITE_TOKEN_PATTERN.test(token)) return null;
    return { url: parsed.href, host: parsed.host, tokenPrefix: token.slice(0, 8) };
  } catch {
    return null;
  }
}
