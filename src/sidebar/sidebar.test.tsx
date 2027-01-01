import { describe, expect, test } from "nsh/test";

import type { ProjectDescriptor, SidebarDisplayPrefs, WorkspaceDescriptor } from "@/contracts";

import { availableIsolations, effectiveIsolation } from "./isolation";
import { applyPinnedOrder, buildSections, flattenSections, workspaceOrderKey } from "./model";
import { reorderSidebarNavItem, resolveSidebarNavItems } from "./nav-order";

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

describe("pinned workspace ordering and grouping", () => {
  test("applies saved order and groups pinned rows when groupPinned is set", () => {
    const w1 = { ...workspace(1), pinned: true };
    const w2 = { ...workspace(2), pinned: true };
    const w3 = { ...workspace(3), pinned: true };
    const order = [workspaceOrderKey(w1), workspaceOrderKey(w3)];
    expect(applyPinnedOrder([w3, w2, w1], order).map((w) => w.id)).toEqual([w1.id, w3.id, w2.id]);

    const sections = buildSections([w1, w2, w3], [project("s/full")], prefs, new Set(), order);
    expect(sections[0]?.kind).toBe("pinned");
    expect(sections[0]?.workspaces.map((w) => w.id)).toEqual([w1.id, w3.id, w2.id]);

    const grouped = flattenSections(sections, new Set(), new Map(), { groupPinned: true });
    expect(grouped.some((row) => row.type === "pinned-group")).toBe(true);
    const flat = flattenSections(sections, new Set(), new Map(), { groupPinned: false });
    expect(flat.some((row) => row.type === "pinned-group")).toBe(false);
  });
});

describe("sidebar nav reorder", () => {
  test("moves an item by drag index without losing hidden experimental items", () => {
    const initial = resolveSidebarNavItems({ preferences: [], experimentalFeatures: false });
    const reordered = reorderSidebarNavItem({
      items: initial,
      from: 0,
      to: 2,
      previous: [{ key: "bots", visible: false }],
    });
    const keys = reordered.map((p) => p.key);
    expect(keys).toContain("bots");
    expect(keys.indexOf(initial[0]!.key)).toBeGreaterThan(keys.indexOf(initial[1]!.key));
    expect(reordered.find((p) => p.key === "bots")?.visible).toBe(false);
  });
});
