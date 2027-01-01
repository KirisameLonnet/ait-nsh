// Pure draft conversion and validation for `ait.json` project configuration,
// matching `vendor/ait/apps/mobile/src/utils/project-config-form.ts`.

export type LifecycleOriginalKind = "string" | "array" | "missing";

export const METADATA_PROMPT_KEYS = ["branchName", "commitMessage", "pullRequest"] as const;
export type MetadataPromptKey = (typeof METADATA_PROMPT_KEYS)[number];

export interface PaseoScriptEntryRaw {
  type?: unknown;
  command?: unknown;
  port?: unknown;
  [key: string]: unknown;
}

export interface PaseoMetadataGenerationEntry {
  instructions?: string;
  [key: string]: unknown;
}

export interface PaseoMetadataGeneration {
  title?: PaseoMetadataGenerationEntry;
  branchName?: PaseoMetadataGenerationEntry;
  commitMessage?: PaseoMetadataGenerationEntry;
  pullRequest?: PaseoMetadataGenerationEntry;
  [key: string]: unknown;
}

export interface PaseoWorktreeConfigRaw {
  setup?: string | string[];
  teardown?: string | string[];
  terminals?: unknown;
  servicePorts?: { range?: string; portScript?: string };
  [key: string]: unknown;
}

export interface PaseoConfigRaw {
  worktree?: PaseoWorktreeConfigRaw;
  scripts?: Record<string, PaseoScriptEntryRaw>;
  metadataGeneration?: PaseoMetadataGeneration;
  [key: string]: unknown;
}

export interface PaseoConfigRevision {
  readonly mtimeMs: number;
  readonly size: number;
}

export type ProjectConfigRpcError =
  | { readonly code: "project_not_found" }
  | { readonly code: "invalid_project_config" }
  | { readonly code: "stale_project_config"; readonly currentRevision: PaseoConfigRevision | null }
  | { readonly code: "write_failed" };

export interface ProjectScriptDraft {
  readonly id: string;
  readonly name: string;
  readonly commandText: string;
  readonly commandOriginalKind: LifecycleOriginalKind;
  readonly type: string;
  readonly portText: string;
  readonly rawEntry: PaseoScriptEntryRaw;
}

export interface ProjectConfigDraft {
  readonly setupText: string;
  readonly setupOriginalKind: LifecycleOriginalKind;
  readonly teardownText: string;
  readonly teardownOriginalKind: LifecycleOriginalKind;
  readonly scripts: readonly ProjectScriptDraft[];
  readonly metadataPrompts: Readonly<Record<MetadataPromptKey, string>>;
  readonly metadataGenerationBase: PaseoMetadataGeneration | undefined;
}

interface LifecycleProjection {
  readonly text: string;
  readonly kind: LifecycleOriginalKind;
}

function projectLifecycle(value: unknown): LifecycleProjection {
  if (typeof value === "string") {
    return { text: value, kind: "string" };
  }
  if (Array.isArray(value)) {
    const lines = value.filter((entry): entry is string => typeof entry === "string");
    return { text: lines.join("\n"), kind: "array" };
  }
  return { text: "", kind: "missing" };
}

function lifecycleFromText(text: string, kind: LifecycleOriginalKind): string | string[] | undefined {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length === 0) return undefined;
  if (kind === "string") return lines.join("\n");
  if (kind === "array") return lines;
  return lines.length === 1 ? lines[0] : lines;
}

