// Projects, workspaces, git, files, terminals, scripts, usage and schedules.

import type { ForgeSearchItem, ScheduleEntry } from "../contracts/models";
import type { CreateWorkspacePayload, DaemonClientPort, DiffResult, GitActionKind } from "../contracts/transport";
import { toSchedule, toScheduleRun } from "./convert/catalog";
import { readTurnSnapshot, snapshotDiff, toDiffResult, turnDiff } from "./convert/diff";
import type { Context } from "./context";
import { failure, unsupported } from "./host";
import { bareId, key } from "./keys";
import { workspaceTerminals } from "./terminal";
import { compact, list, num, obj, str, time } from "./wire";

/** The `modifiedAt` of the last read of each file: a write has to name it. */
export type FileMemory = Map<string, { modifiedAt: string; revision?: string }>;

type WorkspaceActions = Pick<
  DaemonClientPort,
  | "addProject"
  | "createWorkspace"
  | "probeCheckout"
  | "removeProject"
  | "editSuperMember"
  | "inspectWorkspaceRecovery"
  | "getDiff"
  | "watchDiff"
  | "getTurnDiff"
  | "getCommitDiff"
  | "discardChanges"
  | "runGitAction"
  | "searchForge"
  | "searchForgeByCwd"
  | "suggestBranches"
  | "suggestHostDirectories"
  | "listDirectory"
  | "suggestPaths"
  | "readFile"
  | "writeFile"
  | "createFileOrDir"
  | "renamePath"
  | "deletePath"
  | "getWorkspaceNotepad"
  | "terminals"
  | "runWorkspaceScript"
  | "refreshProvider"
  | "refreshUsage"
  | "saveSchedule"
  | "deleteSchedule"
  | "runScheduleNow"
  | "pauseSchedule"
  | "resumeSchedule"
  | "inspectSchedule"
  | "getScheduleLogs"
>;

const split = (path: string): [dir: string, name: string] => {
  const at = path.lastIndexOf("/");
  return at < 0 ? [".", path] : [path.slice(0, at) || "/", path.slice(at + 1)];
};

/** A worktree on a pull or merge request's own head; the number alone serves Hosts before `checkoutSource`. */
const checkoutChangeRequest = (one: NonNullable<CreateWorkspacePayload["changeRequest"]>) => ({
  action: "checkout",
  refName: one.headRefName,
  checkoutSource: compact({
    kind: "change_request",
    forge: one.forge,
    number: one.number,
    projectPath: one.projectPath,
  }),
  githubPrNumber: one.forge === "github" ? one.number : undefined,
});

/** The diff subscriptions of the workspaces on screen. */
export type DiffWatches = Map<string, { listeners: Set<() => void>; stop?: () => void }>;

/** The `checkout.*` request of a git action. */
export function gitRequest(
  action: GitActionKind,
  cwd: string,
  workspaceId: string,
  params: Record<string, unknown>,
): [string, Record<string, unknown>] {
  const text = (name: string) => str(params[name]);
  const flag = (name: string) => (typeof params[name] === "boolean" ? (params[name] as boolean) : undefined);
  const method = text("mergeMethod") ?? "merge";
  switch (action) {
    case "commit":
      return ["checkout.commit.request", { cwd, message: text("message"), addAll: flag("addAll") ?? true }];
    case "pull":
      return ["checkout.pull.request", { cwd }];
    case "push":
      return ["checkout.push.request", { cwd }];
    case "rebase":
      return ["checkout.rebase.request", { cwd }];
    case "create_pr":
      return [
        "checkout.pr.create.request",
        { cwd, title: text("title"), body: text("body"), baseRef: text("baseRef") },
      ];
    case "merge_pr":
      return ["checkout.pr.merge.request", { cwd, mergeMethod: method }];
    case "auto_merge_pr":
      return [
        "checkout.forge.set_auto_merge.request",
        { cwd, enabled: flag("enabled") ?? true, mergeMethod: text("mergeMethod") },
      ];
    case "merge_branch":
      return ["checkout.merge.request", { cwd, baseRef: text("baseRef"), strategy: text("strategy") }];
    case "reset_workspace":
      return [
        "checkout.reset_workspace.request",
        { cwd, workspaceId, initialBranch: text("initialBranch") ?? "main" },
      ];
  }
}

