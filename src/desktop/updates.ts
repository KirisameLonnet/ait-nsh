// Update check helpers wrapping `nsh/updater`.
// When `nsh.json` declares no `"updater"` source, `shellInfo().version` is `null`;
// report `"unconfigured"` instead of claiming the client is up to date.

import { type AppUpdate, checkForUpdate, shellInfo } from "nsh/updater";

export type DesktopUpdateCheckResult =
  | {
      readonly status: "available";
      readonly version: string;
      readonly message: string;
      readonly update: AppUpdate;
    }
  | { readonly status: "up-to-date"; readonly message: string }
  | { readonly status: "unconfigured"; readonly message: string }
  | { readonly status: "unavailable"; readonly message: string }
  | { readonly status: "error"; readonly message: string };

export interface DesktopUpdateDeps {
  readonly shellInfo?: () => { readonly version?: string | null; readonly build?: number | null };
  readonly checkForUpdate?: (options: { readonly channel: "stable" | "beta" }) => Promise<AppUpdate | null>;
  readonly development?: boolean;
}

/** Returns whether this build has an update source configured in `nsh.json`. */
export function hasConfiguredUpdater(
  readShellInfo: () => { readonly version?: string | null } = shellInfo,
): boolean {
  try {
    return readShellInfo().version != null;
  } catch {
    return false;
  }
}

/** Checks for updates without fabricating "up to date" when no update source is configured. */
export async function checkDesktopUpdate(
  channel: "stable" | "beta",
  deps?: DesktopUpdateDeps,
): Promise<DesktopUpdateCheckResult> {
  if (deps?.development) {
    return {
      status: "unavailable",
      message: "Update checks are unavailable in development builds.",
    };
  }
  const readInfo = deps?.shellInfo ?? shellInfo;
  if (!hasConfiguredUpdater(readInfo)) {
    return {
      status: "unconfigured",
      message: "No update source is configured for this build.",
    };
  }
  const checker = deps?.checkForUpdate ?? checkForUpdate;
  try {
    const update = await checker({ channel });
    if (update) {
      return {
        status: "available",
        version: update.version,
        message: update.canInstall
          ? `Update v${update.version} is available.`
          : `Update v${update.version} is available for manual download.`,
        update,
      };
    }
    return {
      status: "up-to-date",
      message: "You are on the latest version.",
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
