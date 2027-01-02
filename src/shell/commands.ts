// The app's commands (command center, settings, shortcuts) and the key bindings of the table in
// `shortcuts.ts`.

import { batch, cleanup, computed, effect, keymap, type KeyBindingOptions, platform } from "nsh";
import { isAvailable as desktopAvailable, Menu as SystemMenu } from "nsh/desktop";

import {
  APP_SCOPE,
  type CommandCategory,
  type CommandDescriptor,
  type CommandRegistryPort,
  type OpenWorkspacePanel,
} from "@/contracts";
import { quickOpenOpen, toggleQuickOpen } from "@/panels/files";
import {
  orderedWorkspaces,
  setArchiveTarget,
  setImportSessionTarget,
  setNewProjectOpen,
  openNewWorkspace,
} from "@/sidebar";
import { isGuestHost } from "@/hosts";
import { mayWrite } from "@/hosts/shared-prefs";
import { openShareSheet } from "@/sharing";
import { getAgentStreamController } from "@/stream";
import { appearanceMode, setAppearance } from "@/theme";
import { toast } from "@/ui";

import type { ShellActions } from "./actions";
import { groupOf, moveTab, neighborPanel, type PaneDirection, reconcileLayout, splitOff } from "./dock-layout";
import { defaultKeys, SHORTCUTS } from "./shortcuts";
import {
  getDockLayout,
  setDockLayout,
  setShortcutsOpen,
  setTabMenuAnchor,
  shortcutsOpen,
  terminalFocused,
} from "./state";

export const isMac = () => platform.os === "macos" || platform.os === "ios";

const CATEGORIES: Record<string, CommandCategory> = {
  General: "navigation",
  "Projects & Workspaces": "workspace",
  "Tabs & Panes": "panel",
  Layout: "navigation",
  "Agent Input": "agent",
};

interface Action {
  readonly run: () => void;
  readonly when?: () => boolean;
}

