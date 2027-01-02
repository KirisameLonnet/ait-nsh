// What the composer keeps outside the core while it is not mounted: who a voice session is for,
// and what the UI knows about an attachment the core holds (its preview, its review comments).
// Text and attachments themselves live in the core's composer.
import { signal } from "nsh";

import type { ComposerAttachment } from "@/contracts";

// The agent a voice session was started for: the store's voice state does not say.
const dictationOwnerSig = signal<string | null>(null);
const realtimeOwnerSig = signal<string | null>(null);
const sourcesSig = signal<Readonly<Record<string, ComposerAttachment>>>({});
const pickedFiles = new Map<string, File>();
const draftTexts = new Map<string, string>();
const draftAttachmentCounts = new Map<string, number>();
let sequence = 0;

/** Records the latest unsent text of a draft tab (used by layout close rules to detect empty drafts). */
export function setDraftText(draftId: string, text: string): void {
  if (text.trim().length > 0) draftTexts.set(draftId, text);
  else draftTexts.delete(draftId);
}

/** Records the latest core attachment count of a mounted draft tab. */
export function setDraftAttachmentCount(draftId: string, count: number): void {
  if (count > 0) draftAttachmentCounts.set(draftId, count);
  else draftAttachmentCounts.delete(draftId);
}

/** True when `draftId` has non-whitespace unsent text. */
export function hasDraftText(draftId: string): boolean {
  return (draftTexts.get(draftId)?.trim().length ?? 0) > 0;
}

/** True when `draftId` has any attachments in its mounted composer model. */
export function hasDraftAttachments(draftId: string): boolean {
  return (draftAttachmentCounts.get(draftId) ?? 0) > 0;
}

export function clearDraftText(draftId: string): void {
  draftTexts.delete(draftId);
  draftAttachmentCounts.delete(draftId);
}

/** The UI's attachment behind an attachment of the core. */
export function attachmentSource(coreId: string): ComposerAttachment | undefined {
  return sourcesSig()[coreId];
}

export function rememberSource(coreId: string, attachment: ComposerAttachment): void {
  sourcesSig.update((map) => ({ ...map, [coreId]: attachment }));
}

export function dictationOwner(): string | null {
  return dictationOwnerSig();
}

export function setDictationOwner(agentId: string | null): void {
  dictationOwnerSig.set(agentId);
}

export function realtimeOwner(): string | null {
  return realtimeOwnerSig();
}

export function setRealtimeOwner(agentId: string | null): void {
  realtimeOwnerSig.set(agentId);
}

export function nextComposerId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence}`;
}

/** The bytes of a `file` attachment picked in the composer, for the core to upload. */
export function composerAttachmentFile(attachmentId: string): File | undefined {
  return pickedFiles.get(attachmentId);
}

export function rememberAttachmentFile(attachmentId: string, file: File): void {
  pickedFiles.set(attachmentId, file);
}

export function forgetAttachmentFile(attachmentId: string): void {
  pickedFiles.delete(attachmentId);
}
