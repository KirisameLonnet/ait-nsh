// Shared reactive state for sharing views: active share sheet target, outgoing list version,
// resource-key validation, and unknown-outcome write helper (never retries writes automatically).

import { batch, signal, untracked } from "nsh";

import {
  activeSharedAccount,
  createSharedHostPrefsStore,
  isGuestHost,
  isSharedHostVisible,
  setActiveSharedAccount,
  setSharedHostPrefsStore,
  type SharedHostAccountKey,
  sharedHostPrefKey,
  type SharedHostPrefsStorage,
  type SharedHostPrefsStore,
  sharedHostPrefsStore,
  visibleHosts,
} from "@/hosts";

import { normalizeCenterUrl, parseInvitationInput } from "./invite-link";
import { type ShareResourceKind, type ShareResourceTarget, type SharingPort, SharingPortContext } from "./port";

export {
  activeSharedAccount,
  createSharedHostPrefsStore,
  isGuestHost,
  isSharedHostVisible,
  normalizeCenterUrl,
  parseInvitationInput,
  setActiveSharedAccount,
  setSharedHostPrefsStore,
  type SharedHostAccountKey,
  sharedHostPrefKey,
  type SharedHostPrefsStorage,
  type SharedHostPrefsStore,
  sharedHostPrefsStore,
  visibleHosts,
};

export function useSharingPort(): SharingPort {
  const port = SharingPortContext();
  if (!port) throw new Error("SharingPort is not provided");
  return port;
}

/** Validates resource keys per `vendor/ait/crates/model/src/share.rs`: node requires `""`. */
export function isValidShareResourceKey(kind: ShareResourceKind, key: string): boolean {
  if (kind === "node") return key === "";
  return key.trim().length > 0;
}

const shareTargetSig = signal<ShareResourceTarget | null>(null);
const outgoingVersionSig = signal(0);

export const shareSheetTarget = () => shareTargetSig();
export const openShareSheet = (target: ShareResourceTarget) => shareTargetSig.set(target);
export const closeShareSheet = () => shareTargetSig.set(null);

export const outgoingSharesVersion = () => outgoingVersionSig();
export const notifyOutgoingSharesChanged = () => outgoingVersionSig.update((n) => n + 1);

export interface ShareProblem {
  readonly title: string;
  readonly message: string;
  /** True when the connection dropped or timed out before an answer arrived. */
  readonly unknown: boolean;
}

export const SHARE_UNKNOWN_RESULT =
  "The connection was lost before the Host answered, so the change may or may not have been applied. Check status to see the current value.";

export const SHARE_INVITE_UNKNOWN_RESULT =
  "The request did not complete, so the invitation may or may not have been issued. Check status before creating another link.";

export function isUnknownShareOutcome(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  // `ext/ait-client-core/src/account/service.rs` maps transport failures to `core_offline`.
  return (
    code === "core_connection_lost" ||
    code === "core_timeout" ||
    code === "core_offline"
  );
}

export function shareErrorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

export function shareErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ShareWriter {
  busy(): boolean;
  problem(): ShareProblem | null;
  locked(): boolean;
  clear(): void;
  setError(title: string, error: unknown): void;
  run(title: string, write: () => Promise<void>): Promise<boolean>;
}

export function createShareWriter(): ShareWriter {
  const busy = signal(false);
  const problem = signal<ShareProblem | null>(null);
  return {
    busy: () => busy(),
    problem: () => problem(),
    locked: () => busy() || problem()?.unknown === true,
    clear: () => problem.set(null),
    setError(title, error) {
      const unknown = isUnknownShareOutcome(error);
      problem.set({
        title,
        message: unknown ? SHARE_UNKNOWN_RESULT : shareErrorMessage(error),
        unknown,
      });
    },
    async run(title, write) {
      if (untracked(busy) || untracked(problem)?.unknown === true) return false;
      batch(() => {
        busy.set(true);
        problem.set(null);
      });
      try {
        await write();
        return true;
      } catch (error) {
        const unknown = isUnknownShareOutcome(error);
        problem.set({
          title,
          message: unknown ? SHARE_UNKNOWN_RESULT : shareErrorMessage(error),
          unknown,
        });
        return false;
      } finally {
        busy.set(false);
      }
    },
  };
}
