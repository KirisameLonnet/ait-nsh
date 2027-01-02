// `GitPort` over `checkout.*` protocol requests.
// Writes are sent once and never auto-retried after a lost connection or timeout.

import type { HostView } from "ait-client-core";
import { signal } from "nsh";

import type {
  BranchDetail,
  CommitEntry,
  GitPort,
  StashEntry,
} from "../panels/diff/git-port";
import { type CorePort, failure } from "./host";
import { list, num, obj, str } from "./wire";

function checkoutErrorMessage(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") return raw || null;
  const o = obj(raw);
  const message = str(o.message);
  const code = str(o.code);
  const details = str(o.details);
  const parts = [message, details].filter((p): p is string => Boolean(p && p.trim()));
  if (parts.length > 0) return parts.join("\n");
  if (code) return code;
  return null;
}

function assertSuccess(answer: Record<string, unknown>, fallback: string): void {
  const err = checkoutErrorMessage(answer.error);
  if (err) throw failure("checkout_error", err);
  if (answer.success === false) throw failure("checkout_error", fallback);
}

export function createGitPort(core: CorePort): GitPort {
  const hosts = signal<HostView[]>([]);
  let watching = false;
  const views = () => {
    if (!watching) {
      watching = true;
      queueMicrotask(() => {
        core.onHosts((next) => hosts.set(next));
        hosts.set(core.hosts());
      });
      // The signal is still empty, and a caller outside a computation asks only once.
      hosts();
      return core.hosts();
    }
    return hosts();
  };

  const resolve = (workspaceId: string) => {
    const ws = core.tree().workspaces.find((w) => w.key === workspaceId);
    if (!ws) throw failure("not_found", `Unknown workspace ${workspaceId}`);
    return { serverId: ws.serverId, cwd: ws.directory, bareWorkspaceId: ws.workspaceId };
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
        supportsCommitsList: features.includes("commitsList"),
        supportsRefresh: features.includes("checkoutRefresh"),
        supportsSetBase: features.includes("checkoutSetBase"),
        supportsRenameBranch: features.includes("checkoutRenameBranch"),
        supportsMergeFromBase: features.includes("checkoutMergeFromBase"),
      };
    },

    async listCommits(workspaceId) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.commits.list.request", { cwd });
      const err = checkoutErrorMessage(answer.error);
      if (err) throw failure("checkout_error", err);
      const commits: CommitEntry[] = list(answer.commits).map((raw) => {
        const c = obj(raw);
        return {
          sha: str(c.sha) ?? "",
          shortSha: str(c.shortSha) ?? (str(c.sha) ?? "").slice(0, 7),
          subject: str(c.subject) ?? "",
          authorName: str(c.authorName) ?? "",
          authorDate: str(c.authorDate) ?? "",
          isOnRemote: c.isOnRemote === true,
          isOnBase: typeof c.isOnBase === "boolean" ? c.isOnBase : undefined,
        };
      });
      return {
        baseRef: str(answer.baseRef) ?? null,
        commits,
      };
    },

    async branchSuggestions(workspaceId, query, limit = 30) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.branch.suggestions.request", {
        cwd,
        query: query?.trim() ? query.trim() : undefined,
        limit,
      });
      const err = checkoutErrorMessage(answer.error);
      if (err) throw failure("checkout_error", err);
      const branchDetails: BranchDetail[] = list(answer.branchDetails).map((raw) => {
        const d = obj(raw);
        return {
          name: str(d.name) ?? "",
          committerDate: num(d.committerDate) ?? 0,
          hasLocal: typeof d.hasLocal === "boolean" ? d.hasLocal : undefined,
          hasRemote: typeof d.hasRemote === "boolean" ? d.hasRemote : undefined,
          localAhead: num(d.localAhead),
          localBehind: num(d.localBehind),
        };
      });
      return {
        branches: list(answer.branches).filter((b): b is string => typeof b === "string"),
        branchDetails,
      };
    },

    async validateBranch(workspaceId, branchName) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.branch.validate.request", {
        cwd,
        branchName,
      });
      return {
        exists: answer.exists === true,
        resolvedRef: str(answer.resolvedRef) ?? null,
        isRemote: answer.isRemote === true,
        error: checkoutErrorMessage(answer.error),
      };
    },

    async switchBranch(workspaceId, branch) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.branch.switch.request", { cwd, branch });
      assertSuccess(answer, `Failed to switch to branch ${branch}.`);
      const source = answer.source === "local" || answer.source === "remote" ? answer.source : undefined;
      return { branch: str(answer.branch) ?? branch, source };
    },

    async setBase(workspaceId, baseRef) {
      const { serverId, cwd, bareWorkspaceId } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.set_base.request", {
        cwd,
        baseRef,
        workspaceId: bareWorkspaceId,
      });
      assertSuccess(answer, `Failed to set base branch to ${baseRef}.`);
    },

    async renameBranch(workspaceId, branch) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.rename_branch.request", { cwd, branch });
      assertSuccess(answer, `Failed to rename branch to ${branch}.`);
      return { currentBranch: str(answer.currentBranch) ?? null };
    },

    async stashList(workspaceId, paseoOnly = false) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.stash.list.request", { cwd, paseoOnly });
      const err = checkoutErrorMessage(answer.error);
      if (err) throw failure("checkout_error", err);
      const entries: StashEntry[] = list(answer.entries).map((raw) => {
        const s = obj(raw);
        return {
          index: num(s.index) ?? 0,
          message: str(s.message) ?? "",
          branch: str(s.branch) ?? null,
          isPaseo: s.isPaseo === true,
        };
      });
      return entries;
    },

    async stashSave(workspaceId, branch) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.stash.save.request", {
        cwd,
        branch: branch || undefined,
      });
      assertSuccess(answer, "Failed to stash changes.");
    },

    async stashPop(workspaceId, stashIndex) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.stash.pop.request", { cwd, stashIndex });
      assertSuccess(answer, "Failed to pop stash.");
    },

    async mergeFromBase(workspaceId, baseRef, requireCleanTarget) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.merge_from_base.request", {
        cwd,
        baseRef: baseRef || undefined,
        requireCleanTarget,
      });
      assertSuccess(answer, "Failed to merge from base branch.");
    },

    async refresh(workspaceId) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.refresh.request", { cwd });
      assertSuccess(answer, "Failed to refresh checkout status.");
    },
  };
}
