// Boundary adapter for enumerating installed desktop system fonts via `ait-desktop-host`.

import { DesktopHost, type SystemFontInfo } from "ait-desktop-host";
import { platform } from "nsh";

export type { SystemFontInfo };

let cachedFonts: readonly SystemFontInfo[] | null = null;
let testOverride: readonly SystemFontInfo[] | null = null;

/**
 * Returns installed system fonts on desktop platforms (cached for the session).
 * Returns an empty list where the platform cannot enumerate system fonts.
 */
export function listInstalledSystemFonts(): readonly SystemFontInfo[] {
  if (testOverride !== null) return testOverride;
  if (cachedFonts !== null) return cachedFonts;
  if (!platform.desktop) {
    cachedFonts = [];
    return cachedFonts;
  }
  try {
    const raw = DesktopHost.listSystemFonts();
    cachedFonts = Array.isArray(raw) ? raw : [];
  } catch {
    cachedFonts = [];
  }
  return cachedFonts;
}

/** Filters installed fonts to monospace faces when any are tagged; otherwise returns all installed fonts. */
export function listInstalledMonoFonts(
  fonts: readonly SystemFontInfo[] = listInstalledSystemFonts(),
): readonly SystemFontInfo[] {
  const mono = fonts.filter((font) => font.monospace);
  return mono.length > 0 ? mono : fonts;
}

/** Test-only override for deterministic font list & missing-font validation tests. */
export function setInstalledSystemFontsForTest(
  fonts: readonly SystemFontInfo[] | null,
): void {
  testOverride = fonts;
  if (fonts === null) {
    cachedFonts = null;
  }
}
