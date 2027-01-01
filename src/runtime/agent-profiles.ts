// `AgentProfilesPort` over `daemon.config.get.request` and `daemon.config.set.request`.
// Preserves unknown passthrough fields on every stored record. Writes are sent once; the `config`
// resource is reloaded afterwards whatever the outcome was.

import type { AgentProfileRecord, AgentProfilesPort } from "../settings/agent-profiles-port";
import { type CorePort, request } from "./host";
import { list, obj, str } from "./wire";

function toRecord(raw: unknown): AgentProfileRecord | null {
  const one = obj(raw);
  const id = str(one.id);
  const name = str(one.name);
  const provider = str(one.provider);
  if (!id || !name || !provider) return null;
  return { ...one, id, name, provider };
}

export function createAgentProfilesPort(
  core: CorePort,
  reload: (serverId: string, name: string) => void,
): AgentProfilesPort {
  return {
    supports(serverId, feature) {
      return core.hosts().find((view) => view.serverId === serverId)?.features.includes(feature) ?? false;
    },
    async list(serverId) {
      const answer = obj(await request(core, serverId, "daemon.config.get.request", {}));
      const profiles = list(obj(answer.config ?? answer).agentProfiles);
      return profiles.map(toRecord).filter((one): one is AgentProfileRecord => one !== null);
    },
    async saveAll(serverId, profiles) {
      try {
        await request(core, serverId, "daemon.config.set.request", {
          config: { agentProfiles: profiles.map((one) => ({ ...one })) },
        });
      } finally {
        reload(serverId, "config");
      }
    },
  };
}
