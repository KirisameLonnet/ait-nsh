// Shared Git action model and write-once runner used by both Changes panel's GitActionsMenu
// and the desktop StatusBar Git card.

import { batch, signal } from "nsh";
import { AlertDialog } from "nsh/base";

import type {
  AitStorePort,
  DaemonClientPort,
  GitActionKind,
  ProjectDescriptor,
  WorkspaceDescriptor,
} from "@/contracts";
import { notify } from "@/notifications";
import { bumpDiffRevision, errorMessage, isReadOnly } from "@/panels/files";

import { formatGitError, type GitPort, isGitUnknownOutcomeError } from "./git-port";

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export type GitPrimaryActionKind = GitActionKind | "open_pr";

export const GIT_ACTION_LABELS: Readonly<Record<GitActionKind, string>> = {
  commit: "Commit",
  pull: "Pull",
  push: "Push",
  rebase: "Rebase",
  create_pr: "Create PR",
  merge_pr: "Merge PR",
  auto_merge_pr: "Auto merge",
  merge_branch: "Merge branch",
  reset_workspace: "Reset workspace",
};

/** The protocol method each action writes with. */
export const GIT_ACTION_METHODS: Readonly<Record<GitActionKind, string>> = {
  commit: "checkout.commit.request",
  pull: "checkout.pull.request",
  push: "checkout.push.request",
  rebase: "checkout.rebase.request",
  create_pr: "checkout.pr.create.request",
  merge_pr: "checkout.pr.merge.request",
  auto_merge_pr: "checkout.forge.set_auto_merge.request",
  merge_branch: "checkout.merge.request",
  reset_workspace: "checkout.reset_workspace.request",
};

/** Actions that rewrite or publish shared history ask for confirmation first. */
export const GIT_ACTION_CONFIRM: Readonly<Partial<Record<GitActionKind, string>>> = {
  rebase: "Commits on this branch will be replayed on top of the base branch.",
  merge_pr: "The pull request will be merged into its base branch.",
  merge_branch: "This branch will be merged into the base branch.",
  auto_merge_pr:
    "The pull request will merge once its checks pass, at once if they already have.",
  reset_workspace:
    "All uncommitted changes in this workspace will be lost. This cannot be undone.",
};

/** Actions that need a line of text before they run. */
export const GIT_ACTION_PROMPTS: Readonly<
  Partial<Record<GitActionKind, { readonly param: "message" | "title"; readonly placeholder: string }>>
> = {
  commit: { param: "message", placeholder: "Commit message" },
  create_pr: { param: "title", placeholder: "Pull request title" },
};

export function mergePrLabel(method: MergeMethod): string {
  return `Merge PR (${method})`;
}

export function autoMergeLabel(method: MergeMethod): string {
  return `Auto merge (${method})`;
}

export interface GitUnknownOutcome {
  readonly actionLabel: string;
  readonly message: string;
}

export type GitPrimaryDecision =
  | {
      readonly kind: "action";
      readonly action: GitPrimaryActionKind;
      readonly label: string;
      readonly mergeMethod?: MergeMethod;
      readonly url?: string;
      readonly destructive?: boolean;
    }
  | {
      readonly kind: "state";
      readonly state: "up-to-date" | "offline" | "read-only" | "behind" | "diverged";
      readonly label: string;
      readonly tone: "neutral" | "warning";
    };

export interface GitSummaryInfo {
  readonly branch: string;
  readonly baseBranch: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly isDirty: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly facts: readonly string[];
}

export interface GitActionsModel {
  readonly isGit: boolean;
  readonly hostOnline: boolean;
  readonly readOnly: boolean;
  readonly hasOpenPr: boolean;
  readonly prMergeReady: boolean;
  readonly primary: GitPrimaryDecision | null;
  readonly secondary: readonly GitActionKind[];
  readonly canMergePr: boolean;
  readonly canAutoMerge: boolean;
  readonly canReset: boolean;
  readonly canWriteAny: boolean;
  readonly summary: GitSummaryInfo | null;
}

