import { describe, expect, test } from "nsh/test";

import type { ProjectDescriptor, SidebarDisplayPrefs, WorkspaceDescriptor } from "@/contracts";

import {
  archiveWarning,
  buildSections,
  flattenSections,
  matchesFilters,
  metaItems,
  projectFilterOptions,
} from "./model";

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
  test("copies of one upstream repository on several hosts are one project", () => {
    const copy = (serverId: string, id: string, over: Partial<ProjectDescriptor> = {}): ProjectDescriptor => ({
      id,
      serverId,
      name: "atlas",
      rootPath: `/${serverId}/${id}`,
      projectKey: "remote:github.com/acme/atlas",
      ...over,
    });
    const byProject = { ...prefs, groupMode: "project" as const };
    const work = [
      workspace("on-mac", { serverId: "mac", projectId: "m", updatedAt: 2 }),
      workspace("on-linux", { serverId: "linux", projectId: "l", updatedAt: 1 }),
      workspace("other", { serverId: "linux", projectId: "x", projectName: "other" }),
    ];
    const other = copy("linux", "x", { name: "other", projectKey: "remote:github.com/acme/other" });
    const hosts = [copy("linux", "l"), copy("mac", "m", { name: "Atlas app", customNamed: true }), other];

    const merged = buildSections(work, hosts, byProject);
    expect(merged.map((s) => [s.title, s.workspaces.map((w) => w.id)])).toEqual([
      ["Atlas app", ["on-mac", "on-linux"]],
      ["other", ["other"]],
    ]);
    expect(merged[0]!.copies!.map((one) => one.serverId)).toEqual(["linux", "mac"]);
    // A pin made on either host's own group keeps the merged one on top.
    const pinned = buildSections(work, hosts, byProject, new Set(["project:mac:m"]));
    expect(pinned[0]!.key).toBe("project:mac:m");

    // Two clones on one host stay apart, and so do projects with no upstream.
    const twice = buildSections([], [copy("linux", "l"), copy("linux", "l2")], byProject);
    expect(twice).toHaveLength(2);
    const local = { projectKey: undefined };
    expect(buildSections([], [copy("linux", "l", local), copy("mac", "m", local)], byProject)).toHaveLength(2);

    // Project filter uses the exact same merge rule and selects across all copies of the repo.
    const filterChoices = projectFilterOptions(hosts);
    expect(filterChoices.map((o) => [o.title, o.copies.length])).toEqual([
      ["Atlas app", 2],
      ["other", 1],
    ]);
    const filtered = buildSections(work, hosts, { ...byProject, projectFilterId: filterChoices[0]!.id });
    expect(filtered.map((s) => [s.title, s.workspaces.map((w) => w.id)])).toEqual([
      ["Atlas app", ["on-mac", "on-linux"]],
    ]);
    // Adding a specific host filter narrows the merged project to that host only.
    const filteredOneHost = buildSections(work, hosts, {
      ...byProject,
      hostFilterId: "mac",
      projectFilterId: filterChoices[0]!.id,
    });
    expect(filteredOneHost.map((s) => s.workspaces.map((w) => w.id))).toEqual([["on-mac"]]);
  });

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

  test("metaItems emits hostBadge only when multiple hosts exist and showHost is enabled", () => {
    const localHost = { id: "local", name: "MacBook", isLocal: true, preferredKind: "directSocket" as const, endpoints: [] };
    const remoteHost = { id: "linux", name: "Linux Box", isLocal: false, preferredKind: "accountRelay" as const, endpoints: [] };
    const ws = workspace("w1", { serverId: "linux" });
    const withHost = { ...prefs, showHost: true };

    expect(metaItems(ws, withHost, [remoteHost], []).some((item) => item.kind === "hostBadge")).toBe(false);
    expect(metaItems(ws, withHost, [localHost, remoteHost], [])).toContainEqual({
      kind: "hostBadge",
      key: "host",
      text: "Linux Box",
      serverId: "linux",
      isLocal: false,
    });
    expect(metaItems(ws, { ...prefs, showHost: false }, [localHost, remoteHost], []).some((item) => item.kind === "hostBadge")).toBe(false);
  });
});
