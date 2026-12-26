// SPDX-License-Identifier: AGPL-3.0-only
import type { Snapshot } from '../core/contract.ts';
import { selectedTicketCounts, ticketProgressCurrent } from '../core/ticket-progress.ts';
import { featureCounts } from './feature-counts.ts';

export type FeatureSummary =
  | (ReturnType<typeof featureCounts> & {
      /** Merged PRs of the scope, or null when they were not all read. */
      merged: number | null;
      /** Whether any PR, open or merged and in any repository, stands here; null when not all were read. */
      touched: boolean | null;
    })
  | null;

function mergedPrs(snapshot: Snapshot, ids: readonly string[] | null): number | null {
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
  return keys.size;
}

/** Whether work has begun on any section of the scope, whatever the PR's state or repository. */
function anyPr(snapshot: Snapshot, ids: readonly string[] | null): boolean | null {
  const work = snapshot.work;
  if (!work) return null;
  const scope = ids ?? snapshot.stages.flatMap((stage) => stage.nodes.map((node) => node.id));
  const reviews = scope.map((id) => work.byNode[id]?.review);
  if (reviews.some((review) => review?.prs.length)) return true;
  const read = work.complete && !work.error && reviews.every((review) => review?.complete);
  return read && scope.length ? false : null;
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
    merged: mergedPrs(snapshot, ids),
    touched: anyPr(snapshot, ids),
  };
}

const count = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`;

/**
 * Whether the count can be drawn as a bar. Tickets not sorted yet may be features too; once they are more
 * than half as many as the known ones, a bar would hide more than it shows.
 */
export const featuresCountable = (c: FeatureSummary): boolean =>
  !!c && c.total > 0 && c.unknown * 2 <= c.total;

/** Where this part of the build stands, in one line a reader needs no key for. */
export function statusWords(c: FeatureSummary): string {
  if (!c) return 'Not read yet';
  const left = c.total - c.completed;
  const fixing = c.major + c.minor + c.unclassified + c.otherOpen;
  if (left) {
    if (!c.completed && c.touched === false) return 'Not started';
    return `${count(left, 'feature')} left to build`;
  }
  if (c.unknownOpen) return `${count(c.unknownOpen, 'ticket')} to sort before we know`;
  const built = c.total
    ? 'All features built'
    : c.merged
      ? 'No features left to build'
      : 'No features on the list';
  return fixing ? `${built}, fixes left` : built;
}

/** What a card says of its features beside the bar. */
export function featureFace(c: FeatureSummary): string {
  if (!c) return featureWords(c);
  return [
    c.total ? `${c.completed} of ${c.total} built` : 'None listed',
    c.unknownOpen ? `+ ${c.unknownOpen} open, not sorted yet` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Everything behind the features line, for the hover and the copied brief. */
export function featureWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  return [
    c.total ? `${c.completed} of ${c.total} built` : 'None listed',
    c.unknown
      ? `${count(c.unknown, 'ticket')} not sorted yet, ${c.unknownCompleted} of them closed: no label says whether it is a feature, a bug or something else`
      : null,
    c.merged === null ? null : `${count(c.merged, 'PR')} merged`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function bugWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  const open = c.major + c.minor + c.unclassified;
  if (!open) return 'None';
  return [
    `${open} to fix`,
    c.major ? `${c.major} major` : null,
    c.unclassified ? `${c.unclassified} not graded` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}
