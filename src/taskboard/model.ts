/**
 * Task board model: which lane an agent belongs to, how child tasks group under their parent
 * across hosts, what may be done to a task, and how the board is filtered. Pure functions, so
 * the rules are testable without a window.
 */
import type { Agent, PermissionRequest, SubagentSummary, WorkspaceDescriptor } from "../contracts";

/** Lanes in display order: what needs the user first, finished work last. */
export const TASK_LANES = ["needs_input", "running", "review", "done"] as const;
export type TaskLane = (typeof TASK_LANES)[number];

/** Distinct task states; failed tasks sit in the "To review" lane while keeping their failure state. */
export const TASK_STATES = ["needs_input", "failed", "running", "review", "done"] as const;
export type TaskState = (typeof TASK_STATES)[number];

export type TaskSort = "recent" | "oldest";

/** Lower wins when a parent takes the state of its most urgent descendant. */
const STATE_PRIORITY: Record<TaskState, number> = {
  needs_input: 0,
  failed: 1,
  running: 2,
  review: 3,
  done: 4,
};

export function taskLane(state: TaskState): TaskLane {
  return state === "failed" ? "review" : state;
}

/** What a provider-native observation channel last said about its task. */
export type TaskObservation = "running" | "completed" | "canceled" | "failed" | "unknown";

/**
 * Daemon agent fields the frozen `Agent` contract does not carry yet. Every field is optional:
 * a host that does not report one leaves the board deriving from `Agent` alone.
 */
export interface TaskAgentDetail {
  readonly attentionReason?: "finished" | "error" | "permission";
  /** Unread attention. Falls back to `Agent.unread`. */
  readonly requiresAttention?: boolean;
  readonly lastError?: string;
  /** Start of the open turn, when the agent is executing one. */
  readonly turnStartedAt?: number;
  /** `observed` marks a read-only provider-native child. */
  readonly management?: "managed" | "observed";
  readonly observation?: TaskObservation;
  /** The channel that observes a native task is down, so its state may be old. */
  readonly observationUnavailable?: boolean;
  readonly supportsCancel?: boolean;
  readonly supportsArchive?: boolean;
  readonly supportsMessageSend?: boolean;
  /** The caller on another host that created this agent (cross-host MCP). */
  readonly remoteParent?: { readonly serverId: string; readonly agentId: string };
}

/** One connected host's directory, as the board reads it. */
export interface TaskBoardHost {
  readonly serverId: string;
  readonly label: string;
  /** Another account's shared resource: its agents never group with those of other hosts. */
  readonly shared: boolean;
  readonly agents: readonly Agent[];
  readonly workspaces: readonly WorkspaceDescriptor[];
  readonly detail: (agentId: string) => TaskAgentDetail | undefined;
  readonly permissions: (agentId: string) => readonly PermissionRequest[];
}

export interface BoardTask {
  readonly key: string;
  readonly serverId: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly parentAgentId?: string;
  readonly title: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly thinkingOptionId?: string;
  readonly hostLabel: string;
  readonly projectKey: string;
  readonly projectName: string;
  readonly workspaceName: string;
  /** The workspace directory: searchable, never shown on a card. */
  readonly path: string;
  readonly branch?: string;
  readonly detail: TaskAgentDetail;
  /** Read-only: a provider-native child, or a child the host lists only as a summary. */
  readonly observed: boolean;
  readonly ownState: TaskState;
  /** The most urgent state in this task's family. */
  readonly state: TaskState;
  readonly ownLane: TaskLane;
  /** The board column this task sits in (failed tasks go to "review"). */
  readonly lane: TaskLane;
  readonly permissions: readonly PermissionRequest[];
  readonly createdAt: number;
  readonly activityAt: number;
  readonly children: readonly BoardTask[];
}

export interface TaskBoardModel {
  readonly roots: readonly BoardTask[];
  readonly byKey: ReadonlyMap<string, BoardTask>;
}

/** Hosts may reuse agent ids, so a task is addressed by both. */
export function taskKey(serverId: string, agentId: string): string {
  return JSON.stringify([serverId, agentId]);
}

/** The state an agent belongs to by itself, ignoring its children. */
export function ownState(
  status: Agent["status"],
  unread: boolean,
  pendingPermissions: number,
  detail: TaskAgentDetail,
): TaskState {
  // A closed observation channel does not settle the native task's last known result.
  switch (detail.observation) {
    case "running":
      return "running";
    case "failed":
      return "failed";
    case "unknown":
      return "review";
    case "completed":
    case "canceled":
      return "done";
    default:
      break;
  }
  if (
    pendingPermissions > 0 ||
    detail.attentionReason === "permission" ||
    status === "waiting_permission"
  ) {
    return "needs_input";
  }
  if (status === "error" || detail.attentionReason === "error") return "failed";
  if (status === "running" || detail.turnStartedAt != null) return "running";
  return (detail.requiresAttention ?? unread) ? "review" : "done";
}