function toCadence(cadence: ScheduleEntry["cadence"]): Record<string, unknown> {
  if (cadence.kind === "once") return { type: "once", at: cadence.at };
  return cadence.kind === "every"
    ? { type: "every", everyMs: Math.round(cadence.intervalMinutes * 60_000) }
    : { type: "cron", expression: cadence.expression, timezone: cadence.timezone };
}

/** How long a lost creation is asked about. */
const CREATION_DEADLINE_MS = 60_000;

/**
 * What became of the creation of `idempotencyKey` whose answer was lost. It is asked about, over
 * whatever connection comes next, and never sent again.
 */
function findCreation(
  context: Context,
  serverId: string,
  idempotencyKey: string,
  lost: unknown,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined;
    let settled = false;
    const settle = (run: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      stop?.();
      run();
    };
    const deadline = setTimeout(() => settle(() => reject(lost)), CREATION_DEADLINE_MS);
    const read = (snapshot: Record<string, unknown>) => {
      const workspace = obj(snapshot.workspace);
      if (str(workspace.id)) settle(() => resolve({ workspace }));
      else if (snapshot.phase === "failed") {
        settle(() => reject(failure("host_rejected", str(snapshot.error) ?? "The workspace was not created.")));
      }
    };
    // Outside the caller's scope: the subscription must not end with the dialog that asked.
    queueMicrotask(() => {
      if (settled) return;
      stop = context
        .host(serverId)
        .subscribe("creation.subscribe.request", { kind: "workspace", idempotencyKey }, (event) => {
          if (event.type === "failed") settle(() => reject(lost));
          else if (event.type === "update") read(obj(event.params));
          else if (event.type === "snapshot") {
            const snapshot = obj(event.result).snapshot;
            // The Host never saw it: nothing was created.
            if (!snapshot) settle(() => reject(lost));
            else read(obj(snapshot));
          }
        });
      if (settled) stop();
    });
  });
}

