// Pure grouping / filtering / ordering rules of the workspace tree (no UI, no signals).

import type {
  HostProfile,
  ProjectDescriptor,
  SidebarDisplayPrefs,
  WorkspaceDescriptor,
  WorkspaceIsolationMode,
  WorkspaceLabel,
  WorkspaceStatus,
} from "@/contracts";

/** Section order of the "by status" grouping. */
export const STATUS_ORDER: readonly WorkspaceStatus[] = [
  "needs_input",
  "failed",
  "attention",
  "running",
  "done",
];

/** Which status a collapsed section reports: running outranks "ready to review" here. */
export const BADGE_ORDER: readonly WorkspaceStatus[] = [
  "needs_input",
  "failed",
  "running",
  "attention",
  "done",
];

export const STATUS_TITLES: Record<WorkspaceStatus, string> = {
  needs_input: "Needs input",
  failed: "Failed",
  attention: "Ready to review",
  running: "Working",
  done: "Done",
};

export const ISOLATION_TITLES: Record<WorkspaceIsolationMode, string> = {
  local: "Local checkout",
  worktree: "Worktree",
  "sandboxed-worktree": "Sandboxed worktree",
  "super-workspace": "Super workspace",
  readonly: "Read-only",
};

export interface SidebarSection {
  readonly key: string;
  readonly title: string;
  readonly kind: "pinned" | "project" | "status";
  readonly status?: WorkspaceStatus;
  readonly workspaces: readonly WorkspaceDescriptor[];
  /** The project of a project section; the first Host's, when several have a copy of it. */
  readonly project?: ProjectDescriptor;
  /** Every Host's copy of the project, `project` first, when there is more than one. */
  readonly copies?: readonly ProjectDescriptor[];
}

/** One row of the virtualized tree: a section header or a workspace. */
export type SidebarRow =
  | {
      readonly type: "section";
      readonly key: string;
      readonly section: SidebarSection;
      readonly collapsed: boolean;
      readonly badge: WorkspaceStatus | null;
    }
  | {
      readonly type: "more";
      readonly key: string;
      readonly sectionKey: string;
      /** Everything is shown: the row hides the rest again. */
      readonly expanded: boolean;
    }
  | {
      readonly type: "workspace";
      readonly key: string;
      readonly workspace: WorkspaceDescriptor;
    }
  | {
      /** Touch only: the pinned rows as one reorderable group (rows drag themselves). */
      readonly type: "pinned-group";
      readonly key: string;
      /** The rows shown now. */
      readonly workspaces: readonly WorkspaceDescriptor[];
      /** Every pinned workspace in order; a drag's indices address this list. */
      readonly all: readonly WorkspaceDescriptor[];
    };

/** The key a workspace has in a saved order: unique across hosts. */
export function workspaceOrderKey(ws: Pick<WorkspaceDescriptor, "serverId" | "id">): string {
  return `${ws.serverId}:${ws.id}`;
}

/** `list` in the saved `order`; workspaces without a place keep their relative order after. */
export function applyPinnedOrder(
  list: readonly WorkspaceDescriptor[],
  order: readonly string[],
): WorkspaceDescriptor[] {
  if (order.length === 0) return [...list];
  const rank = new Map(order.map((key, index) => [key, index]));
  const placed = list.filter((ws) => rank.has(workspaceOrderKey(ws)));
  const rest = list.filter((ws) => !rank.has(workspaceOrderKey(ws)));
  placed.sort((a, b) => (rank.get(workspaceOrderKey(a)) ?? 0) - (rank.get(workspaceOrderKey(b)) ?? 0));
  return [...placed, ...rest];
}

export interface ProjectFilterOption {
  /** Filter key written to `SidebarDisplayPrefs.projectFilterId`. */
  readonly id: string;
  readonly title: string;
  /** Representative copy (used for icon rendering). */
  readonly project: ProjectDescriptor;
  /** Every Host copy covered by this filter entry (`length > 1` when merged across hosts). */
  readonly copies: readonly ProjectDescriptor[];
}

export function matchesFilters(
  ws: WorkspaceDescriptor,
  prefs: SidebarDisplayPrefs,
  projects: readonly ProjectDescriptor[] = [],
): boolean {
  if (ws.archived) return false;
  if (prefs.hostFilterId !== "all" && ws.serverId !== prefs.hostFilterId) return false;
  if (!matchesProjectFilter(ws.serverId, ws.projectId, prefs.projectFilterId, projects)) return false;
  if (ws.labelIds.length === 0) return prefs.includeUnlabelled;
  if (prefs.labelFilterIds.length === 0) return true;
  return ws.labelIds.some((id) => prefs.labelFilterIds.includes(id));
}