function projectScriptType(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function projectScriptPort(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  return "";
}

function parseScriptPort(value: string): number | string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (/^[0-9]+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return trimmed;
}

let scriptDraftIdCounter = 0;

export function nextScriptDraftId(): string {
  scriptDraftIdCounter += 1;
  return `script-draft-${scriptDraftIdCounter}`;
}

function emptyMetadataPrompts(): Record<MetadataPromptKey, string> {
  return {
    branchName: "",
    commitMessage: "",
    pullRequest: "",
  };
}

export function configToDraft(config: PaseoConfigRaw | null | undefined): ProjectConfigDraft {
  const worktree = config?.worktree ?? {};
  const setup = projectLifecycle(worktree.setup);
  const teardown = projectLifecycle(worktree.teardown);
  const scripts: ProjectScriptDraft[] = [];

  const scriptsRecord = config?.scripts ?? {};
  for (const [name, entry] of Object.entries(scriptsRecord)) {
    const command = projectLifecycle(entry.command);
    scripts.push({
      id: nextScriptDraftId(),
      name,
      commandText: command.text,
      commandOriginalKind: command.kind,
      type: projectScriptType(entry.type),
      portText: projectScriptPort(entry.port),
      rawEntry: entry,
    });
  }

  const metadataGeneration = config?.metadataGeneration;
  const metadataPrompts = emptyMetadataPrompts();
  for (const key of METADATA_PROMPT_KEYS) {
    const instructions = metadataGeneration?.[key]?.instructions;
    if (typeof instructions === "string") {
      metadataPrompts[key] = instructions;
    }
  }

  return {
    setupText: setup.text,
    setupOriginalKind: setup.kind,
    teardownText: teardown.text,
    teardownOriginalKind: teardown.kind,
    scripts,
    metadataPrompts,
    metadataGenerationBase: metadataGeneration,
  };
}

export function hasDuplicateScriptName(
  scripts: readonly ProjectScriptDraft[],
  script: ProjectScriptDraft,
): boolean {
  const name = script.name.trim();
  if (name.length === 0) return false;
  return scripts.some((other) => other.id !== script.id && other.name.trim() === name);
}

export function revertScriptEdit(
  draft: ProjectConfigDraft,
  edit: { readonly id: string; readonly original: ProjectScriptDraft | null },
): ProjectConfigDraft {
  const { id, original } = edit;
  if (!original) {
    return { ...draft, scripts: draft.scripts.filter((row) => row.id !== id) };
  }
  return { ...draft, scripts: draft.scripts.map((row) => (row.id === id ? original : row)) };
}

export function applyDraftToConfig(input: {
  readonly draft: ProjectConfigDraft;
  readonly base: PaseoConfigRaw | null | undefined;
}): PaseoConfigRaw {
  const baseConfig = input.base ?? {};
  const baseWorktree = baseConfig.worktree ?? {};

  const nextWorktree: Record<string, unknown> = { ...baseWorktree };
  const nextSetup = lifecycleFromText(input.draft.setupText, input.draft.setupOriginalKind);
  if (nextSetup === undefined) delete nextWorktree.setup;
  else nextWorktree.setup = nextSetup;

  const nextTeardown = lifecycleFromText(input.draft.teardownText, input.draft.teardownOriginalKind);
  if (nextTeardown === undefined) delete nextWorktree.teardown;
  else nextWorktree.teardown = nextTeardown;

  const nextScripts: Record<string, PaseoScriptEntryRaw> = {};
  for (const row of input.draft.scripts) {
    const trimmedName = row.name.trim();
    if (trimmedName.length === 0) continue;
    const nextEntry: Record<string, unknown> = { ...row.rawEntry };
    const nextCommand = lifecycleFromText(row.commandText, row.commandOriginalKind);
    if (nextCommand === undefined) delete nextEntry.command;
    else nextEntry.command = nextCommand;

    const trimmedType = row.type.trim();
    if (trimmedType.length === 0) delete nextEntry.type;
    else nextEntry.type = trimmedType;

    const nextPort = parseScriptPort(row.portText);
    if (nextPort === undefined) delete nextEntry.port;
    else nextEntry.port = nextPort;

    nextScripts[trimmedName] = nextEntry as PaseoScriptEntryRaw;
  }

  const nextMetadataGeneration: Record<string, unknown> = {
    ...input.draft.metadataGenerationBase,
  };
  for (const key of METADATA_PROMPT_KEYS) {
    const text = input.draft.metadataPrompts[key];
    const baseEntry = input.draft.metadataGenerationBase?.[key];
    if (text.trim().length === 0) {
      if (baseEntry) {
        const nextEntry: Record<string, unknown> = { ...baseEntry };
        delete nextEntry.instructions;
        if (Object.keys(nextEntry).length === 0) delete nextMetadataGeneration[key];
        else nextMetadataGeneration[key] = nextEntry;
      } else {
        delete nextMetadataGeneration[key];
      }
    } else {
      nextMetadataGeneration[key] = { ...baseEntry, instructions: text };
    }
  }

  const result: Record<string, unknown> = { ...baseConfig };
  if (Object.keys(nextWorktree).length === 0) delete result.worktree;
  else result.worktree = nextWorktree;

  if (Object.keys(nextScripts).length === 0) delete result.scripts;
  else result.scripts = nextScripts;

  if (Object.keys(nextMetadataGeneration).length === 0) delete result.metadataGeneration;
  else result.metadataGeneration = nextMetadataGeneration;

  return result as PaseoConfigRaw;
}

export interface ScriptValidation {
  readonly hasErrors: boolean;
  readonly nameError: string | null;
  readonly commandError: string | null;
}

export function validateScript(
  script: ProjectScriptDraft,
  scripts: readonly ProjectScriptDraft[],
): ScriptValidation {
  let nameError: string | null = null;
  if (script.name.trim().length === 0) {
    nameError = "Name is required";
  } else if (hasDuplicateScriptName(scripts, script)) {
    nameError = "Another script already uses this name";
  }
  const commandError = script.commandText.trim().length === 0 ? "Command is required" : null;
  return {
    hasErrors: Boolean(nameError || commandError),
    nameError,
    commandError,
  };
}

export function revisionToKey(revision: PaseoConfigRevision | null): string {
  if (!revision) return "none";
  return `${revision.mtimeMs}-${revision.size}`;
}
