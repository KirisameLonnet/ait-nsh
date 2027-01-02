// Answers of host requests as UI models: providers, usage, schedules, scripts, labels, commands,
// daemon configuration, side questions.

import type {
  AgentProfile,
  BtwSession,
  ModelPreset,
  ProviderDescriptor,
  ScheduleCadence,
  ScheduleEntry,
  ScheduleRun,
  SlashCommandItem,
  TerminalProfile,
  UsageBalance,
  UsageHistoryPoint,
  UsageReport,
  UsageWindow,
  WorkspaceLabel,
  WorkspaceScriptDescriptor,
} from "../../contracts/models";
import { key } from "../keys";
import { compact, list, num, obj, str, time } from "../wire";

export function toProviders(result: unknown, configResult?: unknown): ProviderDescriptor[] {
  const configured = obj(obj(obj(configResult).config ?? configResult).providers);
  return list(obj(result).entries).map((raw) => {
    const entry = obj(raw);
    const id = str(entry.provider) ?? "";
    // Real `aitd` reports `enabled: true` in `provider.snapshot.get`; `daemon.config.get` holds
    // the persisted `providers.<id>.enabled` override.
    const override = obj(configured[id]).enabled;
    const enabled = typeof override === "boolean" ? override : entry.enabled !== false;
    const status = str(entry.status);
    const source = str(entry.source);
    return {
      id,
      name: str(entry.label) ?? id,
      status: !enabled ? "disabled" : status === "error" ? "error" : status === "unavailable" ? "not_installed" : "available",
      enabled,
      source: source === "custom" || source === "builtin" ? source : undefined,
      loading: enabled && status === "loading",
      authState: "unknown",
      errorMessage: str(entry.error),
      models: list(entry.models).map((rawModel) => {
        const model = obj(rawModel);
        return {
          id: str(model.id) ?? "",
          providerId: id,
          label: str(model.label) ?? str(model.id) ?? "",
          contextWindow: num(model.contextWindowMaxTokens),
          thinkingOptions: list(model.thinkingOptions).map((one) => ({
            id: str(obj(one).id) ?? "",
            label: str(obj(one).label) ?? "",
            description: str(obj(one).description),
          })),
        };
      }),
      supportsSessionImport: entry.supportsSessionImport === true,
      supportsPromptSuggestions: entry.supportsPromptSuggestions === true,
    };
  });
}

export function toUsage(serverId: string, result: unknown, history: unknown, pinned: ReadonlySet<string>): UsageReport[] {
  const rows: UsageHistoryPoint[] = list(obj(history).rows).map((raw) => {
    const row = obj(raw);
    const by = obj(row.key);
    return {
      date: str(by.day) ?? "",
      providerId: str(by.provider) ?? "",
      modelId: str(by.model) ?? "",
      inputTokens: num(row.inputTokens) ?? 0,
      outputTokens: num(row.outputTokens) ?? 0,
      costUsd: num(row.reportedCostUsd),
    };
  });
  return list(obj(result).providers).map((raw) => {
    const provider = obj(raw);
    const id = str(provider.providerId) ?? str(provider.provider) ?? "";
    const last = obj(provider.lastSuccessful);
    // The quotas are the provider's own fields. A failed read has none: the last good one stands in.
    const report = list(provider.windows).length > 0 || list(provider.balances).length > 0 ? provider : obj(last.report);
    const windows: UsageWindow[] = list(report.windows).map((rawWindow) => {
      const window = obj(rawWindow);
      const used = num(window.usedPct) ?? (num(window.remainingPct) !== undefined ? 100 - num(window.remainingPct)! : 0);
      const windowId = str(window.id) ?? "";
      return {
        id: windowId,
        label: str(window.label) ?? windowId,
        used,
        limit: 100,
        unit: "percent",
        resetsAt: time(window.resetsAt),
        runsOutAt: time(window.runsOutAt),
        pinned: pinned.has(`${serverId}/${id}/${windowId}`),
      };
    });
    const first = obj(list(report.balances)[0]);
    const balance: UsageBalance | undefined =
      num(first.remaining) === undefined
        ? undefined
        : { currency: (str(first.unit) ?? "usd").toUpperCase(), remaining: num(first.remaining)!, total: num(first.limit) };
    return {
      serverId,
      providerId: id,
      providerName: str(provider.displayName) ?? str(provider.label) ?? id,
      accountLabel: str(provider.accountLabel),
      planBadge: str(provider.planLabel) ?? str(report.planLabel),
      updatedAt: time(provider.successfulAt) ?? time(last.fetchedAt) ?? time(provider.fetchedAt) ?? time(obj(result).fetchedAt) ?? 0,
      windows,
      balance,
      history: rows.filter((row) => row.providerId === id),
    };
  });
}

