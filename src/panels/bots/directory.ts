// The Bots page's rows, as the original's `bots/bot-directory.ts` builds them.

import type { BotView } from "./types";

/** A workspace the page may list, named the way the sidebar names it. */
export interface BotDirectoryWorkspace {
  readonly serverId: string;
  readonly serverName: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly projectName: string;
}

export interface BotDirectoryRow extends BotDirectoryWorkspace {
  readonly bot: BotView;
  /** False for a paused Bot, which is listed after the active ones. */
  readonly active: boolean;
}

/**
 * The workspaces that have a Bot: active ones first, then by host and workspace name.
 * `botOf` answers `null` for a workspace without a Bot and `undefined` while unknown.
 */
export function buildBotDirectoryRows(
  workspaces: readonly BotDirectoryWorkspace[],
  botOf: (workspace: BotDirectoryWorkspace) => BotView | null | undefined,
): BotDirectoryRow[] {
  const rows: BotDirectoryRow[] = [];
  for (const workspace of workspaces) {
    const bot = botOf(workspace);
    if (!bot || bot.state.kind === "retired") continue;
    rows.push({ ...workspace, bot, active: bot.state.kind === "active" });
  }
  return rows.sort(
    (left, right) =>
      Number(right.active) - Number(left.active) ||
      left.serverName.localeCompare(right.serverName) ||
      left.name.localeCompare(right.name) ||
      left.workspaceId.localeCompare(right.workspaceId),
  );
}
