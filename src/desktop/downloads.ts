// Single-file downloads from a Host via `fs.file.download_token.request` and `downloadArtifact`.
// Enforces path-traversal sanitization, progress tracking, cancellation, no automatic retries on
// disconnect/timeout (marks result `unknown`), and zero token leakage into state or logs.
// Note: upstream protocol only supports single-file downloads (no directory archive endpoint).

import { context, signal } from "nsh";

export type FileDownloadStatus =
  | "downloading"
  | "complete"
  | "cancelled"
  | "unknown"
  | "error";

export interface FileDownloadProgress {
  readonly bytesWritten: number;
  readonly totalBytes: number;
  /** 0 to 1. */
  readonly percent: number;
  /** Bytes a second since the start, and the seconds left at that rate. */
  readonly speed: number;
  readonly eta: number;
}

export interface FileDownloadEntry {
  readonly id: string;
  readonly serverId: string;
  readonly fileName: string;
  readonly status: FileDownloadStatus;
  readonly savedPath?: string;
  readonly size?: number;
  readonly progress?: FileDownloadProgress;
  readonly message?: string;
  readonly startedAt: number;
}

export interface FileDownloadRequest {
  readonly serverId: string;
  readonly cwd: string;
  readonly path: string;
  readonly fileName?: string;
  readonly downloadId?: string;
}

export interface FileDownloadPort {
  downloads(): readonly FileDownloadEntry[];
  downloadFile(request: FileDownloadRequest): Promise<FileDownloadEntry>;
  cancelDownload(downloadId: string): void;
  dismissDownload(downloadId: string): void;
}

/** `ait-client-core` stops a download at this size (its timeline export limit). */
export const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;

/** Strips separators, drive colons, traversal names and control chars from a file name. */
export function sanitizeDownloadFileName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "download";
  // Keep only the basename even if a remote host returns a nested path.
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  let cleaned = "";
  for (let i = 0; i < base.length; i += 1) {
    const ch = base[i]!;
    const code = base.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      ch === "/" ||
      ch === "\\" ||
      ch === ":" ||
      ch === "*" ||
      ch === "?" ||
      ch === '"' ||
      ch === "<" ||
      ch === ">" ||
      ch === "|"
    ) {
      cleaned += "_";
    } else {
      cleaned += ch;
    }
  }
  const normalized = cleaned.trim();
  if (!normalized || normalized === "." || normalized === "..") return "download";
  return normalized;
}

/** Rejects empty or path-escaping workspace-relative file paths before sending a request. */
export function isSafeRelativeFilePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0")) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) return false;
  // Reject Windows drive prefixes such as `C:\foo`.
  if (/^[a-zA-Z]:/.test(trimmed)) return false;
  const segments = trimmed.split(/[/\\]+/);
  return segments.every((segment) => segment.length > 0 && segment !== ".." && segment !== ".");
}

/** Removes any token or query parameter before exposing an error message to UI or logs. */
export function sanitizeDownloadError(error: unknown, secretToken?: string | null): string {
  let message = error instanceof Error ? error.message : String(error);
  if (secretToken && secretToken.length > 0) {
    message = message.split(secretToken).join("[redacted]");
  }
  message = message.replace(/token=[^&\s]+/gi, "token=[redacted]");
  return message;
}

/** True when a failure indicates disconnect/timeout where the outcome is unknown (no retry). */
export function isUnknownOutcomeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string") {
    if (
      code === "core_offline" ||
      code === "core_connection_lost" ||
      code === "core_timeout" ||
      code === "offline" ||
      code === "timeout" ||
      code === "disconnected"
    ) {
      return true;
    }
  }
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes("timeout") || msg.includes("timed out") || msg.includes("disconnect") || msg.includes("not connected");
}

function isCancelledError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { code?: unknown }).code === "core_cancelled";
}

export interface FileDownloadCoreDeps {
  requestDownloadToken(
    serverId: string,
    params: { readonly cwd: string; readonly path: string },
  ): Promise<{
    readonly token: string | null;
    readonly fileName: string | null;
    readonly size: number | null;
    readonly error: string | null;
  }>;
  downloadArtifact(
    serverId: string,
    downloadId: string,
    token: string,
    fileName: string,
    expectedSize: number,
    onProgress: (progress: { readonly done: number; readonly total: number }) => void,
  ): Promise<{ readonly path: string; readonly size: number }>;
  cancelArtifact(serverId: string, downloadId: string): void;
}

let seq = 0;

