// `WorkspaceSetupPort` over `workspace.setup.*`, `workspace.worktree.*`, and `daemon.config.*`.
// Writes are sent once and never auto-retried after a lost connection or timeout.

import type { HostView } from "ait-client-core";
import { signal } from "nsh";

import type {
  HostWorkspacesConfig,
  SetupBlockedSource,
  SetupCommandSnapshot,
  SetupSnapshot,
  SetupSummary,
  WorkspaceSetupPort,
  WorktreeEntry,
} from "../panels/setup/port";
import { type CorePort, failure } from "./host";
import { bareId, splitKey } from "./keys";
import { list, num, obj, str } from "./wire";

function errText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") return raw || null;
  const o = obj(raw);
  const msg = str(o.message);
  const details = str(o.details);
  const parts = [msg, details].filter((p): p is string => Boolean(p && p.trim()));
  if (parts.length > 0) return parts.join("\n");
  return str(o.code) ?? null;
}

function parseStatus(raw: unknown): SetupSnapshot["status"] {
  const s = str(raw);
  if (s === "completed" || s === "failed" || s === "blocked") return s;
  return "running";
}

function parseSnapshot(raw: unknown): SetupSnapshot | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = obj(raw);
  const detail = obj(s.detail);
  const commands: SetupCommandSnapshot[] = list(detail.commands).map((cRaw, idx) => {
    const c = obj(cRaw);
    const st = str(c.status);
    return {
      index: num(c.index) ?? idx + 1,
      command: str(c.command) ?? "",
      cwd: str(c.cwd) ?? "",
      log: str(c.log) ?? "",
      status: st === "completed" || st === "failed" ? st : "running",
      exitCode: c.exitCode === null || c.exitCode === undefined ? null : (num(c.exitCode) ?? null),
      durationMs: num(c.durationMs),
    };
  });
  const bsRaw = s.blockedSource;
  let blockedSource: SetupBlockedSource | undefined;
  if (bsRaw && typeof bsRaw === "object" && !Array.isArray(bsRaw)) {
    const bs = obj(bsRaw);
    const headRepository = str(bs.headRepository);
    if (headRepository) {
      blockedSource = {
        kind: "change_request",
        forge: str(bs.forge) ?? "github",
        number: num(bs.number) ?? 0,
        headRepository,
      };
    }
  }
  return {
    revision: num(s.revision),
    status: parseStatus(s.status),
    worktreePath: str(detail.worktreePath) ?? "",
    branchName: str(detail.branchName) ?? "",
    log: str(detail.log) ?? "",
    commands,
    error: str(s.error) ?? null,
    blockedSource,
  };
}

function parseSummary(raw: unknown): SetupSummary | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = obj(raw);
  return {
    status: parseStatus(s.status),
    hasCommands: s.hasCommands === true,
    revision: num(s.revision),
  };
}

function parseWorkspacesConfig(raw: unknown): HostWorkspacesConfig {
  const o = obj(raw);
  const cfg = o.config !== undefined ? obj(o.config) : o;
  return {
    autoArchiveAfterMerge: cfg.autoArchiveAfterMerge === true,
    gitWorktreeSubcommand: str(cfg.gitWorktreeSubcommand),
  };
}

