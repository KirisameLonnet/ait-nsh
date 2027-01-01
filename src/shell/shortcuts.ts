// The keyboard shortcut table, after the original's `keyboard/keyboard-shortcuts.ts`: one row per
// action with its keys on macOS and elsewhere. Pure data; `commands.ts` binds it.
//
// Not bound, because this app has no action for them yet: focus message input (mod+L), cycle agent
// mode (shift+Tab), dictation (mod+D), voice mode (mod+shift+D), mute (Space) and dictation confirm
// (Enter).

export type ShortcutSection = "General" | "Projects & Workspaces" | "Tabs & Panes" | "Layout" | "Agent Input";

export interface ShortcutRow {
  /** The command id: what a user override is stored under. */
  readonly id: string;
  readonly section: ShortcutSection;
  readonly label: string;
  /** Keys on macOS; absent means none there. */
  readonly mac?: string;
  /** Keys elsewhere; absent means none there. */
  readonly other?: string;
  /** More keys for the same command, dropped once the user overrides it. */
  readonly aliases?: readonly string[];
  /** Goes to the terminal instead while one has the focus (non-macOS Ctrl chords). */
  readonly yieldsToTerminal?: "other" | "always";
  /** Fires while the command center is open. */
  readonly inCommandCenter?: boolean;
  /** Never while a text field has the focus. */
  readonly notEditing?: boolean;
  /** The key goes on to whoever else wants it. */
  readonly passThrough?: boolean;
}

const both = (keys: string) => ({ mac: keys, other: keys });

export const SHORTCUTS: readonly ShortcutRow[] = [
  { id: "files.quickOpen", section: "General", label: "Toggle command center", ...both("mod+k"), yieldsToTerminal: "other", inCommandCenter: true },
  { id: "files.search", section: "General", label: "Search files", ...both("mod+p"), yieldsToTerminal: "other" },
  { id: "shell.shortcuts", section: "General", label: "Show keyboard shortcuts", ...both("shift+/"), yieldsToTerminal: "always", notEditing: true, inCommandCenter: true },
  { id: "shell.settings", section: "General", label: "Toggle settings", ...both("mod+,"), yieldsToTerminal: "other" },
  { id: "shell.cycle-theme", section: "General", label: "Cycle theme", ...both("mod+alt+t"), yieldsToTerminal: "other" },

  { id: "shell.new-project", section: "Projects & Workspaces", label: "Open project", ...both("mod+o"), yieldsToTerminal: "other", inCommandCenter: true },
  { id: "shell.new-workspace", section: "Projects & Workspaces", label: "New workspace", ...both("mod+n"), yieldsToTerminal: "other" },
  { id: "shell.previous-workspace", section: "Projects & Workspaces", label: "Previous workspace", ...both("mod+["), yieldsToTerminal: "other" },
  { id: "shell.next-workspace", section: "Projects & Workspaces", label: "Next workspace", ...both("mod+]"), yieldsToTerminal: "other" },
  { id: "shell.pin-workspace", section: "Projects & Workspaces", label: "Pin chat", ...both("mod+shift+p"), yieldsToTerminal: "other" },
  { id: "shell.archive-workspace", section: "Projects & Workspaces", label: "Archive workspace", ...both("mod+shift+backspace"), yieldsToTerminal: "other" },

  { id: "shell.tab-menu", section: "Tabs & Panes", label: "New tab", ...both("mod+t"), yieldsToTerminal: "other" },
  { id: "shell.new-tab", section: "Tabs & Panes", label: "New agent", ...both("mod+shift+a"), yieldsToTerminal: "other" },
  { id: "shell.new-terminal", section: "Tabs & Panes", label: "New terminal", ...both("mod+shift+t"), yieldsToTerminal: "other" },
  { id: "shell.new-browser", section: "Tabs & Panes", label: "New browser", ...both("mod+shift+b"), yieldsToTerminal: "other" },
  { id: "shell.changes", section: "Tabs & Panes", label: "Changes", ...both("mod+shift+g"), yieldsToTerminal: "other" },
  { id: "shell.files", section: "Tabs & Panes", label: "Files", ...both("mod+shift+e"), yieldsToTerminal: "other" },
  { id: "shell.close-tab", section: "Tabs & Panes", label: "Close current tab", ...both("mod+w"), yieldsToTerminal: "other" },
  { id: "shell.previous-tab", section: "Tabs & Panes", label: "Previous tab", ...both("alt+shift+[") },
  { id: "shell.next-tab", section: "Tabs & Panes", label: "Next tab", ...both("alt+shift+]") },
  { id: "shell.split-right", section: "Tabs & Panes", label: "Split pane right", mac: "mod+\\" },
  { id: "shell.split-down", section: "Tabs & Panes", label: "Split pane down", mac: "mod+shift+\\" },
  { id: "shell.focus-pane-left", section: "Tabs & Panes", label: "Focus pane left", mac: "mod+shift+left", notEditing: true },
  { id: "shell.focus-pane-right", section: "Tabs & Panes", label: "Focus pane right", mac: "mod+shift+right", notEditing: true },
  { id: "shell.focus-pane-up", section: "Tabs & Panes", label: "Focus pane up", mac: "mod+shift+up", notEditing: true },
  { id: "shell.focus-pane-down", section: "Tabs & Panes", label: "Focus pane down", mac: "mod+shift+down", notEditing: true },
  { id: "shell.move-tab-left", section: "Tabs & Panes", label: "Move tab left", mac: "mod+alt+shift+left" },
  { id: "shell.move-tab-right", section: "Tabs & Panes", label: "Move tab right", mac: "mod+alt+shift+right" },
  { id: "shell.move-tab-up", section: "Tabs & Panes", label: "Move tab up", mac: "mod+alt+shift+up" },
  { id: "shell.move-tab-down", section: "Tabs & Panes", label: "Move tab down", mac: "mod+alt+shift+down" },
  { id: "shell.close-pane", section: "Tabs & Panes", label: "Close pane", mac: "mod+shift+w" },

  { id: "shell.toggle-sidebar", section: "Layout", label: "Toggle left sidebar", ...both("mod+b"), yieldsToTerminal: "other" },
  { id: "shell.toggle-explorer", section: "Layout", label: "Toggle Explorer sidebar", ...both("mod+e"), aliases: ["ctrl+`"], yieldsToTerminal: "other" },
  { id: "shell.toggle-both", section: "Layout", label: "Toggle both sidebars", ...both("mod+."), yieldsToTerminal: "other" },
  { id: "shell.focus-mode", section: "Layout", label: "Toggle focus mode", ...both("mod+shift+f"), yieldsToTerminal: "other" },

  { id: "agent.interrupt", section: "Agent Input", label: "Interrupt agent", ...both("escape"), yieldsToTerminal: "always", passThrough: true },
];

/** The keys of the 1-9 jumps, which no setting records: `mod` or `alt` and a digit. */
export function jumpKeys(mac: boolean): { workspace: string; tab: string } {
  return { workspace: "mod", tab: mac ? "mod+alt" : "alt" };
}

export function defaultKeys(id: string, mac: boolean): string | undefined {
  const row = SHORTCUTS.find((one) => one.id === id);
  return mac ? row?.mac : row?.other;
}
