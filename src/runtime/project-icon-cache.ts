// Multi-host, revision-keyed project icon cache matching upstream
// `vendor/ait/apps/mobile/src/projects/icon-cache.ts`.
//
// - Cache key: `(serverId, projectId, revision)` where revision is
//   `iconRevision ?? customIconRevision ?? "automatic"`.
// - Persists entries with an explicit `iconRevision` (including negative `null` hits)
//   up to 512 LRU entries, pruned when hosts are removed.
// - Never poisons the cache on transient transport/offline errors.
// - Rejects unsupported MIME types (e.g. SVG, ICO) and payloads > 512 KiB safely.

import { signal, Storage, type Signal } from "nsh";

import type { ProjectIconData, ProjectSettingsPort } from "@/settings/project-port";
import {
  type ProjectIconLoader,
  type ProjectIconLookupTarget,
  validateProjectIconPayload,
} from "@/ui/project-icon";

const STORAGE_KEY = "ait.projectIconCache";
const CACHE_VERSION = 1;
const PERSIST_DELAY_MS = 250;
const MAX_ENTRIES = 512;

export interface ProjectIconCacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface ProjectIconIdentity {
  readonly serverId: string;
  readonly projectId: string;
  readonly revision: string;
}

interface StoredEntry extends ProjectIconIdentity {
  readonly icon: ProjectIconData | null;
}

type CacheRead = { readonly hit: true; readonly dataUri: string | null } | { readonly hit: false };

export function projectIconCacheKey(identity: ProjectIconIdentity): string {
  return JSON.stringify([identity.serverId, identity.projectId, identity.revision]);
}

function parseStoredEntry(value: unknown): StoredEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.serverId !== "string" ||
    typeof raw.projectId !== "string" ||
    typeof raw.revision !== "string"
  ) {
    return null;
  }
  if (raw.icon === null) {
    return { serverId: raw.serverId, projectId: raw.projectId, revision: raw.revision, icon: null };
  }
  if (!raw.icon || typeof raw.icon !== "object") return null;
  const icon = raw.icon as Record<string, unknown>;
  if (typeof icon.data !== "string" || typeof icon.mimeType !== "string") return null;
  return {
    serverId: raw.serverId,
    projectId: raw.projectId,
    revision: raw.revision,
    icon: { data: icon.data, mimeType: icon.mimeType },
  };
}