function actions(shell: ShellActions): Record<string, Action> {
  const store = shell.store;
  const hasWorkspace = () => store.activeWorkspaceId() != null;
  const desktop = () => hasWorkspace() && shell.mode() === "desktop";
  const scope = () => ({
    workspaceId: store.activeWorkspaceId()!,
    serverId: store.activeServerId() ?? undefined,
  });
  const layout = () => {
    const { workspaceId, serverId } = scope();
    return getDockLayout(workspaceId, serverId);
  };
  const panelsOfPane = (): readonly OpenWorkspacePanel[] => {
    const current = shell.focusedPanel();
    const saved = hasWorkspace() ? layout() : undefined;
    const group = current && saved && groupOf(saved, current.panelId);
    const all = shell.centerPanels();
    if (!group || shell.mode() !== "desktop") return all;
    return group.panels.flatMap((id) => all.find((panel) => panel.panelId === id) ?? []);
  };

  const stepWorkspace = (step: 1 | -1) => () => {
    const list = orderedWorkspaces(store);
    const at = list.findIndex(
      (ws) => ws.id === store.activeWorkspaceId() && ws.serverId === store.activeServerId(),
    );
    const next = list[at < 0 ? 0 : (at + step + list.length) % list.length];
    if (next) store.selectWorkspace(next.serverId, next.id);
  };

  const split = (direction: "right" | "down"): Action => ({
    when: desktop,
    run: () => {
      const anchor = shell.focusedPanel();
      if (!anchor) return;
      const { workspaceId, serverId } = scope();
      batch(() => {
        const before = new Set(store.openPanels(workspaceId, serverId).map((p) => p.panelId));
        shell.newDraft(anchor.panelId);
        const panels = store.openPanels(workspaceId, serverId);
        const added = panels.find((p) => !before.has(p.panelId));
        if (!added) return;
        const next = reconcileLayout(getDockLayout(workspaceId, serverId), panels, {
          activeId: added.panelId,
          anchorId: anchor.panelId,
        });
        setDockLayout(workspaceId, splitOff(next, added.panelId, direction), serverId);
      });
    },
  });
  const focusPane = (direction: PaneDirection): Action => ({
    when: desktop,
    run: () => {
      const current = shell.focusedPanel();
      const saved = layout();
      const id = current && saved && neighborPanel(saved, current.panelId, direction);
      const panel = shell.centerPanels().find((p) => p.panelId === id);
      if (panel) shell.selectPanel(panel);
    },
  });
  const moveCurrent = (direction: PaneDirection): Action => ({
    when: desktop,
    run: () => {
      const current = shell.focusedPanel();
      const saved = layout();
      if (!current || !saved) return;
      const next = moveTab(saved, current.panelId, direction);
      if (next !== saved) setDockLayout(scope().workspaceId, next, scope().serverId);
    },
  });

  const currentAgent = () => {
    const panel = shell.focusedPanel();
    if (panel?.target.kind !== "agent") return undefined;
    return store.agentById(panel.target.agentId, panel.serverId);
  };

  // What a guest may not do is not offered, as in the workspace menus.
  const mayActive = (method: string) => () => {
    const workspace = store.activeWorkspace();
    return hasWorkspace() && workspace !== undefined && mayWrite(store, workspace, method);
  };

  return {
    "files.quickOpen": { run: () => toggleQuickOpen("all") },
    "files.search": { when: hasWorkspace, run: () => toggleQuickOpen("files") },
    "shell.shortcuts": { run: () => setShortcutsOpen(!shortcutsOpen()) },
    "shell.settings": {
      run: () => {
        if (store.settingsRoute()) return store.closeSettings();
        // A phone keeps settings as a tab.
        const panel = store.openPanels(APP_SCOPE).at(-1) ?? shell.focusedPanel();
        if (panel?.target.kind === "settings") shell.requestClose([panel]);
        else store.openSettings();
      },
    },
    "shell.cycle-theme": {
      run: () => {
        const mode = appearanceMode();
        setAppearance(mode === "system" ? "light" : mode === "light" ? "dark" : "system");
      },
    },
    "shell.new-project": { run: () => setNewProjectOpen(true) },
    "shell.new-workspace": {
      run: () => {
        const current = store.activeWorkspace();
        openNewWorkspace(
          current ? { serverId: current.serverId, projectId: current.projectId } : undefined,
        );
      },
    },
    "shell.previous-workspace": { run: stepWorkspace(-1) },
    "shell.next-workspace": { run: stepWorkspace(1) },
    "shell.pin-workspace": {
      when: mayActive("workspace.pin.set.request"),
      run: () => store.toggleWorkspacePin(scope().workspaceId, scope().serverId),
    },
    "shell.archive-workspace": {
      when: mayActive("workspace.archive.request"),
      run: () => setArchiveTarget(store.activeWorkspace() ?? null),
    },
    "shell.tab-menu": {
      when: hasWorkspace,
      run: () => setTabMenuAnchor(shell.mode() === "desktop" ? (shell.focusedPanel()?.panelId ?? "") : ""),
    },
    "shell.new-tab": { when: hasWorkspace, run: () => shell.newDraft() },
    "shell.new-terminal": {
      when: hasWorkspace,
      run: () => shell.open({ kind: "terminal", terminalId: `${Date.now()}` }),
    },
    "shell.new-browser": {
      when: hasWorkspace,
      run: () => shell.open({ kind: "browser", browserId: `${Date.now()}` }),
    },
    "shell.changes": { when: hasWorkspace, run: () => shell.open({ kind: "changes_tree" }) },
    "shell.files": { when: hasWorkspace, run: () => shell.open({ kind: "files" }) },
    "shell.close-tab": {
      when: () => store.settingsRoute() != null || shell.focusedPanel() != null,
      run: () => {
        // On the settings page it is that page that closes, not a tab behind it.
        if (store.settingsRoute()) return store.closeSettings();
        const panel = shell.focusedPanel();
        if (panel) shell.requestClose([panel]);
      },
    },
    "shell.previous-tab": { when: hasWorkspace, run: () => shell.cyclePanel(-1) },
    "shell.next-tab": { when: hasWorkspace, run: () => shell.cyclePanel(1) },
    "shell.split-right": split("right"),
    "shell.split-down": split("down"),
    "shell.focus-pane-left": focusPane("left"),
    "shell.focus-pane-right": focusPane("right"),
    "shell.focus-pane-up": focusPane("up"),
    "shell.focus-pane-down": focusPane("down"),
    "shell.move-tab-left": moveCurrent("left"),
    "shell.move-tab-right": moveCurrent("right"),
    "shell.move-tab-up": moveCurrent("up"),
    "shell.move-tab-down": moveCurrent("down"),
    "shell.close-pane": { when: desktop, run: () => shell.requestClose(panelsOfPane()) },
    "shell.toggle-sidebar": { run: shell.toggleSidebar },
    "shell.toggle-explorer": { when: hasWorkspace, run: shell.toggleExplorer },
    "shell.toggle-both": {
      run: () => {
        shell.toggleSidebar();
        if (hasWorkspace()) shell.toggleExplorer();
      },
    },
    "shell.focus-mode": { run: shell.toggleFocusMode },
    "agent.interrupt": {
      when: () => {
        const status = currentAgent()?.status;
        return status === "running" || status === "waiting_permission";
      },
      run: () => {
        const agent = currentAgent();
        if (!agent) return;
        shell.daemon
          .forServer(agent.serverId)
          .cancelAgent(agent.id, { keepQueue: true })
          .catch((error: unknown) => {
            toast.error("Could not stop the agent", {
              description: error instanceof Error ? error.message : String(error),
            });
          });
      },
    },
  };
}

