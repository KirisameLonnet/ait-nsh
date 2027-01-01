import { describe, expect, test } from "nsh/test";

import type { SidebarDisplayPrefs, WorkspaceDescriptor } from "@/contracts";

import { archiveWarning, buildSections, flattenSections, matchesFilters } from "./model";

const prefs: SidebarDisplayPrefs = {
  groupMode: "status",
  titleSource: "title",
  showBranch: true,
  showProject: true,
  showHost: false,
  showPr: true,
  showChecks: true,
  showServices: true,
  showLabels: true,
  hostFilterId: "all",
  projectFilterId: "all",
  labelFilterIds: [],
  includeUnlabelled: true,
};

const workspace = (
  id: string,
  over: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor => ({
  id,
  serverId: "host",
  projectId: "project",
  projectName: "project",
  title: id,
  path: `/tmp/${id}`,
  isolation: "worktree",
  status: "done",
  unread: false,
  pinned: false,
  updatedAt: 0,
  labelIds: [],
  ...over,
});

describe("workspace tree rules", () => {
  test("pinned comes first, then statuses by urgency", () => {
    const sections = buildSections(
      [
        workspace("finished"),
        workspace("working", { status: "running" }),
        workspace("review", { status: "attention" }),
        workspace("broken", { status: "failed" }),
        workspace("asking", { status: "needs_input" }),
        workspace("kept", { pinned: true, status: "needs_input" }),
        workspace("gone", { archived: true }),
      ],
      [],
      prefs,
    );
    expect(sections.map((s) => s.key)).toEqual([
      "pinned",
      "status:needs_input",
      "status:failed",
      "status:attention",
      "status:running",
      "status:done",
    ]);
  });

  test("a collapsed section hides its rows and reports running over ready to review", () => {
    const sections = buildSections(
      [workspace("a", { status: "attention" }), workspace("b", { status: "running" })],
      [],
      { ...prefs, groupMode: "project" },
    );
    const rows = flattenSections(sections, new Set([sections[0]!.key]));
    expect(rows.length).toBe(1);
    const header = rows[0]!;
    expect(header.type === "section" ? header.badge : null).toBe("running");
  });

  test("label filters and the unlabelled switch are independent", () => {
    const plain = workspace("plain");
    const tagged = workspace("tagged", { labelIds: ["x"] });
    const only = { ...prefs, labelFilterIds: ["y"] };
    expect(matchesFilters(plain, only)).toBe(true);
    expect(matchesFilters(tagged, only)).toBe(false);
    expect(matchesFilters(plain, { ...prefs, includeUnlabelled: false })).toBe(false);
  });

  test("archiving warns only when work could be lost", () => {
    const stats = {
      additions: 1,
      deletions: 0,
      filesChanged: 2,
      isDirty: true,
      aheadOfOrigin: 1,
      behindOrigin: 0,
    };
    expect(archiveWarning(workspace("a", { diffStats: stats }))).toBe(
      "This workspace has 2 files with uncommitted changes and 1 unpushed commit.",
    );
    expect(
      archiveWarning(
        workspace("b", { diffStats: { ...stats, isDirty: false, additions: 0, deletions: 0, aheadOfOrigin: 0 } }),
      ),
    ).toBe(null);
    expect(
      archiveWarning(
        workspace("c", {
          diffStats: { additions: 3, deletions: 1, filesChanged: 0, isDirty: true, aheadOfOrigin: 0, behindOrigin: 0 },
        }),
      ),
    ).toBe("This workspace has uncommitted changes (3 added lines, 1 deleted line).");
    expect(
      archiveWarning(
        workspace("super", {
          isolation: "super-workspace",
          members: [
            { projectId: "p1", name: "alpha", branch: "main" },
            { projectId: "p2", name: "beta", branch: "main" },
          ],
        }),
      ),
    ).toContain("alpha, beta");
    expect(
      archiveWarning(
        workspace("iso", { isolatedSourceDirectory: "/tmp/orig" }),
      ),
    ).toContain("/tmp/orig");
  });
});
