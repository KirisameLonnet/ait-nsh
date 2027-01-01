// What the Agent Profiles settings need from the Host: `daemon.config.get.request` and
// `daemon.config.set.request` for `config.agentProfiles`.
// Unknown fields on a stored record are preserved verbatim (`[key: string]: unknown`).
// Writes are sent once; a lost answer is never repeated, and the caller offers `Check status`.

import { context } from "nsh";

export interface AgentProfileRecord {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly color?: string;
  readonly provider: string;
  readonly model?: string;
  readonly modeId?: string;
  readonly thinkingOptionId?: string;
  readonly featureValues?: Readonly<Record<string, unknown>>;
  readonly notes?: string;
  readonly [key: string]: unknown;
}

export interface AgentProfilesPort {
  supports(serverId: string, feature: string): boolean;
  list(serverId: string): Promise<readonly AgentProfileRecord[]>;
  saveAll(serverId: string, profiles: readonly AgentProfileRecord[]): Promise<void>;
}

export const AgentProfilesPortContext = context<AgentProfilesPort | undefined>(undefined);

export function useAgentProfilesPort(): AgentProfilesPort | undefined {
  return AgentProfilesPortContext();
}