export function shellCommands(shell: ShellActions): readonly CommandDescriptor[] {
  const all = actions(shell);
  const hasWorkspace = () => shell.store.activeWorkspaceId() != null;
  const activeAgentId = () => {
    const panel = shell.focusedPanel();
    return panel?.target.kind === "agent" ? panel.target.agentId : undefined;
  };
  const activeAgentPanel = () => {
    const panel = shell.focusedPanel();
    return panel?.target.kind === "agent"
      ? { panel, agentId: panel.target.agentId }
      : undefined;
  };
  const activeAgent = () => {
    const found = activeAgentPanel();
    return found ? shell.store.agentById(found.agentId, found.panel.serverId) : undefined;
  };
  const canShareActiveAgent = () => {
    const found = activeAgentPanel();
    const agent = activeAgent();
    if (!found || !agent) return false;
    const host = (shell.store.allHosts?.() ?? shell.store.hosts()).find(
      (h) => h.id === found.panel.serverId,
    );
    if (isGuestHost(host)) return false;
    const ws = shell.store.workspaceById(agent.workspaceId, found.panel.serverId);
    return ws?.viewerOnly !== true;
  };
  const activeController = () => getAgentStreamController(activeAgentId());
  const bound = SHORTCUTS.flatMap((row): CommandDescriptor[] => {
    const action = all[row.id];
    if (!action) return [];
    return [
      {
        id: row.id,
        title: row.label,
        category: CATEGORIES[row.section] ?? "navigation",
        defaultShortcut: defaultKeys(row.id, isMac()),
        when: action.when,
        run: action.run,
      },
    ];
  });
  // Commands without keys of their own.
  return [
    ...bound,
    {
      id: "shell.toggle-terminal",
      title: "Toggle terminal dock",
      category: "panel",
      when: () => hasWorkspace() && shell.mode() === "desktop",
      run: shell.toggleBottom,
    },
    {
      id: "shell.taskboard",
      title: "Open task board",
      category: "navigation",
      run: () => shell.open({ kind: "taskboard" }, "center"),
    },
    {
      id: "shell.sessions",
      title: "Open history",
      category: "navigation",
      run: () => shell.open({ kind: "sessions" }, "center"),
    },
    {
      id: "shell.sharing",
      title: "Open shared",
      category: "navigation",
      run: () => shell.open({ kind: "sharing" }, "center"),
    },
    {
      id: "shell.schedules",
      title: "Open schedules",
      category: "navigation",
      run: () => shell.open({ kind: "schedule" }, "center"),
    },
    {
      id: "shell.bots",
      title: "Open bots",
      category: "navigation",
      run: () => shell.open({ kind: "bots" }, "center"),
    },
    {
      id: "shell.import-session",
      title: "Import external session",
      category: "workspace",
      when: hasWorkspace,
      run: () =>
        setImportSessionTarget({
          serverId: shell.store.activeServerId() ?? undefined,
          workspaceId: shell.store.activeWorkspaceId() ?? undefined,
          cwd: shell.store.activeWorkspace()?.path,
        }),
    },
    {
      id: "stream.find",
      title: "Find in conversation",
      category: "agent",
      defaultShortcut: "mod+f",
      when: () => activeController() != null,
      run: () => activeController()?.openFind(),
    },
    {
      id: "stream.toggle-tool-details",
      title: "Toggle detailed tool output",
      category: "agent",
      when: hasWorkspace,
      run: () =>
        shell.store.updateSettings({
          toolDetailDensity:
            shell.store.settings().toolDetailDensity === "detailed" ? "overview" : "detailed",
        }),
    },
    {
      id: "stream.btw",
      title: "Toggle /btw side question",
      category: "agent",
      when: () => activeController() != null,
      run: () => activeController()?.toggleBtw(),
    },
    {
      id: "stream.outline",
      title: "Toggle turn outline",
      category: "agent",
      when: () => activeController() != null,
      run: () => activeController()?.toggleOutline(),
    },
    {
      id: "stream.export",
      title: "Export session",
      category: "agent",
      when: () => activeController() != null,
      run: () => activeController()?.openExport(),
    },
    {
      id: "agent.share",
      title: "Share agent",
      category: "agent",
      when: canShareActiveAgent,
      run: () => {
        const found = activeAgentPanel();
        const agent = activeAgent();
        if (!found || !agent) return;
        openShareSheet({
          serverId: found.panel.serverId,
          resourceKind: "agent",
          resourceKey: agent.id,
          displayName: agent.title,
        });
      },
    },
  ];
}

