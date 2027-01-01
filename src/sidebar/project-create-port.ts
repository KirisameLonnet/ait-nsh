// Port for creating projects via GitHub clone or creating a new directory on the Host.
// Writes are sent once: a lost connection or timeout never retries automatically.

import { context } from "nsh";

import type { ProjectDescriptor } from "@/contracts";

export interface ProjectCreateHostState {
  readonly online: boolean;
  readonly supportsCreateDirectory: boolean;
  readonly supportsGithubClone: boolean;
  readonly supportsGithubSearch: boolean;
}

export interface GithubRepository {
  readonly id: string;
  readonly name: string;
  readonly nameWithOwner: string;
  readonly description: string | null;
  readonly visibility: "public" | "private" | "internal";
  readonly updatedAt: string;
  readonly cloneUrl: string;
}

export type GithubRepoSearchResult =
  | { readonly status: "success"; readonly repositories: readonly GithubRepository[] }
  | { readonly status: "unavailable"; readonly reason: string; readonly error: string }
  | { readonly status: "unauthenticated"; readonly error: string }
  | { readonly status: "error"; readonly error: string };

export type CloneProgressPhase =
  | "starting"
  | "counting"
  | "compressing"
  | "receiving"
  | "resolving"
  | "checkout"
  | "registering";

export interface CloneProgressEvent {
  readonly repo: string;
  readonly phase: CloneProgressPhase;
  readonly percent: number;
}

export interface CloneGithubInput {
  readonly repo: string;
  readonly targetDirectory: string;
  readonly cloneProtocol?: "https" | "ssh";
  readonly onProgress?: (progress: CloneProgressEvent) => void;
}

export interface CreateDirectoryResult {
  readonly directoryPath: string;
  readonly project: ProjectDescriptor | null;
}

export interface CloneGithubResult {
  readonly checkoutPath: string;
  readonly project: ProjectDescriptor | null;
}

export interface ProjectCreatePort {
  host(serverId: string): ProjectCreateHostState;
  searchGithubRepos(
    serverId: string,
    query: string,
    limit?: number,
  ): Promise<GithubRepoSearchResult>;
  cloneGithubRepo(serverId: string, input: CloneGithubInput): Promise<CloneGithubResult>;
  createDirectory(
    serverId: string,
    parentPath: string,
    name: string,
  ): Promise<CreateDirectoryResult>;
}

export const ProjectCreatePortContext = context<ProjectCreatePort | undefined>(undefined);

export function useProjectCreatePort(): ProjectCreatePort | undefined {
  return ProjectCreatePortContext();
}

export function isProjectCreateUnknownOutcome(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "core_connection_lost" || code === "core_timeout";
}

export function formatProjectCreateError(error: unknown): string {
  if (isProjectCreateUnknownOutcome(error)) {
    return "Connection lost or timed out. The operation may or may not have completed on the Host — check the target directory before trying again.";
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown error";
}
