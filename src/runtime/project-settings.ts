// `ProjectSettingsPort` over `project.rename`, `project.icon.*`, and `project.config.*`.
// Writes are sent once and never auto-retried after a lost connection or timeout.

import type { HostView } from "ait-client-core";
import { signal } from "nsh";

import type {
  PaseoConfigRaw,
  PaseoConfigRevision,
  ProjectConfigRpcError,
} from "../settings/project-config-form";
import type {
  ProjectConfigReadResult,
  ProjectConfigWriteResult,
  ProjectSettingsPort,
} from "../settings/project-port";
import { type CorePort, failure, request } from "./host";
import { bareId } from "./keys";
import { num, obj, str } from "./wire";

function parseRevision(raw: unknown): PaseoConfigRevision | null {
  const o = obj(raw);
  const mtimeMs = num(o.mtimeMs);
  const size = num(o.size);
  if (mtimeMs === undefined || size === undefined) return null;
  return { mtimeMs, size };
}

function parseConfigError(raw: unknown): ProjectConfigRpcError {
  const o = obj(raw);
  const code = str(o.code);
  if (code === "project_not_found") return { code: "project_not_found" };
  if (code === "invalid_project_config") return { code: "invalid_project_config" };
  if (code === "stale_project_config") {
    return { code: "stale_project_config", currentRevision: parseRevision(o.currentRevision) };
  }
  return { code: "write_failed" };
}

export function createProjectSettingsPort(core: CorePort): ProjectSettingsPort {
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

  return {
    host(serverId) {
      const view = views().find((one) => one.serverId === serverId);
      const features = view?.features ?? [];
      return {
        online: view?.status === "online",
        canManage: view !== undefined && view.sharePermission == null,
        supportsCustomIcon: features.includes("projectCustomIcon"),
      };
    },

    meta(serverId, projectId) {
      const id = bareId(projectId);
      const found = core.tree().projects.find((p) => p.serverId === serverId && p.projectId === id);
      const wire = obj(found?.wire);
      return {
        customName: typeof wire.projectCustomName === "string" ? wire.projectCustomName : null,
        customIconRevision:
          typeof wire.projectCustomIconRevision === "string" ? wire.projectCustomIconRevision : null,
      };
    },

    async rename(serverId, projectId, customName) {
      const answer = await request(core, serverId, "project.rename.request", {
        projectId: bareId(projectId),
        customName,
      });
      return { customName: typeof answer.customName === "string" ? answer.customName : null };
    },

    async getIcon(serverId, projectId) {
      const answer = obj(
        await core.host(serverId).request("project.icon.get.request", {
          projectId: bareId(projectId),
        }),
      );
      const err = str(answer.error);
      if (err) throw failure("host_rejected", err);
      const icon = obj(answer.icon);
      const data = str(icon.data);
      const mimeType = str(icon.mimeType);
      if (!data || !mimeType) return null;
      return { data, mimeType };
    },

    async setIcon(serverId, projectId, source) {
      await request(core, serverId, "project.icon.set.request", {
        projectId: bareId(projectId),
        source,
      });
    },

    async readConfig(serverId, repoRoot): Promise<ProjectConfigReadResult> {
      const answer = obj(
        await core.host(serverId).request("project.config.read.request", { repoRoot }),
      );
      if (answer.ok === true) {
        return {
          ok: true,
          repoRoot: str(answer.repoRoot) ?? repoRoot,
          config:
            answer.config !== null && typeof answer.config === "object" && !Array.isArray(answer.config)
              ? (answer.config as PaseoConfigRaw)
              : null,
          revision: parseRevision(answer.revision),
          hasUncommittedWorktreeSetupChanges: answer.hasUncommittedWorktreeSetupChanges === true,
        };
      }
      return {
        ok: false,
        repoRoot: str(answer.repoRoot) ?? repoRoot,
        error: parseConfigError(answer.error),
      };
    },

    async writeConfig(serverId, repoRoot, config, expectedRevision): Promise<ProjectConfigWriteResult> {
      const answer = obj(
        await core.host(serverId).request("project.config.write.request", {
          repoRoot,
          config,
          expectedRevision,
        }),
      );
      if (answer.ok === true) {
        const revision = parseRevision(answer.revision) ?? { mtimeMs: 0, size: 0 };
        return {
          ok: true,
          repoRoot: str(answer.repoRoot) ?? repoRoot,
          config:
            answer.config !== null && typeof answer.config === "object" && !Array.isArray(answer.config)
              ? (answer.config as PaseoConfigRaw)
              : {},
          revision,
          hasUncommittedWorktreeSetupChanges: answer.hasUncommittedWorktreeSetupChanges === true,
        };
      }
      return {
        ok: false,
        repoRoot: str(answer.repoRoot) ?? repoRoot,
        error: parseConfigError(answer.error),
      };
    },
  };
}
