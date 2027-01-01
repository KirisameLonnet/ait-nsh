// What the Agent Skills settings need from the Host: `agent.skills.*` methods.
// Writes are sent once; if a write fails or times out, callers show an unknown outcome and offer
// `Check status` (which re-reads `getStatus`) instead of re-sending.

import { context } from "nsh";

export type AgentSkillSelection =
  | { readonly mode: "all" }
  | { readonly mode: "custom"; readonly skills: readonly string[] };

export interface AgentSkillOperation {
  readonly kind: "add" | "update" | "delete";
  readonly name: string;
}

export interface AgentSkillsStatus {
  readonly state: "not-installed" | "up-to-date" | "drift";
  readonly ops: readonly AgentSkillOperation[];
  readonly available: readonly string[];
  readonly installed: readonly string[];
  readonly selection: AgentSkillSelection;
}

export interface AgentSkillsSaveResult extends AgentSkillsStatus {
  readonly confirmationRequired: { readonly removals: readonly string[] } | null;
}

export interface AgentSkillsPort {
  supports(serverId: string, feature: string): boolean;
  getStatus(serverId: string): Promise<AgentSkillsStatus>;
  reconcile(serverId: string): Promise<AgentSkillsStatus>;
  uninstall(serverId: string): Promise<AgentSkillsStatus>;
  saveSelection(
    serverId: string,
    selection: AgentSkillSelection,
    confirmedRemovals?: readonly string[],
  ): Promise<AgentSkillsSaveResult>;
}

export const AgentSkillsPortContext = context<AgentSkillsPort | undefined>(undefined);

export function useAgentSkillsPort(): AgentSkillsPort | undefined {
  return AgentSkillsPortContext();
}
