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
  return `${keys.size} merged ${keys.size === 1 ? 'PR' : 'PRs'} (${repo ? 'product' : 'mapped'})`;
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

export function featureWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  if (c.unknown) {
    const known = c.total
      ? `${c.completed} completed · ${c.total - c.completed} open`
      : 'Feature count pending';
    return [
      known,
      'Classification incomplete',
      `${c.unknown} untyped · ${c.unknownCompleted} already closed`,
      c.merged,
    ]
      .filter(Boolean)
      .join('\n');
  }
  const history = c.merged ? '\n' + c.merged : '';
  if (!c.total) return 'No features' + history;
  const pct = Math.min(
    c.completed === c.total ? 100 : 99,
    Math.round((100 * c.completed) / c.total),
  );
  return `${c.completed}/${c.total} classified · ${pct}%` + history;
}

export function bugWords(c: FeatureSummary): string {
  if (!c) return 'Pending · check ticket data';
  return `Major ${c.major} · Minor ${c.minor}${c.unclassified ? ' · Unclassified ' + c.unclassified : ''}`;
}
