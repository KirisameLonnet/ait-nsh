import { describe, expect, test } from "nsh/test";

import {
  formatImportDirectory,
  hasMoreImportSessions,
  IMPORT_INITIAL_LIMIT,
  nextImportPageLimit,
  resolveImportEmptyMessage,
  resolveImportTarget,
} from "./import-model";

describe("import session model", () => {
  test("advances page limits from 15 to 45 to 90 to 200", () => {
    expect(nextImportPageLimit(IMPORT_INITIAL_LIMIT)).toBe(45);
    expect(nextImportPageLimit(45)).toBe(90);
    expect(nextImportPageLimit(90)).toBe(200);
    expect(nextImportPageLimit(200)).toBe(200);
    expect(hasMoreImportSessions(15, 15)).toBe(true);
    expect(hasMoreImportSessions(14, 15)).toBe(false);
    expect(hasMoreImportSessions(200, 200)).toBe(false);
  });

  test("resolves scoped vs cross-workspace import targets under Show all", () => {
    expect(
      resolveImportTarget({
        entryCwd: "/work/repo",
        workspaceCwd: "/work/repo/",
        workspaceId: "w1",
        isScopedListing: false,
      }),
    ).toEqual({ workspaceId: "w1", crossWorkspace: false });

    expect(
      resolveImportTarget({
        entryCwd: "/work/other",
        workspaceCwd: "/work/repo",
        workspaceId: "w1",
        isScopedListing: false,
      }),
    ).toEqual({ crossWorkspace: true });

    expect(
      resolveImportTarget({
        entryCwd: "/real/symlink/repo",
        workspaceCwd: "/work/repo",
        workspaceId: "w1",
        isScopedListing: true,
      }),
    ).toEqual({ workspaceId: "w1", crossWorkspace: false });
  });

  test("formats directory under known project roots and picks specific empty messages", () => {
    const projects = [
      { name: "ait-nsh", rootPath: "/work/ait-nsh" },
      { name: "nested", rootPath: "/work/ait-nsh/packages/ui" },
    ];
    expect(formatImportDirectory("/work/ait-nsh/worktrees/lists", projects)).toBe(
      "ait-nsh · worktrees/lists",
    );
    expect(formatImportDirectory("/work/ait-nsh", projects)).toBe("ait-nsh");
    expect(formatImportDirectory("/tmp/other", projects)).toBe("/tmp/other");

    expect(
      resolveImportEmptyMessage({
        hostOnline: false,
        hasImportableProviders: true,
        query: "",
        filteredAlreadyImportedCount: 0,
      }),
    ).toBe("Connect to a host to import sessions.");
    expect(
      resolveImportEmptyMessage({
        hostOnline: true,
        hasImportableProviders: true,
        query: "",
        filteredAlreadyImportedCount: 3,
      }),
    ).toBe("All recent sessions are already imported.");
    expect(
      resolveImportEmptyMessage({
        hostOnline: true,
        hasImportableProviders: true,
        query: "",
        selectedProviderLabel: "Codex",
        filteredAlreadyImportedCount: 0,
      }),
    ).toBe("No Codex sessions found.");
  });
});
