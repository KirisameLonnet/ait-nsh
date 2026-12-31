export type CommandCategory =
  | "navigation"
  | "workspace"
  | "agent"
  | "composer"
  | "panel"
  | "git"
  | "theme"
  | "settings";

export interface CommandDescriptor {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly category: CommandCategory;
  readonly keywords?: readonly string[];
  /** Platform-agnostic NSH keymap chord, e.g. `"mod+k"`, `"mod+shift+p"`. */
  readonly defaultShortcut?: string;
  readonly when?: () => boolean;
  readonly run: () => void | Promise<void>;
}

export interface ShortcutBinding {
  readonly commandId: string;
  readonly shortcut: string;
}

/**
 * Cross-shard command & shortcut registry port.
 * Shards A-F register commands cleanly without importing each other.
 */
export interface CommandRegistryPort {
  register(command: CommandDescriptor): () => void;
  list(): readonly CommandDescriptor[];
  search(query: string): readonly CommandDescriptor[];
  execute(commandId: string): Promise<boolean>;
  shortcutFor(commandId: string): string | undefined;
  setShortcutOverride(commandId: string, shortcut: string | null): void;
  resetShortcuts(): void;
}