export class ProjectIconCache {
  private readonly persisted = new Map<string, StoredEntry>();
  private readonly memory = new Map<string, string | null>();
  private readonly signals = new Map<string, Signal<string | null>>();
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private activeServerIds = new Set<string>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly storage: ProjectIconCacheStorage) {}

  setHosts(serverIds: Iterable<string>): void {
    this.activeServerIds = new Set(serverIds);
    let changed = false;
    for (const [key, entry] of this.persisted) {
      if (!this.activeServerIds.has(entry.serverId)) {
        this.persisted.delete(key);
        this.memory.delete(key);
        this.signals.get(key)?.set(null);
        changed = true;
      }
    }
    if (changed) this.schedulePersist();
  }

  async restore(): Promise<void> {
    let raw: string | null;
    try {
      raw = await this.storage.getItem(STORAGE_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown };
      if (parsed.version !== CACHE_VERSION || !Array.isArray(parsed.entries)) return;
      for (const item of parsed.entries) {
        const entry = parseStoredEntry(item);
        if (!entry) continue;
        if (this.activeServerIds.size > 0 && !this.activeServerIds.has(entry.serverId)) continue;
        const key = projectIconCacheKey(entry);
        const uri = validateProjectIconPayload(entry.icon);
        this.persisted.set(key, entry);
        this.memory.set(key, uri);
        this.signals.get(key)?.set(uri);
      }
    } catch {
      // Corrupt cache is disposable.
    }
  }

  read(identity: ProjectIconIdentity): CacheRead {
    const key = projectIconCacheKey(identity);
    if (this.memory.has(key)) {
      return { hit: true, dataUri: this.memory.get(key) ?? null };
    }
    return { hit: false };
  }

  write(identity: ProjectIconIdentity, icon: ProjectIconData | null, persist: boolean): string | null {
    const key = projectIconCacheKey(identity);
    const dataUri = validateProjectIconPayload(icon);
    this.memory.delete(key);
    this.memory.set(key, dataUri);
    while (this.memory.size > MAX_ENTRIES) {
      const oldest = this.memory.keys().next().value;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
    }
    if (persist) {
      this.persisted.delete(key);
      this.persisted.set(key, { ...identity, icon: dataUri ? icon : null });
      while (this.persisted.size > MAX_ENTRIES) {
        const oldest = this.persisted.keys().next().value;
        if (oldest === undefined) break;
        this.persisted.delete(oldest);
      }
      this.schedulePersist();
    }
    this.signalFor(key, dataUri).set(dataUri);
    return dataUri;
  }

  invalidateProject(serverId: string, projectId: string): void {
    let changed = false;
    for (const [key, entry] of this.persisted) {
      if (entry.serverId === serverId && entry.projectId === projectId) {
        this.persisted.delete(key);
        changed = true;
      }
    }
    const prefix = JSON.stringify([serverId, projectId]).slice(0, -1);
    for (const key of [...this.memory.keys()]) {
      if (key.startsWith(prefix)) {
        this.memory.delete(key);
        this.inFlight.delete(key);
        this.signals.get(key)?.set(null);
      }
    }
    if (changed) this.schedulePersist();
  }

  reconcileServerId(oldServerId: string, newServerId: string): void {
    let changed = false;
    for (const [key, entry] of [...this.persisted.entries()]) {
      if (entry.serverId !== oldServerId) continue;
      this.persisted.delete(key);
      const next: StoredEntry = { ...entry, serverId: newServerId };
      const nextKey = projectIconCacheKey(next);
      this.persisted.set(nextKey, next);
      const uri = validateProjectIconPayload(next.icon);
      this.memory.delete(key);
      this.memory.set(nextKey, uri);
      this.signals.get(nextKey)?.set(uri);
      changed = true;
    }
    if (this.activeServerIds.delete(oldServerId)) this.activeServerIds.add(newServerId);
    if (changed) this.schedulePersist();
  }

  /**
   * Fetches and caches a project's icon (deduplicating concurrent in-flight requests).
   * Transient errors are NOT cached so callers retry on reconnect.
   */
  async load(
    target: ProjectIconLookupTarget,
    fetchIcon: (serverId: string, projectId: string) => Promise<ProjectIconData | null>,
  ): Promise<string | null> {
    const revision = target.iconRevision ?? target.customIconRevision ?? "automatic";
    const identity: ProjectIconIdentity = {
      serverId: target.serverId,
      projectId: target.projectId,
      revision,
    };
    const hit = this.read(identity);
    if (hit.hit) return hit.dataUri;

    const key = projectIconCacheKey(identity);
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const shouldPersist = Boolean(target.iconRevision);
    const task = fetchIcon(target.serverId, target.projectId)
      .then((icon) => this.write(identity, icon, shouldPersist))
      .catch(() => null)
      .finally(() => {
        if (this.inFlight.get(key) === task) this.inFlight.delete(key);
      });
    this.inFlight.set(key, task);
    return task;
  }

  /** Creates a reactive `ProjectIconLoader` backed by this cache and a `ProjectSettingsPort`. */
  createLoader(port: Pick<ProjectSettingsPort, "host" | "getIcon">): ProjectIconLoader {
    return {
      uriFor: (target) => {
        if (!target.serverId || !target.projectId) return null;
        const revision = target.iconRevision ?? target.customIconRevision ?? "automatic";
        const identity: ProjectIconIdentity = {
          serverId: target.serverId,
          projectId: target.projectId,
          revision,
        };
        const key = projectIconCacheKey(identity);
        const sig = this.signalFor(key, this.memory.get(key) ?? null);
        // Subscribe to host online status so icons load once a host connects.
        const hostState = port.host(target.serverId);
        if (!this.memory.has(key) && !this.inFlight.has(key) && hostState.online) {
          queueMicrotask(() => {
            void this.load(target, (sid, pid) => port.getIcon(sid, pid));
          });
        }
        return sig();
      },
      invalidate: (serverId, projectId) => {
        this.invalidateProject(serverId, projectId);
      },
    };
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const payload = JSON.stringify({
      version: CACHE_VERSION,
      entries: [...this.persisted.values()],
    });
    const write = this.writeQueue
      .catch(() => undefined)
      .then(() => this.storage.setItem(STORAGE_KEY, payload));
    this.writeQueue = write;
    await write.catch(() => undefined);
  }

  clear(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.persisted.clear();
    this.memory.clear();
    this.inFlight.clear();
    for (const sig of this.signals.values()) sig.set(null);
  }

  private signalFor(key: string, initial: string | null): Signal<string | null> {
    let sig = this.signals.get(key);
    if (!sig) {
      sig = signal<string | null>(initial);
      this.signals.set(key, sig);
    }
    return sig;
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flush();
    }, PERSIST_DELAY_MS);
  }
}

export const projectIconCache = new ProjectIconCache({
  getItem: (key) => Storage.getItem(key),
  setItem: (key, value) => Storage.setItem(key, value),
});
