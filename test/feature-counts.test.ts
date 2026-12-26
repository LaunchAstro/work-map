import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { classifyTickets } from '../src/core/ticket-classification.ts';
import { buildTicketProgress, ticketCounts } from '../src/core/ticket-progress.ts';
import type { WorkIssue } from '../src/core/work.ts';
import type { Project } from '../src/readers/project.ts';
import { featureCounts } from '../src/web/feature-counts.ts';

const demo: Project = JSON.parse(
  readFileSync(new URL('../examples/demo/roadmap/project.json', import.meta.url), 'utf8'),
);
const repo = demo.productRepo;
const project: Project = {
  ...demo,
  progress: {
    basis: 'ticket-count',
    repositories: { [repo]: 'build' },
    bugLabels: ['fault', 'risk:*'],
    skipLabels: ['question'],
    majorBugLabels: ['risk:high'],
    minorBugLabels: ['risk:low'],
    otherLabels: ['maintenance:*'],
    featureLabels: ['deliver:*'],
    featureUnits: ['U1'],
    unitAudit: { file: 'units.json', unitPattern: '^(U[0-9]+):' },
  },
};
const key = (id: number) => repo + '#' + id;
const issue = (id: number, labels: string[], extra: Partial<WorkIssue> = {}): WorkIssue => ({
  key: key(id),
  title: 'New capability',
  url: 'https://github.com/' + repo + '/issues/' + id,
  body: '',
  state: 'OPEN',
  parent: null,
  contextComplete: true,
  labels,
  blockedBy: [],
  ...extra,
});
const done = { state: 'CLOSED', stateReason: 'COMPLETED' };
function sample(...rows: WorkIssue[]) {
  const issues = Object.fromEntries(rows.map((item) => [item.key, item]));
  const progress = buildTicketProgress({
    project,
    plan: { units: {}, tickets: {}, unitIssues: {} },
    nodes: [{ id: 'build', units: [] }],
    maps: {},
    issues,
    complete: true,
    at: '2026-10-01T00:00:00Z',
    error: null,
  })!;
  return { issues, progress };
}

it('counts direct feature closures once, excluding dropped links, chores and questions', () => {
  const feature = ['deliver:search'];
  const { issues, progress } = sample(
    issue(1, feature, done),
    issue(2, feature),
    issue(3, feature, { state: 'CLOSED', stateReason: 'DUPLICATE', absorbedInto: key(1) }),
    issue(4, feature, { state: 'CLOSED', stateReason: 'NOT_PLANNED' }),
    issue(5, ['maintenance:daily']),
    issue(6, ['question', ...feature]),
    issue(7, ['ready']),
    issue(8, feature, { contextComplete: false }),
    issue(9, feature, { state: 'CLOSED', stateReason: null }),
  );
  const classes = classifyTickets(progress, issues, project);
  expect(classes[key(6)]).toBeUndefined();
  const counts = progress.totals;
  const doubled = { ...counts, tickets: [...counts.tickets, ...counts.tickets] };
  expect(featureCounts(doubled, null, classes)).toEqual({
    completed: 1,
    total: 2,
    major: 0,
    minor: 0,
    unclassified: 0,
    unknown: 3,
    unknownCompleted: 0,
    unknownOpen: 2,
    otherOpen: 1,
  });
});

it('counts only open bugs and never guesses severity from a partial or conflicting label set', () => {
  const { issues, progress } = sample(
    issue(1, ['risk:high', 'deliver:one']),
    issue(2, ['risk:low']),
    issue(3, ['fault']),
    issue(4, ['risk:high', 'risk:low']),
    issue(5, ['risk:low'], done),
    issue(6, ['risk:high'], { contextComplete: false }),
  );
  const types = classifyTickets(progress, issues, project);
  expect(featureCounts(progress.totals, progress.bugs?.totals, types)).toEqual({
    completed: 0,
    total: 0,
    major: 1,
    minor: 1,
    unclassified: 3,
    unknown: 0,
    unknownCompleted: 0,
    unknownOpen: 0,
    otherOpen: 0,
  });
  expect(featureCounts(undefined, progress.bugs?.totals, null).unclassified).toBe(5);
});

it('requires direct, audited, opted-in unit evidence and ignores build estimates', () => {
  const { issues, progress } = sample(
    issue(1, [], { title: 'U1: Search' }),
    issue(2, [], { title: 'U2: Other' }),
    issue(3, [], { title: 'U1: Unverified' }),
    issue(4, [demo.ticketConventions.mapLabel], { title: 'U1: Plan' }),
  );
  const rows = progress.totals.tickets.map((ticket) => ({
    ...ticket,
    share: {
      unit: ticket.title.slice(0, 2),
      weight: 40,
      built: 1,
      live: 1,
      at: null,
      by: ticket.key === key(3) ? null : ('audit' as const),
    },
  }));
  const totals = ticketCounts(rows, true);
  const types = classifyTickets({ ...progress, totals }, issues, project);
  expect(featureCounts(totals, undefined, types)).toMatchObject({ completed: 0, total: 1 });
  expect(featureCounts(totals, undefined).unknown).toBe(4);
});