export function createWorkspaceSetupPort(core: CorePort): WorkspaceSetupPort {
  const hosts = signal<HostView[]>([]);
  let watching = false;
  const views = () => {
    if (!watching) {
      watching = true;
      queueMicrotask(() => {
        core.onHosts((next) => hosts.set(next));
        hosts.set(core.hosts());
      });
    }
    return hosts();
  };

  const send = async (serverId: string, method: string, params: Record<string, unknown>) => {
    const clean = JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
    return obj(await core.host(serverId).request(method, clean));
  };

  return {
    host(serverId) {
      const view = views().find((one) => one.serverId === serverId);
      const features = view?.features ?? [];
      return {
        online: view?.status === "online",
        supportsSetupRun: features.includes("workspaceSetupRun"),
        supportsSetupObservation: features.includes("workspaceSetupObservation"),
      };
    },

    async setupStatus(workspaceId) {
      const [serverId, id] = splitKey(workspaceId);
      const answer = await send(serverId, "workspace.setup.status.request", { workspaceId: id });
      return parseSnapshot(answer.snapshot);
    },

    async setupSummary(workspaceId) {
      const [serverId, id] = splitKey(workspaceId);
      const answer = await send(serverId, "workspace.setup.summary.request", { workspaceId: id });
      return parseSummary(answer.summary);
    },

    setupSubscribe(workspaceId, onUpdate, onError) {
      const [serverId, id] = splitKey(workspaceId);
      return core.host(serverId).subscribe(
        "workspace.setup.subscribe.request",
        { workspaceId: id },
        (event) => {
          if (event.type === "snapshot") {
            const result = obj(event.result);
            const resultWorkspaceId = str(result.workspaceId);
            if (resultWorkspaceId && resultWorkspaceId !== id) return;
            onUpdate(parseSnapshot(result.snapshot));
          } else if (event.type === "update") {
            const params = obj(event.params);
            const eventWorkspaceId = str(params.workspaceId);
            if (eventWorkspaceId && eventWorkspaceId !== id) return;
            onUpdate(parseSnapshot(params));
          } else if (event.type === "failed") {
            onError?.(errText(event.error) ?? "Setup subscription failed");
          }
        },
      );
    },

    async setupRun(workspaceId) {
      const [serverId, id] = splitKey(workspaceId);
      const answer = await send(serverId, "workspace.setup.run.request", { workspaceId: id });
      const err = errText(answer.error);
      if (err) throw failure("host_rejected", err);
      return { started: answer.started === true };
    },

    async listWorktrees(serverId, input) {
      const answer = await send(serverId, "workspace.worktree.list.request", {
        cwd: input.cwd,
        repoRoot: input.repoRoot,
      });
      const err = errText(answer.error);
      if (err) throw failure("checkout_error", err);
      const entries: WorktreeEntry[] = list(answer.worktrees).map((raw) => {
        const w = obj(raw);
        return {
          worktreePath: str(w.worktreePath) ?? "",
          createdAt: str(w.createdAt) ?? "",
          branchName: str(w.branchName) ?? null,
          head: str(w.head) ?? null,
        };
      });
      return entries;
    },

    async createWorktree(serverId, input) {
      const answer = await send(serverId, "workspace.worktree.create.request", {
        cwd: input.cwd,
        projectId: input.projectId ? bareId(input.projectId) : undefined,
        worktreeSlug: input.worktreeSlug || undefined,
        refName: input.refName || undefined,
        action: input.action,
      });
      const err = errText(answer.error);
      if (err) throw failure(str(answer.errorCode) ?? "host_rejected", err);
      const ws = obj(answer.workspace);
      return {
        workspaceId: str(ws.id) ?? null,
        directory: str(ws.workspaceDirectory) ?? null,
        setupSkippedReason: str(answer.setupSkippedReason),
      };
    },

    async archiveWorktree(serverId, input) {
      const answer = await send(serverId, "workspace.worktree.archive.request", {
        worktreePath: input.worktreePath,
        repoRoot: input.repoRoot,
        branchName: input.branchName,
        workspaceId: input.workspaceId ? bareId(input.workspaceId) : undefined,
        scope: input.scope ?? "worktree",
      });
      const err = errText(answer.error);
      if (err) throw failure("checkout_error", err);
      if (answer.success === false) throw failure("checkout_error", "Failed to archive worktree.");
    },

    async getWorkspacesConfig(serverId) {
      const answer = await send(serverId, "daemon.config.get.request", {});
      return parseWorkspacesConfig(answer);
    },

    async patchWorkspacesConfig(serverId, patch) {
      await send(serverId, "daemon.config.set.request", { config: patch });
    },
  };
}
