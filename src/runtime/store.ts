// `AitStorePort` on the real core. What the core pushes (Hosts, the tree, timelines) is converted
// row by row; what it does not push is loaded on first read; the rest is this device's own.

import type { AgentView, HostInput, HostView, PermissionView, TreeSnapshot, WorkspaceView } from "ait-client-core";
import { batch, computed, lifecycle, signal, untracked } from "nsh";

import type {
  Agent,
  AgentModeOption,
  HostMetricsSample,
  HostProfile,
  HostRuntimeSnapshot,
  HostSystemMetrics,
  PermissionRequest,
  ProjectDescriptor,
  QueuedMessageItem,
  SubagentSummary,
  UsageReport,
  WorkspaceDescriptor,
  WorkspaceLabel,
} from "../contracts/models";
import { type AitStorePort, APP_SCOPE, type LoadState } from "../contracts/stores";
import { applyTree } from "./bind";
import { createClientState, type StoragePort } from "./client-state";
import {
  fromAgentProfile,
  fromModelPreset,
  labelColor,
  toAgentProfiles,
  toBtwSessions,
  toCommands,
  toLabels,
  toModelPresets,
  toProviders,
  toSchedule,
  toScripts,
  toTerminalProfiles,
  toUsage,
} from "./convert/catalog";
import { toPermission } from "./convert/stream";
import {
  toAgent,
  toFeatureFlags,
  toHostProfile,
  toHostSnapshot,
  toMetrics,
  toProject,
  toSubagent,
  toWorkspace,
} from "./convert/tree";
import { type CorePort, failure, request } from "./host";
import { bareId, hostOfKey, key, splitKey } from "./keys";
import { createLiveAgents } from "./live";
import { createResources } from "./resources";
import { list, obj, str } from "./wire";
import type { createVoice } from "./voice";

/** A converted row per core row: the core keeps the object of a row that did not change. */
function memo<In extends object, Out>(convert: (value: In) => Out): (value: In) => Out {
  const cache = new WeakMap<In, Out>();
  return (value) => {
    let out = cache.get(value);
    if (out === undefined) {
      out = convert(value);
      cache.set(value, out);
    }
    return out;
  };
}

const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((one, at) => one === b[at]);

function sameSharedGrant(a: HostProfile["share"], b: HostProfile["share"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.resourceKind === b.resourceKind &&
    a.resourceKey === b.resourceKey &&
    a.displayName === b.displayName &&
    a.role === b.role &&
    a.canSendMessage === b.canSendMessage &&
    same(a.allows, b.allows)
  );
}

function sameHostProfile(a: HostProfile, b: HostProfile): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.isLocal === b.isLocal &&
    a.preferredKind === b.preferredKind &&
    a.sharePermission === b.sharePermission &&
    a.daemonVersion === b.daemonVersion &&
    a.platformOs === b.platformOs &&
    sameSharedGrant(a.share, b.share) &&
    a.endpoints.length === b.endpoints.length &&
    a.endpoints.every((ep, at) => {
      const other = b.endpoints[at];
      return (
        other !== undefined &&
        ep.id === other.id &&
        ep.kind === other.kind &&
        ep.label === other.label &&
        ep.uri === other.uri &&
        ep.host === other.host &&
        ep.port === other.port &&
        ep.tls === other.tls &&
        ep.latencyMs === other.latencyMs &&
        ep.active === other.active &&
        ep.token === other.token
      );
    })
  );
}

const sameHosts = (a: readonly HostProfile[], b: readonly HostProfile[]) =>
  a.length === b.length && a.every((one, at) => sameHostProfile(one, b[at]!));

function sameLoadState(a: LoadState | undefined, b: LoadState): boolean {
  if (!a || a.status !== b.status) return false;
  return a.status !== "error" || b.status !== "error" || a.error === b.error;
}

function sameMetrics(a: HostSystemMetrics | undefined, b: HostSystemMetrics): boolean {
  if (a === b) return true;
  if (!a) return false;
  const aDisks = a.disks ?? [];
  const bDisks = b.disks ?? [];
  return (
    a.cpuPercent === b.cpuPercent &&
    a.cpuPercentRaw === b.cpuPercentRaw &&
    a.memoryUsedBytes === b.memoryUsedBytes &&
    a.memoryTotalBytes === b.memoryTotalBytes &&
    a.memoryPressurePercent === b.memoryPressurePercent &&
    a.diskUsedBytes === b.diskUsedBytes &&
    a.diskTotalBytes === b.diskTotalBytes &&
    a.diskAvailableBytes === b.diskAvailableBytes &&
    a.netRxBytesPerSec === b.netRxBytesPerSec &&
    a.netTxBytesPerSec === b.netTxBytesPerSec &&
    a.platform === b.platform &&
    a.cpuCount === b.cpuCount &&
    a.uptimeSeconds === b.uptimeSeconds &&
    a.sampledAt === b.sampledAt &&
    aDisks.length === bDisks.length &&
    aDisks.every((disk, at) => {
      const other = bDisks[at];
      return (
        other !== undefined &&
        disk.mount === other.mount &&
        disk.totalBytes === other.totalBytes &&
        disk.availableBytes === other.availableBytes
      );
    })
  );
}

