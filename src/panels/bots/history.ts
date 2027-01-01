// A conversation's turns (the original's `bots/queries.ts`): pending receipts are read again, new
// inputs only after the cached sequence.

import type { BotPort } from "./port";
import type { BotTurn } from "./types";

export const isTurnPending = (turn: BotTurn) =>
  turn.status === "queued" || turn.status === "sending" || turn.status === "running" || turn.status === "needs_approval";

export function mergeTurns(...lists: readonly (readonly BotTurn[])[]): BotTurn[] {
  const merged = new Map<string, BotTurn>();
  for (const turns of lists) for (const turn of turns) merged.set(turn.id, turn);
  return [...merged.values()].sort((left, right) => left.sequence - right.sequence);
}

export async function fetchHistory(
  port: Pick<BotPort, "history" | "turn">,
  ws: string,
  conversationId: string,
  cached: readonly BotTurn[] = [],
): Promise<BotTurn[]> {
  const pending = await Promise.all(cached.filter(isTurnPending).map((turn) => port.turn(ws, turn.id)));
  let turns = mergeTurns(cached, pending);
  let afterSequence = cached.reduce((last, turn) => Math.max(last, turn.sequence), 0);
  for (;;) {
    const page = await port.history(ws, conversationId, afterSequence);
    turns = mergeTurns(turns, page.turns);
    if (page.turns.length < 50 || page.nextSequence === null || page.nextSequence <= afterSequence) break;
    afterSequence = page.nextSequence;
  }
  return turns;
}
