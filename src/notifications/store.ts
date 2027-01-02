// Headless reactive notification store: merge-by-id, 3-card active cap, foreground suppression,
// 200-item per-device persistence, and race-safe host/account cleanup across restarts & restores.

import { batch, computed, signal, Storage, untracked } from "nsh";

import {
  MAX_BODY_LENGTH,
  MAX_TITLE_LENGTH,
  sanitizeScope,
  scrubNotificationText,
} from "./sanitize";
import { getNotificationSource } from "./sources";
import {
  loadPersistedNotificationState,
  MAX_PERSISTED_NOTIFICATIONS,
  savePersistedNotifications,
} from "./storage";
import type {
  NotificationInput,
  NotificationLevel,
  NotificationNavigateContext,
  NotificationRecord,
  NotificationStorageAdapter,
  NotificationToastSink,
  NotificationUpdate,
  NotificationVisibilityChecker,
} from "./types";

export const INFO_DURATION_MS = 5_000;
export const WARNING_DURATION_MS = 8_000;
export const MAX_VISIBLE_TOASTS = 3;

export function resolveNotificationDuration(
  level: NotificationLevel,
  sticky: boolean,
  explicitDurationMs?: number,
): number {
  if (sticky) return Number.POSITIVE_INFINITY;
  if (explicitDurationMs !== undefined) return explicitDurationMs;
  if (level === "warning") return WARNING_DURATION_MS;
  return INFO_DURATION_MS;
}

export function resolveNotificationSticky(
  level: NotificationLevel,
  explicitSticky?: boolean,
): boolean {
  if (explicitSticky !== undefined) return explicitSticky;
  return level === "error" || level === "attention";
}

export interface NotificationStoreOptions {
  readonly storage?: NotificationStorageAdapter;
  readonly now?: () => number;
  readonly maxStored?: number;
  readonly maxVisibleToasts?: number;
  readonly persist?: boolean;
}

export interface NotificationStore {
  readonly records: () => readonly NotificationRecord[];
  readonly unreadCount: () => number;
  readonly activeToastIds: () => readonly string[];
  notify(input: NotificationInput): string;
  update(id: string, patch: NotificationUpdate): boolean;
  dismiss(id?: string): void;
  markRead(id: string): void;
  markAllRead(): void;
  remove(id: string): void;
  clear(filter?: { readonly source?: string; readonly serverId?: string }): void;
  clearForHost(serverId: string): void;
  clearForAccount(accountKey: string): void;
  setAccountKey(accountKey: string | null): void;
  restore(): Promise<void>;
  setToastSink(sink: NotificationToastSink | null): () => void;
  notifyToastRemoved(id: string): void;
  setVisibilityChecker(checker: NotificationVisibilityChecker | null): () => void;
  setNavigator(nav: NotificationNavigateContext | null): () => void;
  open(id: string): boolean;
  reset(): void;
}

