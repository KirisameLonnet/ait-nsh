import { describe, expect, test } from "nsh/test";

import type { ProjectDescriptor, SidebarDisplayPrefs, WorkspaceDescriptor } from "@/contracts";

import { availableIsolations, effectiveIsolation } from "./isolation";
import { buildSections, flattenSections } from "./model";

const prefs: SidebarDisplayPrefs = {
  groupMode: "project",
  titleSource: "title",
  showBranch: true,
  showProject: false,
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
const project = (id: string): ProjectDescriptor => ({ id, serverId: "s", name: id, rootPath: `/${id}` });
const workspace = (n: number): WorkspaceDescriptor => ({
  id: `s/w${n}`,
  serverId: "s",
  projectId: "s/full",
  projectName: "full",
  title: `w${n}`,
  path: "/full",
  isolation: "local",
  status: "done",
  unread: false,
  pinned: false,
  updatedAt: n,
  labelIds: [],
});

describe("projects in the tree", () => {
  const sections = () =>
    buildSections(
      Array.from({ length: 8 }, (_, n) => workspace(n)),
      [project("s/full"), project("s/empty"), { ...project("s/group"), superGroup: true }],
      prefs,
    );

  test("an empty project keeps its header, the super group does not", () => {
    expect(sections().map((one) => one.title)).toEqual(["full", "s/empty"]);
  });

  test("a project shows five workspaces, then ten more per press", () => {
    const count = (limits?: ReadonlyMap<string, number>) =>
      flattenSections(sections(), new Set(), limits).filter((row) => row.type === "workspace").length;
    expect(count()).toBe(5);
    expect(flattenSections(sections(), new Set()).some((row) => row.type === "more")).toBe(true);
    expect(count(new Map([["project:s:s/full", 15]]))).toBe(8);
  });
});

describe("isolation", () => {
  const all = {
    canCreateWorktree: true,
    canSandboxWorktree: true,
    canCreateSuperWorkspace: true,
    canReadOnly: true,
  };

  test("offers what the Host and project support", () => {
    expect(availableIsolations(all)).toHaveLength(5);
    const none = { ...all, canCreateWorktree: false, canCreateSuperWorkspace: false, canReadOnly: false };
    expect(availableIsolations(none)).toEqual(["local"]);
    expect(effectiveIsolation("super-workspace", { ...all, canCreateSuperWorkspace: false })).toBe("worktree");
    expect(effectiveIsolation("worktree", none)).toBe("local");
    expect(effectiveIsolation("readonly", none)).toBe("local");
  });
});
