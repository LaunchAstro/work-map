// SPDX-License-Identifier: AGPL-3.0-only
import type { Snapshot } from '../core/contract.ts';
import { selectedTicketCounts, ticketProgressCurrent } from '../core/ticket-progress.ts';
import { featureCounts } from './feature-counts.ts';

export type FeatureSummary = (ReturnType<typeof featureCounts> & { merged: string | null }) | null;

function mergedContext(snapshot: Snapshot, ids: readonly string[] | null): string | null {
  const work = snapshot.work;
  if (!work?.complete || work.error) return null;
  const repo = snapshot.sources.github?.repo.toLowerCase();
  const scope = ids ?? snapshot.stages.flatMap((stage) => stage.nodes.map((node) => node.id));
  if (!scope.length) return null;
  const keys = new Set<string>();
  for (const id of scope) {
    const review = work.byNode[id]?.review;
    if (!review?.complete) return null;
    for (const pr of review.prs) {
      if (pr.state !== 'MERGED') continue;
      const key = pr.key.toLowerCase();
      if (!/^[a-z0-9-]+\/[a-z0-9._-]+#[1-9]\d*$/.test(key)) return null;
      if (!repo || key.startsWith(repo + '#')) keys.add(key);
    }
  }
  if (!keys.size) return null;
  return `${keys.size} ${keys.size === 1 ? 'PR' : 'PRs'} merged`;
}

export function featureSummary(
  snapshot: Snapshot,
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
  const result = featureCounts(counts, bugs, classification);
  return {
    ...result,
    merged: result.unknown || !result.completed ? mergedContext(snapshot, ids) : null,
  };
}

/** Whether the tickets not sorted yet are few enough that the bar still tells the truth: one in ten. */
export const featuresCountable = (c: FeatureSummary): boolean =>
  !!c && c.total > 0 && c.unknown * 10 <= c.total;

/**
 * What a card says on its face: the count, and only what would make it misleading. The tickets not sorted
 * yet show once they are more than one in ten, and merged PRs where no feature is done; `featureWords` has all.
 */
export function featureFace(c: FeatureSummary): string {
  if (!c) return featureWords(c);
  return [
    c.total ? `${c.completed} of ${c.total} done` : c.unknown ? null : 'None planned',
    c.unknown && !featuresCountable(c) ? `+ ${c.unknown} not sorted yet` : null,
    c.completed ? null : c.merged,
  ]
    .filter(Boolean)
    .join('\n');
}

export function featureWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  const tickets = c.unknown === 1 ? 'ticket' : 'tickets';
  const unsorted =
    c.unknown === 0
      ? null
      : c.unknownCompleted === c.unknown
        ? `+ ${c.unknown} closed ${tickets} not sorted yet`
        : `+ ${c.unknown} ${tickets} not sorted yet${c.unknownCompleted ? `, ${c.unknownCompleted} closed` : ''}`;
  const done = c.total ? `${c.completed} of ${c.total} done` : c.unknown ? null : 'None planned';
  return [done, unsorted, c.merged].filter(Boolean).join('\n');
}

export function bugWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  const words = [
    c.major ? `${c.major} major` : null,
    c.minor ? `${c.minor} minor` : null,
    c.unclassified ? `${c.unclassified} not graded yet` : null,
  ].filter(Boolean);
  return words.length ? words.join(' · ') : 'None';
}
