import { describe, expect, it } from 'vitest';
import { buildTicketProgress } from '../src/core/ticket-progress.ts';
import { classifyTickets } from '../src/core/ticket-classification.ts';
import type { WorkIssue } from '../src/core/work.ts';
import type { Project } from '../src/readers/project.ts';

// code-factory#44: a ticket's own `area: <section>` label places it, and its `type:` and `severity:`
// labels type it, so a Sync with no private placements or type lists rebuilds the same map.
type Progress = Extract<NonNullable<Project['progress']>, { basis: 'ticket-count' }>;
const projectWith = (progress: Partial<Progress> = {}): Project => ({
  version: 1,
  id: 'synthetic',
  title: 'Synthetic',
  roadmapRepo: 'Example/plan',
  productRepo: 'Example/app',
  repos: ['Example/app', 'Example/plan'],
  files: { flow: 'f', audit: 'a', plan: 'p', mapping: 'm', sections: 's' },
  lanePrefix: '',
  laneRules: [],
  dependencies: [],
  ticketConventions: {
    readyLabel: 'ready',
    ticketLabels: [],
    mapLabel: 'map',
    ideaLabels: [],
    ideaPattern: '^Idea',
    specLabels: [],
    specPattern: '^Spec',
  },
  progress: {
    basis: 'ticket-count',
    repositories: {},
    areaLabel: 'area: ',
    bugLabels: ['type: bug', 'severity:*'],
    featureLabels: ['type: feature'],
    otherLabels: ['type: other'],
    majorBugLabels: ['severity:major'],
    minorBugLabels: ['severity:minor'],
    ...progress,
  },
});
const issue = (key: string, labels: string[], patch: Partial<WorkIssue> = {}): WorkIssue => ({
  key,
  title: 'Task',
  body: '',
  url: `https://github.com/${key.replace('#', '/issues/')}`,
  state: 'OPEN',
  stateReason: null,
  parent: null,
  labels,
  blockedBy: [],
  contextComplete: true,
  ...patch,
});
const build = (issues: WorkIssue[], project = projectWith()) =>
  buildTicketProgress({
    project,
    plan: { units: {}, tickets: {}, unitIssues: {} },
    nodes: [
      { id: 'checks', units: [] },
      { id: 'design', units: [] },
    ],
    maps: {},
    issues: Object.fromEntries(issues.map((i) => [i.key, i])),
    at: '2026-12-23T00:00:00Z',
    complete: true,
    error: null,
  })!;
const where = (p: ReturnType<typeof build>, key: string) =>
  [
    ...Object.entries(p.byNode).flatMap(([id, g]) => g.tickets.map((t) => [t.key, id])),
    ...Object.entries(p.bugs?.byNode ?? {}).flatMap(([id, g]) =>
      g.tickets.map((t) => [t.key, `bugs:${id}`]),
    ),
    ...p.unplaced.map((t) => [t.key, 'unplaced']),
    ...p.outside.map((t) => [t.key, 'outside']),
  ].find(([k]) => k === key)?.[1];
const mappingOf = (p: ReturnType<typeof build>, key: string) =>
  [
    ...Object.values(p.byNode).flatMap((g) => g.tickets),
    ...Object.values(p.bugs?.byNode ?? {}).flatMap((g) => g.tickets),
    ...p.unplaced,
    ...p.outside,
  ].find((t) => t.key === key)?.mapping;

describe('a ticket placed by its own area label (code-factory#44)', () => {
  it('sits on the section its area label names, with no private placement', () => {
    const p = build([issue('Example/app#1', ['area: design'])]);
    expect(where(p, 'Example/app#1')).toBe('design');
    expect(mappingOf(p, 'Example/app#1')).toContain('area: design');
  });

  it('reads area: outside as outside the plan, not as not on the map', () => {
    const p = build([issue('Example/app#2', ['area: outside'])]);
    expect(where(p, 'Example/app#2')).toBe('outside');
  });

  it('wins over a disagreeing private placement, and the mapping line names both', () => {
    const p = build(
      [issue('Example/app#3', ['area: checks'])],
      projectWith({ issues: { 'Example/app#3': 'design' } }),
    );
    expect(where(p, 'Example/app#3')).toBe('checks');
    expect(mappingOf(p, 'Example/app#3')).toMatch(/area: checks.*supersedes.*design/);
  });

  it('ignores an area label naming no section on the diagram', () => {
    const p = build([issue('Example/app#4', ['area: web'])]);
    expect(where(p, 'Example/app#4')).toBe('unplaced');
  });

  it('places nothing by label when two area labels name different sections', () => {
    const p = build(
      [issue('Example/app#5', ['area: checks', 'area: design'])],
      projectWith({ issues: { 'Example/app#5': 'design' } }),
    );
    expect(where(p, 'Example/app#5')).toBe('design');
    const q = build([issue('Example/app#6', ['area: checks', 'area: design'])]);
    expect(where(q, 'Example/app#6')).toBe('unplaced');
  });

  it('places nothing by area label when the setting is off', () => {
    const p = build(
      [issue('Example/app#7', ['area: design'])],
      projectWith({ areaLabel: undefined }),
    );
    expect(where(p, 'Example/app#7')).toBe('unplaced');
  });
});

describe('a ticket typed by its own type and severity labels, with the private lists empty', () => {
  it('counts type: bug with a severity as a bug card of that rating', () => {
    const p = build([
      issue('Example/app#10', ['area: checks', 'type: bug', 'severity:major']),
      issue('Example/app#11', ['area: checks', 'type: bug', 'severity:minor']),
      issue('Example/app#12', ['area: checks', 'type: feature']),
      issue('Example/app#13', ['area: checks', 'type: other']),
    ]);
    expect(where(p, 'Example/app#10')).toBe('bugs:checks');
    expect(where(p, 'Example/app#11')).toBe('bugs:checks');
    expect(where(p, 'Example/app#12')).toBe('checks');
    expect(where(p, 'Example/app#13')).toBe('checks');
  });
});

describe('a security ticket keeps its private rating', () => {
  it('rates a type: bug ticket with no severity label by the private grade', () => {
    const project = projectWith({ majorBugIssues: ['Example/app#20'] });
    const tickets = [issue('Example/app#20', ['area: checks', 'type: bug', 'sensitive'])];
    const p = build(tickets, project);
    expect(where(p, 'Example/app#20')).toBe('bugs:checks');
    expect(
      classifyTickets(p, Object.fromEntries(tickets.map((t) => [t.key, t])), project)[
        'Example/app#20'
      ],
    ).toBe('major');
  });
});
