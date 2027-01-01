// "Online Service sync" of a host: the daemon publishes itself with an authorization the account
// approves once. Behaviour of the original `online-service-host-sync.ts`.

import { Core } from "ait-client-core";
import { context, Storage } from "nsh";

import type { AccountPort } from "./account";

export interface Publication {
  readonly serverId: string;
  readonly instanceId: string;
  readonly platform: string;
  readonly management?: { readonly autonomous?: boolean; readonly phase?: string };
  readonly hub: {
    readonly status: {
      readonly online: boolean;
      readonly connecting: boolean;
      readonly error: string | null;
    };
  };
}

export type HostRequest = (serverId: string, method: string, params: Record<string, unknown>) => Promise<unknown>;

export const HostRequestContext = context<HostRequest>((serverId, method, params) =>
  Core.host(serverId).request(method, params as never, undefined),
);

/** Phases in which the daemon has no authorization it can use. */
const UNAUTHORIZED = ["unauthorized", "disconnected", "reauthorization_required", "protocol_error", "storage_error"];
const OFFICIAL = ["https://aitapp.cn/api", "https://hub.ait-app.com/api"];

export const publishes = (publication: Publication) =>
  !UNAUTHORIZED.includes(publication.management?.phase ?? "");

export async function publicationStatus(request: HostRequest, serverId: string): Promise<Publication> {
  const status = (await request(serverId, "publication.status.request", {})) as Publication;
  if (status.serverId !== serverId) throw new Error("The host identity has changed. Reconnect first.");
  return status;
}

/** Approves one machine authorization; the daemon consumes it and keeps its own credentials. */
async function authorize(account: AccountPort, status: Publication, name: string) {
  const view = account.view();
  if (view.userName == null) throw new Error("Sign in first.");
  if (!OFFICIAL.includes(view.centerUrl ?? "")) {
    throw new Error("This daemon uses the official account service. Sign in there to authorize it.");
  }
  const started = Date.now();
  const codes = (await account.request("POST", "/v1/auth/device/authorize", {
    client_id: "ait-daemon",
    machine: { server_id: status.serverId, display_name: name, platform: status.platform },
  })) as { device_code: string; user_code: string; expires_in: number; interval: number };
  if (!Number.isInteger(codes.expires_in) || codes.expires_in < 1 || codes.expires_in > 600) {
    throw new Error("The service returned an invalid machine authorization.");
  }
  await account.request("POST", "/v1/auth/device/approve", { user_code: codes.user_code });
  return {
    kind: "device_code",
    device_code: codes.device_code,
    user_code: codes.user_code,
    request_id: crypto.randomUUID(),
    expires_at: new Date(started + codes.expires_in * 1000).toISOString(),
    interval: codes.interval,
  };
}

const stoppedKey = (serverId: string) => `ait.online-service.stopped.${serverId}`;

export async function startSync(
  account: AccountPort,
  request: HostRequest,
  serverId: string,
  name: string,
  mode: "explicit" | "initial" = "explicit",
): Promise<Publication> {
  const status = await publicationStatus(request, serverId);
  if (!status.management?.autonomous) throw new Error("Update the host to use daemon-owned publication.");
  if (mode === "explicit") await Storage.removeItem(stoppedKey(serverId));
  if (publishes(status)) return status;
  const authorization = await authorize(account, status, name);
  return (await request(serverId, "publication.authorize.request", { authorization, mode })) as Publication;
}

export async function stopSync(request: HostRequest, serverId: string): Promise<Publication> {
  const status = await publicationStatus(request, serverId);
  if (!status.management?.autonomous) throw new Error("Update the host to control its server connection.");
  // Remembered first: a default publication must never undo a manual stop.
  await Storage.setItem(stoppedKey(serverId), "1");
  return (await request(serverId, "publication.stop.request", {})) as Publication;
}

/** Publishes the built-in daemon by default, once, unless the user stopped it. */
export async function syncBuiltIn(
  account: AccountPort,
  request: HostRequest,
  serverId: string,
  name: string,
): Promise<void> {
  if (account.view().phase !== "online" || (await Storage.getItem(stoppedKey(serverId)))) return;
  const status = await publicationStatus(request, serverId);
  if (status.management?.phase !== "unauthorized") return;
  await startSync(account, request, serverId, name, "initial");
}
