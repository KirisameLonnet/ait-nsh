// `ait <dir>` and a folder opened from the file manager, after upstream `OpenProjectListener`:
// add the directory as a project on this machine's Host and show it.

import { cleanup, effect, signal, untracked } from "nsh";

import type { AitStorePort } from "@/contracts";
import type { DaemonClientPort } from "@/contracts/transport";
import { openNewWorkspace } from "@/sidebar";
import { toast } from "@/ui";

/** Sends the add once: a failure is reported and never retried. */
export async function addLocalProject(
  store: AitStorePort,
  daemon: DaemonClientPort,
  serverId: string,
  path: string,
): Promise<void> {
  try {
    const project = await daemon.forServer(serverId).addProject(path);
    store.upsertProject(project);
    const workspace = untracked(() =>
      store.workspaces().find((one) => one.serverId === serverId && one.projectId === project.id),
    );
    if (workspace) store.selectWorkspace(serverId, workspace.id);
    else openNewWorkspace({ serverId, projectId: project.id });
  } catch (error) {
    toast.error("Unable to add project", {
      description: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Holds the path until this machine's Host is online. Call from a component body or a root. */
export function localProjectOpener(
  store: AitStorePort,
  daemon: DaemonClientPort,
): (path: string) => void {
  const pending = signal<string | null>(null);
  let alive = true;
  cleanup(() => {
    alive = false;
  });
  effect(() => {
    const path = pending();
    if (!path) return;
    const host = store
      .hosts()
      .find((one) => one.isLocal && store.hostSnapshot(one.id)?.status === "online");
    if (!host) return;
    untracked(() => {
      pending.set(null);
      if (alive) void addLocalProject(store, daemon, host.id, path);
    });
  });
  return (path) => pending.set(path);
}
