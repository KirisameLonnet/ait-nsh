// `HostSettingsPort` on the core. A write is sent once: nothing here repeats it.

import type { HostView, TreeSnapshot } from "ait-client-core";
import { signal } from "nsh";

import type * as T from "../contracts/host-settings";
import { type CorePort, request } from "./host";
import { list, obj, str } from "./wire";

/** `changed` is told after a write, so that the rest of the app reads the Host again. */
export function createHostSettingsPort(
  core: CorePort,
  changed: (serverId: string) => void = () => {},
): T.HostSettingsPort {
  const hosts = signal<HostView[]>([]);
  const tree = signal<TreeSnapshot | undefined>(undefined);
  let watching = false;
  const watch = () => {
    if (watching) return;
    watching = true;
    // A read may come from a computation, which must not write.
    queueMicrotask(() => {
      core.onHosts((next) => hosts.set(next));
      core.onTree((next) => tree.set(next));
      hosts.set(core.hosts());
      tree.set(core.tree());
    });
  };
  const view = (serverId: string) => {
    watch();
    return hosts().find((one) => one.serverId === serverId);
  };

  const send = (serverId: string, method: string, params: Record<string, unknown> = {}) =>
    request(core, serverId, method, params);
  const config = (answer: Record<string, unknown>) => obj(answer.config) as T.DaemonConfig;
  const accessRules = (answer: Record<string, unknown>): T.AccessRules => ({
    rules: list(answer.rules) as T.AccessRule[],
    recentDenials: list(answer.recentDenials) as T.RecentDenial[],
  });
  const storage = (answer: Record<string, unknown>) => answer as unknown as T.WorkspaceStorage;

  return {
    host(serverId) {
      const host = view(serverId);
      const online = host?.status === "online";
      // The core gives a guest of one project or workspace no whole-host feature.
      const guest = host?.sharePermission != null;
      return { online, wholeHost: !guest || core.host(serverId).supports("workspaceStorageMaintenance") };
    },
    supports(serverId, method) {
      // Read again when the connection changes.
      return view(serverId)?.status === "online" && core.host(serverId).implements(method);
    },

    config: async (serverId) => config(await send(serverId, "daemon.config.get.request")),
    async patchConfig(serverId, patch) {
      const applied = config(await send(serverId, "daemon.config.set.request", { config: patch }));
      changed(serverId);
      return applied;
    },
    onConfigChanged: (serverId, listener) =>
      core.host(serverId).onEvent("status.daemon_config_changed", listener),

    accessRules: async (serverId) => accessRules(await send(serverId, "rules.list.request")),
    setAccessRules: async (serverId, rules) =>
      accessRules(await send(serverId, "rules.set.request", { rules })),
    async shares(serverId) {
      const answer = await send(serverId, "share.list.request");
      return {
        shares: list(answer.shares) as T.ShareSetting[],
        groups: list(answer.groups) as T.HostShares["groups"][number][],
        recentDevices: list(answer.recentDevices) as T.SeenDevice[],
      };
    },

    storage: async (serverId) => storage(await send(serverId, "workspace.storage.get.request")),
    scanStorage: async (serverId) => storage(await send(serverId, "workspace.storage.scan.request")),
    async compactStorage(serverId) {
      const answer = await send(serverId, "workspace.storage.compact.request");
      return {
        outcomes: list(answer.outcomes) as T.CompactOutcome[],
        sharedPools: answer.sharedPools as T.StoragePool[] | undefined,
      };
    },
    async doctorStorage(serverId) {
      const answer = await send(serverId, "workspace.storage.doctor.request");
      return { outcomes: list(answer.outcomes) as T.DoctorOutcome[] };
    },
    workspaces(serverId) {
      watch();
      return (tree()?.workspaces ?? [])
        .filter((one) => one.serverId === serverId)
        .map((one) => {
          const wire = obj(one.wire);
          const diff = obj(wire.diffStat);
          return {
            id: one.workspaceId,
            name: one.title || one.name,
            directory: one.directory,
            kind: one.kind,
            archiving: one.archiving,
            dirty: obj(wire.gitRuntime).isDirty === true || Number(diff.additions ?? 0) + Number(diff.deletions ?? 0) > 0,
            members: wire.superWorkspace
              ? list(obj(wire.superWorkspace).members).map((member) => str(obj(member).name) ?? "")
              : undefined,
            sourceDirectory: str(obj(wire.isolatedDirectory).sourceDirectory),
          };
        });
    },
    async archiveWorkspace(serverId, workspaceId) {
      await send(serverId, "workspace.archive.request", { workspaceId });
    },

    async restartDaemon(serverId) {
      await send(serverId, "server.restart.request", { reason: `settings_daemon_restart_${serverId}` });
    },
  };
}