export function hasActiveFilters(prefs: SidebarDisplayPrefs): boolean {
  return (
    prefs.hostFilterId !== "all" ||
    prefs.projectFilterId !== "all" ||
    prefs.labelFilterIds.length > 0 ||
    !prefs.includeUnlabelled
  );
}

const byRecency = (a: WorkspaceDescriptor, b: WorkspaceDescriptor) => b.updatedAt - a.updatedAt;

const placementKey = (serverId: string, id: string) => `project:${serverId}:${id}`;

const mergedProjectFilterId = (projectKey: string) => `key:${projectKey}`;
const singleProjectFilterId = (serverId: string, id: string) => `${serverId}:${id}`;

/**
 * Copies of one upstream repository on several Hosts are one project, as in the original. A Host
 * with two clones of it keeps those apart: which one belongs with the others is not known.
 */
function mergeCopies(projects: readonly ProjectDescriptor[]): ProjectDescriptor[][] {
  const byKey = new Map<string, ProjectDescriptor[]>();
  for (const project of projects) {
    if (!project.projectKey) continue;
    const copies = byKey.get(project.projectKey);
    if (copies) copies.push(project);
    else byKey.set(project.projectKey, [project]);
  }
  return [...byKey.values()]
    .map((copies) =>
      copies.filter((one) => copies.filter((other) => other.serverId === one.serverId).length === 1),
    )
    .filter((copies) => copies.length > 1);
}

/**
 * Project filter choices using the same upstream-repo merge rule as the sidebar tree so copies of
 * one repository on multiple Hosts appear as a single entry.
 */
export function projectFilterOptions(
  projects: readonly ProjectDescriptor[],
): ProjectFilterOption[] {
  const eligible = projects.filter((project) => !project.superGroup);
  const mergedByPlacement = new Map<string, readonly ProjectDescriptor[]>();
  for (const copies of mergeCopies(eligible)) {
    for (const copy of copies) {
      mergedByPlacement.set(placementKey(copy.serverId, copy.id), copies);
    }
  }
  const emittedMerged = new Set<string>();
  const options: ProjectFilterOption[] = [];
  for (const project of eligible) {
    const copies = mergedByPlacement.get(placementKey(project.serverId, project.id));
    if (copies) {
      const id = mergedProjectFilterId(copies[0]!.projectKey!);
      if (emittedMerged.has(id)) continue;
      emittedMerged.add(id);
      const named = copies.find((one) => one.customNamed) ?? copies[0]!;
      options.push({ id, title: named.name, project: copies[0]!, copies });
    } else {
      options.push({
        id: singleProjectFilterId(project.serverId, project.id),
        title: project.name,
        project,
        copies: [project],
      });
    }
  }
  return options;
}

/** Whether `(serverId, projectId)` matches the active `projectFilterId` (merged, scoped, or legacy). */
export function matchesProjectFilter(
  serverId: string,
  projectId: string,
  filterId: string,
  projects: readonly ProjectDescriptor[] = [],
): boolean {
  if (filterId === "all") return true;
  if (filterId === singleProjectFilterId(serverId, projectId) || filterId === projectId) return true;
  if (!filterId.startsWith("key:")) return false;
  const targetKey = filterId.slice("key:".length);
  return mergeCopies(projects).some(
    (copies) =>
      copies[0]?.projectKey === targetKey &&
      copies.some((copy) => copy.serverId === serverId && copy.id === projectId),
  );
}

