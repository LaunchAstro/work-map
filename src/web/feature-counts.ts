import { closedAside } from '../core/absorption.ts';
import type { TicketClassification } from '../core/contract.ts';
import type { TicketCounts } from '../core/ticket-progress.ts';

export interface FeatureCounts {
  completed: number;
  total: number;
  major: number;
  minor: number;
  unclassified: number;
  unknown: number;
  unknownCompleted: number;
  /** Not sorted yet and still open: work left whose kind nobody has said. */
  unknownOpen: number;
  /** Open tickets that are neither a feature nor a bug. */
  otherOpen: number;
}

/** Count distinct issues in the caller's scope. Neither inherited closures nor estimates earn credit. */
export function featureCounts(
  counts: TicketCounts | null | undefined,
  bugs: TicketCounts | null | undefined,
  classification?: TicketClassification | null,
): FeatureCounts {
  const result = {
    completed: 0,
    total: 0,
    major: 0,
    minor: 0,
    unclassified: 0,
    unknown: 0,
    unknownCompleted: 0,
    unknownOpen: 0,
    otherOpen: 0,
  };
  const seen = new Set<string>();
  for (const ticket of bugs?.tickets ?? []) {
    const key = ticket.key.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (ticket.state !== 'OPEN') continue;
    const kind = classification?.[ticket.key];
    if (kind === 'major' || kind === 'minor') result[kind]++;
    else result.unclassified++;
  }
  for (const ticket of counts?.tickets ?? []) {
    const key = ticket.key.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (ticket.follows || ticket.absorbedInto || closedAside(ticket.state, ticket.stateReason))
      continue;
    const kind = classification?.[ticket.key];
    if (kind === 'other' && ticket.state === 'OPEN') result.otherOpen++;
    if (kind === 'other' || kind === 'bug' || kind === 'major' || kind === 'minor') continue;
    const done = ticket.state === 'CLOSED' && ticket.stateReason === 'COMPLETED';
    if (kind !== 'feature' || (!done && ticket.state !== 'OPEN')) {
      result.unknown++;
      if (done) result.unknownCompleted++;
      if (ticket.state === 'OPEN') result.unknownOpen++;
      continue;
    }
    result.total++;
    if (done) result.completed++;
  }
  return result;
}
