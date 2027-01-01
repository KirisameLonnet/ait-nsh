import { describe, expect, test } from "nsh/test";

import { unsupportedDesktopOpener } from "./opener";

describe("desktop opener", () => {
  test("unsupported port reports unavailable and never throws on probe", () => {
    expect(unsupportedDesktopOpener.isSupported()).toBe(false);
    expect(unsupportedDesktopOpener.listTargets()).toEqual([]);
    expect(unsupportedDesktopOpener.checkDirectory("/tmp")).toBe(false);
    expect(() =>
      unsupportedDesktopOpener.openEditor({
        editorId: "vscode",
        workspacePath: "/tmp",
        filePath: null,
        line: null,
        column: null,
      }),
    ).toThrow("not supported");
    expect(() => unsupportedDesktopOpener.revealInFileManager("/tmp")).toThrow("not supported");
    expect(() => unsupportedDesktopOpener.openWithDefault("/tmp")).toThrow("not supported");
  });
});
