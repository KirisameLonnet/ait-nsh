// Port for Pull Request status, timeline, check details, update (ready/close), and auto-merge.
// Writes are sent once: a lost connection or timeout never retries automatically.

import { context } from "nsh";

export interface PrHostState {
  readonly online: boolean;
  readonly supportsPrUpdate: boolean;
  readonly supportsForgeAutoMerge: boolean;
  readonly supportsGithubAutoMerge: boolean;
  readonly supportsCheckDetails: boolean;
}

export interface PrCheck {
  readonly name: string;
  readonly status: string;
  readonly url: string | null;
  readonly workflow?: string;
  readonly duration?: string;
  readonly checkRunId?: number;
  readonly workflowRunId?: number;
}

export interface PrStatus {
  readonly forge: string;
  readonly number: number | null;
  readonly url: string;
  readonly title: string;
  readonly state: string;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly isMerged: boolean;
  readonly isDraft: boolean;
  readonly mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  readonly checksStatus?: string;
  readonly reviewDecision: string | null;
  readonly repoOwner?: string;
  readonly repoName?: string;
  readonly checks: readonly PrCheck[];
  readonly autoMergeEnabled: boolean;
}

export interface PrStatusResult {
  readonly status: PrStatus | null;
  readonly forge: string;
  readonly error: string | null;
}

export interface PrTimelineLocation {
  readonly path: string;
  readonly line?: number;
  readonly startLine?: number;
  readonly isResolved?: boolean;
  readonly isOutdated?: boolean;
}

export interface PrTimelineItem {
  readonly id: string;
  readonly kind: "review" | "comment";
  readonly author: string;
  readonly body: string;
  readonly createdAt: number;
  readonly url: string;
  readonly reviewState?: "approved" | "changes_requested" | "commented";
  readonly location?: PrTimelineLocation;
}

export interface PrTimelineResult {
  readonly prNumber: number | null;
  readonly items: readonly PrTimelineItem[];
  readonly truncated: boolean;
  readonly error: string | null;
}

export interface PrCheckAnnotation {
  readonly path?: string;
  readonly startLine?: number;
  readonly annotationLevel?: string;
  readonly message?: string;
}

export interface PrCheckDetails {
  readonly name: string;
  readonly status: string | null;
  readonly conclusion: string | null;
  readonly url: string | null;
  readonly outputTitle: string | null;
  readonly outputSummary: string | null;
  readonly outputText: string | null;
  readonly annotations: readonly PrCheckAnnotation[];
  readonly truncated: boolean;
}

export interface PullRequestPort {
  host(serverId: string): PrHostState;
  getPrStatus(workspaceId: string, preferCached?: boolean): Promise<PrStatusResult>;
  getPrTimeline(
    workspaceId: string,
    input: { readonly prNumber: number; readonly repoOwner: string; readonly repoName: string },
  ): Promise<PrTimelineResult>;
  getCheckDetails(
    workspaceId: string,
    input: {
      readonly repoOwner?: string;
      readonly repoName?: string;
      readonly checkRunId?: number;
      readonly workflowRunId?: number;
      readonly changeRequestNumber?: number;
    },
  ): Promise<PrCheckDetails | null>;
  updatePr(workspaceId: string, expectedUrl: string, action: "ready" | "close"): Promise<void>;
  setAutoMerge(
    workspaceId: string,
    enabled: boolean,
    mergeMethod?: "merge" | "squash" | "rebase",
  ): Promise<void>;
}

export const PullRequestPortContext = context<PullRequestPort | undefined>(undefined);

export function usePullRequestPort(): PullRequestPort | undefined {
  return PullRequestPortContext();
}

export function formatPrError(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (code === "core_connection_lost" || code === "core_timeout") {
      return "Connection lost or timed out. Outcome is unknown — refresh to check the current PR state before trying again.";
    }
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown error";
}
