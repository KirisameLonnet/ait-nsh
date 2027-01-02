// Whether this client may change a workspace; every panel asks the same question.
import type { AitStorePort } from "@/contracts";
import { mayWrite } from "@/hosts/shared-prefs";

// Each caller names the method it writes with, so a grant opens that and nothing beside it.
export function isReadOnly(store: AitStorePort, workspaceId: string, method: string): boolean {
  const workspace = store.workspaces().find((item) => item.id === workspaceId);
  // Unknown, such as on a Host hidden since the panel opened: nothing may be written.
  if (!workspace || workspace.isolation === "readonly" || !mayWrite(store, workspace, method)) return true;
  const host = (store.allHosts?.() ?? store.hosts()).find((item) => item.id === workspace.serverId);
  return host?.shareGrants?.some((grant) => grant.readonly && grant.scope === "node") ?? false;
}
