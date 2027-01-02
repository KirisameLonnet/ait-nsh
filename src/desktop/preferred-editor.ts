// The editor the header button and the file tree open, after upstream `use-preferred-editor.ts`:
// the stored choice while it is installed, else the first target found.

import { signal, Storage } from "nsh";

import type { DesktopOpenerPort, EditorTargetInfo } from "./opener";

const STORAGE_KEY = "ait.preferredEditor";

const stored = signal<string | null>(null);
let loaded = false;

export function resolvePreferredTarget(
  targets: readonly EditorTargetInfo[],
  choice: string | null,
): EditorTargetInfo | undefined {
  return targets.find((target) => target.id === choice) ?? targets[0];
}

export function preferredEditorId(): string | null {
  if (!loaded) {
    loaded = true;
    void Storage.getItem(STORAGE_KEY).then(
      (value) => stored.set(value),
      () => {},
    );
  }
  return stored();
}

export function setPreferredEditorId(id: string): void {
  stored.set(id);
  void Storage.setItem(STORAGE_KEY, id).catch((error: unknown) => console.warn(String(error)));
}

/** Throws with the opener's message when the program cannot be started. */
export function openInTarget(
  opener: DesktopOpenerPort,
  editorId: string,
  workspacePath: string,
  filePath: string | null = null,
): void {
  opener.openEditor({ editorId, workspacePath, filePath, line: null, column: null });
}
