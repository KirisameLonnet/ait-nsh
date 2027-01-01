// Port for project settings (`project.rename`, `project.icon.*`, `project.config.*`)
// and direct navigation from the sidebar project menu.

import { context, signal } from "nsh";

import type { AitStorePort } from "@/contracts";

import type {
  PaseoConfigRaw,
  PaseoConfigRevision,
  ProjectConfigRpcError,
} from "./project-config-form";

export type ProjectIconSource =
  | { readonly type: "automatic" }
  | { readonly type: "upload"; readonly data: string };

export interface ProjectIconData {
  readonly data: string;
  readonly mimeType: string;
}

export interface ProjectSettingsHostState {
  readonly online: boolean;
  readonly canManage: boolean;
  readonly supportsCustomIcon: boolean;
}

export interface ProjectSettingsMeta {
  readonly customName: string | null;
  readonly customIconRevision: string | null;
}

export type ProjectConfigReadResult =
  | {
      readonly ok: true;
      readonly repoRoot: string;
      readonly config: PaseoConfigRaw | null;
      readonly revision: PaseoConfigRevision | null;
      readonly hasUncommittedWorktreeSetupChanges: boolean;
    }
  | {
      readonly ok: false;
      readonly repoRoot: string;
      readonly error: ProjectConfigRpcError;
    };

export type ProjectConfigWriteResult =
  | {
      readonly ok: true;
      readonly repoRoot: string;
      readonly config: PaseoConfigRaw;
      readonly revision: PaseoConfigRevision;
      readonly hasUncommittedWorktreeSetupChanges: boolean;
    }
  | {
      readonly ok: false;
      readonly repoRoot: string;
      readonly error: ProjectConfigRpcError;
    };

export interface ProjectSettingsPort {
  host(serverId: string): ProjectSettingsHostState;
  meta(serverId: string, projectId: string): ProjectSettingsMeta;
  rename(serverId: string, projectId: string, customName: string | null): Promise<{ customName: string | null }>;
  getIcon(serverId: string, projectId: string): Promise<ProjectIconData | null>;
  setIcon(serverId: string, projectId: string, source: ProjectIconSource): Promise<void>;
  readConfig(serverId: string, repoRoot: string): Promise<ProjectConfigReadResult>;
  writeConfig(
    serverId: string,
    repoRoot: string,
    config: PaseoConfigRaw,
    expectedRevision: PaseoConfigRevision | null,
  ): Promise<ProjectConfigWriteResult>;
}

export const ProjectSettingsPortContext = context<ProjectSettingsPort | undefined>(undefined);

export function useProjectSettingsPort(): ProjectSettingsPort | undefined {
  return ProjectSettingsPortContext();
}

export interface ProjectSettingsTarget {
  readonly serverId: string;
  readonly projectId: string;
}

const targetSig = signal<ProjectSettingsTarget | null>(null);

export const selectedProjectSettingsTarget = () => targetSig();

export function setSelectedProjectSettingsTarget(target: ProjectSettingsTarget | null): void {
  targetSig.set(target);
}

/** Opens Settings straight to the given project's configuration page. */
export function openProjectSettings(
  store: Pick<AitStorePort, "openSettings">,
  serverId: string,
  projectId: string,
): void {
  targetSig.set({ serverId, projectId });
  store.openSettings("projects", serverId);
}

export function isUnknownOutcomeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "core_connection_lost" || code === "core_timeout";
}

export function projectSettingsErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown error";
}
