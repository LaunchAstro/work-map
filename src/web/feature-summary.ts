// SPDX-License-Identifier: AGPL-3.0-only
import type { Snapshot } from '../core/contract.ts';
import { selectedTicketCounts, ticketProgressCurrent } from '../core/ticket-progress.ts';
import { featureCounts } from './feature-counts.ts';

export type FeatureSummary = ReturnType<typeof featureCounts> | null;

export function featureSummary(
  snapshot: Pick<Snapshot, 'ticketProgress' | 'ticketClassification' | 'work'>,
  sections: readonly string[] | null,
  now: number,
  failed: boolean,
): FeatureSummary {
  const { ticketProgress: p, ticketClassification: classification, work } = snapshot;
  if (
    !p ||
    !classification ||
    !ticketProgressCurrent(p, now, failed) ||
    !p.at ||
    (work?.lastFailure && Date.parse(work.lastFailure.at) > Date.parse(p.at)) ||
    p.pendingSections?.some((id) => !sections || sections.includes(id)) ||
    sections?.some((id) => !p.byNode[id] || (p.bugs && !p.bugs.byNode[id]))
  )
    return null;
  const ids = sections && [...new Set(sections)];
  const counts = ids ? selectedTicketCounts(p, ids) : p.totals;
  const bugs = ids && p.bugs ? selectedTicketCounts(p, ids, 'bugs') : p.bugs?.totals;
  return featureCounts(counts, bugs, classification);
}

export function featureWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  const pct = c.total
    ? Math.min(c.completed === c.total ? 100 : 99, Math.round((100 * c.completed) / c.total))
    : 0;
  const done = c.total
    ? `${c.completed}/${c.total} classified · ${pct}%`
    : c.unknown
      ? 'None classified'
      : 'No features';
  return c.unknown ? `${done} · ${c.unknown} untyped` : done;
}

export function bugWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  return `Major ${c.major} · Minor ${c.minor}${c.unclassified ? ' · Unclassified ' + c.unclassified : ''}`;
}
