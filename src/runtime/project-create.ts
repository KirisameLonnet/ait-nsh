// `ProjectCreatePort` over `project.github.clone`, `workspace.github.search_repositories`,
// and `project.create_directory`. Writes are sent once and never auto-retried.

import type { HostView } from "ait-client-core";
import { signal } from "nsh";

import type { ProjectDescriptor } from "../contracts/models";
import type {
  CloneProgressPhase,
  GithubRepoSearchResult,
  GithubRepository,
  ProjectCreatePort,
} from "../sidebar/project-create-port";
import { type CorePort, failure } from "./host";
import { key } from "./keys";
import { list, num, obj, str } from "./wire";

const VALID_PHASES = new Set<CloneProgressPhase>([
  "starting",
  "counting",
  "compressing",
  "receiving",
  "resolving",
  "checkout",
  "registering",
]);

function toProjectDescriptor(serverId: string, raw: unknown): ProjectDescriptor | null {
  const p = obj(raw);
  const projectId = str(p.projectId);
  const rootPath = str(p.projectRootPath);
  if (!projectId || !rootPath) return null;
  const name = str(p.projectDisplayName) ?? rootPath.split(/[\\/]/).filter(Boolean).pop() ?? projectId;
  return {
    id: key(serverId, projectId),
    serverId,
    name,
    rootPath,
    git: p.projectKind === "git",
  };
}

function toRepo(raw: unknown): GithubRepository | null {
  const r = obj(raw);
  const id = str(r.id);
  const name = str(r.name);
  const nameWithOwner = str(r.nameWithOwner);
  const cloneUrl = str(r.cloneUrl);
  if (!id || !name || !nameWithOwner || !cloneUrl) return null;
  const vis = str(r.visibility);
  const visibility = vis === "private" || vis === "internal" ? vis : "public";
  return {
    id,
    name,
    nameWithOwner,
    description: str(r.description) ?? null,
    visibility,
    updatedAt: str(r.updatedAt) ?? "",
    cloneUrl,
  };
}

export function createProjectCreatePort(core: CorePort): ProjectCreatePort {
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
      // Default to enabled when the host is online and feature table doesn't explicitly omit them.
      return {
        online: view?.status === "online",
        supportsCreateDirectory: features.includes("projectCreateDirectory"),
        supportsGithubClone: features.includes("projectGithubClone"),
        supportsGithubSearch: features.includes("workspaceGithubSearchRepositories") || features.includes("projectGithubClone"),
      };
    },

    async searchGithubRepos(serverId, query, limit = 20): Promise<GithubRepoSearchResult> {
      const answer = await send(serverId, "workspace.github.search_repositories.request", {
        query,
        limit,
      });
      const status = str(answer.status);
      if (status === "unavailable") {
        return {
          status: "unavailable",
          reason: str(answer.reason) ?? "gh_missing",
          error: str(answer.error) ?? "GitHub search is unavailable",
        };
      }
      if (status === "unauthenticated") {
        return {
          status: "unauthenticated",
          error: str(answer.error) ?? "Sign in with GitHub CLI on the Host to search repositories.",
        };
      }
      if (status === "error") {
        return {
          status: "error",
          error: str(answer.error) ?? "Unable to search GitHub repositories",
        };
      }
      const repositories = list(answer.repositories)
        .map(toRepo)
        .filter((r): r is GithubRepository => r !== null);
      return { status: "success", repositories };
    },

    async cloneGithubRepo(serverId, input) {
      const stop = input.onProgress
        ? core.host(serverId).onEvent("project.github.clone.progress", (event) => {
            const p = obj(event);
            const repo = str(p.repo) ?? "";
            if (repo && repo !== input.repo) return;
            const rawPhase = str(p.phase) as CloneProgressPhase | undefined;
            const phase = rawPhase && VALID_PHASES.has(rawPhase) ? rawPhase : "starting";
            const percent = num(p.percent) ?? 0;
            input.onProgress?.({ repo: input.repo, phase, percent });
          })
        : undefined;

      try {
        const answer = await send(serverId, "project.github.clone.request", {
          repo: input.repo.trim(),
          cloneProtocol: input.cloneProtocol,
          targetDirectory: input.targetDirectory.trim(),
          progress: Boolean(input.onProgress),
        });
        const err = str(answer.error);
        if (err) throw failure("host_rejected", err);
        const checkoutPath = str(answer.checkoutPath);
        if (!checkoutPath) throw failure("host_rejected", "Unable to clone repository");
        return {
          checkoutPath,
          project: toProjectDescriptor(serverId, answer.project),
        };
      } finally {
        stop?.();
      }
    },

    async createDirectory(serverId, parentPath, name) {
      const answer = await send(serverId, "project.create_directory.request", {
        parentPath: parentPath.trim(),
        name: name.trim(),
      });
      const err = str(answer.error);
      if (err) throw failure(str(answer.errorCode) ?? "host_rejected", err);
      const directoryPath = str(answer.directoryPath);
      if (!directoryPath) throw failure("host_rejected", "Unable to create directory");
      return {
        directoryPath,
        project: toProjectDescriptor(serverId, answer.project),
      };
    },
  };
}
