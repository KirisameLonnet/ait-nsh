// What the composer and its queue could not do is said on a notification card, never as a line
// between the conversation and the field.

import { dismissNotification, notify } from "@/notifications";

export interface ComposerFailureScope {
  readonly serverId?: string;
  readonly workspaceId?: string;
  readonly agentId?: string;
}

/** What the Host refuses a side question with, in words. As the original's `describeBtwRejection`. */
const SIDE_QUESTION_REFUSALS: Readonly<Record<string, string>> = {
  busy: "A side question is still running. Wait for its answer or stop it first.",
  unsupported_provider: "This provider does not expose side conversations on this host.",
  invalid_question: "Enter a question within the side-question limit.",
  context_limit:
    "This side conversation has reached its context limit. Open it as a full conversation to continue.",
  unknown_topic: "This side conversation is no longer available.",
  topic_not_settled: "Wait for this answer before following up.",
};

const reason = (cause: unknown): string =>
  (cause instanceof Error ? cause.message : String(cause)).replace(/^Error:\s*/u, "");

export const sideQuestionFailure = (cause: unknown): string => {
  const text = reason(cause);
  return SIDE_QUESTION_REFUSALS[text] ?? text;
};

const idOf = (key: string) => `composer:${key}`;

/** One card for each composer: the next failure takes the place of the last. */
export function showComposerFailure(
  key: string,
  title: string,
  cause?: unknown,
  scope?: ComposerFailureScope,
): void {
  const body = cause === undefined ? "" : reason(cause);
  notify({
    id: idOf(key),
    source: "composer",
    level: "error",
    title,
    // It answers something the user just did, so it leaves by itself.
    sticky: false,
    durationMs: 8000,
    ...(body ? { body } : {}),
    ...(scope ? { scope } : {}),
  });
}

export const hideComposerFailure = (key: string): void => {
  told.delete(key);
  dismissNotification(idOf(key));
};

/** The refused send each composer has already told about; its view keeps it until the next send. */
const told = new Map<string, string>();

/** Splits a `"Title: detail"` error line and displays it under the captured composer `key` & `scope`. */
export function showComposerFailureLine(
  key: string,
  message: string,
  scope?: ComposerFailureScope,
): void {
  const at = message.indexOf(": ");
  if (at < 0) showComposerFailure(key, message, undefined, scope);
  else showComposerFailure(key, message.slice(0, at), message.slice(at + 2), scope);
}

/** Whether this refused send is news: a panel that mounts again reads the same one from the core. */
export function isNewSendFailure(key: string, failure: string): boolean {
  if (!failure) {
    told.delete(key);
    return false;
  }
  if (told.get(key) === failure) return false;
  told.set(key, failure);
  return true;
}