function toCadence(raw: unknown): ScheduleCadence {
  const cadence = obj(raw);
  if (cadence.type === "once") return { kind: "once", at: str(cadence.at) ?? "" };
  if (cadence.type === "every") return { kind: "every", intervalMinutes: (num(cadence.everyMs) ?? 0) / 60_000 };
  return { kind: "cron", expression: str(cadence.expression) ?? "", timezone: str(cadence.timezone) ?? "UTC" };
}

export function toScheduleRun(serverId: string, raw: unknown): ScheduleRun {
  const one = obj(raw);
  const status = str(one.status);
  const agentId = str(one.agentId);
  const workspaceId = str(one.workspaceId);
  return compact({
    id: str(one.id) ?? "",
    scheduledFor: time(one.scheduledFor) ?? 0,
    startedAt: time(one.startedAt) ?? 0,
    endedAt: time(one.endedAt),
    status: status === "running" || status === "failed" ? status : "succeeded",
    agentId: agentId ? key(serverId, agentId) : undefined,
    workspaceId: workspaceId ? key(serverId, workspaceId) : undefined,
    output: str(one.output),
    error: str(one.error),
  }) as unknown as ScheduleRun;
}

export function toSchedule(serverId: string, raw: unknown): ScheduleEntry {
  const one = obj(raw);
  const target = obj(one.target);
  const isExistingAgent = target.type === "agent";
  const targetAgentId = isExistingAgent ? str(target.agentId) : undefined;
  const config = obj(target.config);
  const id = str(one.id) ?? "";
  const rawRuns = Array.isArray(one.runs) ? one.runs.map((r) => toScheduleRun(serverId, r)) : undefined;
  return compact({
    id: key(serverId, id),
    serverId,
    workspaceId: str(one.workspaceId) ? key(serverId, str(one.workspaceId)!) : undefined,
    name: str(one.name) ?? str(one.prompt)?.slice(0, 40) ?? "Schedule",
    prompt: str(one.prompt) ?? "",
    status: one.status === "paused" ? "paused" : one.status === "completed" ? "completed" : "upcoming",
    cadence: toCadence(one.cadence),
    targetType: isExistingAgent ? "agent" : "new-agent",
    targetAgentId: targetAgentId ? key(serverId, targetAgentId) : undefined,
    archiveOnFinish: typeof config.archiveOnFinish === "boolean" ? config.archiveOnFinish : undefined,
    thinkingOptionId: str(config.thinkingOptionId),
    modeId: str(config.modeId),
    startAt: str(one.startAt),
    expiresAt: str(one.expiresAt),
    maxRuns: num(one.maxRuns) ?? (one.maxRuns === null ? null : undefined),
    runs: rawRuns,
    nextRunAt: time(one.nextRunAt),
    lastRunAt: time(one.lastRunAt),
    createdAt: time(one.createdAt),
    updatedAt: time(one.updatedAt),
    providerId: str(config.provider),
    modelId: str(config.model),
    quotaFailureId: str(one.quotaFailureId),
  }) as unknown as ScheduleEntry;
}

export function toScripts(result: unknown): WorkspaceScriptDescriptor[] {
  return list(obj(result).scripts).map((raw) => {
    const script = obj(raw);
    const name = str(script.scriptName) ?? "";
    const port = num(script.port);
    const running = script.lifecycle === "running";
    const exitCode = num(script.exitCode);
    return compact({
      id: name,
      name,
      kind: script.type === "service" ? "service" : "script",
      command: str(script.command) ?? "",
      status: running
        ? script.health === "healthy"
          ? "healthy"
          : script.health === "unhealthy"
            ? "error"
            : "running"
        : exitCode === undefined
          ? "idle"
          : exitCode === 0
            ? "stopped"
            : "error",
      exitCode,
      url: running && port !== undefined ? `http://${str(script.hostname) ?? "localhost"}:${port}` : undefined,
      terminalId: str(script.terminalId),
    }) as unknown as WorkspaceScriptDescriptor;
  });
}

