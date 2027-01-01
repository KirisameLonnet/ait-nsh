import { describe, expect, test } from "nsh/test";

import { buildBotDirectoryRows } from "./directory";
import type { BotState, BotView } from "./types";

const workspace = (workspaceId: string, serverName: string) => ({
  serverId: serverName,
  serverName,
  workspaceId,
  name: workspaceId,
  projectName: "p",
});
const bot = (state: BotState) => ({ state }) as BotView;

describe("the Bots page rows", () => {
  test("lists workspaces that have a Bot, active first, then by host and name", () => {
    const states: Record<string, BotView | null | undefined> = {
      paused: bot({ kind: "paused", reason: "user" }),
      b: bot({ kind: "active" }),
      a: bot({ kind: "active" }),
      gone: bot({ kind: "retired", at: "" }),
      none: null,
      unknown: undefined,
    };
    const rows = buildBotDirectoryRows(
      Object.keys(states).map((id) => workspace(id, id === "a" ? "z-host" : "a-host")),
      (one) => states[one.workspaceId],
    );
    expect(rows.map((row) => [row.workspaceId, row.active])).toEqual([
      ["b", true],
      ["a", true],
      ["paused", false],
    ]);
  });
});
