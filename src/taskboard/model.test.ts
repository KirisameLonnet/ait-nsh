import { describe, expect, test } from "nsh/test";

import type { Agent, PermissionRequest, SubagentSummary, WorkspaceDescriptor } from "../contracts";
import {
  buildTaskBoard,
  filterTaskBoard,
  formatElapsed,
  formatTaskAge,
  ownLane,
  ownState,
  TASK_LANES,
  type TaskAgentDetail,
  taskActions,
  type TaskBoardHost,
  type TaskFilters,
  taskKey,
  taskLane,
  tasksNeedingYou,
} from "./model";

const workspace = (id: string, over: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor => ({
  id,
  serverId: "one",
  projectId: "p1",
  projectName: "nsh",
  title: id,
  path: `/work/${id}`,
  isolation: "local",
  status: "done",
  unread: false,
  pinned: false,
  updatedAt: 0,
  labelIds: [],
  ...over,
});

const agent = (id: string, over: Partial<Agent> = {}): Agent => ({
  id,
  serverId: "one",
  workspaceId: "main",
  title: id,
  status: "idle",
  providerId: "claude",
  modelId: "opus",
  modeId: "default",
  unread: false,
  subagents: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const summary = (id: string, over: Partial<SubagentSummary> = {}): SubagentSummary => ({
  id,
  parentAgentId: "root",
  kind: "provider_native",
  title: id,
  status: "idle",
  updatedAt: 1,
  ...over,
});

const permission = (id: string): PermissionRequest => ({
  id,
  agentId: "a",
  kind: "tool",
  title: "Run",
  createdAt: 1,
  options: [],
  phase: "open",
});

const host = (
  serverId: string,
  agents: readonly Agent[],
  over: Partial<TaskBoardHost> & {
    details?: Record<string, TaskAgentDetail>;
    asking?: readonly string[];
  } = {},
): TaskBoardHost => ({
  serverId,
  label: `Host ${serverId}`,
  shared: false,
  agents,
  workspaces: [workspace("main")],
  detail: (id) => over.details?.[id],
  permissions: (id) => (over.asking?.includes(id) ? [permission(`q-${id}`)] : []),
  ...over,
});

const filters = (over: Partial<TaskFilters> = {}): TaskFilters => ({
  hostId: null,
  projectKey: null,
  search: "",
  sort: "recent",
  ...over,
});

const find = (model: ReturnType<typeof buildTaskBoard>, id: string, server = "one") =>
  model.byKey.get(taskKey(server, id))!;

describe("task lanes", () => {
  test("use four lanes and route failures to To review while preserving failed state", () => {
    expect(TASK_LANES).toEqual(["needs_input", "running", "review", "done"]);
    expect(taskLane("failed")).toBe("review");
    expect(taskLane("review")).toBe("review");
  });

  test("put a pending request before every other state", () => {
    expect(ownState("running", true, 1, {})).toBe("needs_input");
    expect(ownState("error", false, 0, { attentionReason: "permission" })).toBe("needs_input");
    expect(ownState("waiting_permission", false, 0, {})).toBe("needs_input");
    expect(ownLane("waiting_permission", false, 0, {})).toBe("needs_input");
  });

  test("separate failures, running turns, unread results and finished work", () => {
    expect(ownState("error", true, 0, {})).toBe("failed");
    expect(ownLane("error", true, 0, {})).toBe("review");
    expect(ownState("running", true, 0, {})).toBe("running");
    expect(ownState("idle", false, 0, { turnStartedAt: 5 })).toBe("running");
    expect(ownState("idle", true, 0, {})).toBe("review");
    expect(ownState("idle", true, 0, { requiresAttention: false })).toBe("done");
    expect(ownState("idle", false, 0, {})).toBe("done");
  });

  test("trust an observed child's last known state over the agent status", () => {
    expect(ownState("idle", false, 0, { observation: "running" })).toBe("running");
    expect(ownState("idle", false, 0, { observation: "failed" })).toBe("failed");
    expect(ownLane("idle", false, 0, { observation: "failed" })).toBe("review");
    expect(ownState("running", false, 0, { observation: "completed" })).toBe("done");
    expect(ownState("idle", false, 0, { observation: "unknown" })).toBe("review");
  });
});

describe("task grouping", () => {
  test("lifts a parent to its most urgent child and latest activity", () => {
    const model = buildTaskBoard([
      host(
        "one",
        [
          agent("root", { status: "idle", unread: true }),
          agent("child", { parentAgentId: "root", status: "running", updatedAt: 9 }),
        ],
        {},
      ),
    ]);
    expect(model.roots.length).toBe(1);
    expect(find(model, "root").ownState).toBe("review");
    expect(find(model, "root").ownLane).toBe("review");
    expect(find(model, "root").state).toBe("running");
    expect(find(model, "root").lane).toBe("running");
    expect(find(model, "root").activityAt).toBe(9);
  });

  test("keeps failed state on a parent whose child failed and places it in To review", () => {
    const model = buildTaskBoard([
      host("one", [
        agent("root", { status: "idle" }),
        agent("child", { parentAgentId: "root", status: "error", updatedAt: 12 }),
      ]),
    ]);
    expect(find(model, "root").state).toBe("failed");
    expect(find(model, "root").lane).toBe("review");
    expect(tasksNeedingYou(model.roots)).toBe(1);
    expect(taskActions(find(model, "child"), true).markRead).toBe(false);
  });

  test("groups a child on another of the account's hosts, but never across a share", () => {
    const remote = { details: { kid: { remoteParent: { serverId: "one", agentId: "root" } } } };
    const hosts = (shared: boolean) => [
      host("one", [agent("root")]),
      host("two", [agent("kid", { serverId: "two" })], { ...remote, shared }),
    ];
    expect(buildTaskBoard(hosts(false)).roots.length).toBe(1);
    expect(buildTaskBoard(hosts(true)).roots.length).toBe(2);
  });

  test("lists a summary-only child as read-only, and a remote one only when its host is here", () => {
    const root = agent("root", {
      subagents: [summary("native"), summary("elsewhere", { remoteHostId: "two" })],
    });
    const model = buildTaskBoard([host("one", [root])]);
    expect(find(model, "native").observed).toBe(true);
    expect(model.byKey.size).toBe(2);
    const both = buildTaskBoard([
      host("one", [root]),
      host("two", [agent("elsewhere", { serverId: "two" })]),
    ]);
    expect(both.roots.length).toBe(1);
    expect(find(both, "elsewhere", "two").observed).toBe(false);
  });

  test("keeps agents whose ancestry loops and drops archived ones", () => {
    const model = buildTaskBoard([
      host("one", [
        agent("a", { parentAgentId: "b" }),
        agent("b", { parentAgentId: "a" }),
        agent("gone", { status: "archived" }),
      ]),
    ]);
    expect(model.byKey.size).toBe(2);
    expect(model.roots.length).toBe(2);
  });
});

describe("task actions", () => {
  test("stop a live turn and archive only a quiet family", () => {
    const model = buildTaskBoard([
      host("one", [
        agent("root"),
        agent("child", { parentAgentId: "root", status: "running" }),
        agent("done"),
      ]),
    ]);
    expect(taskActions(find(model, "child"), true).stop).toBe(true);
    expect(taskActions(find(model, "root"), true).archive).toBe(false);
    expect(taskActions(find(model, "done"), true).archive).toBe(true);
  });

  test("offer nothing while the host is offline", () => {
    const model = buildTaskBoard([host("one", [agent("a", { status: "running" })])]);
    expect(taskActions(find(model, "a"), false)).toEqual({
      approve: false,
      stop: false,
      markRead: false,
      archive: false,
    });
  });

  test("leave a read-only child alone unless the host says it can be archived", () => {
    const observed = (supportsArchive?: boolean) =>
      find(
        buildTaskBoard([
          host("one", [agent("a", { unread: true })], {
            details: { a: { management: "observed", supportsArchive } },
          }),
        ]),
        "a",
      );
    expect(taskActions(observed(), true)).toEqual({
      approve: false,
      stop: false,
      markRead: false,
      archive: false,
    });
    expect(taskActions(observed(true), true).archive).toBe(true);
  });
});

describe("task filters", () => {
  const model = buildTaskBoard([
    host("one", [
      agent("old", { title: "Parser", updatedAt: 1, unread: true }),
      agent("new", { title: "Renderer", updatedAt: 5, unread: true }),
      agent("child", { title: "Tokenizer", parentAgentId: "old", updatedAt: 2 }),
      agent("asking", { title: "Deploy", updatedAt: 0 }),
    ], { asking: ["asking"] }),
  ]);
  const titles = (over: Partial<TaskFilters>) =>
    filterTaskBoard(model.roots, filters(over)).map((task) => task.title);

  test("order by lane, then by activity in the chosen direction", () => {
    expect(titles({})).toEqual(["Deploy", "Renderer", "Parser"]);
    expect(titles({ sort: "oldest" })).toEqual(["Deploy", "Parser", "Renderer"]);
  });

  test("match every word against any member of a family", () => {
    expect(titles({ search: "tokenizer opus" })).toEqual(["Parser"]);
    expect(titles({ search: "/work/main" }).length).toBe(3);
    expect(titles({ search: "tokenizer deploy" })).toEqual([]);
    expect(titles({ hostId: "two" })).toEqual([]);
  });

  test("count the roots that wait on the user", () => {
    expect(tasksNeedingYou(model.roots)).toBe(3);
  });
});

describe("task times", () => {
  test("stay one short token", () => {
    expect(formatTaskAge(0, 30_000)).toBe("now");
    expect(formatTaskAge(0, 120_000)).toBe("2m");
    expect(formatTaskAge(0, 7_200_000)).toBe("2h");
    expect(formatTaskAge(0, 172_800_000)).toBe("2d");
    expect(formatElapsed(42_000)).toBe("42s");
    expect(formatElapsed(192_000)).toBe("3m 12s");
    expect(formatElapsed(7_500_000)).toBe("2h 5m");
  });
});
