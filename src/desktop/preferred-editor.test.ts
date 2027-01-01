import { describe, expect, test } from "nsh/test";

import type { EditorTargetInfo } from "./opener";
import { resolvePreferredTarget } from "./preferred-editor";

const targets = [
  { id: "vscode", label: "VS Code", kind: "editor" },
  { id: "explorer", label: "Files", kind: "file-manager" },
] as unknown as EditorTargetInfo[];

describe("preferred editor", () => {
  test("keeps an installed choice and falls back to the first target", () => {
    expect(resolvePreferredTarget(targets, "explorer")?.id).toBe("explorer");
    expect(resolvePreferredTarget(targets, "zed")?.id).toBe("vscode");
    expect(resolvePreferredTarget([], "zed")).toBe(undefined);
  });
});
