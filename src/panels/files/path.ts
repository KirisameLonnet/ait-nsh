// Pure helpers for workspace-relative POSIX paths shared by the workbench panels.

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** Parent directory of a relative path; `""` is the workspace root. */
export function dirName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const at = trimmed.lastIndexOf("/");
  return at < 0 ? "" : trimmed.slice(0, at);
}

export function joinPath(dir: string, name: string): string {
  const head = dir.replace(/\/+$/, "");
  return head ? `${head}/${name}` : name;
}

export function extensionOf(path: string): string {
  const name = baseName(path);
  const at = name.lastIndexOf(".");
  return at <= 0 ? "" : name.slice(at + 1).toLowerCase();
}

export type FileKind = "image" | "markdown" | "html" | "pdf" | "text";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg"]);

export function fileKindOf(path: string): FileKind {
  const ext = extensionOf(path);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "pdf") return "pdf";
  return "text";
}

/** Short language label for toolbars; the editor itself resolves highlighting from the file name. */
export function languageLabel(path: string): string {
  const ext = extensionOf(path);
  return ext ? ext.toUpperCase() : "Text";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const CONNECTION_ERROR_CODES = new Set([
  "core_connection_lost",
  "core_offline",
  "core_timeout",
]);

const CONNECTION_ERROR_PATTERNS: readonly RegExp[] = [
  /daemon connection closed/i,
  /hub session\b.*\b(?:closed|not accepted|could not be opened|redirect failed|unexpected|full)/i,
  /\b(?:connection closed|connection lost|connection refused|socket closed|broken pipe|econnreset|econnrefused|not connected|host offline|host temporarily unreachable)\b/i,
];

/** Whether `error` represents a transient host/daemon transport disconnection. */
export function isConnectionError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) return true;
  }
  const msg = errorMessage(error);
  return CONNECTION_ERROR_PATTERNS.some((pattern) => pattern.test(msg));
}

export interface HumanizedPanelError {
  /** Short, user-facing status message (e.g. `"Reconnecting…"`). */
  readonly summary: string;
  /** Technical reason for hover tooltips when `summary` replaces raw transport text. */
  readonly detail?: string;
  readonly isConnectionIssue: boolean;
}

/**
 * Formats an error for workspace content panels: hides raw WebSocket/Hub disconnect text
 * behind a calm `"Reconnecting…"` message while keeping the full technical detail for tooltips.
 */
export function formatPanelError(error: unknown): HumanizedPanelError {
  const raw = errorMessage(error).trim();
  if (isConnectionError(error)) {
    return {
      summary: "Reconnecting…",
      detail: raw || undefined,
      isConnectionIssue: true,
    };
  }
  return {
    summary: raw || "Something went wrong",
    isConnectionIssue: false,
  };
}