export function createNotificationStore(options: NotificationStoreOptions = {}): NotificationStore {
  const storage = options.storage ?? Storage;
  const now = options.now ?? (() => Date.now());
  const maxStored = options.maxStored ?? MAX_PERSISTED_NOTIFICATIONS;
  const maxVisible = options.maxVisibleToasts ?? MAX_VISIBLE_TOASTS;
  const shouldPersist = options.persist !== false;

  const recordsSig = signal<readonly NotificationRecord[]>([]);
  const activeToastIdsSig = signal<readonly string[]>([]);
  const unreadCountSig = computed(() =>
    recordsSig().reduce((sum, item) => sum + (item.read ? 0 : 1), 0),
  );

  let seq = 0;
  let restored = false;
  let restorePromise: Promise<void> | null = null;
  let currentAccountKey: string | null = null;
  let accountResolved = false;
  let persistedAccountKey: string | null = null;
  // Records loaded from storage that had no per-item accountKey, or belonged to `persistedAccountKey`.
  const restoredRecordIds = new Set<string>();
  // Cleanup directives issued before `restore()` resolves so restored items never resurrect cleared data.
  let clearedAllBeforeRestore = false;
  let signedOutBeforeRestore = false;
  const clearedHostsBeforeRestore = new Set<string>();
  const clearedSourcesBeforeRestore = new Set<string>();
  const clearedAccountsBeforeRestore = new Set<string>();
  const removedIdsBeforeRestore = new Set<string>();

  let toastSink: NotificationToastSink | null = null;
  let visibilityChecker: NotificationVisibilityChecker | null = null;
  let navigator: NotificationNavigateContext | null = null;

  let persistQueued = false;
  const persistNow = () => {
    if (!shouldPersist || persistQueued) return;
    persistQueued = true;
    queueMicrotask(() => {
      persistQueued = false;
      const effectiveAccount = accountResolved ? currentAccountKey : persistedAccountKey;
      void savePersistedNotifications(untracked(() => recordsSig()), storage, effectiveAccount);
    });
  };

  const setRecords = (next: readonly NotificationRecord[]) => {
    const ordered = [...next]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, maxStored);
    recordsSig.set(ordered);
    persistNow();
  };

  const findRecord = (id: string): NotificationRecord | undefined =>
    untracked(() => recordsSig().find((item) => item.id === id));

  const open = (id: string): boolean => {
    const record = findRecord(id);
    if (!record) return false;
    markRead(id);
    dismiss(id);
    if (!navigator) return false;
    const spec = getNotificationSource(record.source);
    if (spec?.onOpen) {
      spec.onOpen(record, navigator);
      return true;
    }
    return false;
  };

  const presentToast = (record: NotificationRecord, silent?: boolean) => {
    if (silent) return;
    if (visibilityChecker && untracked(() => visibilityChecker!(record))) return;

    const currentActive = untracked(() => activeToastIdsSig());
    const alreadyShowing = currentActive.includes(record.id);

    if (alreadyShowing) {
      toastSink?.update(record, { open: () => open(record.id) });
      return;
    }

    const nextActive = [...currentActive];
    // Keep at most `maxVisible` (3) active cards; overflow stays in Notification Center.
    while (nextActive.length >= maxVisible) {
      const evictIndex = nextActive.findIndex((candidateId) => {
        const existing = findRecord(candidateId);
        return existing ? !existing.sticky : true;
      });
      const idx = evictIndex >= 0 ? evictIndex : 0;
      const [evictedId] = nextActive.splice(idx, 1);
      if (evictedId) toastSink?.dismiss(evictedId);
    }
    nextActive.push(record.id);
    activeToastIdsSig.set(nextActive);
    toastSink?.present(record, { open: () => open(record.id) });
  };

  const notify = (input: NotificationInput): string => {
    const sourceSpec = getNotificationSource(input.source);
    const level: NotificationLevel = input.level ?? sourceSpec?.defaultLevel ?? "info";
    const sticky = resolveNotificationSticky(level, input.sticky);
    const durationMs = resolveNotificationDuration(level, sticky, input.durationMs);
    const timestamp = input.createdAt ?? now();
    const id = input.id?.trim() || `ntf-${timestamp.toString(36)}-${++seq}`;
    const title = scrubNotificationText(input.title, MAX_TITLE_LENGTH) || sourceSpec?.label || "Notification";
    const body = input.body ? scrubNotificationText(input.body, MAX_BODY_LENGTH) || undefined : undefined;
    const scope = sanitizeScope(input.scope);
    const actions = input.actions && input.actions.length > 0 ? [input.actions[0]!] : undefined;
    const progress =
      typeof input.progress === "number" && Number.isFinite(input.progress)
        ? Math.max(0, Math.min(1, input.progress))
        : undefined;

    const existing = findRecord(id);
    const effectiveAccount = currentAccountKey ?? existing?.accountKey;
    const record: NotificationRecord = {
      id,
      source: input.source,
      level,
      title,
      ...(body ? { body } : {}),
      ...(scope ?? existing?.scope ? { scope: { ...existing?.scope, ...scope } } : {}),
      ...(actions ? { actions } : {}),
      ...(progress !== undefined ? { progress } : {}),
      sticky,
      durationMs,
      createdAt: existing ? existing.createdAt : timestamp,
      updatedAt: timestamp,
      read: false,
      ...(effectiveAccount ? { accountKey: effectiveAccount } : {}),
    };

    removedIdsBeforeRestore.delete(id);
    restoredRecordIds.delete(id);

    batch(() => {
      const current = untracked(() => recordsSig());
      const without = existing ? current.filter((item) => item.id !== id) : current;
      setRecords([record, ...without]);
      presentToast(record, input.silent);
    });
    return id;
  };

  const update = (id: string, patch: NotificationUpdate): boolean => {
    const existing = findRecord(id);
    if (!existing) return false;
    const level = patch.level ?? existing.level;
    const sticky =
      patch.sticky !== undefined
        ? patch.sticky
        : patch.level !== undefined
          ? resolveNotificationSticky(level)
          : existing.sticky;
    const durationMs =
      patch.durationMs !== undefined || patch.sticky !== undefined || patch.level !== undefined
        ? resolveNotificationDuration(level, sticky, patch.durationMs)
        : existing.durationMs;
    const title =
      patch.title !== undefined
        ? scrubNotificationText(patch.title, MAX_TITLE_LENGTH) || existing.title
        : existing.title;
    const body =
      patch.body === null
        ? undefined
        : patch.body !== undefined
          ? scrubNotificationText(patch.body, MAX_BODY_LENGTH) || undefined
          : existing.body;
    const scope =
      patch.scope !== undefined
        ? sanitizeScope({ ...existing.scope, ...patch.scope })
        : existing.scope;
    const actions =
      patch.actions === null
        ? undefined
        : patch.actions !== undefined
          ? patch.actions.length > 0
            ? [patch.actions[0]!]
            : undefined
          : existing.actions;
    const progress =
      patch.progress === null
        ? undefined
        : typeof patch.progress === "number" && Number.isFinite(patch.progress)
          ? Math.max(0, Math.min(1, patch.progress))
          : existing.progress;

    const updated: NotificationRecord = {
      ...existing,
      level,
      title,
      sticky,
      durationMs,
      updatedAt: now(),
      read: patch.read ?? existing.read,
      ...(body !== undefined ? { body } : {}),
      ...(scope !== undefined ? { scope } : {}),
      ...(actions !== undefined ? { actions } : {}),
      ...(progress !== undefined ? { progress } : {}),
    };
    if (body === undefined) delete (updated as { body?: string }).body;
    if (actions === undefined) delete (updated as { actions?: readonly unknown[] }).actions;
    if (progress === undefined) delete (updated as { progress?: number }).progress;

    batch(() => {
      const current = untracked(() => recordsSig());
      setRecords(current.map((item) => (item.id === id ? updated : item)));
      if (untracked(() => activeToastIdsSig()).includes(id)) {
        toastSink?.update(updated, { open: () => open(id) });
      }
    });
    return true;
  };

  const dismiss = (id?: string): void => {
    if (id === undefined) {
      activeToastIdsSig.set([]);
      toastSink?.dismiss();
      return;
    }
    activeToastIdsSig.update((ids) => (ids.includes(id) ? ids.filter((one) => one !== id) : ids));
    toastSink?.dismiss(id);
  };

  const markRead = (id: string): void => {
    const existing = findRecord(id);
    if (!existing || existing.read) return;
    const current = untracked(() => recordsSig());
    setRecords(current.map((item) => (item.id === id ? { ...item, read: true } : item)));
  };

  const markAllRead = (): void => {
    const current = untracked(() => recordsSig());
    if (current.every((item) => item.read)) return;
    setRecords(current.map((item) => (item.read ? item : { ...item, read: true })));
  };

  const remove = (id: string): void => {
    if (!restored) removedIdsBeforeRestore.add(id);
    restoredRecordIds.delete(id);
    batch(() => {
      dismiss(id);
      const current = untracked(() => recordsSig());
      if (current.some((item) => item.id === id)) {
        setRecords(current.filter((item) => item.id !== id));
      }
    });
  };

  const clear = (filter?: { readonly source?: string; readonly serverId?: string }): void => {
    const current = untracked(() => recordsSig());
    if (!filter || (!filter.source && !filter.serverId)) {
      if (!restored) clearedAllBeforeRestore = true;
      restoredRecordIds.clear();
      batch(() => {
        dismiss();
        setRecords([]);
      });
      return;
    }
    if (!restored) {
      if (filter.serverId && !filter.source) clearedHostsBeforeRestore.add(filter.serverId);
      else if (filter.source && !filter.serverId) clearedSourcesBeforeRestore.add(filter.source);
    }
    const removedIds = new Set<string>();
    const kept = current.filter((item) => {
      const matchSource = !filter.source || item.source === filter.source;
      const matchServer = !filter.serverId || item.scope?.serverId === filter.serverId;
      if (matchSource && matchServer) {
        removedIds.add(item.id);
        restoredRecordIds.delete(item.id);
        return false;
      }
      return true;
    });
    if (removedIds.size === 0) return;
    batch(() => {
      for (const removedId of removedIds) dismiss(removedId);
      setRecords(kept);
    });
  };

  const clearForHost = (serverId: string): void => {
    if (!serverId) return;
    clear({ serverId });
  };

  const clearForAccount = (accountKey: string): void => {
    if (!accountKey) return;
    if (!restored) clearedAccountsBeforeRestore.add(accountKey);
    const current = untracked(() => recordsSig());
    const removedIds = new Set<string>();
    const kept = current.filter((item) => {
      const belongsToAccount =
        item.accountKey === accountKey ||
        (item.accountKey === undefined && persistedAccountKey === accountKey && restoredRecordIds.has(item.id));
      if (belongsToAccount) {
        removedIds.add(item.id);
        restoredRecordIds.delete(item.id);
        return false;
      }
      return true;
    });
    if (removedIds.size === 0) {
      if (persistedAccountKey === accountKey) {
        persistedAccountKey = null;
        persistNow();
      }
      return;
    }
    if (persistedAccountKey === accountKey) persistedAccountKey = null;
    batch(() => {
      for (const removedId of removedIds) dismiss(removedId);
      setRecords(kept);
    });
  };

  const setAccountKey = (accountKey: string | null): void => {
    const normalized = accountKey?.trim() || null;
    const prev = currentAccountKey;
    const hadAccount = accountResolved;
    currentAccountKey = normalized;
    accountResolved = true;

    const current = untracked(() => recordsSig());
    const removedIds = new Set<string>();

    // Sign-out: clear records for the previous account AND any untagged records created before
    // the account id resolved (so nothing from the signed-in session lingers after logout).
    if (normalized === null) {
      if (!restored) {
        signedOutBeforeRestore = true;
        if (prev) clearedAccountsBeforeRestore.add(prev);
      }
      const shouldDrop = (item: NotificationRecord) =>
        item.accountKey !== undefined ||
        (prev !== null && item.accountKey === undefined) ||
        (persistedAccountKey !== null && restoredRecordIds.has(item.id)) ||
        !hadAccount;
      const kept = current.filter((item) => {
        if (shouldDrop(item)) {
          removedIds.add(item.id);
          restoredRecordIds.delete(item.id);
          return false;
        }
        return true;
      });
      persistedAccountKey = null;
      batch(() => {
        for (const id of removedIds) dismiss(id);
        setRecords(kept);
      });
      return;
    }

    // Account switch (live or across app restart): purge records belonging to any other account
    // as well as untagged items restored from a different persisted account.
    const switchedLive = prev !== null && prev !== normalized;
    const switchedAcrossRestart = persistedAccountKey !== null && persistedAccountKey !== normalized;
    if (switchedLive || switchedAcrossRestart) {
      if (!restored) {
        if (prev) clearedAccountsBeforeRestore.add(prev);
      }
      const kept = current.filter((item) => {
        const drop =
          (item.accountKey !== undefined && item.accountKey !== normalized) ||
          (switchedLive && item.accountKey === undefined) ||
          (switchedAcrossRestart && restoredRecordIds.has(item.id));
        if (drop) {
          removedIds.add(item.id);
          restoredRecordIds.delete(item.id);
          return false;
        }
        return true;
      });
      persistedAccountKey = normalized;
      batch(() => {
        for (const id of removedIds) dismiss(id);
        setRecords(kept);
      });
      return;
    }

    // Initial account resolution for the same account: adopt any untagged items created during
    // startup so a later logout clears them cleanly too.
    persistedAccountKey = normalized;
    const tagged = current.map((item) =>
      item.accountKey ? item : { ...item, accountKey: normalized },
    );
    setRecords(tagged);
  };

  const restore = (): Promise<void> => {
    if (restored) return Promise.resolve();
    if (restorePromise) return restorePromise;
    restorePromise = loadPersistedNotificationState(storage)
      .then((loadedState) => {
        restored = true;
        const loadedAccount = loadedState.accountKey;
        const loadedItems = loadedState.items;
        if (!accountResolved) {
          persistedAccountKey = loadedAccount;
        }
        if (loadedItems.length === 0) return;

        // If `clear()` was called before restore resolved, keep it cleared.
        if (clearedAllBeforeRestore) {
          persistNow();
          return;
        }

        // If signed out or switched to a different account before restore resolved, drop stale items.
        const staleAccountPayload =
          accountResolved &&
          ((currentAccountKey === null && (signedOutBeforeRestore || loadedAccount !== null)) ||
            (currentAccountKey !== null && loadedAccount !== null && loadedAccount !== currentAccountKey));

        let filteredAny = false;
        const surviving: NotificationRecord[] = [];
        for (const item of loadedItems) {
          const dropped =
            staleAccountPayload ||
            removedIdsBeforeRestore.has(item.id) ||
            (item.scope?.serverId != null && clearedHostsBeforeRestore.has(item.scope.serverId)) ||
            clearedSourcesBeforeRestore.has(item.source) ||
            (item.accountKey != null && clearedAccountsBeforeRestore.has(item.accountKey)) ||
            (accountResolved &&
              currentAccountKey === null &&
              (item.accountKey != null || signedOutBeforeRestore)) ||
            (accountResolved &&
              currentAccountKey !== null &&
              item.accountKey != null &&
              item.accountKey !== currentAccountKey);
          if (dropped) {
            filteredAny = true;
            continue;
          }
          const taggedItem =
            accountResolved && currentAccountKey && !item.accountKey
              ? { ...item, accountKey: currentAccountKey }
              : item;
          restoredRecordIds.add(taggedItem.id);
          surviving.push(taggedItem);
        }

        const current = untracked(() => recordsSig());
        const existingIds = new Set(current.map((item) => item.id));
        const merged = [
          ...current,
          ...surviving.filter((item) => !existingIds.has(item.id)),
        ]
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, maxStored);
        recordsSig.set(merged);
        if (filteredAny) persistNow();
      })
      .finally(() => {
        restorePromise = null;
      });
    return restorePromise;
  };

  const setToastSink = (sink: NotificationToastSink | null): (() => void) => {
    toastSink = sink;
    return () => {
      if (toastSink === sink) toastSink = null;
    };
  };

  const notifyToastRemoved = (id: string): void => {
    activeToastIdsSig.update((ids) => (ids.includes(id) ? ids.filter((one) => one !== id) : ids));
  };

  const setVisibilityChecker = (checker: NotificationVisibilityChecker | null): (() => void) => {
    visibilityChecker = checker;
    return () => {
      if (visibilityChecker === checker) visibilityChecker = null;
    };
  };

  const setNavigator = (nav: NotificationNavigateContext | null): (() => void) => {
    navigator = nav;
    return () => {
      if (navigator === nav) navigator = null;
    };
  };

  const reset = (): void => {
    seq = 0;
    restored = false;
    restorePromise = null;
    currentAccountKey = null;
    accountResolved = false;
    persistedAccountKey = null;
    restoredRecordIds.clear();
    clearedAllBeforeRestore = false;
    signedOutBeforeRestore = false;
    clearedHostsBeforeRestore.clear();
    clearedSourcesBeforeRestore.clear();
    clearedAccountsBeforeRestore.clear();
    removedIdsBeforeRestore.clear();
    batch(() => {
      activeToastIdsSig.set([]);
      recordsSig.set([]);
    });
    toastSink?.dismiss();
  };

  return {
    records: () => recordsSig(),
    unreadCount: () => unreadCountSig(),
    activeToastIds: () => activeToastIdsSig(),
    notify,
    update,
    dismiss,
    markRead,
    markAllRead,
    remove,
    clear,
    clearForHost,
    clearForAccount,
    setAccountKey,
    restore,
    setToastSink,
    notifyToastRemoved,
    setVisibilityChecker,
    setNavigator,
    open,
    reset,
  };
}

