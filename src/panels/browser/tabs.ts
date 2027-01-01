// What a browser tab keeps beyond its panel: the panel is rebuilt when its tab comes to the
// front again, and agents address tabs that are not on screen.

import { signal, untracked, type WebViewRef } from "nsh";

export interface BrowserTab {
  /** The address as the host names it; empty until a panel chose one. */
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** A size an agent asked for. */
  size: { width: number; height: number } | null;
}

const EMPTY: BrowserTab = {
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  size: null,
};

const tabs = signal<Readonly<Record<string, BrowserTab>>>({});

export const browserTab = (browserId: string): BrowserTab => tabs()[browserId] ?? EMPTY;

export function updateBrowserTab(browserId: string, patch: Partial<BrowserTab>): void {
  const current = untracked(tabs)[browserId] ?? EMPTY;
  const changed = (Object.keys(patch) as (keyof BrowserTab)[]).some(
    (name) => current[name] !== patch[name],
  );
  if (changed) tabs.update((map) => ({ ...map, [browserId]: { ...(map[browserId] ?? EMPTY), ...patch } }));
}

// ---- Ids agents see ----

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const shared = new Map<string, string>();

/** Agents name a tab by a UUID; a tab opened by the user gets one here. */
export function automationId(browserId: string): string {
  if (UUID.test(browserId)) return browserId;
  let id = shared.get(browserId);
  if (!id) {
    id = crypto.randomUUID();
    shared.set(browserId, id);
  }
  return id;
}

// ---- Panels that have been on screen, and tabs kept off screen for agents ----

const shown = signal<Readonly<Record<string, number>>>({});
const resident = signal<readonly string[]>([]);

export const isShown = (browserId: string): boolean => (shown()[browserId] ?? 0) > 0;
export const residentTabs = () => resident();

export function countShown(browserId: string, by: 1 | -1): void {
  shown.update((map) => ({ ...map, [browserId]: (map[browserId] ?? 0) + by }));
}

export function keepResident(browserId: string, keep: boolean): void {
  if (untracked(resident).includes(browserId) === keep) return;
  resident.update((list) => (keep ? [...list, browserId] : list.filter((one) => one !== browserId)));
}

// ---- The web view of a tab ----

export interface BrowserView {
  web(): WebViewRef | undefined;
  navigate(url: string): void;
  clearSession?(): boolean;
}

const views = new Map<string, BrowserView>();
const waiting = new Map<string, Set<(view: BrowserView) => void>>();

/** Clears session storage and remounts every currently open browser tab. */
export function clearAllBrowserSessions(): { clearedTabs: number; failedTabs: number } {
  let clearedTabs = 0;
  let failedTabs = 0;
  for (const view of views.values()) {
    if (!view.clearSession) continue;
    try {
      if (view.clearSession()) clearedTabs += 1;
      else failedTabs += 1;
    } catch {
      failedTabs += 1;
    }
  }
  return { clearedTabs, failedTabs };
}

export function registerBrowserView(browserId: string, view: BrowserView): () => void {
  views.set(browserId, view);
  for (const done of waiting.get(browserId) ?? []) done(view);
  waiting.delete(browserId);
  return () => {
    if (views.get(browserId) === view) views.delete(browserId);
  };
}

/** Resolves once the tab has a web view. */
export function browserView(browserId: string): Promise<BrowserView> {
  const view = views.get(browserId);
  if (view?.web()) return Promise.resolve(view);
  return new Promise((resolve) => {
    let all = waiting.get(browserId);
    if (!all) waiting.set(browserId, (all = new Set()));
    all.add(resolve);
  });
}

// ---- Loads ----

const loads = new Map<string, Set<() => void>>();

/** Resolves when the tab's next page has loaded or failed. */
export function nextLoad(browserId: string): Promise<void> {
  return new Promise((resolve) => {
    let all = loads.get(browserId);
    if (!all) loads.set(browserId, (all = new Set()));
    all.add(resolve);
  });
}

export function finishLoad(browserId: string): void {
  for (const done of loads.get(browserId) ?? []) done();
  loads.delete(browserId);
}
