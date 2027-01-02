// What only this device knows: panels, sheets, drafts, preferences. Ids are keys, so they are
// unique across Hosts and need no second scope.

import { batch, horizontalSizeClass, signal } from "nsh";

import type { AttachmentInput } from "ait-client-core";
import {
  DEFAULT_UI_DENSITY,
  DEFAULT_WORK_DETAIL_LEVEL,
  normalizeAppearanceFields,
  normalizeWorkDetailLevel,
  type AppSettings,
  type ComposerAttachment,
  type DraftAgentConfig,
  type ReviewCommentDraft,
  type SidebarDisplayPrefs,
} from "../contracts/models";
import { isAppTarget, type OpenWorkspacePanel, type SheetStackEntry, workspaceTabTargetKey } from "../contracts/panels";
import { hostScopedKey } from "../contracts/store-context";
import { type AitStorePort, APP_SCOPE, type SettingsRoute } from "../contracts/stores";
import { applyAppearancePreferences } from "../theme/theme-bus";

export interface StoragePort {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export const DEFAULT_SIDEBAR_PREFS: SidebarDisplayPrefs = {
  groupMode: "project",
  titleSource: "title",
  showBranch: true,
  showProject: false,
  showHost: true,
  showPr: true,
  showChecks: true,
  showServices: true,
  showLabels: true,
  hostFilterId: "all",
  projectFilterId: "all",
  labelFilterIds: [],
  includeUnlabelled: true,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  defaultSendBehavior: "steer",
  language: "en",
  serviceUrlMode: "in-app",
  browserIncognito: false,
  browserSearchEngine: "Bing",
  browserCustomSearchUrl: "",
  browserShowAgentCursor: true,
  panelDestinations: {
    explorerFiles: "main",
    diffs: "main",
    chatFiles: "main",
    diffFiles: "main",
    subagents: "main",
    pullRequests: "explorer",
  },
  notifications: {
    enabled: true,
    needsInput: true,
    completed: true,
    failed: true,
    scheduleDone: false,
    sound: true,
  },
  toolDetailDensity: DEFAULT_WORK_DETAIL_LEVEL,
  autoExpandReasoning: false,
  chatOutlineEnabled: true,
  syntaxTheme: "one",
  uiFontFamily: "",
  monoFontFamily: "",
  sidebarNavItems: [],
  uiFontSize: 13,
  bodyFontSize: 14,
  codeFontSize: 13,
  uiDensity: DEFAULT_UI_DENSITY,
  readingMaxWidth: 820,
  terminalScrollback: 5000,
  experimentalFeatures: true,
  updateChannel: "stable",
  focusMode: false,
  statusBarUsageMode: "auto",
  usageSidebarHostId: null,
};

/** A signal of a record of lists, with the updates every list needs. */
function lists<T>() {
  const all = signal<Readonly<Record<string, readonly T[]>>>({});
  return {
    get: (id: string): readonly T[] => all()[id] ?? [],
    all: () => all(),
    set: (next: Readonly<Record<string, readonly T[]>>) => all.set(next),
    update(id: string, change: (list: readonly T[]) => readonly T[]) {
      all.update((map) => ({ ...map, [id]: change(map[id] ?? []) }));
    },
  };
}

/** A composer's unsent text and attachments, as the core takes them again. */
export interface SavedDraft {
  readonly text: string;
  readonly attachments: readonly AttachmentInput[];
}

const DRAFTS_ITEM = "ait.drafts";
const LAYOUT_ITEM = "ait.workspaceLayout";
const REVIEWS_ITEM = "ait.reviewDrafts";

/** A terminal tab that asks for a new shell (a timestamp for an id), not for a running one. */
const NEW_TERMINAL = /^(?:.+-)?1\d{12}$/;

interface SavedLayout {
  readonly panels?: Readonly<Record<string, readonly OpenWorkspacePanel[]>>;
  readonly active?: Readonly<Record<string, string | null>>;
  readonly draftConfigs?: Readonly<Record<string, DraftAgentConfig>>;
}

const panelIdOf = (target: OpenWorkspacePanel["target"]) => `panel-${workspaceTabTargetKey(target)}`;

/** A wide window shows settings as a page; a phone keeps them as a tab. */
const settingsArePage = () => horizontalSizeClass() !== "compact";

/**
 * What of the tabs outlives the app: no commit diff (its sha moves on), no second shell, and on a
 * wide window no settings tab (an earlier version saved one).
 */
function persistable(panels: Readonly<Record<string, readonly OpenWorkspacePanel[]>>, active: Readonly<Record<string, string | null>>) {
  const kept: Record<string, OpenWorkspacePanel[]> = {};
  const chosen: Record<string, string | null> = { ...active };
  for (const [workspaceId, list] of Object.entries(panels)) {
    const out = new Map<string, OpenWorkspacePanel>();
    for (const panel of list) {
      if (panel.target.kind === "commit_diff") continue;
      if (panel.target.kind === "settings" && settingsArePage()) continue;
      // Its terminal gets a tab of its own again when the Host lists it.
      if (panel.target.kind === "terminal" && NEW_TERMINAL.test(panel.target.terminalId)) continue;
      if (!out.has(panel.panelId)) {
        const { replacedFromPanelId: _, replacedFromPanelIds: __, ...clean } = panel;
        out.set(panel.panelId, clean);
      }
    }
    if (out.size) kept[workspaceId] = [...out.values()];
    if (chosen[workspaceId] && !out.has(chosen[workspaceId]!)) chosen[workspaceId] = [...out.keys()].at(-1) ?? null;
  }
  return { panels: kept, active: chosen };
}

/** The unsent drafts of every composer, one stored item, kept across restarts. */
export function createDraftStorage(storage: StoragePort) {
  let drafts: Record<string, SavedDraft> = {};
  const loaded = storage.getItem(DRAFTS_ITEM).then(
    (saved) => {
      if (saved) drafts = { ...(JSON.parse(saved) as Record<string, SavedDraft>), ...drafts };
    },
  ).catch((error: unknown) => console.warn(`Cannot restore drafts: ${String(error)}`));
  let writing = false;
  const write = () => {
    if (writing) return;
    writing = true;
    // After the load, so an early write does not drop what was saved.
    void loaded.then(() => {
      writing = false;
      // Uploaded and inline bytes stay as base64 or references; no credential is ever in a draft.
      storage.setItem(DRAFTS_ITEM, JSON.stringify(drafts)).catch((error: unknown) => console.warn(String(error)));
    });
  };
  return {
    loaded,
    get: (key: string): SavedDraft | undefined => drafts[key],
    put(key: string, draft: SavedDraft): void {
      const empty = draft.text === "" && draft.attachments.length === 0;
      const before = drafts[key];
      if (empty && !before) return;
      if (empty) delete drafts[key];
      else drafts[key] = draft;
      write();
    },
  };
}

type ClientMembers = Pick<
  AitStorePort,
  | "sidebarPrefs"
  | "updateSidebarPrefs"
  | "draftConfig"
  | "updateDraftConfig"
  | "clearDraftConfig"
  | "composerAttachments"
  | "addComposerAttachment"
  | "removeComposerAttachment"
  | "clearComposerAttachments"
  | "moveComposerAttachments"
  | "openPanels"
  | "activePanelId"
  | "sheetStack"
  | "openWorkspaceTarget"
  | "closeWorkspacePanel"
  | "replaceWorkspacePanel"
  | "selectWorkspacePanel"
  | "pushCompactSheet"
  | "popCompactSheet"
  | "openSettings"
  | "settingsRoute"
  | "closeSettings"
  | "reviewCommentDrafts"
  | "addReviewCommentDraft"
  | "updateReviewCommentDraft"
  | "removeReviewCommentDraft"
  | "clearReviewCommentDrafts"
  | "settings"
  | "updateSettings"
>;

export function createClientState(
  storage: StoragePort,
  selected: () => { serverId: string; workspaceId: string } | null,
) {
  const sidebar = signal(DEFAULT_SIDEBAR_PREFS);
  const settings = signal(DEFAULT_APP_SETTINGS);
  const drafts = signal<Readonly<Record<string, DraftAgentConfig>>>({});
  const attachments = lists<ComposerAttachment>();
  const panels = lists<OpenWorkspacePanel>();
  const active = signal<Readonly<Record<string, string | null>>>({});
  const sheets = signal<readonly SheetStackEntry[]>([]);
  const reviews = lists<ReviewCommentDraft>();
  const settingsRoute = signal<SettingsRoute | null>(null);
  let sheetSeq = 0;

  const save = (name: string, value: unknown) => {
    storage.setItem(name, JSON.stringify(value)).catch((error: unknown) => console.warn(String(error)));
  };
  const load = async <T extends object>(
    name: string,
    into: { update(change: (value: T) => T): void },
    normalize?: (value: T) => T,
  ) => {
    try {
      const saved = await storage.getItem(name);
      if (saved) {
        into.update((value) => {
          const merged = { ...value, ...(JSON.parse(saved) as Partial<T>) };
          return normalize ? normalize(merged) : merged;
        });
      }
    } catch (error) {
      console.warn(`Cannot restore ${name}: ${String(error)}`);
    }
  };

  const normalizeAppSettings = (value: AppSettings): AppSettings => {
    const level = normalizeWorkDetailLevel(value.toolDetailDensity);
    const appearance = normalizeAppearanceFields(value as unknown as Record<string, unknown>);
    return {
      ...value,
      toolDetailDensity: level,
      ...appearance,
    };
  };

  // Nothing is written until what was saved is read, or the first change would drop it.
  let restored = false;
  const saveLayout = () => {
    if (restored) save(LAYOUT_ITEM, { ...persistable(panels.all(), active()), draftConfigs: drafts() });
  };
  const saveReviews = () => {
    if (restored) save(REVIEWS_ITEM, reviews.all());
  };

  /** What was opened before the store answered stays, after what was saved. */
  const merge = <T>(into: ReturnType<typeof lists<T>>, saved: Readonly<Record<string, readonly T[]>>, id: (one: T) => string) => {
    const next: Record<string, readonly T[]> = { ...saved };
    for (const [scope, list] of Object.entries(into.all())) {
      const ids = new Set(list.map(id));
      next[scope] = [...(saved[scope] ?? []).filter((one) => !ids.has(id(one))), ...list];
    }
    into.set(next);
  };

  async function restoreWork(): Promise<void> {
    try {
      const layout = JSON.parse((await storage.getItem(LAYOUT_ITEM)) ?? "{}") as SavedLayout;
      const comments = JSON.parse((await storage.getItem(REVIEWS_ITEM)) ?? "{}") as Readonly<
        Record<string, readonly ReviewCommentDraft[]>
      >;
      // Saved tabs are read through the same rules they are written with.
      const kept = persistable(layout.panels ?? {}, layout.active ?? {});
      batch(() => {
        merge(panels, kept.panels, (one) => one.panelId);
        active.update((map) => ({ ...kept.active, ...map }));
        drafts.update((map) => ({ ...layout.draftConfigs, ...map }));
        merge(reviews, comments, (one) => one.id);
      });
      restored = true;
    } catch (error) {
      console.warn(`Cannot restore the tabs: ${String(error)}`);
      restored = true;
    }
  }

  /** Closes the tabs of workspaces and agents that no longer exist. */
  function dropPanels(workspaceGone: (id: string) => boolean, agentGone: (id: string) => boolean): void {
    const gone = (panel: OpenWorkspacePanel) => {
      const target = panel.target;
      if (target.kind === "agent" || target.kind === "turn_file_diff") return agentGone(target.agentId);
      return target.kind === "provider_subagent" && agentGone(target.parentAgentId);
    };
    batch(() => {
      for (const [workspaceId, list] of Object.entries(panels.all())) {
        const left = workspaceGone(workspaceId) ? [] : list.filter((panel) => !gone(panel));
        if (left.length === list.length) continue;
        panels.update(workspaceId, () => left);
        if (!left.some((one) => one.panelId === active()[workspaceId])) {
          active.update((map) => ({ ...map, [workspaceId]: left.at(-1)?.panelId ?? null }));
        }
      }
    });
    saveLayout();
  }

  const panelScopeKey = (workspaceId: string, serverId?: string): string => {
    if (workspaceId === APP_SCOPE || !serverId) return workspaceId;
    if (workspaceId.startsWith(`${serverId}/`) || workspaceId.includes("::")) return workspaceId;
    return hostScopedKey(serverId, workspaceId);
  };

  const members: ClientMembers = {
    sidebarPrefs: () => sidebar(),
    updateSidebarPrefs(patch) {
      sidebar.update((value) => ({ ...value, ...patch }));
      save("ait.sidebarPrefs", sidebar());
    },
    settings: () => settings(),
    updateSettings(patch) {
      settings.update((value) => normalizeAppSettings({ ...value, ...patch }));
      const next = settings();
      applyAppearancePreferences(next);
      save("ait.settings", next);
    },
    draftConfig: (draftId) => drafts()[draftId] ?? {},
    updateDraftConfig(draftId, patch) {
      drafts.update((map) => ({ ...map, [draftId]: { ...map[draftId], ...patch } }));
      saveLayout();
    },
    clearDraftConfig(draftId) {
      drafts.update((map) => {
        if (!(draftId in map)) return map;
        const next = { ...map };
        delete next[draftId];
        return next;
      });
      saveLayout();
    },
    composerAttachments: (id) => attachments.get(id),
    addComposerAttachment(id, attachment) {
      attachments.update(id, (list) => [...list, attachment]);
    },
    removeComposerAttachment(id, attachmentId) {
      attachments.update(id, (list) => list.filter((one) => one.id !== attachmentId));
    },
    clearComposerAttachments(id) {
      attachments.update(id, () => []);
    },
    moveComposerAttachments(from, to) {
      const moved = attachments.get(from);
      if (from === to || moved.length === 0) return;
      batch(() => {
        attachments.update(to, (list) => [...list, ...moved]);
        attachments.update(from, () => []);
      });
    },
    openPanels: (workspaceId, serverId) => panels.get(panelScopeKey(workspaceId, serverId)),
    activePanelId: (workspaceId, serverId) => active()[panelScopeKey(workspaceId, serverId)] ?? null,
    sheetStack: () => sheets(),
    openWorkspaceTarget(target, zone = "center", at) {
      if (target.kind === "settings" && settingsArePage()) {
        settingsRoute.set({ section: target.section, serverId: target.serverId });
        return;
      }
      if (!at?.background) settingsRoute.set(null);
      let scope = at ? { serverId: at.serverId, workspaceId: at.workspaceId } : selected();
      // App pages need no workspace; settings is where a lost password is typed again.
      if (!scope && isAppTarget(target)) scope = { serverId: "", workspaceId: APP_SCOPE };
      if (!scope) return;
      const scopeKey = panelScopeKey(scope.workspaceId, scope.serverId);
      const panelId = `panel-${workspaceTabTargetKey(target)}`;
      batch(() => {
        panels.update(scopeKey, (list) => {
          const found = list.find((one) => one.panelId === panelId);
          // The app page replaces the one before it: closing it never uncovers an older page.
          if (scope.workspaceId === APP_SCOPE) return [found ?? { panelId, ...scope, zone, target }];
          return found ? list : [...list, { panelId, ...scope, zone, target }];
        });
        if (!at?.background) active.update((map) => ({ ...map, [scopeKey]: panelId }));
      });
      saveLayout();
    },
    replaceWorkspacePanel(workspaceId, panelId, target, serverId) {
      const scopeKey = panelScopeKey(workspaceId, serverId);
      const next = `panel-${workspaceTabTargetKey(target)}`;
      batch(() => {
        panels.update(scopeKey, (list) =>
          list
            .filter((one) => one.panelId === panelId || one.panelId !== next)
            .map((one) => {
              if (one.panelId !== panelId) return one;
              const prevChain =
                one.replacedFromPanelIds ??
                (one.replacedFromPanelId ? [one.replacedFromPanelId] : []);
              const chain = prevChain.includes(panelId) ? prevChain : [...prevChain, panelId];
              return {
                ...one,
                panelId: next,
                target,
                replacedFromPanelId: panelId,
                replacedFromPanelIds: chain,
              };
            }),
        );
        if (active()[scopeKey] === panelId) active.update((map) => ({ ...map, [scopeKey]: next }));
      });
      saveLayout();
    },
    closeWorkspacePanel(workspaceId, panelId, serverId) {
      const scopeKey = panelScopeKey(workspaceId, serverId);
      batch(() => {
        panels.update(scopeKey, (list) => list.filter((one) => one.panelId !== panelId));
        if (active()[scopeKey] === panelId) {
          active.update((map) => ({ ...map, [scopeKey]: panels.get(scopeKey).at(-1)?.panelId ?? null }));
        }
      });
      saveLayout();
    },
    selectWorkspacePanel(workspaceId, panelId, serverId) {
      settingsRoute.set(null);
      const scopeKey = panelScopeKey(workspaceId, serverId);
      active.update((map) => ({ ...map, [scopeKey]: panelId }));
      saveLayout();
    },
    pushCompactSheet(entry) {
      sheetSeq += 1;
      sheets.update((stack) => [...stack, { ...entry, id: `sheet-${sheetSeq}` }]);
    },
    popCompactSheet() {
      sheets.update((stack) => stack.slice(0, -1));
    },
    settingsRoute: () => settingsRoute(),
    closeSettings() {
      settingsRoute.set(null);
    },
    openSettings(section, serverId) {
      if (section === "sharing") {
        members.openWorkspaceTarget({ kind: "sharing" }, "center");
        return;
      }
      members.openWorkspaceTarget({ kind: "settings", section, serverId }, "center");
    },
    reviewCommentDrafts: (workspaceId) => reviews.get(workspaceId),
    addReviewCommentDraft(workspaceId, draft, serverId) {
      reviews.update(workspaceId, (list) => [...list, { ...draft, serverId: draft.serverId ?? serverId }]);
      saveReviews();
    },
    updateReviewCommentDraft(workspaceId, draftId, body) {
      reviews.update(workspaceId, (list) => list.map((one) => (one.id === draftId ? { ...one, body } : one)));
      saveReviews();
    },
    removeReviewCommentDraft(workspaceId, draftId) {
      reviews.update(workspaceId, (list) => list.filter((one) => one.id !== draftId));
      saveReviews();
    },
    clearReviewCommentDrafts(workspaceId) {
      reviews.update(workspaceId, () => []);
      saveReviews();
    },
  };

  return {
    members,
    save,
    dropPanels,
    restore: () =>
      Promise.all([
        load("ait.sidebarPrefs", sidebar),
        load("ait.settings", settings, normalizeAppSettings).then(() => {
          applyAppearancePreferences(settings());
        }),
        restoreWork(),
      ]),
  };
}