const LABEL_COLORS: Record<string, WorkspaceLabel["colorToken"]> = {
  violet: "primary",
  sky: "info",
  emerald: "success",
  orange: "warning",
  red: "destructive",
  pink: "chart-1",
  indigo: "chart-2",
  teal: "chart-3",
  amber: "chart-4",
  blue: "chart-5",
};

/** The Host's color of a UI color token. */
export function labelColor(token: WorkspaceLabel["colorToken"]): string {
  return Object.entries(LABEL_COLORS).find(([, value]) => value === token)?.[0] ?? "violet";
}

export function toLabels(serverId: string, result: unknown): WorkspaceLabel[] {
  return list(obj(result).labels).map((raw) => {
    const name = str(obj(raw).name) ?? "";
    return { id: key(serverId, name), name, colorToken: LABEL_COLORS[str(obj(raw).color) ?? ""] ?? "primary" };
  });
}

export function toCommands(result: unknown): SlashCommandItem[] {
  return list(obj(result).commands)
    .map(obj)
    .filter((command) => command.menuVisible !== false)
    .map((command) => ({
      id: str(command.name) ?? "",
      name: str(command.name) ?? "",
      description: str(command.description),
      argumentHint: str(command.argumentHint) || undefined,
      source: "provider" as const,
    }));
}

export function toBtwSessions(wire: unknown, agentKey: string): BtwSession[] {
  const state = obj(obj(obj(wire).providerUi).sideQuestions);
  return list(state.records).map((raw) => {
    const record = obj(raw);
    const turns = [record, ...list(record.followUps).map(obj)];
    const lastTurn = turns.at(-1)!;
    return {
      id: str(record.id) ?? "",
      agentId: agentKey,
      prompt: str(record.question) ?? "",
      markdown: turns.map((turn) => str(turn.answer) ?? "").filter(Boolean).join("\n\n"),
      streaming: state.runningId === record.id || lastTurn.status === "running" || lastTurn.status === "streaming",
      error: str(lastTurn.error),
    };
  });
}

export function toAgentProfiles(config: unknown): AgentProfile[] {
  return list(obj(obj(config).config ?? config).agentProfiles).map((raw) => {
    const one = obj(raw);
    return compact({
      id: str(one.id) ?? "",
      name: str(one.name) ?? "",
      icon: str(one.icon),
      color: str(one.color),
      providerId: str(one.provider) ?? "",
      modelId: str(one.model),
      modeId: str(one.modeId),
      thinkingOptionId: str(one.thinkingOptionId),
      featureValues: one.featureValues as Record<string, unknown> | undefined,
      notes: str(one.notes),
    }) as unknown as AgentProfile;
  });
}

export function fromAgentProfile(profile: AgentProfile): Record<string, unknown> {
  return compact({
    id: profile.id,
    name: profile.name,
    icon: profile.icon,
    color: profile.color,
    provider: profile.providerId,
    model: profile.modelId,
    modeId: profile.modeId,
    thinkingOptionId: profile.thinkingOptionId,
    featureValues: profile.featureValues,
    notes: profile.notes,
  });
}

/** Ait-managed presets of every provider; their id is `provider:name`. */
export function toModelPresets(config: unknown): ModelPreset[] {
  const providers = obj(obj(obj(config).config ?? config).providers);
  return Object.entries(providers).flatMap(([providerId, provider]) =>
    list(obj(provider).modelPresets).map((raw) => {
      const one = obj(raw);
      return compact({
        id: `${providerId}:${str(one.name) ?? ""}`,
        name: str(one.name) ?? "",
        providerId,
        modelId: str(one.model) ?? "",
        thinkingOptionId: str(one.thinkingOptionId),
        featureValues: one.featureValues as Record<string, unknown> | undefined,
        source: "ait",
        editable: true,
      }) as unknown as ModelPreset;
    }),
  );
}

export function fromModelPreset(preset: ModelPreset): Record<string, unknown> {
  return compact({
    name: preset.name,
    model: preset.modelId,
    thinkingOptionId: preset.thinkingOptionId,
    featureValues: preset.featureValues,
  });
}

export function toTerminalProfiles(config: unknown): TerminalProfile[] {
  return list(obj(obj(config).config ?? config).terminalProfiles).map((raw) => {
    const one = obj(raw);
    return {
      id: str(one.id) ?? "",
      name: str(one.name) ?? "",
      shell: str(one.command),
      args: list(one.args).map(String),
    };
  });
}
