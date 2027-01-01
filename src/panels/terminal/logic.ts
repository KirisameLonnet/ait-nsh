// What the terminal panel decides without views.

/** A target made by "New terminal": `<millis>` or `<profileId>-<millis>`. No terminal has that id yet. */
export function newTerminalRequest(targetId: string): { profileId?: string } | undefined {
  const match = /^(?:(.+)-)?1\d{12}$/.exec(targetId);
  return match ? { profileId: match[1] } : undefined;
}

/**
 * The terminal to show after the list changed. `known` holds the ids that were listed before: a
 * new one may be chosen before the Host lists it, an ended one gives way to its neighbor.
 */
export function selectionAfter(
  selected: string | undefined,
  previous: readonly string[],
  next: readonly string[],
  known: ReadonlySet<string>,
): string | undefined {
  if (selected !== undefined && (next.includes(selected) || !known.has(selected))) return selected;
  const at = selected === undefined ? -1 : previous.indexOf(selected);
  return next[Math.min(at < 0 ? next.length - 1 : at, next.length - 1)];
}

/** The web links of a terminal's text, newest first. */
export function linksIn(text: string, limit = 8): string[] {
  const found = text.match(/https?:\/\/[^\s"'<>`|]+/g) ?? [];
  const links = found.map((link) => link.replace(/[.,;:!?)\]}]+$/, ""));
  return [...new Set(links.reverse())].slice(0, limit);
}

export interface TerminalKeyItem {
  readonly id: string;
  readonly key: string;
  readonly text: string;
  readonly label: string;
}

/** Keys offered on mobile / compact layouts that soft keyboards lack or bury. */
export const TERMINAL_KEY_BAR_ITEMS: readonly TerminalKeyItem[] = [
  { id: "esc", key: "escape", text: "Esc", label: "Escape" },
  { id: "tab", key: "tab", text: "Tab", label: "Tab key" },
  { id: "up", key: "up", text: "↑", label: "Up arrow" },
  { id: "down", key: "down", text: "↓", label: "Down arrow" },
  { id: "left", key: "left", text: "←", label: "Left arrow" },
  { id: "right", key: "right", text: "→", label: "Right arrow" },
  { id: "slash", key: "/", text: "/", label: "Slash" },
  { id: "dash", key: "-", text: "-", label: "Hyphen" },
  { id: "pipe", key: "|", text: "|", label: "Pipe" },
  { id: "tilde", key: "~", text: "~", label: "Tilde" },
  { id: "ctrl-c", key: "ctrl+c", text: "^C", label: "Ctrl+C interrupt" },
  { id: "enter", key: "enter", text: "↵", label: "Enter" },
];

const CTRL_COMBINABLE = new Set(["left", "up", "down", "right", "/"]);

/** Resolves the symbolic key sent to `AitTerminalRef.sendKey` when `ctrl` is armed. */
export function resolveTerminalKeyCommand(key: string, ctrl: boolean): string {
  if (!ctrl || key.includes("+")) return key;
  if (CTRL_COMBINABLE.has(key) || /^[a-z]$/i.test(key)) {
    return `ctrl+${key.toLowerCase()}`;
  }
  return key;
}
