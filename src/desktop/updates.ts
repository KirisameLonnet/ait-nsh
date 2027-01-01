// Whether `nsh.json` declares an `"updater"` source. Without one `shellInfo().version` is `null`,
// and the About page says so instead of claiming the client is up to date.

import { shellInfo } from "nsh/updater";

export function hasConfiguredUpdater(
  readShellInfo: () => { readonly version?: string | null } = shellInfo,
): boolean {
  try {
    return readShellInfo().version != null;
  } catch {
    return false;
  }
}