export function buildSections(
  workspaces: readonly WorkspaceDescriptor[],
  projects: readonly ProjectDescriptor[],
  prefs: SidebarDisplayPrefs,
  pinnedProjects: ReadonlySet<string> = new Set(),
  pinnedOrder: readonly string[] = [],
): SidebarSection[] {
  const visible = workspaces.filter((ws) => matchesFilters(ws, prefs, projects)).sort(byRecency);
  const sections: SidebarSection[] = [];

  const pinned = applyPinnedOrder(
    visible.filter((ws) => ws.pinned),
    pinnedOrder,
  );
  if (pinned.length > 0) {
    sections.push({ key: "pinned", title: "Pinned", kind: "pinned", workspaces: pinned });
  }
  const rest = visible.filter((ws) => !ws.pinned);

  if (prefs.groupMode === "status") {
    for (const status of STATUS_ORDER) {
      const members = rest.filter((ws) => ws.status === status);
      if (members.length === 0) continue;
      sections.push({
        key: `status:${status}`,
        title: STATUS_TITLES[status],
        kind: "status",
        status,
        workspaces: members,
      });
    }
    return sections;
  }

  // `rest` is already newest-first, so insertion order is "most recently active project first".
  const groups = new Map<string, WorkspaceDescriptor[]>();
  const copiesOf = new Map<string, readonly ProjectDescriptor[]>();
  const sectionKeyOf = new Map<string, string>();
  for (const copies of mergeCopies(projects)) {
    const keys = copies.map((one) => placementKey(one.serverId, one.id));
    // One copy's own key stands for all, so a pin or fold made before the others came still holds.
    const shared = keys.find((key) => pinnedProjects.has(key)) ?? [...keys].sort()[0]!;
    copiesOf.set(shared, copies);
    for (const key of keys) sectionKeyOf.set(key, shared);
  }
  const groupKey = (serverId: string, id: string) => {
    const own = placementKey(serverId, id);
    return sectionKeyOf.get(own) ?? own;
  };
  for (const ws of rest) {
    const key = groupKey(ws.serverId, ws.projectId);
    const members = groups.get(key);
    if (members) members.push(ws);
    else groups.set(key, [ws]);
  }
  const projectOf = (serverId: string, id: string) =>
    projects.find((p) => p.serverId === serverId && p.id === id);
  // A project without workspaces still has its menu; filters that look at workspaces hide it.
  if (prefs.labelFilterIds.length === 0 && prefs.includeUnlabelled) {
    for (const project of projects) {
      if (project.superGroup) continue;
      if (prefs.hostFilterId !== "all" && project.serverId !== prefs.hostFilterId) continue;
      if (!matchesProjectFilter(project.serverId, project.id, prefs.projectFilterId, projects)) continue;
      const key = groupKey(project.serverId, project.id);
      // One that only has pinned workspaces is already on screen under "Pinned".
      if (!groups.has(key) && !visible.some((ws) => groupKey(ws.serverId, ws.projectId) === key)) {
        groups.set(key, []);
      }
    }
  }
  const found = [...groups.entries()].map(([key, members]): SidebarSection => {
    const first = members[0];
    const copies = copiesOf.get(key);
    if (copies) {
      const named = copies.find((one) => one.customNamed) ?? copies[0]!;
      return { key, title: named.name, kind: "project", workspaces: members, project: copies[0]!, copies };
    }
    const serverId = first?.serverId ?? key.split(":")[1]!;
    const id = first?.projectId ?? key.slice(`project:${serverId}:`.length);
    const project = projectOf(serverId, id);
    return {
      key,
      title: first?.projectName ?? project?.name ?? "Project",
      kind: "project",
      workspaces: members,
      project: project ?? { id, serverId, name: first?.projectName ?? "Project", rootPath: "" },
    };
  });
  // Super workspaces first, then pinned projects.
  const rank = (section: SidebarSection) =>
    section.workspaces.some((ws) => ws.isolation === "super-workspace")
      ? 2
      : section.project?.pinned || pinnedProjects.has(section.key)
        ? 1
        : 0;
  return [...sections, ...found.sort((a, b) => rank(b) - rank(a))];
}

export function sectionBadge(
  workspaces: readonly WorkspaceDescriptor[],
): WorkspaceStatus | null {
  return BADGE_ORDER.find((status) => workspaces.some((ws) => ws.status === status)) ?? null;
}

/** How many workspaces a project shows at first, and how many more each press adds. */
export const PROJECT_PAGE = { initial: 5, step: 10 } as const;
/** The same for the pinned and status groups, which show everything on the first press. */
export const GROUP_INITIAL = 20;

export function flattenSections(
  sections: readonly SidebarSection[],
  collapsed: ReadonlySet<string>,
  limits: ReadonlyMap<string, number> = new Map(),
  options: { readonly groupPinned?: boolean } = {},
): SidebarRow[] {
  const rows: SidebarRow[] = [];
  for (const section of sections) {
    const isCollapsed = collapsed.has(section.key);
    rows.push({
      type: "section",
      key: `section:${section.key}`,
      section,
      collapsed: isCollapsed,
      badge: isCollapsed ? sectionBadge(section.workspaces) : null,
    });
    if (isCollapsed) continue;
    const initial = section.kind === "project" ? PROJECT_PAGE.initial : GROUP_INITIAL;
    const limit = limits.get(section.key) ?? initial;
    const shown = section.workspaces.slice(0, limit);
    if (options.groupPinned && section.kind === "pinned") {
      rows.push({
        type: "pinned-group",
        key: "pinned-group",
        workspaces: shown,
        all: section.workspaces,
      });
    } else {
      for (const workspace of shown) {
        rows.push({ type: "workspace", key: `workspace:${workspace.id}`, workspace });
      }
    }
    const hidden = section.workspaces.length > limit;
    const expanded = section.kind !== "project" && !hidden && section.workspaces.length > initial;
    if (hidden || expanded) {
      rows.push({ type: "more", key: `more:${section.key}`, sectionKey: section.key, expanded });
    }
  }
  return rows;
}