export function createWorkspaceActions(
  context: Context,
  memory: FileMemory,
  watches: DiffWatches,
): WorkspaceActions {
  const { send, workspace, target } = context;
  /** The idempotency keys of creations not yet answered, by what they ask for. */
  const attempts = new Map<string, string>();

  /** A request about a workspace's directory. */
  const inDirectory = (workspaceId: string, method: string, params: Record<string, unknown> = {}) => {
    const place = workspace(workspaceId);
    return send(place.serverId, method, { cwd: place.directory, ...params });
  };

  const commitDiff = async (workspaceId: string, sha: string): Promise<DiffResult> => {
    const commits = await inDirectory(workspaceId, "checkout.commits.list.request");
    const commit = list(commits.commits)
      .map(obj)
      .find((one) => one.sha === sha || one.shortSha === sha);
    if (!commit) throw failure("not_found", `Unknown commit ${sha}.`);
    const files = await Promise.all(
      list(commit.files).map(async (file) => {
        const answer = await inDirectory(workspaceId, "checkout.commits.file_diff.request", {
          sha: str(commit.sha),
          path: str(obj(file).path),
        });
        return answer.file;
      }),
    );
    return toDiffResult(files.filter(Boolean), str(commits.baseRef));
  };

  return {
    async addProject(rootPath, opts) {
      const serverId = context.server();
      const answer = await send(serverId, "project.add.request", { cwd: rootPath });
      const project = obj(answer.project);
      const id = str(project.projectId);
      if (!id) throw failure("host_rejected", "The project was not added.");
      return {
        id: key(serverId, id),
        serverId,
        name: opts?.name?.trim() || str(project.projectDisplayName) || rootPath,
        rootPath: str(project.projectRootPath) ?? rootPath,
      };
    },
    async createWorkspace(payload) {
      const serverId = context.server(payload.serverId);
      const projectId = bareId(payload.projectId);
      const project = context.deps
        .tree()
        .projects.find((one) => one.key === key(serverId, projectId));
      if (!project) throw failure("not_found", "Unknown project.");
      const host = context.host(serverId);
      // An older Host ignores these fields or refuses the request; ask before sending.
      const needs = {
        "sandboxed-worktree": ["workspaceSandbox", "A sandboxed workspace on this Host"],
        readonly: ["workspaceReadOnly", "A read-only workspace on this Host"],
        "super-workspace": ["workspaceSuper", "A super workspace on this Host"],
      } as const;
      const need = needs[payload.isolation as keyof typeof needs];
      if (need && !host.supports(need[0])) throw unsupported(need[1]);
      const members = (payload.superProjectIds ?? []).map(bareId);
      if (payload.isolation === "super-workspace" && members.length === 0) {
        throw failure("core_invalid_input", "Choose at least one project.");
      }
      const worktree = payload.isolation === "worktree" || payload.isolation === "sandboxed-worktree";
      const source =
        payload.isolation === "super-workspace"
          ? { kind: "super_workspace", projectIds: members }
          : worktree
            ? {
                kind: "worktree",
                projectId,
                cwd: project.rootPath,
                ...(payload.changeRequest
                  ? checkoutChangeRequest(payload.changeRequest)
                  : {
                      action: payload.baseBranch || payload.branchName ? "branch-off" : undefined,
                      baseBranch: payload.baseBranch,
                      branchName: payload.branchName,
                    }),
                sandbox: payload.isolation === "sandboxed-worktree" ? "worktree_writes" : undefined,
              }
            : {
                kind: "directory",
                path: project.rootPath,
                projectId,
                sandbox: payload.isolation === "readonly" ? "read_only" : undefined,
              };
      const request = {
        title: payload.title?.trim() || undefined,
        source,
        firstAgentContext: payload.initialPrompt ? { prompt: payload.initialPrompt } : undefined,
      };
      // The same ask keeps its key until it succeeds, so trying again cannot make a second one.
      const intent = JSON.stringify([serverId, request]);
      const idempotencyKey = attempts.get(intent) ?? crypto.randomUUID();
      attempts.set(intent, idempotencyKey);
      let answer: Record<string, unknown>;
      try {
        answer = await send(serverId, "workspace.create.request", { idempotencyKey, ...request });
      } catch (error) {
        const code = (error as { code?: string }).code;
        const lost = code === "core_connection_lost" || code === "core_timeout";
        if (!lost) attempts.delete(intent);
        if (!lost || !host.supports("creationLifecycle")) throw error;
        answer = await findCreation(context, serverId, idempotencyKey, error);
      }
      const id = str(obj(answer.workspace).id);
      if (!id) throw failure("host_rejected", "The workspace was not created.");
      attempts.delete(intent);
      return { workspaceId: key(serverId, id) };
    },
    async probeCheckout(serverId, path) {
      const status = await send(context.server(serverId), "checkout.status.get.request", { cwd: path });
      if (status.isGit === true) {
        // A HEAD with no commit cannot be branched from.
        return { worktree: obj(status.branchStatus).headSha !== null, copies: false };
      }
      const copies = status.canIsolateDirectory === true;
      return { worktree: copies, copies };
    },
    async removeProject(serverId, projectId) {
      await send(context.server(serverId), "project.remove.request", { projectId: bareId(projectId) });
    },
    async editSuperMember(workspaceId, edit, projectId) {
      const [serverId, id] = target(workspaceId);
      await send(serverId, `workspace.member.${edit}.request`, {
        workspaceId: id,
        projectId: bareId(projectId),
      });
    },
    async inspectWorkspaceRecovery(workspaceId) {
      const [serverId, id] = target(workspaceId);
      const state = obj((await send(serverId, "workspace.recovery.inspect.request", { workspaceId: id })).state);
      if (state.kind !== "recoverable") return { status: "unavailable", reason: str(state.message) };
      return { status: state.action === "unarchive" ? "unarchive" : "restore" };
    },
    async getDiff(workspaceId, mode, opts) {
      const answer = await inDirectory(workspaceId, "checkout.diff.get.request", {
        compare: { mode, baseRef: opts?.baseRef, ignoreWhitespace: opts?.ignoreWhitespace },
      });
      return toDiffResult(list(answer.files), opts?.baseRef);
    },
    watchDiff(workspaceId, onChange) {
      const place = workspace(workspaceId);
      let watch = watches.get(place.key);
      if (!watch) {
        const made: { listeners: Set<() => void>; stop?: () => void } = { listeners: new Set() };
        watches.set(place.key, made);
        watch = made;
        // Outside the caller's scope: the subscription is shared and ends with its last listener.
        queueMicrotask(() => {
          if (watches.get(place.key) !== made) return;
          let seen = false;
          made.stop = context
            .host(place.serverId)
            .subscribe(
              "checkout.diff.subscribe.request",
              { cwd: place.directory, compare: { mode: "uncommitted" } },
              (event) => {
                // The first snapshot is what was just loaded; a later one follows a reconnect.
                if (event.type === "update" || (event.type === "snapshot" && seen)) {
                  [...made.listeners][0]?.();
                }
                seen ||= event.type === "snapshot";
              },
            );
        });
      }
      const held = watch;
      held.listeners.add(onChange);
      return () => {
        held.listeners.delete(onChange);
        if (held.listeners.size === 0 && watches.get(place.key) === held) {
          watches.delete(place.key);
          held.stop?.();
        }
      };
    },
    async getTurnDiff(workspaceId, turnId, path, agentId) {
      const [serverId] = target(workspaceId);
      const place = workspace(workspaceId);
      const agents = agentId
        ? [agentId]
        : context.deps
            .tree()
            .agents.filter((one) => one.serverId === serverId && one.workspaceId === place.workspaceId)
            .map((one) => one.key);
      for (const id of agents) {
        const rows = context.session(id).timeline().rows.filter((row) => row.turnId === turnId);
        for (const row of rows) {
          const files = row.body.kind === "plugin" ? readTurnSnapshot(row.body.wire) : undefined;
          const recorded = files && snapshotDiff(files, path);
          if (recorded) return recorded;
        }
        const calls = rows.flatMap((row) => (row.body.kind === "tool_call" ? [row.body.call] : []));
        if (calls.length > 0) return turnDiff(calls, path);
      }
      return { patch: "", files: [] };
    },
    getCommitDiff: commitDiff,
    async discardChanges(workspaceId, paths) {
      if (paths.length === 0) return;
      await inDirectory(workspaceId, "checkout.discard_changes.request", { paths });
    },
    async runGitAction(workspaceId, action, params = {}) {
      const place = workspace(workspaceId);
      const [method, sent] = gitRequest(action, place.directory, place.workspaceId, params);
      await send(place.serverId, method, sent);
    },
    async searchForge(workspaceId, query, opts) {
      const answer = await inDirectory(workspaceId, "forge.search.request", {
        query,
        limit: opts?.limit,
        kinds: opts?.kinds,
        state: opts?.state,
      });
      return list(answer.items).map((raw) => {
        const one = obj(raw);
        return compact({
          ...one,
          kind: one.kind === "issue" || one.kind === "github-issue" ? "issue" : "change_request",
          number: num(one.number) ?? 0,
          title: str(one.title) ?? "",
          url: str(one.url) ?? "",
          state: str(one.state) ?? "open",
          labels: list(one.labels).map(String),
        }) as unknown as ForgeSearchItem;
      });
    },
    async searchForgeByCwd(serverId, cwd, query, opts) {
      const answer = await send(context.server(serverId), "forge.search.request", {
        cwd,
        query,
        limit: opts?.limit,
        kinds: opts?.kinds,
        state: opts?.state,
      });
      return list(answer.items).map((raw) => {
        const one = obj(raw);
        return compact({
          ...one,
          kind: one.kind === "issue" || one.kind === "github-issue" ? "issue" : "change_request",
          number: num(one.number) ?? 0,
          title: str(one.title) ?? "",
          url: str(one.url) ?? "",
          state: str(one.state) ?? "open",
          labels: list(one.labels).map(String),
        }) as unknown as ForgeSearchItem;
      });
    },
    async suggestBranches(serverId, cwd, query, limit = 50) {
      const answer = await send(context.server(serverId), "checkout.branch.suggestions.request", {
        cwd,
        query: query || undefined,
        limit,
      });
      const details = list(answer.branchDetails).flatMap((raw) => {
        const one = obj(raw);
        const name = str(one.name);
        if (!name) return [];
        const committerDate = num(one.committerDate);
        const ahead = num(one.ahead);
        const behind = num(one.behind);
        return [
          {
            name,
            ...(committerDate !== undefined ? { committerDate } : {}),
            ...(ahead !== undefined ? { ahead } : {}),
            ...(behind !== undefined ? { behind } : {}),
          },
        ];
      });
      if (details.length > 0) return details;
      return list(answer.branches)
        .map(String)
        .filter(Boolean)
        .map((name) => ({ name }));
    },
    async suggestHostDirectories(serverId, query, limit = 30) {
      const answer = await send(context.server(serverId), "directory.suggestions.request", {
        query,
        limit,
        includeFiles: false,
        includeDirectories: true,
      });
      const entries = list(answer.entries)
        .map(obj)
        .filter((one) => one.kind === "directory" || one.kind === undefined)
        .map((one) => str(one.path) ?? "")
        .filter(Boolean);
      return entries.length > 0 ? entries : list(answer.directories).map(String).filter(Boolean);
    },
    async listDirectory(workspaceId, dirPath) {
      const answer = await inDirectory(workspaceId, "fs.explorer.request", { path: dirPath || ".", mode: "list" });
      return list(obj(answer.directory).entries).map((raw) => {
        const entry = obj(raw);
        return {
          path: str(entry.path) ?? "",
          name: str(entry.name) ?? "",
          isDir: entry.kind === "directory",
          size: num(entry.size),
          modifiedAt: time(entry.modifiedAt),
        };
      });
    },
    async suggestPaths(workspaceId, query, opts) {
      const answer = await inDirectory(workspaceId, "directory.suggestions.request", {
        query,
        limit: 50,
        includeFiles: opts?.includeFiles ?? true,
        includeDirectories: opts?.includeDirectories ?? true,
      });
      const entries = list(answer.entries).map((one) => str(obj(one).path) ?? "");
      return entries.length > 0 ? entries : list(answer.directories).map(String);
    },
    async readFile(workspaceId, path) {
      const place = workspace(workspaceId);
      const file = await context
        .host(place.serverId)
        .readFile({ cwd: place.directory, path, mode: "file", acceptBinary: true });
      const binary = file.encoding === "binary";
      memory.set(`${place.key}\n${path}`, { modifiedAt: file.modifiedAt, revision: file.revision ?? undefined });
      return {
        content: binary ? "" : new TextDecoder().decode(file.bytes),
        revision: file.revision ?? file.modifiedAt,
        modifiedAt: time(file.modifiedAt) ?? 0,
        binary: binary || undefined,
        mimeType: file.mime,
      };
    },
    async writeFile(workspaceId, path, content, expectedRevision) {
      const place = workspace(workspaceId);
      const id = `${place.key}\n${path}`;
      const known = memory.get(id);
      if (!known) throw failure("core_invalid_input", "Read the file before writing it.");
      const answer = await send(place.serverId, "fs.file.write.request", {
        cwd: place.directory,
        path,
        content,
        expectedModifiedAt: known.modifiedAt,
        expectedRevision: known.revision === undefined ? undefined : expectedRevision,
      });
      const result = obj(answer.result);
      if (result.status === "conflict") throw failure("conflict", "The file changed on the Host.");
      if (result.status !== "written") throw failure("host_rejected", str(result.error) ?? "The file was not written.");
      const modifiedAt = str(result.modifiedAt) ?? "";
      const revision = str(result.revision);
      memory.set(id, { modifiedAt, revision });
      return { revision: revision ?? modifiedAt, modifiedAt: time(modifiedAt) ?? 0 };
    },
    async createFileOrDir(workspaceId, path, isDir) {
      const [parentPath, name] = split(path);
      await inDirectory(workspaceId, "fs.entry.create.request", {
        parentPath,
        name,
        kind: isDir ? "directory" : "file",
      });
    },
    async renamePath(workspaceId, oldPath, newPath) {
      const [from] = split(oldPath);
      const [to, name] = split(newPath);
      if (from !== to) throw unsupported("Moving a file to another directory");
      await inDirectory(workspaceId, "fs.entry.rename.request", { path: oldPath, name });
    },
    async deletePath(workspaceId, path) {
      await inDirectory(workspaceId, "fs.entry.delete.request", { path });
    },
    async getWorkspaceNotepad(workspaceId) {
      const [serverId, id] = target(workspaceId);
      const answer = await send(serverId, "workspace.notepad.get.request", { workspaceId: id });
      return { directory: str(answer.directory) ?? "", path: str(answer.path) ?? "" };
    },
    terminals: (workspaceId) => workspaceTerminals(context, workspaceId),
    async runWorkspaceScript(workspaceId, scriptId, action) {
      const [serverId, id] = target(workspaceId);
      const params = { workspaceId: id, scriptName: scriptId };
      if (action !== "start") await send(serverId, "workspace.script.stop.request", params);
      if (action !== "stop") await send(serverId, "workspace.script.start.request", params);
    },
    async refreshProvider(serverId, providerId) {
      await send(context.server(serverId), "provider.snapshot.refresh.request", { providers: [providerId] });
    },
    async refreshUsage(serverId, providerId) {
      await send(context.server(serverId), "provider.usage.list.request", { providerId, forceRefresh: true });
    },
    async saveSchedule(entry) {
      const serverId = context.server(entry.serverId || undefined);
      const isExistingAgent = entry.targetType === "agent" && Boolean(entry.targetAgentId);
      const agentConfig = compact({
        provider: entry.providerId,
        model: entry.modelId,
        modeId: entry.modeId,
        thinkingOptionId: entry.thinkingOptionId,
        archiveOnFinish: entry.archiveOnFinish,
      });
      let answer: Record<string, unknown>;
      // A schedule the Host knows has a key for an id.
      if (entry.id.startsWith(`${serverId}/`)) {
        const scheduleId = bareId(entry.id);
        answer = await send(
          serverId,
          "schedule.update.request",
          compact({
            scheduleId,
            name: entry.name,
            prompt: entry.prompt,
            cadence: toCadence(entry.cadence),
            workspaceId: entry.workspaceId ? bareId(entry.workspaceId) : undefined,
            startAt: entry.cadence.kind === "once" ? null : entry.startAt ?? null,
            expiresAt: entry.expiresAt ?? null,
            maxRuns: entry.cadence.kind === "once" ? null : entry.maxRuns ?? null,
            target: isExistingAgent ? { type: "agent", agentId: bareId(entry.targetAgentId!) } : undefined,
            newAgentConfig: !isExistingAgent ? agentConfig : undefined,
          }),
        );
        const paused = obj(answer.schedule).status === "paused";
        if (paused !== (entry.status === "paused")) {
          answer = await send(serverId, `schedule.${entry.status === "paused" ? "pause" : "resume"}.request`, {
            scheduleId,
          });
        }
      } else {
        if (!entry.workspaceId) {
          throw failure("core_invalid_input", "A schedule needs a workspace.");
        }
        if (isExistingAgent) {
          if (!entry.targetAgentId) {
            throw failure("core_invalid_input", "Select an execution agent.");
          }
        } else if (!entry.providerId) {
          throw failure("core_invalid_input", "A schedule needs a provider.");
        }
        const target = isExistingAgent
          ? { type: "agent", agentId: bareId(entry.targetAgentId!) }
          : { type: "new-agent", config: agentConfig };
        answer = await send(
          serverId,
          "schedule.create.request",
          compact({
            workspaceId: bareId(entry.workspaceId),
            prompt: entry.prompt,
            name: entry.name,
            cadence: toCadence(entry.cadence),
            startAt: entry.cadence.kind === "once" ? undefined : entry.startAt,
            expiresAt: entry.expiresAt,
            maxRuns: entry.cadence.kind === "once" ? undefined : (entry.maxRuns ?? undefined),
            quotaFailureId: entry.quotaFailureId,
            target,
          }),
        );
      }
      return answer.schedule ? toSchedule(serverId, answer.schedule) : entry;
    },
    async deleteSchedule(serverId, scheduleId) {
      await send(context.server(serverId), "schedule.delete.request", { scheduleId: bareId(scheduleId) });
    },
    async runScheduleNow(serverId, scheduleId) {
      await send(context.server(serverId), "schedule.run_once.start.request", { scheduleId: bareId(scheduleId) });
    },
    async pauseSchedule(serverId, scheduleId) {
      const sid = context.server(serverId);
      const answer = await send(sid, "schedule.pause.request", { scheduleId: bareId(scheduleId) });
      return answer.schedule ? toSchedule(sid, answer.schedule) : null;
    },
    async resumeSchedule(serverId, scheduleId) {
      const sid = context.server(serverId);
      const answer = await send(sid, "schedule.resume.request", { scheduleId: bareId(scheduleId) });
      return answer.schedule ? toSchedule(sid, answer.schedule) : null;
    },
    async inspectSchedule(serverId, scheduleId) {
      const sid = context.server(serverId);
      const answer = await send(sid, "schedule.inspect.request", { scheduleId: bareId(scheduleId) });
      return answer.schedule ? toSchedule(sid, answer.schedule) : null;
    },
    async getScheduleLogs(serverId, scheduleId) {
      const sid = context.server(serverId);
      const answer = await send(sid, "schedule.logs.request", { scheduleId: bareId(scheduleId) });
      return list(answer.runs).map((one) => toScheduleRun(sid, one));
    },
  };
}