export const defaultNotificationStore = createNotificationStore();

export const notify = (input: NotificationInput): string => defaultNotificationStore.notify(input);
export const updateNotification = (id: string, patch: NotificationUpdate): boolean =>
  defaultNotificationStore.update(id, patch);
export const dismissNotification = (id?: string): void => defaultNotificationStore.dismiss(id);
export const notifications = (): readonly NotificationRecord[] => defaultNotificationStore.records();
export const unreadNotificationCount = (): number => defaultNotificationStore.unreadCount();
export const markNotificationRead = (id: string): void => defaultNotificationStore.markRead(id);
export const markAllNotificationsRead = (): void => defaultNotificationStore.markAllRead();
export const removeNotification = (id: string): void => defaultNotificationStore.remove(id);
export const clearNotifications = (filter?: { readonly source?: string; readonly serverId?: string }): void =>
  defaultNotificationStore.clear(filter);
export const clearNotificationsForHost = (serverId: string): void =>
  defaultNotificationStore.clearForHost(serverId);
export const clearNotificationsForAccount = (accountKey: string): void =>
  defaultNotificationStore.clearForAccount(accountKey);
export const setNotificationAccountKey = (accountKey: string | null): void =>
  defaultNotificationStore.setAccountKey(accountKey);
export const restoreNotifications = (): Promise<void> => defaultNotificationStore.restore();
export const openNotification = (id: string): boolean => defaultNotificationStore.open(id);
export const setNotificationVisibilityChecker = (
  checker: NotificationVisibilityChecker | null,
): (() => void) => defaultNotificationStore.setVisibilityChecker(checker);
export const setNotificationNavigator = (
  nav: NotificationNavigateContext | null,
): (() => void) => defaultNotificationStore.setNavigator(nav);
export const resetNotificationStore = (): void => defaultNotificationStore.reset();