/** macOS's menu bar: the system's own items, and "Settings…" where a Mac app keeps it. */
function setAppMenu(openSettings: () => void) {
  SystemMenu.setApplicationMenu([
    {
      label: "Ait",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", shortcut: "mod+,", onSelect: openSettings },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      // No "Close": ⌘W closes a tab here.
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }],
    },
  ]);
}

/** Call from a component body: unregisters and unbinds with it. */
export function useShellCommands(registry: CommandRegistryPort, shell: ShellActions) {
  const commands = shellCommands(shell);
  const unregister = commands.map((command) => registry.register(command));
  cleanup(() => unregister.forEach((remove) => remove()));
  const mac = isMac();
  if (platform.os === "macos" && desktopAvailable) setAppMenu(() => shell.store.openSettings());

  const bind = (keystroke: string, run: () => void, options: KeyBindingOptions = {}) => {
    try {
      return [keymap.bind(keystroke, run, options)];
    } catch {
      // A keystroke the platform keeps (or an invalid override) stays unbound.
      return [];
    }
  };
  // Booleans of their own, so a binding is only redone when one of them turns.
  const inTerminal = computed(() => terminalFocused());
  const inCommandCenter = computed(() => quickOpenOpen());
  const inSettings = computed(() => shell.store.settingsRoute() != null);

  for (const command of commands) {
    const row = SHORTCUTS.find((one) => one.id === command.id);
    effect(() => {
      const shortcut = registry.shortcutFor(command.id);
      if (!shortcut) return;
      if (inCommandCenter() && !row?.inCommandCenter) return;
      // Escape belongs to the settings page there, not to the agent behind it.
      if (inSettings() && command.id === "agent.interrupt") return;
      const yields = row?.yieldsToTerminal;
      if (inTerminal() && (yields === "always" || (yields === "other" && !mac))) return;
      const keys = shortcut === defaultKeys(command.id, mac) ? [shortcut, ...(row?.aliases ?? [])] : [shortcut];
      // The command center's own keys close it from its search field.
      const options = {
        when: row?.notEditing ? ("notEditing" as const) : undefined,
        passThrough: row?.passThrough,
        overFocused: command.id === "files.quickOpen" || command.id === "files.search",
      };
      const removers = keys.flatMap((key) =>
        bind(
          key,
          () => {
            const action = command.when ? command.when() : true;
            if (action) void command.run();
          },
          options,
        ),
      );
      return () => removers.forEach((remove) => remove());
    });
  }

  // 1-9: the sidebar's workspaces in their order, and the tabs of the focused pane.
  effect(() => {
    if (inCommandCenter()) return;
    const removers = Array.from({ length: 9 }, (_, index) => {
      const digit = index + 1;
      const workspace =
        inTerminal() && !mac
          ? []
          : bind(`mod+${digit}`, () => {
              const ws = orderedWorkspaces(shell.store)[index];
              if (ws) shell.store.selectWorkspace(ws.serverId, ws.id);
            });
      const tab = bind(mac ? `mod+alt+${digit}` : `alt+${digit}`, () => shell.selectPaneTab(index));
      return [...workspace, ...tab];
    }).flat();
    return () => removers.forEach((remove) => remove());
  });
}
