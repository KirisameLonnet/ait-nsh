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

/** True when a host is shared (guest access rather than owner access). */
export function isGuestHost(host: Pick<HostProfile, "preferredKind" | "sharePermission"> | undefined): boolean {
  if (!host) return false;
  return host.preferredKind === "shared" || host.sharePermission != null;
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

/** The store without the shared Hosts hidden here: not in any host list, nor their contents. */
export function hideSharedHosts(store: AitStorePort): AitStorePort {
  const hidden = () =>
    new Set(
      store
        .hosts()
        .filter((host) => !isSharedHostVisible(host))
        .map((host) => host.id),
    );
  const shown = <T extends { readonly serverId: string }>(list: readonly T[]) => {
    const ids = hidden();
    return ids.size === 0 ? list : list.filter((one) => !ids.has(one.serverId));
  };
  return {
    ...store,
    allHosts: () => store.hosts(),
    hosts: () => visibleHosts(store.hosts()),
    projects: (serverId) => shown(store.projects(serverId)),
    workspaces: () => shown(store.workspaces()),
  };
}