/** `tcp://[password@]host:port` carries the password typed into the add-Host dialog. */
export function toHostInput(host: HostProfile): HostInput {
  const endpoint = host.endpoints.find((one) => one.active) ?? host.endpoints[0];
  if (!endpoint) throw failure("core_invalid_input", "The Host has no address.");
  const inUri = endpoint.kind === "remoteSsh" ? undefined : endpoint.uri?.match(/^\w+:\/\/([^@/]+)@/)?.[1];
  const secret = endpoint.token ?? (inUri ? decodeURIComponent(inUri) : null);
  switch (endpoint.kind) {
    case "directTcp":
      if (!endpoint.host || !endpoint.port) throw failure("core_invalid_input", "A TCP Host needs host and port.");
      return { kind: "directTcp", host: endpoint.host, port: endpoint.port, tls: endpoint.tls ?? false, token: secret };
    case "directSocket":
      return { kind: "directSocket", path: (endpoint.uri ?? "").replace(/^unix:\/\//, ""), token: secret };
    case "directPipe":
      return { kind: "directPipe", path: (endpoint.uri ?? "").replace(/^pipe:\/\//, ""), token: secret };
    case "remoteSsh":
      return {
        kind: "remoteSsh",
        target: (endpoint.uri ?? "").replace(/^ssh:\/\//, "").replace(/[?/].*$/, "").replace(/:\d+$/, ""),
        sshPort: endpoint.port,
        daemonPort: Number(endpoint.uri?.match(/[?&]daemonPort=(\d+)/)?.[1]) || null,
        token: secret ?? "",
      };
    default:
      throw failure("core_unsupported", "This kind of Host is added by signing in to the account.");
  }
}

export interface StoreDeps {
  readonly core: CorePort;
  readonly storage: StoragePort;
  /** The voice states; without them the store reports none. */
  readonly voice?: Pick<ReturnType<typeof createVoice>, "dictationState" | "realtimeVoiceState">;
}

export function createAitStore(deps: StoreDeps) {
  const { core, storage } = deps;
  const voice = deps.voice ?? {
    dictationState: () => ({ active: false, elapsedMs: 0, level: 0, transcript: "" }),
    realtimeVoiceState: () => ({ active: false, muted: false, speaking: "idle" as const, level: 0 }),
  };
  const hostViews = signal<HostView[]>([]);
  const tree = signal<TreeSnapshot>({ revision: 0, projects: [], workspaces: [], agents: [], listed: [] });
  const ready = signal(false);
  // The Host the user picked; it counts only while no workspace is open.
  const chosenServerId = signal<string | null>(null);
  const activeWorkspaceId = signal<string | null>(null);
  // An open workspace says which Host is in use, so the two cannot disagree.
  const activeServerId = computed(() => hostOfKey(activeWorkspaceId()) ?? chosenServerId());
  const metrics = signal<Readonly<Record<string, HostSystemMetrics>>>({});
  const metricsHistory = new Map<string, HostMetricsSample[]>();
  const hostStatsStates = signal<Readonly<Record<string, LoadState>>>({});
  const actionError = signal<string | null>(null);
  // Added by an action before the tree has it.
  const provisionalProjects = signal<readonly ProjectDescriptor[]>([]);
  const provisionalAgents = signal<readonly Agent[]>([]);
  const newLabels = signal<readonly (WorkspaceLabel & { serverId: string })[]>([]);
  const pins = signal<ReadonlySet<string>>(new Set<string>());

  const hostView = (serverId: string) => hostViews().find((one) => one.serverId === serverId);
  const online = (serverId: string) => untracked(() => hostView(serverId)?.status === "online");
  const resources = createResources(online);
  const live = createLiveAgents(core);
  const client = createClientState(storage, () => {
    const serverId = activeServerId();
    const workspaceId = activeWorkspaceId();
    return serverId && workspaceId ? { serverId, workspaceId } : null;
  });

  const currentServer = (explicit?: string): string =>
    explicit ?? activeServerId() ?? hostViews()[0]?.serverId ?? "";

  const send = (serverId: string, method: string, params: Record<string, unknown>) =>
    request(core, serverId, method, params);

  /** An action nobody awaits: its failure is kept, not swallowed. */
  const run = (action: Promise<unknown>) => {
    actionError.set(null);
    action.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(message);
      actionError.set(message);
    });
  };

  // ---- Hosts and the tree ----

  const known = new Map<string, string>();
  function setHosts(next: HostView[]): void {
    const listed = new Set(next.map((one) => one.serverId));
    // Removed, not merely unreachable or still to come: one that was never listed stays selected.
    const gone = new Set(
      untracked(hostViews)
        .map((one) => one.serverId)
        .filter((serverId) => !listed.has(serverId)),
    );
    let cleared = false;
    batch(() => {
      hostViews.set(next);
      const open = hostOfKey(untracked(activeWorkspaceId));
      if (open && gone.has(open)) {
        activeWorkspaceId.set(null);
        cleared = true;
      }
      const chosen = untracked(chosenServerId);
      if (!chosen || gone.has(chosen)) chosenServerId.set(next[0]?.serverId ?? null);
    });
    if (cleared) client.save("ait.selection", null);
    for (const removed of gone) metricsHistory.delete(removed);
    for (const host of next) {
      const before = known.get(host.serverId);
      known.set(host.serverId, host.status);
      if (before === host.status) continue;
      // Also marks them offline when the Host went away.
      resources.reload(host.serverId);
      if (host.status === "online") {
        void refreshMetrics(host.serverId);
      } else {
        setHostStatsState(host.serverId, { status: "offline" });
      }
    }
  }

  function setHostStatsState(serverId: string, next: LoadState): void {
    if (sameLoadState(untracked(hostStatsStates)[serverId], next)) return;
    hostStatsStates.update((map) => ({ ...map, [serverId]: next }));
  }

  const metricsInFlight = new Set<string>();
  async function refreshMetrics(serverId: string, manual = false): Promise<void> {
    const view = untracked(() => hostView(serverId));
    if (!view || view.status !== "online") {
      setHostStatsState(serverId, { status: "offline" });
      return;
    }
    if (!view.features.includes("hostStats")) {
      return;
    }
    if (metricsInFlight.has(serverId)) return;
    metricsInFlight.add(serverId);
    const prev = untracked(hostStatsStates)[serverId];
    if (!prev || manual || prev.status === "offline") {
      setHostStatsState(serverId, { status: "loading" });
    }
    try {
      const existingRing = metricsHistory.get(serverId);
      const wantHistory = !existingRing || existingRing.length < 2;
      const value = toMetrics(
        await send(serverId, "daemon.host_stats.request", wantHistory ? { includeHistory: true } : {}),
      );
      if (value) {
        const metricsChanged = !sameMetrics(untracked(metrics)[serverId], value);
        const stateChanged = !sameLoadState(untracked(hostStatsStates)[serverId], { status: "ready" });
        if (metricsChanged || stateChanged) {
          let stored = value;
          if (metricsChanged) {
            let ring = metricsHistory.get(serverId);
            if (!ring) {
              ring = [];
              metricsHistory.set(serverId, ring);
            }
            const push = (sample: HostMetricsSample) => {
              const last = ring![ring!.length - 1];
              if (last && sample.at < last.at) return;
              if (last && sample.at === last.at) {
                ring![ring!.length - 1] = sample;
              } else {
                ring!.push(sample);
                if (ring!.length > 60) ring!.splice(0, ring!.length - 60);
              }
            };
            if (value.history && value.history.length > 0) {
              for (const entry of value.history) push(entry);
            }
            push({
              at: value.sampledAt ?? Date.now(),
              cpuPercent: value.cpuPercentRaw === undefined ? value.cpuPercent : value.cpuPercentRaw,
              memoryUsedBytes: value.memoryUsedBytes,
              memoryTotalBytes: value.memoryTotalBytes,
              memoryPressurePercent: value.memoryPressurePercent ?? null,
              rxBytesPerSec: value.netRxBytesPerSec ?? null,
              txBytesPerSec: value.netTxBytesPerSec ?? null,
            });
            stored = { ...value, history: ring.slice() };
          }
          batch(() => {
            if (metricsChanged) metrics.update((map) => ({ ...map, [serverId]: stored }));
            if (stateChanged) hostStatsStates.update((map) => ({ ...map, [serverId]: { status: "ready" } }));
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setHostStatsState(serverId, { status: "error", error: message });
    } finally {
      metricsInFlight.delete(serverId);
    }
  }

  /** Hosts whose restored tabs were checked against what they have. */
  const checked = new Set<string>();
  let restored = false;

  /** Tabs of workspaces and agents that are gone close: removed now, or while the app was shut. */
  function dropStale(before: TreeSnapshot, next: TreeSnapshot): void {
    const keys = (rows: readonly { readonly key: string }[]) => new Set(rows.map((one) => one.key));
    const workspaceKeys = keys(next.workspaces);
    const agentKeys = keys(next.agents);
    for (const one of untracked(provisionalAgents)) agentKeys.add(one.id);
    const goneOf = (rows: readonly { readonly key: string }[], left: ReadonlySet<string>) =>
      new Set(rows.map((one) => one.key).filter((id) => !left.has(id)));
    const goneWorkspaces = goneOf(before.workspaces, workspaceKeys);
    const goneAgents = goneOf(before.agents, agentKeys);
    live.prune(goneAgents);
    // The first full list of a Host says which restored ids still exist.
    const first = new Set(restored ? next.listed.filter((serverId) => !checked.has(serverId)) : []);
    for (const serverId of first) checked.add(serverId);
    if (first.size === 0 && goneWorkspaces.size === 0 && goneAgents.size === 0) return;
    // A page of no workspace (the Task Board, Shared) is listed under an id that is no key.
    const server = (id: string) => (id.includes("/") ? splitKey(id)[0] : "");
    client.dropPanels(
      (workspaceId) =>
        goneWorkspaces.has(workspaceId) || (first.has(server(workspaceId)) && !workspaceKeys.has(workspaceId)),
      (agentId) => goneAgents.has(agentId) || (first.has(server(agentId)) && !agentKeys.has(agentId)),
    );
  }

  function setTree(next: TreeSnapshot): void {
    const before = untracked(tree);
    tree.set(next);
    dropStale(before, next);
  }

  /** Listens to the core. Called once, after `Core.start` was called. */
  function connect(): void {
    core.onHosts(setHosts);
    core.onTree((patch) => setTree(applyTree(untracked(tree), patch) ?? core.tree()));
  }

  /** Reads what the started core already has. */
  function started(): void {
    batch(() => {
      setHosts(core.hosts());
      setTree(core.tree());
      ready.set(true);
    });
  }

  const hostOf = memo(toHostProfile);
  const hosts = computed(() => hostViews().map(hostOf), {
    equals: sameHosts,
  });
  const workspaceOf = memo(toWorkspace);
  const workspaces = computed(() => tree().workspaces.map(workspaceOf), {
    equals: same<WorkspaceDescriptor>,
  });
  const workspaceById = computed(() => new Map(workspaces().map((one) => [one.id, one])));
  const projectOf = memo(toProject);
  const projects = computed(() => {
    const real = tree().projects.map(projectOf);
    const ids = new Set(real.map((one) => one.id));
    return [...real, ...provisionalProjects().filter((one) => !ids.has(one.id))];
  });

  const agentCache = new WeakMap<AgentView, { children: readonly AgentView[]; agent: Agent }>();
  const agentById = computed(() => {
    const views = tree().agents;
    const sharedServers = new Set(
      hostViews()
        .filter((host) => host.sharePermission != null)
        .map((host) => host.serverId),
    );
    const children = new Map<string, AgentView[]>();
    const parentOverrideByChild = new Map<string, { readonly serverId: string; readonly agentId: string }>();
    for (const view of views) {
      if (view.parentAgentId) {
        const parent = key(view.serverId, view.parentAgentId);
        children.set(parent, [...(children.get(parent) ?? []), view]);
        continue;
      }
      if (sharedServers.has(view.serverId)) continue;
      const remoteParent = obj(obj(view.wire).remoteParent);
      const remoteServerId = str(remoteParent.serverId);
      const remoteAgentId = str(remoteParent.agentId);
      if (remoteServerId && remoteAgentId && !sharedServers.has(remoteServerId)) {
        const parent = key(remoteServerId, remoteAgentId);
        children.set(parent, [...(children.get(parent) ?? []), view]);
        parentOverrideByChild.set(view.key, { serverId: remoteServerId, agentId: remoteAgentId });
      }
    }
    const out = new Map<string, Agent>(provisionalAgents().map((one) => [one.id, one]));
    for (const view of views) {
      const mine = children.get(view.key) ?? [];
      let hit = agentCache.get(view);
      if (!hit || !same(hit.children, mine)) {
        const subagents: SubagentSummary[] = mine.map((child) =>
          toSubagent(child, parentOverrideByChild.get(child.key)),
        );
        hit = { children: mine, agent: toAgent(view, subagents) };
        agentCache.set(view, hit);
      }
      out.set(view.key, hit.agent);
    }
    return out;
  });
  const agentViews = computed(() => new Map(tree().agents.map((one) => [one.key, one])));
  const workspaceViews = computed(() => new Map<string, WorkspaceView>(tree().workspaces.map((one) => [one.key, one])));

  const activeWorkspace = computed(() => workspaceById().get(activeWorkspaceId() ?? ""));
  const permissionOf = new WeakMap<PermissionView, PermissionRequest>();

  // ---- Loaded on first read ----

  const providersOf = (serverId: string) =>
    resources.entry(
      serverId,
      "providers",
      [] as ReturnType<typeof toProviders>,
      async () => {
        subscribeProviders(serverId);
        const [snapshot, cfg] = await Promise.all([
          send(serverId, "provider.snapshot.get.request", {}),
          send(serverId, "daemon.config.get.request", {}).catch(() => ({})),
        ]);
        return toProviders(snapshot, cfg);
      },
      // A Host still probing answers `loading`; its push may be lost, so it is asked again.
      { retry: true, pollWhile: (all) => all.some((one) => one.loading === true) },
    );
  const subscribed = new Set<string>();
  function subscribeProviders(serverId: string): void {
    if (subscribed.has(serverId)) return;
    subscribed.add(serverId);
    queueMicrotask(() =>
      core.host(serverId).onEvent("provider.snapshot.update", () => resources.reload(serverId, "providers")),
    );
  }
  const config = (serverId: string) =>
    resources.entry<unknown>(serverId, "config", {}, () => send(serverId, "daemon.config.get.request", {}));
  const setConfig = (serverId: string, patch: Record<string, unknown>) =>
    run(send(serverId, "daemon.config.set.request", { config: patch }).then(() => resources.reload(serverId, "config")));

  const labelList = (serverId: string) =>
    resources.entry<WorkspaceLabel[]>(serverId, "labels", [], async () =>
      toLabels(serverId, await send(serverId, "workspace.label.list.request", {})),
    );
  const labels = (serverId: string): readonly WorkspaceLabel[] => {
    const real = serverId ? labelList(serverId).value() : [];
    const ids = new Set(real.map((one) => one.id));
    return [...real, ...newLabels().filter((one) => one.serverId === serverId && !ids.has(one.id))];
  };
  const reloadLabels = (serverId: string) => () => resources.reload(serverId, "labels");

  // What an action changed shows at once, until a list read after it arrives.
  const localSchedules = signal<readonly ReturnType<typeof toSchedule>[]>([]);
  const removedSchedules = signal<ReadonlySet<string>>(new Set<string>());
  const scheduleList = (serverId: string) =>
    resources.entry(serverId, "schedules", [], async () => {
      const local = untracked(localSchedules);
      const removed = untracked(removedSchedules);
      const rows = list((await send(serverId, "schedule.list.request", {})).schedules);
      batch(() => {
        localSchedules.update((all) => all.filter((one) => one.serverId !== serverId || !local.includes(one)));
        removedSchedules.update(
          (all) => new Set([...all].filter((id) => splitKey(id)[0] !== serverId || !removed.has(id))),
        );
      });
      return rows.map((one) => toSchedule(serverId, one));
    });

  const usage = (serverId: string) =>
    resources.entry(serverId, "usage", [] as UsageReport[], async () => {
      const report = await send(serverId, "provider.usage.list.request", {});
      const now = Date.now();
      // Hosts without a ledger still report their quotas.
      const history = await send(serverId, "provider.usage.ledger.request", {
        from: now - 30 * 86_400_000,
        to: now,
        groupBy: ["day", "provider", "model"],
      }).catch(() => ({}));
      return toUsage(serverId, report, history, untracked(pins));
    });

  const commands = (agentId: string) => {
    const [serverId, id] = splitKey(agentId);
    return resources.entry(serverId, `commands:${id}`, [], async () =>
      toCommands(await send(serverId, "agent.commands.list.v2.request", { agentId: id })),
    );
  };

  const scripts = (workspaceId: string) => {
    const [serverId, id] = splitKey(workspaceId);
    return resources.entry(serverId, `scripts:${id}`, [], async () =>
      toScripts(await send(serverId, "workspace.script.list.request", { workspaceId: id })),
    );
  };

  /** A workspace mutation; the Host pushes the changed row. */
  const onWorkspace = (workspaceId: string, method: string, params: Record<string, unknown> = {}) => {
    const [serverId, id] = splitKey(workspaceId);
    run(send(serverId, method, { workspaceId: id, ...params }));
  };

  /** Tells the core what is on screen; run in an effect so it follows the selection and the tabs. */
  function presence(): void {
    const serverId = activeServerId();
    const workspaceId = activeWorkspaceId();
    const panelId = workspaceId ? client.members.activePanelId(workspaceId) : null;
    const panel = workspaceId
      ? client.members.openPanels(workspaceId).find((one) => one.panelId === panelId)
      : undefined;
    const target = panel?.target;
    core.setPresence({
      // As the original: in front and focused.
      visible: lifecycle() === "active",
      serverId,
      agentId: target?.kind === "agent" ? bareId(target.agentId) : null,
      terminalId: target?.kind === "terminal" ? bareId(target.terminalId) : null,
    });
  }

  function agentModes(): readonly AgentModeOption[] {
    const workspaceId = activeWorkspaceId();
    const panelId = workspaceId ? client.members.activePanelId(workspaceId) : null;
    const target = workspaceId
      ? client.members.openPanels(workspaceId).find((one) => one.panelId === panelId)?.target
      : undefined;
    const wire = target?.kind === "agent" ? agentViews().get(target.agentId)?.wire : undefined;
    let modes = list(obj(wire).availableModes).map(obj);
    if (modes.length === 0) {
      const serverId = currentServer();
      if (serverId) providersOf(serverId).value();
      modes = [];
    }
    return modes.map((mode) => ({
      id: str(mode.id) ?? "",
      label: str(mode.label) ?? str(mode.id) ?? "",
      description: str(mode.description),
    }));
  }

  const store: AitStorePort = {
    ...client.members,
    hosts: () => hosts(),
    hostsReady: () => ready(),
    hostSnapshot: (serverId): HostRuntimeSnapshot | undefined => {
      const view = hostView(serverId);
      if (view) return toHostSnapshot(view, metrics()[serverId]);
      // The Host in use that the core does not list (yet) is shown as offline, not replaced.
      return ready() && serverId === activeServerId()
        ? { serverId, status: "offline", features: toFeatureFlags([]) }
        : undefined;
    },
    activeServerId: () => activeServerId(),
    async addHost(host) {
      const added = await core.addHost(toHostInput(host));
      if (host.name && host.name !== `${host.endpoints[0]?.host}:${host.endpoints[0]?.port}`) {
        await core.renameHost(added.serverId, host.name);
      }
      batch(() => {
        setHosts(core.hosts());
        // Taken up once no workspace is open.
        chosenServerId.set(added.serverId);
      });
      return added.serverId;
    },
    upsertHost(host) {
      if (untracked(() => hostView(host.id))) run(core.renameHost(host.id, host.name));
      else run(store.addHost(host));
    },
    removeHost(serverId) {
      run(
        core.removeHost(serverId).then(() => {
          batch(() => {
            setHosts(core.hosts());
            if (hostOfKey(untracked(activeWorkspaceId)) === serverId) activeWorkspaceId.set(null);
            if (untracked(chosenServerId) === serverId) {
              chosenServerId.set(untracked(hostViews)[0]?.serverId ?? null);
            }
          });
          if (!untracked(activeWorkspaceId)) client.save("ait.selection", null);
        }),
      );
    },

    projects: (serverId) => (serverId ? projects().filter((one) => one.serverId === serverId) : projects()),
    upsertProject(project) {
      provisionalProjects.update((all) => [...all.filter((one) => one.id !== project.id), project]);
    },
    dropProject(serverId, projectId) {
      provisionalProjects.update((all) =>
        all.filter((one) => one.serverId !== serverId || one.id !== projectId),
      );
    },

    labels: (serverId) => labels(currentServer(serverId)),
    createLabel(label, serverId) {
      const sid = currentServer(serverId);
      // A Host has no label until a workspace carries it.
      const created = { ...label, id: key(sid, label.name), serverId: sid };
      newLabels.update((all) => [...all.filter((one) => one.id !== created.id), created]);
      return created;
    },
    updateLabel(labelId, patch, serverId) {
      const prefix = serverId ? `${serverId}/` : null;
      const [sid, name] = serverId
        ? [serverId, labelId.startsWith(prefix!) ? labelId.slice(prefix!.length) : labelId]
        : splitKey(labelId.includes("/") ? labelId : key(currentServer(), labelId));
      const nextId = patch.name ? key(sid, patch.name) : labelId;
      newLabels.update((all) =>
        all.map((one) => (one.id === labelId ? { ...one, ...patch, id: nextId } : one)),
      );
      run(
        send(sid, "workspace.label.update.request", {
          name,
          newName: patch.name,
          color: patch.colorToken ? labelColor(patch.colorToken) : undefined,
        }).then(reloadLabels(sid)),
      );
    },
    deleteLabel(labelId, serverId) {
      const prefix = serverId ? `${serverId}/` : null;
      const [sid, name] = serverId
        ? [serverId, labelId.startsWith(prefix!) ? labelId.slice(prefix!.length) : labelId]
        : splitKey(labelId.includes("/") ? labelId : key(currentServer(), labelId));
      newLabels.update((all) => all.filter((one) => one.id !== labelId));
      run(send(sid, "workspace.label.delete.request", { name }).then(reloadLabels(sid)));
    },
    setWorkspaceLabel(workspaceId, labelId, assigned, serverId) {
      const [sid, id] = workspaceId.includes("/") ? splitKey(workspaceId) : [currentServer(serverId), workspaceId];
      const label = untracked(() => labels(sid)).find((one) => one.id === labelId);
      const labelName = labelId.startsWith(`${sid}/`) ? labelId.slice(sid.length + 1) : bareId(labelId);
      run(
        send(sid, "workspace.label.assignment.set.request", {
          workspaceId: id,
          label: { name: labelName, color: labelColor(label?.colorToken ?? "primary") },
          assigned,
        }).then(reloadLabels(sid)),
      );
    },

    workspaces: () => workspaces(),
    workspaceById: (workspaceId) => workspaceById().get(workspaceId),
    activeWorkspaceId: () => activeWorkspaceId(),
    activeWorkspace: () => activeWorkspace(),
    selectWorkspace(serverId, workspaceId) {
      batch(() => {
        for (const panel of untracked(() => client.members.openPanels(APP_SCOPE))) {
          client.members.closeWorkspacePanel(APP_SCOPE, panel.panelId);
        }
        chosenServerId.set(serverId);
        activeWorkspaceId.set(workspaceId);
      });
      client.save("ait.selection", { serverId, workspaceId });
      if (untracked(workspaceById).get(workspaceId)?.unread) onWorkspace(workspaceId, "workspace.clear_attention.request");
    },
    toggleWorkspacePin(workspaceId) {
      const pinned = untracked(workspaceById).get(workspaceId)?.pinned ?? false;
      onWorkspace(workspaceId, "workspace.pin.set.request", { pinned: !pinned });
    },
    markWorkspaceRead(workspaceId, unread) {
      onWorkspace(workspaceId, unread ? "workspace.mark_unread.request" : "workspace.clear_attention.request");
    },
    renameWorkspace(workspaceId, title) {
      onWorkspace(workspaceId, "workspace.title.set.request", { title: title.trim() || null });
    },
    archiveWorkspace(workspaceId) {
      onWorkspace(workspaceId, "workspace.archive.request");
    },
    restoreWorkspace(workspaceId) {
      onWorkspace(workspaceId, "workspace.recovery.restore.request");
    },

    providers: (serverId) => (serverId ? providersOf(serverId).value() : []),
    agentModes,
    agentProfiles: (serverId) => {
      const sid = currentServer(serverId);
      return sid ? toAgentProfiles(config(sid).value()) : [];
    },
    upsertAgentProfile(profile, serverId) {
      const sid = currentServer(serverId);
      const others = untracked(() => toAgentProfiles(config(sid).value())).filter((one) => one.id !== profile.id);
      setConfig(sid, { agentProfiles: [...others, profile].map(fromAgentProfile) });
    },
    removeAgentProfile(profileId, serverId) {
      const sid = currentServer(serverId);
      const others = untracked(() => toAgentProfiles(config(sid).value())).filter((one) => one.id !== profileId);
      setConfig(sid, { agentProfiles: others.map(fromAgentProfile) });
    },
    modelPresets: (serverId, providerId) => {
      const sid = currentServer(serverId);
      const all = sid ? toModelPresets(config(sid).value()) : [];
      return providerId ? all.filter((one) => one.providerId === providerId) : all;
    },
    upsertModelPreset(preset, serverId) {
      const sid = currentServer(serverId);
      const others = untracked(() => toModelPresets(config(sid).value())).filter(
        (one) => one.providerId === preset.providerId && one.id !== preset.id,
      );
      setConfig(sid, { providers: { [preset.providerId]: { modelPresets: [...others, preset].map(fromModelPreset) } } });
    },
    removeModelPreset(presetId, serverId) {
      const sid = currentServer(serverId);
      const all = untracked(() => toModelPresets(config(sid).value()));
      const removed = all.find(
        (one) => one.id === presetId || `${one.providerId}:${one.name}` === presetId,
      );
      if (!removed) return;
      const others = all.filter(
        (one) => one.providerId === removed.providerId && one.id !== removed.id,
      );
      setConfig(sid, { providers: { [removed.providerId]: { modelPresets: others.map(fromModelPreset) } } });
    },

    agentsForWorkspace: (workspaceId) =>
      [...agentById().values()].filter((one) => one.workspaceId === workspaceId && one.status !== "archived"),
    agentById: (agentId) => agentById().get(agentId),
    upsertAgent(agent) {
      provisionalAgents.update((all) => [...all.filter((one) => one.id !== agent.id), agent]);
    },
    streamForAgent: (agentId) => live.stream(agentId),
    pendingPermissions(agentId) {
      // No listener for the many agents that wait for nothing.
      if (!agentViews().get(agentId)?.pendingPermissions) return [];
      return (live.screen(agentId)?.permissions ?? []).map((view) => {
        let found = permissionOf.get(view);
        if (!found) {
          found = toPermission(view, agentId);
          permissionOf.set(view, found);
        }
        return found;
      });
    },
    queuedMessages(agentId): readonly QueuedMessageItem[] {
      const queue = live.screen(agentId)?.queue;
      return (queue?.items ?? []).map((one) => ({
        id: one.messageId,
        agentId,
        text: one.editing ?? one.text,
        attachments: [],
        source: queue?.owner === "host" ? "host" : "client",
        createdAt: 0,
        retryError: one.retry ?? undefined,
      }));
    },
    btwSessions: (agentId) => toBtwSessions(agentViews().get(agentId)?.wire, agentId),
    slashCommands: (agentId) => (agentViews().has(agentId) ? commands(agentId).value() : []),

    dictationState: voice.dictationState,
    realtimeVoiceState: voice.realtimeVoiceState,

    workspaceScripts: (workspaceId) => (workspaceViews().has(workspaceId) ? scripts(workspaceId).value() : []),
    terminalProfiles: (serverId) => (serverId ? toTerminalProfiles(config(serverId).value()) : []),

    usageReports: (serverId) => {
      if (!serverId) return [];
      const marked = pins();
      return usage(serverId)
        .value()
        .map((report) => ({
          ...report,
          windows: report.windows.map((one) => ({
            ...one,
            pinned: marked.has(`${serverId}/${report.providerId}/${one.id}`),
          })),
        }));
    },
    toggleUsageWindowPin(serverId, providerId, windowId) {
      const id = `${serverId}/${providerId}/${windowId}`;
      pins.update((all) => {
        const next = new Set(all);
        if (!next.delete(id)) next.add(id);
        return next;
      });
      client.save("ait.usagePins", [...untracked(pins)]);
    },
    schedules: (serverId) => {
      const servers = serverId ? [serverId] : hostViews().map((one) => one.serverId);
      const local = localSchedules();
      const removed = removedSchedules();
      const out = new Map(servers.flatMap((id) => scheduleList(id).value()).map((one) => [one.id, one]));
      for (const one of local) if (servers.includes(one.serverId)) out.set(one.id, one);
      return [...out.values()].filter((one) => !removed.has(one.id));
    },
    upsertSchedule(entry) {
      localSchedules.update((all) => [...all.filter((one) => one.id !== entry.id), entry]);
      resources.reload(entry.serverId, "schedules");
    },
    removeSchedule(scheduleId) {
      removedSchedules.update((all) => new Set([...all, scheduleId]));
      resources.reload(splitKey(scheduleId)[0], "schedules");
    },

    actionError: () => actionError(),
    resourceState(name, scopeId): LoadState | undefined {
      if (name === "hostStats") return hostStatsStates()[scopeId];
      if (name === "scripts" || name === "commands") {
        if (!hostOfKey(scopeId)) return undefined;
        const [serverId, id] = splitKey(scopeId);
        return resources.state(serverId, `${name}:${id}`);
      }
      return resources.state(scopeId, name);
    },
    retryHostStats(serverId) {
      void refreshMetrics(serverId, true);
    },
    retryHostConnection(serverId) {
      try {
        core.host(serverId).retry();
      } catch {
        // Unknown host; nothing to retry.
      }
    },
    reloadResource(name, scopeId) {
      if (name === "hostStats") {
        return refreshMetrics(scopeId, true);
      }
      if (name === "scripts") {
        if (untracked(workspaceViews).has(scopeId)) return scripts(scopeId).reload();
        if (!hostOfKey(scopeId)) return Promise.resolve();
        const [serverId, id] = splitKey(scopeId);
        return resources.reloadExact(serverId, `scripts:${id}`);
      }
      if (name === "commands") {
        if (untracked(agentViews).has(scopeId)) return commands(scopeId).reload();
        if (!hostOfKey(scopeId)) return Promise.resolve();
        const [serverId, id] = splitKey(scopeId);
        return resources.reloadExact(serverId, `commands:${id}`);
      }
      return resources.reloadExact(scopeId, name);
    },
  };

  return {
    store,
    presence,
    connect,
    started,
    tree: () => untracked(tree),
    activeServerId: () => untracked(activeServerId),
    refreshMetrics: () => {
      for (const host of untracked(hostViews)) if (host.status === "online") void refreshMetrics(host.serverId);
    },
    /** Loads again what an action changed on a Host. */
    reload: (serverId: string, name: string) => {
      resources.reload(serverId, name);
    },
    async restore(): Promise<void> {
      await client.restore();
      restored = true;
      dropStale(untracked(tree), untracked(tree));
      try {
        const saved = JSON.parse((await storage.getItem("ait.selection")) ?? "null") as unknown;
        const { serverId, workspaceId } = obj(saved);
        if (typeof serverId === "string" && typeof workspaceId === "string") {
          batch(() => {
            chosenServerId.set(serverId);
            activeWorkspaceId.set(workspaceId);
          });
        }
        const marked = JSON.parse((await storage.getItem("ait.usagePins")) ?? "[]") as unknown;
        pins.set(new Set(list(marked).map(String)));
      } catch (error) {
        console.warn(`Cannot restore the selection: ${String(error)}`);
      }
    },
    resources,
    liveAgents: live.size,
  };
}

export type StoreRuntime = ReturnType<typeof createAitStore>;
