// Open-project routing from CLI arguments and file-manager launches
// (1:1 with upstream open-project-routing.ts and pending-open-project-store.ts).

const OPEN_PROJECT_FLAG = "--open-project";
const IGNORED_ARG_PREFIXES = ["-psn_", "--no-sandbox"];

function isAbsolutePath(candidate: string): boolean {
  return candidate.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(candidate);
}

function isExistingDirectoryAbsolutePath(
  candidate: string,
  checkDirectory: (path: string) => boolean,
): boolean {
  if (!candidate || !isAbsolutePath(candidate) || candidate.includes("\0")) {
    return false;
  }
  return checkDirectory(candidate);
}

/**
 * Extracts a project directory path from launch or `secondInstance` arguments.
 * `args` excludes the program executable itself (as returned by `Application.launch().args`).
 */
export function parseOpenProjectPathFromArgs(
  args: readonly string[],
  checkDirectory: (path: string) => boolean,
): string | null {
  const effectiveArgs = args.filter(
    (arg) => !IGNORED_ARG_PREFIXES.some((prefix) => arg.startsWith(prefix)),
  );

  const positional = effectiveArgs.find(
    (arg) => !arg.startsWith("-") && isExistingDirectoryAbsolutePath(arg, checkDirectory),
  );
  if (positional) return positional;

  const flagIndex = effectiveArgs.indexOf(OPEN_PROJECT_FLAG);
  if (flagIndex === -1) return null;

  const flagged = effectiveArgs[flagIndex + 1];
  return flagged && isExistingDirectoryAbsolutePath(flagged, checkDirectory) ? flagged : null;
}

/** Picks the first valid existing directory from an `Application.on("openFiles")` event. */
export function parseOpenProjectPathFromFiles(
  paths: readonly string[],
  checkDirectory: (path: string) => boolean,
): string | null {
  for (const path of paths) {
    if (isExistingDirectoryAbsolutePath(path, checkDirectory)) return path;
  }
  return null;
}

/** Per-window pending open-project queue matching upstream `PendingOpenProjectStore`. */
export class PendingOpenProjectStore {
  private readonly pendingByWindow = new Map<string, string>();

  set(windowId: string, projectPath: string | null | undefined): void {
    const normalized = typeof projectPath === "string" ? projectPath.trim() : "";
    if (!normalized) {
      this.pendingByWindow.delete(windowId);
      return;
    }
    this.pendingByWindow.set(windowId, normalized);
  }

  take(windowId: string): string | null {
    const value = this.pendingByWindow.get(windowId) ?? null;
    this.pendingByWindow.delete(windowId);
    return value;
  }

  delete(windowId: string): void {
    this.pendingByWindow.delete(windowId);
  }
}