export interface ComputeGitActionsInput {
  readonly workspace: WorkspaceDescriptor | undefined;
  readonly project?: ProjectDescriptor;
  readonly hostOnline: boolean;
  readonly canRun: (method: string) => boolean;
  readonly mergeMethod?: MergeMethod;
}

/** Whether a workspace is backed by a Git checkout (excludes plain directories and isolated copies). */
export function isGitWorkspace(
  workspace: WorkspaceDescriptor | undefined,
  project?: ProjectDescriptor,
): boolean {
  if (!workspace) return false;
  if (workspace.isolatedSourceDirectory != null) return false;
  if (project?.git === false) return false;
  return Boolean(workspace.branch && workspace.branch.trim().length > 0);
}

/**
 * Pure computation of the primary next Git step and available secondary actions, shared by the
 * desktop StatusBar card and Changes panel menu. Mirrors upstream `buildPrimary` rules:
 * dirty -> Commit, diverged -> Rebase, behind -> Pull, unpushed -> Push,
 * open PR ready -> Merge PR (else View PR), clean feature branch -> Create PR, else Up to date.
 */
export function computeGitActionsModel(input: ComputeGitActionsInput): GitActionsModel {
  const { workspace, project, hostOnline, canRun } = input;
  const method: MergeMethod = input.mergeMethod ?? "squash";

  if (!workspace || !isGitWorkspace(workspace, project)) {
    return {
      isGit: false,
      hostOnline,
      readOnly: true,
      hasOpenPr: false,
      prMergeReady: false,
      primary: null,
      secondary: [],
      canMergePr: false,
      canAutoMerge: false,
      canReset: false,
      canWriteAny: false,
      summary: null,
    };
  }

  const may = (rpcMethod: string) => hostOnline && canRun(rpcMethod);
  const stats = workspace.diffStats;
  const additions = stats?.additions ?? 0;
  const deletions = stats?.deletions ?? 0;
  const isDirty = Boolean(stats && (stats.isDirty || additions > 0 || deletions > 0));
  const ahead = stats?.aheadOfOrigin ?? 0;
  const behind = stats?.behindOrigin ?? 0;
  const pr = workspace.pr;
  const hasOpenPr = Boolean(pr && (pr.state === "open" || pr.state === "draft"));
  const isDraftPr = pr?.state === "draft";
  const isMergedPr = pr?.state === "merged";
  const prChecksBlocked = pr?.checksStatus === "failing" || pr?.checksStatus === "pending";
  const isOnBaseBranch = Boolean(
    workspace.branch && workspace.baseBranch && workspace.branch === workspace.baseBranch,
  );
  const prMergeReady = Boolean(
    hasOpenPr && !isDraftPr && !isDirty && ahead === 0 && behind === 0 && !prChecksBlocked,
  );

  const canWriteAny = hostOnline && Object.values(GIT_ACTION_METHODS).some(may);
  const readOnly = hostOnline && !canWriteAny;

  const primary = resolvePrimary({
    workspace,
    hostOnline,
    readOnly,
    isDirty,
    ahead,
    behind,
    hasOpenPr,
    prMergeReady,
    isOnBaseBranch,
    isMergedPr,
    method,
    may,
  });

  const primaryAction = primary.kind === "action" ? primary.action : null;
  const prCandidates: readonly GitActionKind[] = hasOpenPr ? [] : ["create_pr"];
  const allSecondary: readonly GitActionKind[] = [
    "commit",
    "pull",
    "push",
    "rebase",
    ...prCandidates,
    "merge_branch",
  ];
  const secondary = allSecondary.filter(
    (action) => action !== primaryAction && may(GIT_ACTION_METHODS[action]),
  );

  const facts: string[] = [];
  if (isDirty) facts.push(`+${additions} −${deletions}`);
  else facts.push("Clean");
  if (ahead > 0) facts.push(`${ahead} ahead`);
  if (behind > 0) facts.push(`${behind} behind`);
  if (pr) facts.push(`PR #${pr.number}`);

  return {
    isGit: true,
    hostOnline,
    readOnly,
    hasOpenPr,
    prMergeReady,
    primary,
    secondary,
    canMergePr: hasOpenPr && may(GIT_ACTION_METHODS.merge_pr),
    canAutoMerge: hasOpenPr && may(GIT_ACTION_METHODS.auto_merge_pr),
    canReset: may(GIT_ACTION_METHODS.reset_workspace),
    canWriteAny,
    summary: {
      branch: workspace.branch!,
      baseBranch:
        workspace.baseBranch && workspace.baseBranch !== workspace.branch
          ? workspace.baseBranch
          : null,
      additions,
      deletions,
      isDirty,
      ahead,
      behind,
      facts,
    },
  };
}

