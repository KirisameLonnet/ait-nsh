// Per-device Host appearance preferences (color & badge display), aligned with upstream
// `vendor/ait/apps/mobile/src/hosts/appearance.ts`. Stored locally in `Storage` (not in
// `daemon.config`), because color and badge visibility are client-side presentation choices.

import { signal, Storage } from "nsh";

export const HOST_COLOR_NAMES = [
  "none",
  "violet",
  "sky",
  "emerald",
  "orange",
  "pink",
  "indigo",
  "teal",
  "red",
  "amber",
  "blue",
] as const;

export type HostColor = (typeof HOST_COLOR_NAMES)[number];

export const HOST_BADGE_DISPLAYS = ["name", "icon", "hidden"] as const;
export type HostBadgeDisplay = (typeof HOST_BADGE_DISPLAYS)[number];

export interface HostAppearance {
  readonly color: HostColor;
  /** `null` while the user has not chosen: local hosts default to `"hidden"`, remote to `"name"`. */
  readonly badgeDisplay: HostBadgeDisplay | null;
}

export const HOST_COLOR_LABELS: Readonly<Record<HostColor, string>> = {
  none: "Default",
  violet: "Violet",
  sky: "Sky",
  emerald: "Emerald",
  orange: "Orange",
  pink: "Pink",
  indigo: "Indigo",
  teal: "Teal",
  red: "Red",
  amber: "Amber",
  blue: "Blue",
};

export const HOST_BADGE_LABELS: Readonly<Record<HostBadgeDisplay, string>> = {
  name: "Name",
  icon: "Icon",
  hidden: "Hidden",
};

/** Maps upstream host identity colors to semantic theme dot classes (ADR-004). */
export const HOST_COLOR_DOT_CLASS: Readonly<Record<HostColor, string>> = {
  none: "bg-muted-foreground/50",
  violet: "bg-chart-4",
  sky: "bg-info",
  emerald: "bg-success",
  orange: "bg-chart-3",
  pink: "bg-chart-5",
  indigo: "bg-chart-1",
  teal: "bg-chart-2",
  red: "bg-destructive",
  amber: "bg-warning",
  blue: "bg-info",
};

/** Maps upstream host identity colors to semantic theme text classes (ADR-004). */
export const HOST_COLOR_TEXT_CLASS: Readonly<Record<HostColor, string>> = {
  none: "text-muted-foreground",
  violet: "text-chart-4",
  sky: "text-info",
  emerald: "text-success",
  orange: "text-chart-3",
  pink: "text-chart-5",
  indigo: "text-chart-1",
  teal: "text-chart-2",
  red: "text-destructive",
  amber: "text-warning",
  blue: "text-info",
};

export interface HostAppearanceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

const STORAGE_KEY = "ait.hostAppearance";

export function defaultHostAppearance(): HostAppearance {
  return { color: "none", badgeDisplay: null };
}

export function resolveHostBadgeDisplay(
  appearance: HostAppearance,
  isLocalHost: boolean,
): HostBadgeDisplay {
  if (appearance.badgeDisplay != null) return appearance.badgeDisplay;
  return isLocalHost ? "hidden" : "name";
}

function isHostColor(value: unknown): value is HostColor {
  return typeof value === "string" && (HOST_COLOR_NAMES as readonly string[]).includes(value);
}

function isBadgeDisplay(value: unknown): value is HostBadgeDisplay {
  return typeof value === "string" && (HOST_BADGE_DISPLAYS as readonly string[]).includes(value);
}

function parseMap(raw: string | null): Record<string, HostAppearance> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, HostAppearance> = {};
    for (const [serverId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const color = isHostColor(obj.color) ? obj.color : "none";
      const badgeDisplay =
        obj.badgeDisplay == null
          ? null
          : isBadgeDisplay(obj.badgeDisplay)
            ? obj.badgeDisplay
            : null;
      out[serverId] = { color, badgeDisplay };
    }
    return out;
  } catch {
    return {};
  }
}

export interface HostAppearanceStore {
  get(serverId: string): HostAppearance;
  load(): Promise<void>;
  loaded(): boolean;
  setColor(serverId: string, color: HostColor): Promise<void>;
  setBadgeDisplay(serverId: string, badgeDisplay: HostBadgeDisplay): Promise<void>;
}

export function createHostAppearanceStore(
  storage: HostAppearanceStorage = Storage,
): HostAppearanceStore {
  const mapSig = signal<Readonly<Record<string, HostAppearance>>>({});
  const loadedSig = signal(false);
  let loadPromise: Promise<void> | null = null;

  const persist = async (next: Readonly<Record<string, HostAppearance>>) => {
    await storage.setItem(STORAGE_KEY, JSON.stringify(next));
    mapSig.set(next);
  };

  const store: HostAppearanceStore = {
    get: (serverId) => {
      // Badges are on screen before any settings page: the first one to ask starts the read.
      void store.load();
      return mapSig()[serverId] ?? defaultHostAppearance();
    },
    loaded: () => loadedSig(),
    load() {
      if (loadPromise) return loadPromise;
      loadPromise = storage
        .getItem(STORAGE_KEY)
        .then((raw) => {
          mapSig.update((current) => ({ ...parseMap(raw), ...current }));
        })
        .catch(() => {
          // Unreadable local metadata keeps defaults.
        })
        .finally(() => {
          loadedSig.set(true);
        });
      return loadPromise;
    },
    async setColor(serverId, color) {
      const current = mapSig();
      const prev = current[serverId] ?? defaultHostAppearance();
      const next = { ...current, [serverId]: { ...prev, color } };
      await persist(next);
    },
    async setBadgeDisplay(serverId, badgeDisplay) {
      const current = mapSig();
      const prev = current[serverId] ?? defaultHostAppearance();
      const next = { ...current, [serverId]: { ...prev, badgeDisplay } };
      await persist(next);
    },
  };
  return store;
}

let sharedStore = createHostAppearanceStore(Storage);

export const hostAppearanceStore = () => sharedStore;

/** Replaces the default singleton store in tests. */
export function setHostAppearanceStore(store: HostAppearanceStore): void {
  sharedStore = store;
}