/** The board lane an agent belongs to by itself (failed tasks go to "review"). */
export function ownLane(
  status: Agent["status"],
  unread: boolean,
  pendingPermissions: number,
  detail: TaskAgentDetail,
): TaskLane {
  return taskLane(ownState(status, unread, pendingPermissions, detail));
}

interface Node extends BoardTask {
  state: TaskState;
  lane: TaskLane;
  activityAt: number;
  children: Node[];
  /** Parent this node claims, before cycle checks. */
  parentKey?: string;
}

function lastSegment(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || path
  );
}

function agentNode(host: TaskBoardHost, workspace: WorkspaceDescriptor, agent: Agent): Node {
  const detail = host.detail(agent.id) ?? {};
  const permissions = host.permissions(agent.id);
  const state = ownState(agent.status, agent.unread, permissions.length, detail);
  const lane = taskLane(state);
  return {
    key: taskKey(host.serverId, agent.id),
    serverId: host.serverId,
    agentId: agent.id,
    workspaceId: agent.workspaceId,
    parentAgentId: agent.parentAgentId,
    title: agent.title,
    providerId: agent.providerId,
    modelId: agent.modelId,
    thinkingOptionId: agent.thinkingOptionId,
    hostLabel: host.label,
    projectKey: taskKey(host.serverId, workspace.projectId),
    projectName: workspace.projectName || lastSegment(workspace.path),
    workspaceName: workspace.title.trim() || lastSegment(workspace.path),
    path: workspace.path,
    branch: workspace.branch,
    detail,
    observed: detail.management === "observed" || detail.observation != null,
    ownState: state,
    state,
    ownLane: lane,
    lane,
    permissions,
    createdAt: agent.createdAt,
    activityAt: agent.updatedAt,
    children: [],
    parentKey: agent.parentAgentId ? taskKey(host.serverId, agent.parentAgentId) : undefined,
  };
}

/** A child known only through its parent's subagent list: shown, never acted on. */
function summaryNode(parent: Node, summary: SubagentSummary, host: TaskBoardHost): Node {
  const permissions = host.permissions(summary.id);
  const detail = host.detail(summary.id) ?? {};
  const state: TaskState =
    summary.status === "archived"
      ? "done"
      : ownState(summary.status, false, permissions.length, detail);
  const lane = taskLane(state);
  return {
    ...parent,
    key: taskKey(parent.serverId, summary.id),
    agentId: summary.id,
    parentAgentId: parent.agentId,
    title: summary.title,
    thinkingOptionId: undefined,
    detail: { ...detail, management: "observed" },
    observed: true,
    ownState: state,
    state,
    ownLane: lane,
    lane,
    permissions,
    createdAt: summary.updatedAt,
    activityAt: summary.updatedAt,
    children: [],
    parentKey: parent.key,
  };
}

/**
 * Groups managed and observed children under their parent, on its host or another. Archived
 * agents and workspaces are left out; a child whose parent is not listed stands alone.
 */
export function buildTaskBoard(hosts: readonly TaskBoardHost[]): TaskBoardModel {
  const byKey = new Map<string, Node>();
  const listed: { host: TaskBoardHost; agent: Agent; node: Node }[] = [];
  const archived = new Set<string>();

  for (const host of hosts) {
    const workspaces = new Map(host.workspaces.map((workspace) => [workspace.id, workspace]));
    for (const agent of host.agents) {
      const workspace = workspaces.get(agent.workspaceId);
      if (agent.status === "archived" || !workspace || workspace.archived) {
        archived.add(taskKey(host.serverId, agent.id));
        continue;
      }
      const node = agentNode(host, workspace, agent);
      byKey.set(node.key, node);
      listed.push({ host, agent, node });
    }
  }

  const shared = new Set(hosts.filter((host) => host.shared).map((host) => host.serverId));
  const crossHostAllowed = (child: string, parent: string) =>
    child !== parent && !shared.has(child) && !shared.has(parent);

  // A child created from another host names its parent by that host. Only the account's own
  // hosts group across hosts, so a remote parent is ignored when either side is shared.
  for (const { node } of listed) {
    const remote = node.detail.remoteParent;
    if (remote && crossHostAllowed(node.serverId, remote.serverId)) {
      node.parentKey = taskKey(remote.serverId, remote.agentId);
    }
  }

  const addSummaries = (
    parent: Node,
    summaries: readonly SubagentSummary[],
    host: TaskBoardHost,
  ) => {
    for (const summary of summaries) {
      if (summary.remoteHostId) {
        // The child runs elsewhere: it appears only when that host is connected too.
        const remote = byKey.get(taskKey(summary.remoteHostId, summary.id));
        if (remote && crossHostAllowed(remote.serverId, parent.serverId)) {
          remote.parentKey = parent.key;
        }
        continue;
      }
      const key = taskKey(parent.serverId, summary.id);
      if (archived.has(key)) continue;
      let node = byKey.get(key);
      if (node) {
        node.parentKey ??= parent.key;
      } else if (summary.status !== "archived") {
        node = summaryNode(parent, summary, host);
        byKey.set(key, node);
      }
      if (node && summary.children) addSummaries(node, summary.children, host);
    }
  };
  for (const { host, agent, node } of listed) addSummaries(node, agent.subagents, host);

  const roots: Node[] = [];
  for (const node of byKey.values()) {
    const parent = node.parentKey ? byKey.get(node.parentKey) : undefined;
    // Cyclic ancestry must not hide a task or recurse forever.
    let ancestor = parent;
    const visited = new Set([node.key]);
    while (ancestor && !visited.has(ancestor.key)) {
      visited.add(ancestor.key);
      ancestor = ancestor.parentKey ? byKey.get(ancestor.parentKey) : undefined;
    }
    if (parent && !ancestor) parent.children.push(node);
    else roots.push(node);
  }

  const aggregate = (task: Node) => {
    for (const child of task.children) {
      aggregate(child);
      if (STATE_PRIORITY[child.state] < STATE_PRIORITY[task.state]) {
        task.state = child.state;
        task.lane = taskLane(child.state);
      }
      task.activityAt = Math.max(task.activityAt, child.activityAt);
    }
    task.children.sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key));
  };
  roots.forEach(aggregate);
  return { roots, byKey };
}