it('uses reviewed issue keys only for eligible direct work, retaining all exclusions', () => {
  const { issues, progress } = sample(
    issue(1, [], done),
    issue(2, []),
    issue(3, ['risk:high']),
    issue(4, ['maintenance:daily']),
    issue(5, [], { state: 'CLOSED', stateReason: 'DUPLICATE', absorbedInto: key(1) }),
    issue(6, []),
    issue(7, [], { parent: key(6) }),
    issue(8, [], { contextComplete: false }),
  );
  if (project.progress?.basis !== 'ticket-count') throw new Error('Ticket project required');
  const featureIssues = [1, 2, 3, 4, 5, 6, 8].map(key);
  const classes = classifyTickets(progress, issues, {
    ...project,
    progress: { ...project.progress, featureIssues },
  });
  expect(classes[key(1)]).toBe('feature');
  expect(classes[key(5)]).not.toBe('feature');
  expect(classes[key(6)]).toBe('other');
  expect(featureCounts(progress.totals, progress.bugs?.totals, classes)).toEqual({
    completed: 1,
    total: 2,
    major: 1,
    minor: 0,
    unclassified: 0,
    unknown: 2,
    unknownCompleted: 0,
    unknownOpen: 2,
    otherOpen: 2,
  });
});

it('counts each untyped direct completion once, excluding parents, bugs, asides and unresolved closures', () => {
  const { issues, progress } = sample(
    issue(1, [], done),
    issue(2, [], done),
    issue(3, [], { parent: key(2) }),
    issue(4, ['fault'], done),
    issue(5, [], { state: 'CLOSED', stateReason: 'DUPLICATE', absorbedInto: key(1) }),
    issue(6, [], { state: 'CLOSED', stateReason: null }),
    issue(7, ['maintenance:daily'], done),
    issue(8, [], { state: 'CLOSED', stateReason: 'NOT_PLANNED' }),
  );
  const types = classifyTickets(progress, issues, project);
  const totals = {
    ...progress.totals,
    tickets: [...progress.totals.tickets, ...progress.totals.tickets],
  };
  expect(featureCounts(totals, progress.bugs?.totals, types)).toMatchObject({
    completed: 0,
    total: 0,
    unknown: 3,
    unknownCompleted: 1,
  });
});

it('types tickets from private key lists, lets an explicit label win and never guesses a new ticket', () => {
  if (project.progress?.basis !== 'ticket-count') throw new Error('Ticket project required');
  const typed: Project = {
    ...project,
    progress: {
      ...project.progress,
      featureIssues: [1, 2].map(key),
      bugIssues: [3].map(key),
      majorBugIssues: [4, 9].map(key),
      minorBugIssues: [5, 10].map(key),
      otherIssues: [6, 7].map(key),
    },
  };
  const issues = Object.fromEntries(
    [
      issue(1, [], done),
      issue(2, []),
      issue(3, []),
      issue(4, []),
      issue(5, ['risk:high']),
      issue(6, []),
      issue(7, ['deliver:x']),
      issue(8, []),
      issue(9, ['deliver:y']),
      issue(10, ['fault']),
    ].map((item) => [item.key, item]),
  );
  const progress = buildTicketProgress({
    project: typed,
    plan: { units: {}, tickets: {}, unitIssues: {} },
    nodes: [{ id: 'build', units: [] }],
    maps: {},
    issues,
    complete: true,
    at: '2026-10-01T00:00:00Z',
    error: null,
  })!;
  const bugKeys = progress.bugs?.totals.tickets.map((t) => t.key).toSorted();
  expect(bugKeys).toEqual([3, 4, 5, 10].map(key).toSorted());
  expect(progress.totals.tickets.map((t) => t.key)).not.toContain(key(3));
  const classes = classifyTickets(progress, issues, typed);
  expect(classes).toMatchObject({
    [key(1)]: 'feature',
    [key(3)]: 'bug',
    [key(4)]: 'major',
    [key(5)]: 'major',
    [key(6)]: 'other',
    [key(7)]: 'feature',
    [key(8)]: 'unknown',
    [key(9)]: 'feature',
    [key(10)]: 'minor',
  });
  expect(featureCounts(progress.totals, progress.bugs?.totals, classes)).toEqual({
    completed: 1,
    total: 4,
    major: 2,
    minor: 1,
    unclassified: 1,
    unknown: 1,
    unknownCompleted: 0,
    unknownOpen: 1,
    otherOpen: 1,
  });
});