function resolvePrimary(args: {
  readonly workspace: WorkspaceDescriptor;
  readonly hostOnline: boolean;
  readonly readOnly: boolean;
  readonly isDirty: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly hasOpenPr: boolean;
  readonly prMergeReady: boolean;
  readonly isOnBaseBranch: boolean;
  readonly isMergedPr: boolean;
  readonly method: MergeMethod;
  readonly may: (rpcMethod: string) => boolean;
}): GitPrimaryDecision {
  const { workspace, hostOnline, readOnly, isDirty, ahead, behind, hasOpenPr, prMergeReady, method, may } =
    args;
  const pr = workspace.pr;

  if (!hostOnline) {
    return { kind: "state", state: "offline", label: "Host offline", tone: "warning" };
  }
  if (readOnly) {
    return { kind: "state", state: "read-only", label: "Read-only", tone: "neutral" };
  }
  if (isDirty) {
    if (may(GIT_ACTION_METHODS.commit)) {
      return { kind: "action", action: "commit", label: GIT_ACTION_LABELS.commit };
    }
    return { kind: "state", state: "read-only", label: "Read-only", tone: "neutral" };
  }
  if (behind > 0 && ahead > 0) {
    if (may(GIT_ACTION_METHODS.rebase)) {
      return { kind: "action", action: "rebase", label: GIT_ACTION_LABELS.rebase };
    }
    return { kind: "state", state: "diverged", label: "Diverged", tone: "warning" };
  }
  if (behind > 0) {
    if (may(GIT_ACTION_METHODS.pull)) {
      return { kind: "action", action: "pull", label: `Pull (${behind})` };
    }
    return { kind: "state", state: "behind", label: "Behind remote", tone: "warning" };
  }
  if (ahead > 0) {
    if (may(GIT_ACTION_METHODS.push)) {
      return { kind: "action", action: "push", label: `Push (${ahead})` };
    }
    if (hasOpenPr && pr?.url) {
      return { kind: "action", action: "open_pr", label: "View PR", url: pr.url };
    }
    return { kind: "state", state: "read-only", label: "Read-only", tone: "neutral" };
  }
  if (hasOpenPr) {
    if (prMergeReady && may(GIT_ACTION_METHODS.merge_pr)) {
      return {
        kind: "action",
        action: "merge_pr",
        label: mergePrLabel(method),
        mergeMethod: method,
      };
    }
    if (pr?.url) {
      return { kind: "action", action: "open_pr", label: "View PR", url: pr.url };
    }
  }
  if (!args.isOnBaseBranch && !args.isMergedPr && workspace.baseBranch && may(GIT_ACTION_METHODS.create_pr)) {
    return { kind: "action", action: "create_pr", label: GIT_ACTION_LABELS.create_pr };
  }
  return { kind: "state", state: "up-to-date", label: "Up to date", tone: "neutral" };
}