export function workspaceHeading(
  ws: WorkspaceDescriptor,
  source: SidebarDisplayPrefs["titleSource"],
): string {
  return source === "branch" ? (ws.branch ?? ws.title) : ws.title;
}

export type MetaItem =
  | { readonly kind: "text"; readonly key: string; readonly text: string }
  | {
      readonly kind: "pr";
      readonly key: string;
      readonly text: string;
      readonly url: string;
    }
  | {
      readonly kind: "checks";
      readonly key: string;
      readonly text: string;
      readonly tone: "success" | "warning" | "destructive";
    }
  | {
      readonly kind: "hostBadge";
      readonly key: string;
      readonly text: string;
      readonly serverId: string;
      readonly isLocal: boolean;
    }
  | {
      readonly kind: "label";
      readonly key: string;
      readonly text: string;
      readonly colorToken: WorkspaceLabel["colorToken"];
    };

/** The dot-separated second line of a row, limited to what the display preferences ask for. */
export function metaItems(
  ws: WorkspaceDescriptor,
  prefs: SidebarDisplayPrefs,
  hosts: readonly HostProfile[],
  labels: readonly WorkspaceLabel[],
): MetaItem[] {
  const items: MetaItem[] = [];
  // Whatever the heading does not show is the useful second line.
  if (prefs.showBranch) {
    const text = prefs.titleSource === "branch" ? (ws.branch ? ws.title : undefined) : ws.branch;
    if (text) items.push({ kind: "text", key: "branch", text });
  }
  if (prefs.showProject) items.push({ kind: "text", key: "project", text: ws.projectName });
  if (prefs.showHost && hosts.length > 1) {
    const host = hosts.find((h) => h.id === ws.serverId);
    if (host) {
      items.push({
        kind: "hostBadge",
        key: "host",
        text: host.name,
        serverId: host.id,
        isLocal: host.isLocal,
      });
    }
  }
  if (ws.pr) {
    if (prefs.showPr) {
      items.push({ kind: "pr", key: "pr", text: `#${ws.pr.number}`, url: ws.pr.url });
    }
    const checks = ws.pr.checksStatus;
    if (prefs.showChecks && checks && checks !== "none") {
      const tone =
        checks === "passing" ? "success" : checks === "pending" ? "warning" : "destructive";
      items.push({ kind: "checks", key: "checks", text: ws.pr.checksSummary ?? checks, tone });
    }
  }
  if (prefs.showServices && ws.runningServicesSummary) {
    items.push({ kind: "text", key: "services", text: ws.runningServicesSummary });
  }
  if (prefs.showLabels) {
    for (const id of ws.labelIds) {
      const label = labels.find((l) => l.id === id);
      if (label) {
        items.push({
          kind: "label",
          key: `label:${id}`,
          text: label.name,
          colorToken: label.colorToken,
        });
      }
    }
  }
  return items;
}

export function relativeTime(timestamp: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function formatDiffStatLabel(additions: number, deletions: number): string | null {
  const parts: string[] = [];
  if (additions > 0) parts.push(`${additions} added ${additions === 1 ? "line" : "lines"}`);
  if (deletions > 0) parts.push(`${deletions} deleted ${deletions === 1 ? "line" : "lines"}`);
  return parts.length > 0 ? parts.join(", ") : null;
}

export function archiveWarning(ws: WorkspaceDescriptor): string | null {
  if (ws.isolation === "super-workspace") {
    const names = (ws.members ?? []).map((m) => m.name).filter(Boolean).join(", ");
    return `The worktrees of these projects are removed from disk, together with any uncommitted changes: ${names}\n\nCommits already on their branches stay in each repository.`;
  }
  if (ws.isolatedSourceDirectory) {
    return `This isolated copy is removed from disk. Changes that were not applied to ${ws.isolatedSourceDirectory} are lost.`;
  }
  const stats = ws.diffStats;
  if (!stats) return null;
  const parts: string[] = [];
  const hasDiffChanges = stats.additions > 0 || stats.deletions > 0;
  if (stats.isDirty || hasDiffChanges) {
    if (stats.filesChanged > 0) {
      parts.push(`${stats.filesChanged} file${stats.filesChanged === 1 ? "" : "s"} with uncommitted changes`);
    } else {
      const diffLabel = formatDiffStatLabel(stats.additions, stats.deletions);
      parts.push(diffLabel ? `uncommitted changes (${diffLabel})` : "uncommitted changes");
    }
  }
  if (stats.aheadOfOrigin > 0) {
    parts.push(`${stats.aheadOfOrigin} unpushed commit${stats.aheadOfOrigin === 1 ? "" : "s"}`);
  }
  return parts.length > 0 ? `This workspace has ${parts.join(" and ")}.` : null;
}
