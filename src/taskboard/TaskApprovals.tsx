import type { JSX } from "nsh";

import {
  AitStoreContext,
  type AitStorePort,
  DaemonClientContext,
  type DaemonClientPort,
} from "@/contracts";
import { PermissionQueuePanel } from "@/approvals";

import type { TaskBoardPort } from "./taskboard-port";

/**
 * The stream view's approval queue, scoped to one host: the same cards, waiting and uncertain
 * states, with reads and replies routed through the board's port.
 */
export function TaskApprovals(props: {
  readonly port: TaskBoardPort;
  readonly serverId: string;
  readonly agentId: string;
  readonly leadingActions?: JSX.Element;
  readonly onViewSession: () => void;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const scopedStore: AitStorePort = {
    ...store,
    pendingPermissions: (agentId) => props.port.pendingPermissions(props.serverId, agentId),
  };
  const scopedDaemon: DaemonClientPort = {
    ...daemon,
    respondPermission: (agentId, requestId, payload) =>
      props.port.respondPermission(props.serverId, agentId, requestId, payload),
  };

  return (
    <AitStoreContext.Provider value={scopedStore}>
      <DaemonClientContext.Provider value={scopedDaemon}>
        <PermissionQueuePanel
          compact
          agentId={props.agentId}
          leadingActions={props.leadingActions}
          onViewSession={props.onViewSession}
        />
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}