/** Convenience wrapper that resolves workspace, project, host status and permissions from the store. */
export function workspaceGitActionsModel(
  store: AitStorePort,
  workspaceId: string,
  mergeMethod?: MergeMethod,
): GitActionsModel {
  const workspace = store.workspaces().find((item) => item.id === workspaceId);
  if (!workspace) {
    return computeGitActionsModel({
      workspace: undefined,
      hostOnline: false,
      canRun: () => false,
      mergeMethod,
    });
  }
  const project = store.projects(workspace.serverId).find((p) => p.id === workspace.projectId);
  const snapshot = store.hostSnapshot(workspace.serverId);
  const hostOnline = snapshot == null ? true : snapshot.status === "online";
  return computeGitActionsModel({
    workspace,
    project,
    hostOnline,
    canRun: (method) => !isReadOnly(store, workspaceId, method),
    mergeMethod: mergeMethod ?? selectedMergeMethod(workspaceId),
  });
}

// ============================================================================
// Shared per-workspace write-once state (shared across Changes panel & StatusBar)
// ============================================================================

const busySig = signal<Readonly<Record<string, boolean>>>({});
const unknownSig = signal<Readonly<Record<string, GitUnknownOutcome | undefined>>>({});
const mergeMethodSig = signal<Readonly<Record<string, MergeMethod | undefined>>>({});

export function isGitWorkspaceBusy(workspaceId: string): boolean {
  return busySig()[workspaceId] === true;
}

export function gitWorkspaceUnknownOutcome(workspaceId: string): GitUnknownOutcome | null {
  return unknownSig()[workspaceId] ?? null;
}

export function isGitWorkspaceLocked(workspaceId: string): boolean {
  return isGitWorkspaceBusy(workspaceId) || gitWorkspaceUnknownOutcome(workspaceId) != null;
}

export function selectedMergeMethod(workspaceId: string): MergeMethod {
  return mergeMethodSig()[workspaceId] ?? "squash";
}

export function setSelectedMergeMethod(workspaceId: string, method: MergeMethod): void {
  mergeMethodSig.update((map) => ({ ...map, [workspaceId]: method }));
}

export function clearGitWorkspaceState(workspaceId?: string): void {
  batch(() => {
    if (!workspaceId) {
      busySig.set({});
      unknownSig.set({});
      mergeMethodSig.set({});
      return;
    }
    busySig.update((map) => {
      const next = { ...map };
      delete next[workspaceId];
      return next;
    });
    unknownSig.update((map) => {
      const next = { ...map };
      delete next[workspaceId];
      return next;
    });
  });
}

function isUnknownOutcomeError(error: unknown): boolean {
  if (isGitUnknownOutcomeError(error)) return true;
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === "core_offline";
}

export type GitWriteOutcome<T = void> =
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "locked" }
  | { readonly status: "unknown"; readonly error: unknown }
  | { readonly status: "error"; readonly error: unknown };

/**
 * Runs any Git checkout write at most once under the shared per-workspace busy / unknown-outcome
 * lock. Never auto-retries after a lost connection or timeout.
 */
export async function runGitWorkspaceWriteOnce<T = void>(args: {
  readonly serverId?: string;
  readonly workspaceId: string;
  readonly label: string;
  readonly write: () => Promise<T>;
  readonly bumpDiff?: boolean;
}): Promise<GitWriteOutcome<T>> {
  const { serverId, workspaceId, label, write, bumpDiff = true } = args;
  const resolvedServerId =
    serverId ?? (workspaceId.includes("/") ? workspaceId.slice(0, workspaceId.indexOf("/")) : undefined);
  const scope = { ...(resolvedServerId ? { serverId: resolvedServerId } : {}), workspaceId };
  if (isGitWorkspaceLocked(workspaceId)) return { status: "locked" };
  busySig.update((map) => ({ ...map, [workspaceId]: true }));
  try {
    const value = await write();
    if (bumpDiff) bumpDiffRevision(workspaceId);
    return { status: "ok", value };
  } catch (error) {
    const formatted = formatGitError(error);
    if (isUnknownOutcomeError(error)) {
      unknownSig.update((map) => ({
        ...map,
        [workspaceId]: {
          actionLabel: label,
          message: formatted,
        },
      }));
      notify({
        id: `git-error:${resolvedServerId ?? ""}:${workspaceId}:${label}`,
        source: "git",
        level: "error",
        title: `${label} outcome unknown`,
        body: formatted,
        scope,
      });
      return { status: "unknown", error };
    }
    notify({
      id: `git-error:${resolvedServerId ?? ""}:${workspaceId}:${label}`,
      source: "git",
      level: "error",
      title: `${label} failed`,
      body: formatted,
      scope,
    });
    return { status: "error", error };
  } finally {
    busySig.update((map) => ({ ...map, [workspaceId]: false }));
  }
}

