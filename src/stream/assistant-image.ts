// Source resolution and base64 encoding for images inside assistant Markdown replies.
// Mirrors upstream `vendor/ait/apps/mobile/src/assistant-image/assistant-image-source.ts`.

export type AssistantImageSource =
  | { readonly kind: "direct"; readonly uri: string }
  | { readonly kind: "file_rpc"; readonly cwd: string; readonly path: string };

/** Converts a `file://` URL to a local filesystem path when applicable. */
export function localFileSourceToPath(raw: string): string {
  const trimmed = raw.trim();
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  let path = trimmed.slice("file://".length);
  if (path.startsWith("localhost/")) path = path.slice("localhost".length);
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep raw path when percent-encoding is malformed.
  }
  // Windows drive URL: file:///C:/foo -> C:/foo
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  return path;
}

/** Maximum inline `data:image/...` URI character length (matches upstream 32 MiB base64 budget). */
export const MAX_IMAGE_DATA_URI_CHARS = 32 * 1024 * 1024 + 128;

/** Resolves an image `src` against the agent's workspace directory. */
export function resolveAssistantImageSource(
  rawSource: string,
  workspaceRoot?: string,
): AssistantImageSource | null {
  const source = rawSource.trim();
  if (!source) return null;

  if (/^data:image\//i.test(source)) {
    if (source.length > MAX_IMAGE_DATA_URI_CHARS) return null;
    return { kind: "direct", uri: source };
  }
  if (/^(https?:|blob:)/i.test(source)) {
    return { kind: "direct", uri: source };
  }
  // Reject non-image data: or unsafe script schemes.
  if (/^(javascript:|vbscript:|data:)/i.test(source)) {
    return null;
  }

  const normalized = localFileSourceToPath(source);
  if (!normalized) return null;

  if (normalized === "~" || normalized.startsWith("~/") || normalized.startsWith("~\\")) {
    if (normalized === "~") return null;
    return { kind: "file_rpc", cwd: "~", path: normalized };
  }

  const isAbsolute = normalized.startsWith("/") || /^[A-Za-z]:[\\/]/.test(normalized);
  const root = workspaceRoot?.trim() ?? "";

  if (isAbsolute) {
    // If inside the workspace root, keep workspace root as cwd for clean relative reads;
    // otherwise pass the parent directory as cwd and filename as path.
    if (root && normalized.startsWith(root.endsWith("/") ? root : `${root}/`)) {
      const rel = normalized.slice(root.endsWith("/") ? root.length : root.length + 1);
      if (!rel) return null;
      return { kind: "file_rpc", cwd: root, path: rel };
    }
    const lastSlash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
    if (lastSlash < 0) return null;
    const cwd = lastSlash === 0 ? "/" : normalized.slice(0, lastSlash);
    const file = normalized.slice(lastSlash + 1);
    if (!file) return null;
    return { kind: "file_rpc", cwd, path: file };
  }

  if (!root) return null;
  const cleanRel = normalized.replace(/^\.\//, "");
  // Reject path traversal escaping the workspace root.
  if (cleanRel.split(/[\\/]/).includes("..")) return null;
  return { kind: "file_rpc", cwd: root, path: cleanRel };
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encodes raw bytes into a standard base64 string without relying on Node `Buffer` or `btoa`. */
export function encodeBytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < len ? bytes[i + 1]! : 0;
    const c = i + 2 < len ? bytes[i + 2]! : 0;
    const triplet = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triplet >> 18) & 0x3f];
    out += BASE64_CHARS[(triplet >> 12) & 0x3f];
    out += i + 1 < len ? BASE64_CHARS[(triplet >> 6) & 0x3f] : "=";
    out += i + 2 < len ? BASE64_CHARS[triplet & 0x3f] : "=";
  }
  return out;
}

/** Builds a `data:` URI from raw image bytes and MIME type. */
export function toImageDataUri(bytes: Uint8Array, mimeType: string): string {
  const safeMime = mimeType.toLowerCase().startsWith("image/") ? mimeType : "image/png";
  return `data:${safeMime};base64,${encodeBytesToBase64(bytes)}`;
}

const MAX_CACHE_ENTRIES = 48;
const dataUriCache = new Map<string, string>();

/** Reads and promotes a cached Host image `data:` URI. */
export function getCachedImageDataUri(key: string): string | undefined {
  const hit = dataUriCache.get(key);
  if (!hit) return undefined;
  dataUriCache.delete(key);
  dataUriCache.set(key, hit);
  return hit;
}

/** Stores a Host image `data:` URI in the bounded LRU cache. */
export function setCachedImageDataUri(key: string, uri: string): void {
  dataUriCache.delete(key);
  dataUriCache.set(key, uri);
  if (dataUriCache.size > MAX_CACHE_ENTRIES) {
    const oldest = dataUriCache.keys().next().value;
    if (oldest !== undefined) dataUriCache.delete(oldest);
  }
}

/** Evicts a single cached Host image `data:` URI (for example before retrying). */
export function deleteCachedImageDataUri(key: string): void {
  dataUriCache.delete(key);
}

/** Clears all cached Host image `data:` URIs. */
export function clearCachedImageDataUris(): void {
  dataUriCache.clear();
}
