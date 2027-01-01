// `AgentSkillsPort` over the `agent.skills.*` RPC methods.

import type {
  AgentSkillOperation,
  AgentSkillSelection,
  AgentSkillsPort,
  AgentSkillsSaveResult,
  AgentSkillsStatus,
} from "../settings/agent-skills-port";
import { type CorePort, request } from "./host";
import { list, obj, str } from "./wire";

const stringList = (value: unknown): string[] =>
  list(value).map(str).filter((one): one is string => one !== undefined);

const operationOf = (raw: unknown): AgentSkillOperation | null => {
  const one = obj(raw);
  const kind = str(one.kind);
  const name = str(one.name);
  if (!name || (kind !== "add" && kind !== "update" && kind !== "delete")) return null;
  return { kind, name };
};

const selectionOf = (raw: unknown): AgentSkillSelection => {
  const one = obj(raw);
  if (str(one.mode) === "custom") {
    return { mode: "custom", skills: stringList(one.skills) };
  }
  return { mode: "all" };
};

export function toAgentSkillsStatus(raw: unknown): AgentSkillsStatus {
  const one = obj(raw);
  const state = str(one.state);
  return {
    state: state === "up-to-date" || state === "drift" ? state : "not-installed",
    ops: list(one.ops).map(operationOf).filter((op): op is AgentSkillOperation => op !== null),
    available: stringList(one.available),
    installed: stringList(one.installed),
    selection: selectionOf(one.selection),
  };
}

function toSaveResult(raw: unknown): AgentSkillsSaveResult {
  const one = obj(raw);
  const status = toAgentSkillsStatus(one);
  const confirm = one.confirmationRequired == null ? null : obj(one.confirmationRequired);
  return {
    ...status,
    confirmationRequired: confirm ? { removals: stringList(confirm.removals) } : null,
  };
}

function wireSelection(selection: AgentSkillSelection): Record<string, unknown> {
  return selection.mode === "all"
    ? { mode: "all" }
    : { mode: "custom", skills: [...selection.skills] };
}

export function createAgentSkillsPort(core: CorePort): AgentSkillsPort {
  return {
    supports(serverId, feature) {
      return core.hosts().find((view) => view.serverId === serverId)?.features.includes(feature) ?? false;
    },
    async getStatus(serverId) {
      return toAgentSkillsStatus(await request(core, serverId, "agent.skills.get_status.request", {}));
    },
    async reconcile(serverId) {
      return toAgentSkillsStatus(await request(core, serverId, "agent.skills.reconcile.request", {}));
    },
    async uninstall(serverId) {
      return toAgentSkillsStatus(await request(core, serverId, "agent.skills.uninstall.request", {}));
    },
    async saveSelection(serverId, selection, confirmedRemovals) {
      const params: Record<string, unknown> = { selection: wireSelection(selection) };
      if (confirmedRemovals && confirmedRemovals.length > 0) {
        params.confirmedRemovals = [...confirmedRemovals];
      }
      return toSaveResult(await request(core, serverId, "agent.skills.save_selection.request", params));
    },
  };
}