/**
 * Sends a Git write action at most once. Shows confirmation for destructive / shared-history
 * operations. If the connection drops or times out with an unknown outcome, locks further writes
 * on this workspace until the user explicitly triggers "Check status" — never auto-retries.
 */
export async function executeGitActionOnce(args: {
  readonly daemon: DaemonClientPort;
  readonly serverId?: string;
  readonly workspaceId: string;
  readonly action: GitActionKind;
  readonly params?: Record<string, unknown>;
  readonly label?: string;
}): Promise<boolean> {
  const { daemon, serverId, workspaceId, action, params } = args;
  const label = args.label ?? GIT_ACTION_LABELS[action];
  if (isGitWorkspaceLocked(workspaceId)) return false;

  const warning = GIT_ACTION_CONFIRM[action];
  if (warning) {
    const answer = await AlertDialog.show({
      title: `${label}?`,
      description: warning,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "run", label, role: action === "reset_workspace" ? "destructive" : undefined },
      ],
    });
    if (answer.action !== "run") return false;
  }

  const outcome = await runGitWorkspaceWriteOnce({
    serverId,
    workspaceId,
    label,
    write: async () => {
      const client = serverId ? daemon.forServer(serverId) : daemon;
      await client.runGitAction(workspaceId, action, params);
    },
  });
  if (outcome.status === "ok") return true;
  if (outcome.status === "error") {
    await AlertDialog.show({
      title: `${label} failed`,
      description: errorMessage(outcome.error),
      actions: [{ id: "ok", label: "OK" }],
    });
  }
  return false;
}

/**
 * Read-only status reconciliation after an unknown Git write outcome (or manual refresh).
 * Clears the unknown-outcome lock only after a successful status refresh.
 */
export async function checkGitWorkspaceStatus(args: {
  readonly workspaceId: string;
  readonly serverId?: string;
  readonly git: GitPort | undefined;
  readonly onError?: (title: string, description: string) => Promise<void> | void;
}): Promise<boolean> {
  const { workspaceId, serverId, git, onError } = args;
  const showError = async (title: string, description: string) => {
    if (onError) {
      await onError(title, description);
      return;
    }
    await AlertDialog.show({
      title,
      description,
      actions: [{ id: "ok", label: "OK" }],
    });
  };
  if (isGitWorkspaceBusy(workspaceId)) return false;
  if (!git) {
    await showError("Refresh failed", "Git status is unavailable right now.");
    return false;
  }
  if (serverId && git.host && !git.host(serverId).online) {
    await showError(
      "Refresh failed",
      "Host is offline. Reconnect and check status before trying again.",
    );
    return false;
  }
  busySig.update((map) => ({ ...map, [workspaceId]: true }));
  try {
    await git.refresh(workspaceId);
    bumpDiffRevision(workspaceId);
    unknownSig.update((map) => {
      const next = { ...map };
      delete next[workspaceId];
      return next;
    });
    return true;
  } catch (error) {
    const formatted = formatGitError(error);
    notify({
      id: `git-refresh:${workspaceId}`,
      source: "git",
      level: "error",
      title: "Git refresh failed",
      body: formatted,
      scope: { serverId, workspaceId },
    });
    await showError("Refresh failed", formatted);
    return false;
  } finally {
    busySig.update((map) => ({ ...map, [workspaceId]: false }));
  }
}
