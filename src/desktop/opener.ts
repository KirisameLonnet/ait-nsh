// External editor discovery and file-manager actions backed by `ait-desktop-host`.
// On unsupported platforms (iOS/Android/Web) `isSupported()` is false so views hide these actions.

import { DesktopHost, type EditorTargetInfo, type OpenEditorRequest } from "ait-desktop-host";
import { context } from "nsh";

export type { EditorTargetInfo, OpenEditorRequest };

export interface DesktopOpenerPort {
  isSupported(): boolean;
  listTargets(): readonly EditorTargetInfo[];
  openEditor(request: OpenEditorRequest): void;
  revealInFileManager(path: string): void;
  openWithDefault(path: string): void;
  checkDirectory(path: string): boolean;
}

/** Real native opener backed by `ait-desktop-host` (uses argv arrays, never shell strings). */
export function createDesktopOpenerPort(): DesktopOpenerPort {
  const host = DesktopHost as unknown as {
    supportsDesktopOpener?: () => boolean;
    listEditorTargets?: () => EditorTargetInfo[];
    openEditorTarget?: (request: OpenEditorRequest) => void;
    revealInFileManager?: (path: string) => void;
    openWithDefault?: (path: string) => void;
    checkDirectory?: (path: string) => boolean;
  };
  const supported = () => {
    try {
      return host.supportsDesktopOpener?.() === true;
    } catch {
      return false;
    }
  };
  return {
    isSupported: supported,
    listTargets() {
      if (!supported() || !host.listEditorTargets) return [];
      try {
        return host.listEditorTargets();
      } catch {
        return [];
      }
    },
    openEditor(request) {
      if (!supported() || !host.openEditorTarget) {
        throw new Error("External editors are not supported on this platform.");
      }
      host.openEditorTarget(request);
    },
    revealInFileManager(path) {
      if (!supported() || !host.revealInFileManager) {
        throw new Error("Revealing files is not supported on this platform.");
      }
      host.revealInFileManager(path);
    },
    openWithDefault(path) {
      if (!supported() || !host.openWithDefault) {
        throw new Error("Opening with the default app is not supported on this platform.");
      }
      host.openWithDefault(path);
    },
    checkDirectory(path) {
      if (!supported() || !host.checkDirectory) return false;
      try {
        return host.checkDirectory(path) === true;
      } catch {
        return false;
      }
    },
  };
}

/** Default no-op port when no opener is provided (e.g. unit tests or non-desktop targets). */
export const unsupportedDesktopOpener: DesktopOpenerPort = {
  isSupported: () => false,
  listTargets: () => [],
  openEditor() {
    throw new Error("External editors are not supported on this platform.");
  },
  revealInFileManager() {
    throw new Error("Revealing files is not supported on this platform.");
  },
  openWithDefault() {
    throw new Error("Opening with the default app is not supported on this platform.");
  },
  checkDirectory: () => false,
};

export const DesktopOpenerContext = context<DesktopOpenerPort>(unsupportedDesktopOpener);
