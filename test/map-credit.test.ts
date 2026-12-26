// SPDX-License-Identifier: AGPL-3.0-only
import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { buildTicketProgress, currentTicketProgress } from '../src/core/ticket-progress.ts';
import { readProject } from '../src/readers/project.ts';
import { emptyWorkCache, refreshWork } from '../src/readers/work-github.ts';

import { resolveTransfers, type Transfer } from '../src/core/outcomes.ts';

const demo = readProject('examples/demo/roadmap/project.json').project;
const project = {
  ...demo,
  productRepo: 'demo/app',
  roadmapRepo: 'demo/plan',
  repos: ['demo/app', 'demo/plan'],
  progress: {
    basis: 'ticket-count' as const,
    repositories: { 'demo/app': 'one', 'demo/plan': 'two' },
    bugLabels: ['bug'],
  },
};
const at = '2026-01-01T00:00:00.000Z';
const issue = (key: string, nodeId: string) => ({
  key,
  nodeId,
  state: 'OPEN',
  title: 'Feature',
  body: '',
  url: 'https://github.com/' + key.replace('#', '/issues/'),
  labels: ['bug', 'severity:minor'],
  parent: null,
  blockedBy: [],
  contextComplete: true,
  updatedAt: at,
});
const app = issue('demo/app#1', 'app');
const plan = issue('demo/plan#1', 'plan');
const input = {
  project,
  nodes: [
    { id: 'one', units: [] },
    { id: 'two', units: [] },
  ],
  maps: {},
  plan: { units: {}, tickets: {}, unitIssues: {} },
  issues: { [app.key]: app, [plan.key]: plan },
  at,
  complete: true,
  error: null,
};
it('only opted-in, fully read bug cards carry labels through the snapshot check', () => {
  const card = (opts: object) =>
    currentTicketProgress(buildTicketProgress({ ...input, ...opts }))?.bugs?.byNode['one']
      ?.tickets[0];
  assert.equal(Object.hasOwn(card({})!, 'labels'), false);
  assert.deepEqual(card({ historical: new Set([plan.key]) })?.labels, app.labels);
  assert.equal(
    card({ historical: new Set(), issues: { [app.key]: { ...app, contextComplete: false } } })
      ?.labels,
    undefined,
  );
});

it('holds a chain reaching a historical source without losing the original pointer', () => {
  const child = {
    ...issue('demo/app#3', 'child'),
    labels: [],
    state: 'CLOSED',
    stateReason: 'NOT_PLANNED',
    absorbedInto: plan.key,
  };
  const p = currentTicketProgress(
    buildTicketProgress({
      ...input,
      issues: {
        ...input.issues,
        [app.key]: { ...app, state: 'CLOSED', stateReason: 'COMPLETED' },
        [child.key]: child,
      },
      historical: new Set([plan.key]),
    }),
  );
  assert(p);
  assert(p.pendingSections?.includes('one'));
  assert.equal(p.byNode['one']?.pct, null);
  assert.equal(p.totals.tickets[0]?.absorbedInto, plan.key);
});

const pair: Transfer = {
  source: plan.key,
  sourceId: 'plan',
  target: app.key,
  targetId: 'app',
  section: 'one',
  closed: false,
};
const transfers = (pairs = [pair], issues: Record<string, typeof plan> = input.issues) =>
  resolveTransfers(pairs, project, issues, buildTicketProgress({ ...input, issues })!);
it('keeps one owner across areas, without guessing after reuse or reopening', () => {
  const { historical } = transfers();
  const p = buildTicketProgress({ ...input, historical })!;
  assert.equal(p.bugs?.totals.total, 1);
  assert.equal(p.bugs?.byNode['one']?.total, 1);
  assert.equal(p.bugs?.byNode['two']?.total, 0);
  for (const change of [
    { state: 'CLOSED' },
    { nodeId: 'other' },
    { stateReason: 'REOPENED' },
    { url: 'https://github.com/demo/app/pull/1' },
  ]) {
    const result = transfers([pair], { ...input.issues, [app.key]: { ...app, ...change } });
    assert.equal(result.historical.size, 0);
    assert.equal(result.unresolved.length, 1);
  }
  assert.equal(transfers([pair, pair]).historical.size, 0);
  assert.equal(transfers([pair], { [plan.key]: plan }).historical.size, 0);
  assert.equal(transfers([{ ...pair, closed: true }]).historical.size, 0);
  assert.equal(
    transfers([{ ...pair, closed: true }], {
      ...input.issues,
      [app.key]: { ...app, state: 'CLOSED' },
    }).historical.size,
    1,
  );
});
it('rechecks identity on quiet sync, preserves same-number PRs and retains a failed checkpoint', async () => {
  const pageInfo = { hasNextPage: false, endCursor: null };
  const rateLimit = { remaining: 4900 };
  const read = (cache = emptyWorkCache(project.id), id = 'app', fail = false) =>
    refreshWork({
      cache,
      project,
      scope: 'changed',
      now: new Date(at),
      verifyTransfers: true,
      run: async (args) => {
        const query = args.join(' ');
        if (query.includes('rate_limit'))
          return JSON.stringify({ resources: { core: rateLimit, graphql: rateLimit } });
        const name = query.includes('name=app') ? 'app' : 'plan';
        const item = name === 'app' ? app : plan;
        if (fail && query.includes('pullRequests(')) throw new Error('stop after census');
        const empty = { nodes: [], totalCount: 0 };
        const page = (nodes: unknown[]) => ({ pageInfo, nodes });
        if (query.includes('search('))
          return JSON.stringify({ data: { rateLimit, search: { issueCount: 0, ...page([]) } } });
        const record = {
          ...item,
          number: 1,
          id: name === 'app' ? id : 'plan',
          repository: { nameWithOwner: 'demo/' + name },
          labels: empty,
          blockedBy: empty,
        };
        const change = {
          number: 1,
          title: 'Change',
          body: null,
          url: 'https://github.com/demo/app/pull/1',
          headRefName: 'x',
          closingIssuesReferences: empty,
        };
        const repository = query.includes('issues(')
          ? { issues: page([record]) }
          : { pullRequests: page(query.includes('states:OPEN') && name === 'app' ? [change] : []) };
        return JSON.stringify({ data: { rateLimit, repository } });
      },
    });
  const first = await read();
  assert.equal(first.error, null);
  assert.equal(first.issues[app.key]?.nodeId, 'app');
  const changed = await read(first, 'replacement');
  const cold = await read(undefined, 'replacement');
  assert.equal(changed.lastScope?.scope, 'changed');
  assert(changed.lastScope?.reread.includes(project.roadmapRepo));
  assert.equal(changed.issues[app.key]?.nodeId, 'replacement');
  assert.deepEqual(changed.issues, cold.issues);
  assert.equal(changed.prs[0]?.key, app.key);
  assert.deepEqual(changed.prs, cold.prs);
  const failed = await read({ ...first, allReadAt: 'invalid' }, 'replacement', true);
  assert.ok(failed.lastFailure);
  assert.deepEqual(failed.issues, first.issues);
  assert.deepEqual(failed.issueCensus, first.issueCensus);
});