/** Creates a reactive `FileDownloadPort` without any automatic retry on disconnect or timeout. */
export function createFileDownloadPortFromDeps(deps: FileDownloadCoreDeps): FileDownloadPort {
  const entriesSig = signal<readonly FileDownloadEntry[]>([]);
  const cancelledIds = new Set<string>();
  const serverByDownload = new Map<string, string>();

  const update = (id: string, patch: Partial<FileDownloadEntry>) => {
    entriesSig.update((list) =>
      list.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    );
  };

  const get = (id: string): FileDownloadEntry | undefined =>
    entriesSig().find((entry) => entry.id === id);

  return {
    downloads: () => entriesSig(),

    async downloadFile(request) {
      const id = request.downloadId ?? `dl-${Date.now().toString(36)}-${++seq}`;
      const requestedName = sanitizeDownloadFileName(
        request.fileName ?? request.path.split(/[/\\]/).pop() ?? "download",
      );
      const initial: FileDownloadEntry = {
        id,
        serverId: request.serverId,
        fileName: requestedName,
        status: "downloading",
        startedAt: Date.now(),
      };
      entriesSig.update((list) => [initial, ...list]);
      serverByDownload.set(id, request.serverId);

      if (!request.cwd.trim() || !isSafeRelativeFilePath(request.path)) {
        const failed: FileDownloadEntry = {
          ...initial,
          status: "error",
          message: "Invalid file path.",
        };
        update(id, failed);
        serverByDownload.delete(id);
        return failed;
      }

      let token: string | null = null;
      try {
        // Request a single-use token once; never auto-retry on disconnect or timeout.
        const answer = await deps.requestDownloadToken(request.serverId, {
          cwd: request.cwd,
          path: request.path,
        });
        if (cancelledIds.has(id)) {
          const cancelled: FileDownloadEntry = {
            ...initial,
            status: "cancelled",
            message: "Download cancelled.",
          };
          update(id, cancelled);
          return cancelled;
        }
        if (answer.error || !answer.token) {
          throw new Error(answer.error ?? "The Host did not return a download token.");
        }
        token = answer.token;
        if ((answer.size ?? 0) > MAX_DOWNLOAD_BYTES) {
          throw new Error("Files over 16 MB cannot be downloaded yet.");
        }
        const safeName = sanitizeDownloadFileName(answer.fileName ?? requestedName);
        update(id, { fileName: safeName });

        const saved = await deps.downloadArtifact(
          request.serverId,
          id,
          token,
          safeName,
          answer.size ?? 0,
          (progress) => {
            const total = progress.total > 0 ? progress.total : progress.done;
            const seconds = Math.max(0.001, (Date.now() - initial.startedAt) / 1000);
            const speed = progress.done / seconds;
            update(id, {
              progress: {
                speed,
                eta: speed > 0 ? Math.max(0, total - progress.done) / speed : 0,
                bytesWritten: progress.done,
                totalBytes: total,
                percent: total > 0 ? Math.min(1, progress.done / total) : 0,
              },
            });
          },
        );
        const done: FileDownloadEntry = {
          ...(get(id) ?? initial),
          fileName: safeName,
          status: "complete",
          savedPath: saved.path,
          size: saved.size,
        };
        update(id, done);
        return done;
      } catch (error) {
        if (cancelledIds.has(id) || isCancelledError(error)) {
          const cancelled: FileDownloadEntry = {
            ...(get(id) ?? initial),
            status: "cancelled",
            message: "Download cancelled.",
          };
          update(id, cancelled);
          return cancelled;
        }
        const unknown = isUnknownOutcomeError(error);
        const safeMessage = unknown
          ? "Connection lost or timed out; download outcome is unknown. Check your downloads folder before retrying."
          : (error as { code?: unknown }).code === "core_unsupported"
            ? "Downloads need a direct connection to this Host."
            : sanitizeDownloadError(error, token);
        const failed: FileDownloadEntry = {
          ...(get(id) ?? initial),
          status: unknown ? "unknown" : "error",
          message: safeMessage,
        };
        update(id, failed);
        return failed;
      } finally {
        cancelledIds.delete(id);
        serverByDownload.delete(id);
      }
    },

    cancelDownload(downloadId) {
      cancelledIds.add(downloadId);
      const serverId = serverByDownload.get(downloadId);
      if (serverId) deps.cancelArtifact(serverId, downloadId);
      const current = get(downloadId);
      if (current?.status === "downloading") {
        update(downloadId, { status: "cancelled", message: "Download cancelled." });
      }
    },

    dismissDownload(downloadId) {
      entriesSig.update((list) => list.filter((entry) => entry.id !== downloadId));
    },
  };
}

export const FileDownloadPortContext = context<FileDownloadPort | undefined>(undefined);
