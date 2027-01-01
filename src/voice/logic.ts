/** `MM:SS`; minutes keep counting past an hour. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

export const METER_BARS = 24;

export function pushLevel(history: readonly number[] | undefined, level: number): number[] {
  const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const base = history ?? new Array<number>(METER_BARS).fill(0);
  return [...base.slice(1), clamped];
}
