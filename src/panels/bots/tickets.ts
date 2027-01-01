// The original's `bots/tickets.ts`.

import { copy } from "./copy";

const CLOSED_STATUSES: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);

/** Whether only the Bot or the owner can bring the ticket back; a later host's status is not. */
export function isTicketClosed(status: string): boolean {
  return CLOSED_STATUSES.has(status);
}

function rank(status: string): number {
  if (status === "waiting") return 0;
  return isTicketClosed(status) ? 2 : 1;
}

/**
 * Tickets waiting on the user first, then the other open ones, then closed ones. Within each group
 * the host's order stays: most recently changed open tickets, most recently closed ones.
 */
export function orderTickets<T extends { status: string }>(tickets: readonly T[]): T[] {
  return tickets
    .map((ticket, index) => ({ ticket, index }))
    .sort(
      (left, right) =>
        rank(left.ticket.status) - rank(right.ticket.status) || left.index - right.index,
    )
    .map((entry) => entry.ticket);
}

/** How many tickets are open, and how many of those wait on the user. */
export function countOpenTickets(tickets: readonly { status: string }[]): {
  open: number;
  waiting: number;
} {
  const open = tickets.filter((ticket) => !isTicketClosed(ticket.status));
  return {
    open: open.length,
    waiting: open.filter((ticket) => ticket.status === "waiting").length,
  };
}

const table = <T extends Record<string, string>>(labels: T, value: string): string =>
  (Object.hasOwn(labels, value) ? labels[value as keyof T] : labels.other) as string;

/** A later host's status, reason, source or kind reads generically. */
export const ticketStatusLabel = (status: string) => table(copy.tickets.status, status);
export const ticketWaitingLabel = (reason: string | undefined) => table(copy.tickets.waiting, reason ?? "");
export const reportSourceLabel = (source: string) => table(copy.tickets.source, source);
export const reportKindLabel = (kind: string) => table(copy.tickets.report, kind);
export const pullStateLabel = (state: string) => table(copy.tickets.pullState, state);
