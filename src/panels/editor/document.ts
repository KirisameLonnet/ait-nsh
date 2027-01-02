// One open file: its text, what the daemon holds, debounced autosave and outside changes.
import { signal } from "nsh";

import type { FileConflictState, FileReadResult, FileWriteResult } from "@/contracts";
import { errorMessage } from "@/panels/files";

/** Text that could not be written, kept until the file is opened again. */
export interface UnsavedBuffer {
  readonly content: string;
  /** The revision the text was edited from. */
  readonly revision?: string;
}

export interface FileDocumentOptions {
  readonly read: () => Promise<FileReadResult>;
  readonly write: (content: string, expectedRevision?: string) => Promise<FileWriteResult>;
  /** `false` only when the file is known to be gone; `undefined` when that cannot be told. */
  readonly exists: () => Promise<boolean | undefined>;
  readonly onSaved?: () => void;
  /** Recreates a deleted file before it is written again. */
  readonly create?: () => Promise<void>;
  readonly stash?: {
    get(): UnsavedBuffer | undefined;
    put(buffer: UnsavedBuffer): void;
    clear(): void;
  };
  /** The editor closed with text that is now only in the stash. */
  readonly onUnsaved?: () => void;
  readonly autosaveMs?: number;
}

export function createFileDocument(options: FileDocumentOptions) {
  const phase = signal<"loading" | "ready" | "failed">("loading");
  const content = signal("");
  const saved = signal("");
  const info = signal<{ readonly binary: boolean; readonly mimeType?: string }>({ binary: false });
  const conflict = signal<FileConflictState>("none");
  const diskContent = signal<string | null>(null);
  const saving = signal(false);
  const problem = signal("");
  let revision: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let disposed = false;

  const dirty = () => content() !== saved();
  /** An outside change needs an explicit choice; a failed save is just tried again. */
  const blocked = () => conflict() === "external_modified" || conflict() === "deleted";

  const adopt = (file: FileReadResult) => {
    revision = file.revision;
    saved.set(file.content);
    content.set(file.content);
    info.set({ binary: file.binary === true, mimeType: file.mimeType });
    diskContent.set(null);
    conflict.set("none");
    problem.set("");
    phase.set("ready");
  };

  const load = async () => {
    clearTimeout(timer);
    if (phase() !== "ready") phase.set("loading");
    const kept = options.stash?.get();
    try {
      const file = await options.read();
      adopt(file);
      if (!kept) return;
      options.stash?.clear();
      if (kept.content === file.content) return;
      content.set(kept.content);
      revision = kept.revision;
      if (file.revision === kept.revision) schedule();
      else {
        revision = file.revision;
        diskContent.set(file.content);
        conflict.set("external_modified");
      }
    } catch (error) {
      problem.set(errorMessage(error));
      if (kept && (await options.exists()) === false) {
        options.stash?.clear();
        revision = kept.revision;
        saved.set("");
        content.set(kept.content);
        diskContent.set(null);
        conflict.set("deleted");
        phase.set("ready");
      } else phase.set("failed");
    }
  };

  const classify = async (error: unknown): Promise<FileConflictState> => {
    problem.set(errorMessage(error));
    try {
      const latest = await options.read();
      if (latest.revision === revision) return "save_error";
      diskContent.set(latest.content);
      return "external_modified";
    } catch {
      return (await options.exists()) === false ? "deleted" : "save_error";
    }
  };

  const writeOnce = async (force: boolean) => {
    const text = content();
    saving.set(true);
    try {
      if (force && conflict() === "deleted") await options.create?.();
      const result = await options.write(text, force ? undefined : revision);
      revision = result.revision;
      saved.set(text);
      diskContent.set(null);
      conflict.set("none");
      problem.set("");
      options.onSaved?.();
    } catch (error) {
      conflict.set(await classify(error));
    } finally {
      saving.set(false);
    }
  };

  /** Writes now. `force` overwrites whatever is on disk, resolving a conflict. */
  const save = async (force = false): Promise<void> => {
    clearTimeout(timer);
    while (inFlight) await inFlight;
    if (phase() !== "ready" || info().binary) return;
    if (!force && (blocked() || !dirty())) return;
    inFlight = writeOnce(force);
    try {
      await inFlight;
    } finally {
      inFlight = undefined;
    }
    if (dirty() && conflict() === "none") schedule();
  };

  const schedule = () => {
    clearTimeout(timer);
    if (disposed) return;
    timer = setTimeout(() => void save(), options.autosaveMs ?? 800);
  };

  const edit = (value: string) => {
    content.set(value);
    if (dirty() && !blocked()) schedule();
  };

  /** Picks up changes made by agents or other editors. */
  const checkExternal = async () => {
    if (phase() !== "ready" || inFlight) return;
    const before = revision;
    let file: FileReadResult;
    try {
      file = await options.read();
    } catch {
      if ((await options.exists()) === false) conflict.set("deleted");
      return;
    }
    // A save that ran meanwhile makes this read stale.
    if (inFlight || revision !== before || file.revision === revision) return;
    if (dirty()) {
      diskContent.set(file.content);
      conflict.set("external_modified");
    } else {
      adopt(file);
    }
  };

  /** Flushes unsaved text as the editor goes away, keeping what cannot be written. */
  const dispose = () => {
    clearTimeout(timer);
    disposed = true;
    if (!dirty()) return;
    const keep = () => {
      if (!dirty()) return;
      options.stash?.put({ content: content(), revision });
      options.onUnsaved?.();
    };
    if (blocked()) keep();
    else void save().then(keep);
  };

  return {
    phase,
    content,
    diskContent,
    info,
    conflict,
    saving,
    problem,
    dirty,
    load,
    edit,
    save,
    checkExternal,
    dispose,
  };
}

export type FileDocument = ReturnType<typeof createFileDocument>;
