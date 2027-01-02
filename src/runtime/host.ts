// Requests to a Host through the core: the errors answers carry become rejections.

import type { Core } from "ait-client-core";

import { obj, str } from "./wire";

/** The part of the core the runtime uses; a test passes a plain object. */
export type CorePort = Pick<
  typeof Core,
  | "start"
  | "fileTarget"
  | "hosts"
  | "onHosts"
  | "addHost"
  | "renameHost"
  | "removeHost"
  | "host"
  | "tree"
  | "onTree"
  | "setPreferences"
  | "setPresence"
>;

/** A rejection with the core's `code`. */
export function failure(code: string, message: string): Error & { code: string; retryable: boolean } {
  return Object.assign(new Error(message), { code, retryable: false });
}

export function unsupported(what: string): Error {
  return failure("core_unsupported", `${what} is not supported.`);
}

/** Throws what a successful answer carries as its refusal; returns the answer. */
export function accepted(result: unknown): Record<string, unknown> {
  const answer = obj(result);
  const error = str(answer.error) ?? str(obj(answer.error).message);
  if (error) throw failure(str(obj(answer.error).code) ?? str(answer.errorCode) ?? "host_rejected", error);
  if (answer.accepted === false || answer.success === false) {
    throw failure("host_rejected", "The Host refused the request.");
  }
  return answer;
}

export async function request(
  core: CorePort,
  serverId: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // `undefined` members are not part of the request.
  const sent = JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
  return accepted(await core.host(serverId).request(method, sent));
}
