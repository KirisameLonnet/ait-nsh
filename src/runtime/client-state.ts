// What only this device knows: panels, sheets, drafts, preferences. Ids are keys, so they are
// unique across Hosts and need no second scope.

import { batch, signal } from "nsh";

import type { AttachmentInput } from "ait-client-core";
import type {
  AppSettings,
  ComposerAttachment,
  DraftAgentConfig,
  ReviewCommentDraft,
  SidebarDisplayPrefs,
} from "../contracts/models";
import { isAppTarget, type OpenWorkspacePanel, type SheetStackEntry, workspaceTabTargetKey } from "../contracts/panels";
import { type AitStorePort, APP_SCOPE } from "../contracts/stores";

export interface StoragePort {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export const DEFAULT_SIDEBAR_PREFS: SidebarDisplayPrefs = {
  groupMode: "project",
  titleSource: "title",
  showBranch: true,
  showProject: false,
  showHost: false,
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
  panelDestinations: {
    agent: "main",
    file: "main",
    diff: "side",
    terminal: "side",
    browser: "side",
    changes: "explorer",
  },
  notifications: {
    needsInput: true,
    completed: true,
    failed: true,
    scheduleDone: false,
    sound: true,
  },
  toolDetailDensity: "overview",
  autoExpandReasoning: false,
  chatOutlineEnabled: true,
  syntaxTheme: "one",
  uiFontFamily: "",
  monoFontFamily: "",
  sidebarNavItems: [],
  uiFontSize: 13,
  bodyFontSize: 14,
  codeFontSize: 13,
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
  | "reviewCommentDrafts"
  | "addReviewCommentDraft"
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
  let sheetSeq = 0;

  const save = (name: string, value: unknown) => {
    storage.setItem(name, JSON.stringify(value)).catch((error: unknown) => console.warn(String(error)));
  };
  const load = async <T extends object>(name: string, into: { update(change: (value: T) => T): void }) => {
    try {
      const saved = await storage.getItem(name);
      if (saved) into.update((value) => ({ ...value, ...(JSON.parse(saved) as Partial<T>) }));
    } catch (error) {
      console.warn(`Cannot restore ${name}: ${String(error)}`);
    }
  };

  const members: ClientMembers = {
    sidebarPrefs: () => sidebar(),
    updateSidebarPrefs(patch) {
      sidebar.update((value) => ({ ...value, ...patch }));
      save("ait.sidebarPrefs", sidebar());
    },
    settings: () => settings(),
    updateSettings(patch) {
      settings.update((value) => ({ ...value, ...patch }));
      save("ait.settings", settings());
    },
    draftConfig: (draftId) => drafts()[draftId] ?? {},
    updateDraftConfig(draftId, patch) {
      drafts.update((map) => ({ ...map, [draftId]: { ...map[draftId], ...patch } }));
    },
    clearDraftConfig(draftId) {
      drafts.update((map) => {
        if (!(draftId in map)) return map;
        const next = { ...map };
        delete next[draftId];
        return next;
      });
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
    openPanels: (workspaceId) => panels.get(workspaceId),
    activePanelId: (workspaceId) => active()[workspaceId] ?? null,
    sheetStack: () => sheets(),
    openWorkspaceTarget(target, zone = "center", at) {
      let scope = at ? { serverId: at.serverId, workspaceId: at.workspaceId } : selected();
      // App pages need no workspace; settings is where a lost password is typed again.
      if (!scope && isAppTarget(target)) scope = { serverId: "", workspaceId: APP_SCOPE };
      if (!scope) return;
      const panelId = `panel-${workspaceTabTargetKey(target)}`;
      batch(() => {
        panels.update(scope.workspaceId, (list) => {
          const found = list.find((one) => one.panelId === panelId);
          // The app page replaces the one before it: closing it never uncovers an older page.
          if (scope.workspaceId === APP_SCOPE) return [found ?? { panelId, ...scope, zone, target }];
          return found ? list : [...list, { panelId, ...scope, zone, target }];
        });
        if (!at?.background) active.update((map) => ({ ...map, [scope.workspaceId]: panelId }));
      });
    },
    replaceWorkspacePanel(workspaceId, panelId, target) {
      const next = `panel-${workspaceTabTargetKey(target)}`;
      batch(() => {
        panels.update(workspaceId, (list) =>
          list.map((one) => (one.panelId === panelId ? { ...one, panelId: next, target } : one)),
        );
        if (active()[workspaceId] === panelId) active.update((map) => ({ ...map, [workspaceId]: next }));
      });
    },
    closeWorkspacePanel(workspaceId, panelId) {
      batch(() => {
        panels.update(workspaceId, (list) => list.filter((one) => one.panelId !== panelId));
        if (active()[workspaceId] === panelId) {
          active.update((map) => ({ ...map, [workspaceId]: panels.get(workspaceId).at(-1)?.panelId ?? null }));
        }
      });
    },
    selectWorkspacePanel(workspaceId, panelId) {
      active.update((map) => ({ ...map, [workspaceId]: panelId }));
    },
    pushCompactSheet(entry) {
      sheetSeq += 1;
      sheets.update((stack) => [...stack, { ...entry, id: `sheet-${sheetSeq}` }]);
    },
    popCompactSheet() {
      sheets.update((stack) => stack.slice(0, -1));
    },
    openSettings(section, serverId) {
      members.openWorkspaceTarget({ kind: "settings", section, serverId }, "center");
    },
    reviewCommentDrafts: (workspaceId) => reviews.get(workspaceId),
    addReviewCommentDraft(workspaceId, draft, serverId) {
      reviews.update(workspaceId, (list) => [...list, { ...draft, serverId: draft.serverId ?? serverId }]);
    },
    removeReviewCommentDraft(workspaceId, draftId) {
      reviews.update(workspaceId, (list) => list.filter((one) => one.id !== draftId));
    },
    clearReviewCommentDrafts(workspaceId) {
      reviews.update(workspaceId, () => []);
    },
  };

  return {
    members,
    save,
    restore: () => Promise.all([load("ait.sidebarPrefs", sidebar), load("ait.settings", settings)]),
  };
}