export function taskDescendants(task: BoardTask): readonly BoardTask[] {
  return task.children.flatMap((child) => [child, ...taskDescendants(child)]);
}

export interface TaskActionSet {
  readonly approve: boolean;
  readonly stop: boolean;
  readonly markRead: boolean;
  readonly archive: boolean;
}

/** What the host and session capabilities allow for this task while its host is online. */
export function taskActions(task: BoardTask, online: boolean): TaskActionSet {
  const { detail, observed } = task;
  if (!online) return { approve: false, stop: false, markRead: false, archive: false };
  const writable = !observed && detail.supportsMessageSend !== false;
  const active = [task, ...taskDescendants(task)].some(
    (member) =>
      member.ownState === "running" ||
      member.ownState === "needs_input" ||
      member.detail.observation === "unknown",
  );
  return {
    approve: writable,
    stop:
      writable &&
      detail.supportsCancel !== false &&
      (task.ownState === "running" || task.ownState === "needs_input"),
    markRead: task.ownState === "review" && !observed,
    archive:
      !active &&
      // Read-only children archive only when the host says so and their state is terminal.
      (observed ? detail.supportsArchive === true : detail.supportsArchive !== false),
  };
}

export interface TaskFilters {
  readonly hostId: string | null;
  readonly projectKey: string | null;
  readonly search: string;
  readonly sort: TaskSort;
}

/** Filters root tasks by any member of their family, then orders by lane and activity. */
export function filterTaskBoard(
  tasks: readonly BoardTask[],
  filters: TaskFilters,
): readonly BoardTask[] {
  const words = filters.search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return tasks
    .filter((task) => {
      const family = [task, ...taskDescendants(task)];
      // A child created from another host runs elsewhere than its root; the family stays whole.
      if (filters.hostId && !family.some((member) => member.serverId === filters.hostId)) {
        return false;
      }
      if (
        filters.projectKey &&
        !family.some((member) => member.projectKey === filters.projectKey)
      ) {
        return false;
      }
      if (words.length === 0) return true;
      const haystack = family
        .map((member) =>
          [
            member.title,
            member.providerId,
            member.modelId,
            member.projectName,
            member.workspaceName,
            member.branch ?? "",
            member.hostLabel,
            member.path,
          ].join(" "),
        )
        .join(" ")
        .toLocaleLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort((a, b) => {
      const lane = TASK_LANES.indexOf(a.lane) - TASK_LANES.indexOf(b.lane);
      if (lane) return lane;
      const time = filters.sort === "recent" ? b.activityAt - a.activityAt : a.activityAt - b.activityAt;
      return time || a.key.localeCompare(b.key);
    });
}

/** Root tasks waiting on the user: asking for input, failed, or ready to review. */
export function tasksNeedingYou(roots: readonly BoardTask[]): number {
  return roots.filter((task) => task.state !== "running" && task.state !== "done").length;
}

/** `2m`, `3h`, `5d`: the card has room for one short token. */
export function formatTaskAge(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** `14:05`, in the device's time zone. */
export function formatClock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** How long a running turn has taken: `42s`, `3m 12s`, `2h 5m`. */
export function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
