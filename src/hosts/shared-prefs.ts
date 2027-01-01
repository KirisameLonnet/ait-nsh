// Incoming shared host visibility preferences (per device, `Storage`-backed), matching upstream
// `vendor/ait/apps/mobile/src/stores/shared-host-preferences-store.ts`.
// Keyed by `[normalizedCenterUrl, accountId, serverId]` so hiding a host under one account
// never hides it under another account or center.

import { signal, Storage } from "nsh";

import type { AitStorePort, HostProfile } from "@/contracts";

export interface SharedHostPrefsStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface SharedHostAccountKey {
  readonly centerUrl: string | null;
  readonly accountId: string | null;
}

const DISABLED_HOSTS_KEY = "ait.sharedHostPrefs";

function normalizeCenter(url: string | null | undefined): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

export function sharedHostPrefKey(
  account: SharedHostAccountKey,
  serverId: string,
): string {
  return JSON.stringify([
    normalizeCenter(account.centerUrl),
    account.accountId ?? "",
    serverId,
  ]);
}

export interface SharedHostPrefsStore {
  loaded(): boolean;
  load(): Promise<void>;
  isEnabled(account: SharedHostAccountKey, serverId: string): boolean;
  setEnabled(account: SharedHostAccountKey, serverId: string, enabled: boolean): Promise<void>;
}

export function createSharedHostPrefsStore(
  storage: SharedHostPrefsStorage = Storage,
): SharedHostPrefsStore {
  const disabledSig = signal<readonly string[]>([]);
  const loadedSig = signal(false);
  let loadPromise: Promise<void> | null = null;

  const store: SharedHostPrefsStore = {
    loaded: () => loadedSig(),
    load() {
      if (loadPromise) return loadPromise;
      loadPromise = storage
        .getItem(DISABLED_HOSTS_KEY)
        .then((raw) => {
          if (!raw) return;
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            disabledSig.set(parsed.filter((item): item is string => typeof item === "string"));
          }
        })
        .catch(() => {
          // Ignore unreadable prefs and keep defaults.
        })
        .finally(() => {
          loadedSig.set(true);
        });
      return loadPromise;
    },
    isEnabled: (account, serverId) => {
      // The first view to ask starts the read: a hidden Host stays hidden after a restart.
      void store.load();
      return !disabledSig().includes(sharedHostPrefKey(account, serverId));
    },
    async setEnabled(account, serverId, enabled) {
      const key = sharedHostPrefKey(account, serverId);
      const current = disabledSig();
      const next = enabled
        ? current.filter((item) => item !== key)
        : current.includes(key)
          ? current
          : [...current, key];
      await storage.setItem(DISABLED_HOSTS_KEY, JSON.stringify(next));
      disabledSig.set(next);
    },
  };
  return store;
}

let sharedPrefs = createSharedHostPrefsStore(Storage);

export const sharedHostPrefsStore = () => sharedPrefs;

export function setSharedHostPrefsStore(store: SharedHostPrefsStore): void {
  sharedPrefs = store;
}

const activeAccountSig = signal<SharedHostAccountKey>({ centerUrl: null, accountId: null });

export const activeSharedAccount = () => activeAccountSig();

export function setActiveSharedAccount(account: SharedHostAccountKey): void {
  const prev = activeAccountSig();
  if (prev.centerUrl === account.centerUrl && prev.accountId === account.accountId) return;
  activeAccountSig.set(account);
}

/** True when a host is shared (guest access rather than owner access), or not known at all. */
export function isGuestHost(host: Pick<HostProfile, "preferredKind" | "sharePermission"> | undefined): boolean {
  if (!host) return true;
  return host.preferredKind === "shared" || host.sharePermission != null;
}

/**
 * Whether a write may be offered for a workspace: a guest only what its grant names, everyone
 * else unless the workspace is view-only. Nothing on a Host that is not known.
 */
export function mayWrite(
  store: Pick<AitStorePort, "hosts" | "allHosts">,
  workspace: { readonly serverId: string; readonly viewerOnly?: boolean },
  method: string,
): boolean {
  const host = (store.allHosts?.() ?? store.hosts()).find((one) => one.id === workspace.serverId);
  if (!host) return false;
  if (isGuestHost(host)) return host.share?.allows.includes(method) ?? false;
  return !workspace.viewerOnly;
}

/** Returns whether a host should appear in main pickers/sidebars under the current account. */
export function isSharedHostVisible(
  host: Pick<HostProfile, "id" | "preferredKind" | "sharePermission">,
  account: SharedHostAccountKey = activeAccountSig(),
): boolean {
  if (!isGuestHost(host)) return true;
  return sharedPrefs.isEnabled(account, host.id);
}

/** Filters out shared hosts hidden by the user on this device under the current account. */
export function visibleHosts(
  hosts: readonly HostProfile[],
  account: SharedHostAccountKey = activeAccountSig(),
): readonly HostProfile[] {
  return hosts.filter((host) => isSharedHostVisible(host, account));
}

/** The store without the shared Hosts hidden here: not in any list, and not the one in use. */
export function hideSharedHosts(store: AitStorePort): AitStorePort {
  const isHidden = (serverId: string | null | undefined) => {
    const host = store.hosts().find((one) => one.id === serverId);
    return host != null && !isSharedHostVisible(host);
  };
  const shown = <T extends { readonly serverId: string }>(list: readonly T[]) =>
    list.filter((one) => !isHidden(one.serverId));
  const unlessHidden = <T extends { readonly serverId?: string }>(one: T | undefined) =>
    one && !isHidden(one.serverId) ? one : undefined;
  const activeWorkspace = () => unlessHidden(store.activeWorkspace());
  return {
    ...store,
    allHosts: () => store.hosts(),
    hosts: () => visibleHosts(store.hosts()),
    activeServerId: () => {
      const active = store.activeServerId();
      return isHidden(active) ? (visibleHosts(store.hosts())[0]?.id ?? null) : active;
    },
    projects: (serverId) => shown(store.projects(serverId)),
    workspaces: () => shown(store.workspaces()),
    workspaceById: (id, serverId) => unlessHidden(store.workspaceById(id, serverId)),
    activeWorkspace,
    activeWorkspaceId: () => (store.activeWorkspace() && !activeWorkspace() ? null : store.activeWorkspaceId()),
    agentById: (id, serverId) => unlessHidden(store.agentById(id, serverId)),
    agentsForWorkspace: (id, serverId) =>
      store.agentsForWorkspace(id, serverId).filter((one) => !isHidden(one.serverId)),
    openPanels: (workspaceId, serverId) =>
      isHidden(store.workspaceById(workspaceId, serverId)?.serverId ?? serverId)
        ? []
        : store.openPanels(workspaceId, serverId).filter((panel) => !isHidden(panel.serverId)),
  };
}

/**
 * Moves the selection off a Host the user just hid, so nothing acts on it by default. The store
 * follows the selected workspace; with none elsewhere, the facade above already shows none.
 */
export function leaveHiddenHost(store: AitStorePort): void {
  const active = store.activeServerId();
  const host = store.hosts().find((one) => one.id === active);
  if (!host || isSharedHostVisible(host)) return;
  const shown = new Set(visibleHosts(store.hosts()).map((one) => one.id));
  const next = store.workspaces().find((one) => shown.has(one.serverId));
  if (next) store.selectWorkspace(next.serverId, next.id);
}
