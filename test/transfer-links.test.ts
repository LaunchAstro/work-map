// SPDX-License-Identifier: AGPL-3.0-only
// #3441: a transfer moves ticket ownership; it must not drop the source's open prerequisites or
// re-place PRs written against the source.
import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { buildTicketProgress } from '../src/core/ticket-progress.ts';
import { buildWork } from '../src/core/work.ts';
import { readProject } from '../src/readers/project.ts';

const demo = readProject('examples/demo/roadmap/project.json').project;
const project = {
  ...demo,
  productRepo: 'demo/app',
  roadmapRepo: 'demo/plan',
  repos: ['demo/app', 'demo/plan'],
  dependencies: [],
  progress: {
    basis: 'ticket-count' as const,
    repositories: { 'demo/app': 'one', 'demo/plan': 'one' },
  },
};
const at = '2026-01-01T00:00:00.000Z';
const url = (key: string) => 'https://github.com/' + key.replace('#', '/issues/');
const issue = (key: string, opts: { state?: string; on?: string[]; body?: string } = {}) => ({
  key,
  nodeId: key,
  state: opts.state ?? 'OPEN',
  title: key,
  body: opts.body ?? '',
  url: url(key),
  labels: [],
  parent: null,
  blockedBy: (opts.on ?? []).map((k) => ({ key: k, title: k, url: url(k), state: 'OPEN' })),
  contextComplete: true,
  updatedAt: at,
});
const nodes = ['one', 'two', 'three'].map((id) => ({
  id,
  units: [],
  coded: { pct: 0 },
  on: { pct: 0 },
  estimate: { pct: 0 },
  sinceAudit: { merged: 0 },
})) as never[];
const plan = { units: {}, tickets: {}, unitIssues: {} };
// Plan tickets: p1 waits on p2 (both transfer), p1 waits on p3 (p3 stays), p1 waits on p4 (closed),
// p1 waits on a1, its own owner, and p1 waits on p6 whose owner a1 already names.
const issues = {
  'demo/plan#1': issue('demo/plan#1', {
    on: ['demo/plan#2', 'demo/plan#3', 'demo/plan#4', 'demo/app#1', 'demo/plan#6'],
  }),
  'demo/plan#2': issue('demo/plan#2'),
  'demo/plan#3': issue('demo/plan#3'),
  'demo/plan#4': { ...issue('demo/plan#4'), state: 'CLOSED' },
  'demo/plan#6': issue('demo/plan#6'),
  // a1 names p6 and its owner a6 (one identity); a2 names only p6, which now means a6.
  'demo/app#1': issue('demo/app#1', { on: ['demo/plan#6', 'demo/app#6'] }),
  'demo/app#2': issue('demo/app#2', { on: ['demo/plan#6'] }),
  'demo/app#6': issue('demo/app#6'),
};
const maps = {
  'demo/plan#1': 'one',
  'demo/plan#2': 'two',
  'demo/plan#3': 'three',
  'demo/plan#6': 'one',
  'demo/app#1': 'one',
  'demo/app#2': 'two',
  'demo/app#6': 'one',
};
const transfers = new Map([
  ['demo/plan#1', 'demo/app#1'],
  ['demo/plan#2', 'demo/app#2'],
  ['demo/plan#6', 'demo/app#6'],
]);
const census = { project, nodes, maps, plan, issues, at, complete: true, error: null };
const inventory = buildTicketProgress(census as never)!;
const historical = new Set(transfers.keys());
const reduced = buildTicketProgress({ ...census, historical } as never)!;
const pr = (n: number, body: string) => ({
  key: `demo/app#${100 + n}`,
  number: 100 + n,
  title: 'Change',
  body,
  url: `https://github.com/demo/app/pull/${100 + n}`,
  headRefName: 'change',
  issueKeys: [],
  state: 'MERGED' as const,
});
const work = (opts: object) =>
  buildWork({
    project,
    plan,
    nodes,
    issues,
    maps,
    prs: [],
    trackedMergedPrs: [pr(1, 'Refs: demo/plan#2, demo/plan#3.')],
    at,
    complete: true,
    error: null,
    ...opts,
  } as never);

it('carries an open transferred prerequisite to both active owners, once, with its origin', () => {
  const view = work({ ticketProgress: reduced, historical, transfers, prInventory: inventory });
  const one = view.byNode['one']!.blockers.filter((b) => b.ticket === 'demo/app#1');
  assert.deepEqual(one.map((b) => [b.key, b.origin ?? null]).toSorted(), [
    ['demo/app#2', 'demo/plan#1 waits on demo/plan#2'],
    ['demo/app#6', null],
    ['demo/plan#3', 'demo/plan#1 waits on demo/plan#3'],
  ]);
  const two = view.byNode['two']!.blockers;
  assert.deepEqual(
    two.map((b) => [b.ticket, b.key, b.section, b.origin ?? null]),
    [['demo/app#2', 'demo/app#6', 'one', 'demo/app#2 waits on demo/plan#6']],
  );
  const wires = view.wires.map((w) => `${w.from[0]}>${w.to[0]}`).toSorted();
  assert.deepEqual(wires, ['one>two', 'three>one', 'two>one']);
});

it('drops nothing when no transfer resolves, and adds nothing without one', () => {
  const plain = work({ ticketProgress: reduced, historical });
  assert.deepEqual(
    plain.byNode['one']!.blockers.map((b) => b.key),
    ['demo/plan#6', 'demo/app#6'],
  );
});

const where = (v: ReturnType<typeof work>) =>
  Object.entries(v.byNode)
    .filter(([, n]) => n.review.prs.some((p) => p.key === 'demo/app#101'))
    .map(([id]) => id);

it('keeps PRs on the section their named ticket held before transfer', () => {
  const before = work({ ticketProgress: inventory });
  const lost = work({ ticketProgress: reduced, historical, transfers });
  const kept = work({ ticketProgress: reduced, historical, transfers, prInventory: inventory });
  assert.deepEqual(where(before), ['two']);
  assert.deepEqual(where(lost), ['three']);
  assert.deepEqual(where(kept), ['two']);
});
