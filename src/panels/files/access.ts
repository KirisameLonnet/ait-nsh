// Whether this client may change a workspace; every panel asks the same question.
import type { AitStorePort } from "@/contracts";

export function isReadOnly(store: AitStorePort, workspaceId: string): boolean {
  const workspace = store.workspaces().find((item) => item.id === workspaceId);
  // Unknown, such as on a Host hidden since the panel opened: nothing may be written.
  if (!workspace || workspace.viewerOnly || workspace.isolation === "readonly") return true;
  const host = (store.allHosts?.() ?? store.hosts()).find((item) => item.id === workspace.serverId);
  return host?.shareGrants?.some((grant) => grant.readonly && grant.scope === "node") ?? false;
}
