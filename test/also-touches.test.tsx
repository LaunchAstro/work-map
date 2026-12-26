// SPDX-License-Identifier: AGPL-3.0-only
// A ticket keeps one home from its area label. Each `also: <section>` label shows it on another
// section as "also touches", listed apart and counted nowhere but its home.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  alsoTouching,
  buildTicketProgress,
  currentTicketProgress,
} from '../src/core/ticket-progress.ts';
import type { WorkIssue } from '../src/core/work.ts';
import type { Project } from '../src/readers/project.ts';
import { TicketDetails } from '../src/web/TicketProgress.tsx';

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
    alsoLabel: 'also: ',
    bugLabels: ['type: bug', 'severity:*'],
    featureLabels: ['type: feature'],
    majorBugLabels: ['severity:major'],
    minorBugLabels: ['severity:minor'],
    ...progress,
  },
});
const issue = (key: string, labels: string[], patch: Partial<WorkIssue> = {}): WorkIssue => ({
  key,
  title: `Task ${key}`,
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
const sections = ['checks', 'design', 'billing'];
const build = (issues: WorkIssue[], project = projectWith()) =>
  buildTicketProgress({
    project,
    plan: { units: {}, tickets: {}, unitIssues: {} },
    nodes: sections.map((id) => ({ id, units: [] })),
    maps: {},
    issues: Object.fromEntries(issues.map((i) => [i.key, i])),
    at: '2026-12-23T00:00:00Z',
    complete: true,
    error: null,
  })!;
const keys = (list: readonly { key: string }[] | undefined) => (list ?? []).map((t) => t.key);

describe('a ticket that also touches another section', () => {
  const tickets = [
    issue('Example/app#1', ['area: checks', 'also: design', 'type: feature']),
    issue('Example/app#2', ['area: checks', 'also: design', 'type: bug', 'severity:major']),
    issue('Example/app#3', ['area: design', 'type: feature']),
  ];

  it('counts once, in its home section', () => {
    const p = build(tickets);
    expect(keys(p.byNode['checks']?.tickets)).toEqual(['Example/app#1']);
    expect(keys(p.bugs?.byNode['checks']?.tickets)).toEqual(['Example/app#2']);
    expect(p.totals.total).toBe(2);
    expect(p.bugs?.totals.total).toBe(1);
  });

  it('shows on the other section as also touches, apart from its counts', () => {
    const p = build(tickets);
    expect(p.alsoTouches).toEqual({ design: ['Example/app#1', 'Example/app#2'] });
    expect(keys(alsoTouching(p, 'design'))).toEqual(['Example/app#1', 'Example/app#2']);
    expect(alsoTouching(p, 'design')[0]?.section).toBe('checks');
    // The other section's ticket and bug totals hold only its own tickets.
    expect(keys(p.byNode['design']?.tickets)).toEqual(['Example/app#3']);
    expect(p.byNode['design']?.total).toBe(1);
    expect(p.bugs?.byNode['design']?.total).toBe(0);
  });

  it('keeps a stored census with also touches readable, and refuses one that names an unknown ticket', () => {
    const p = build(tickets);
    expect(currentTicketProgress(JSON.parse(JSON.stringify(p)), sections)?.alsoTouches).toEqual(
      p.alsoTouches,
    );
    expect(
      currentTicketProgress({ ...p, alsoTouches: { design: ['Example/app#99'] } }, sections),
    ).toBeNull();
    expect(
      currentTicketProgress({ ...p, alsoTouches: { checks: ['Example/app#1'] } }, sections),
    ).toBeNull();
  });

  it('lists them on the section as also touches, marked as counted in their home', () => {
    const p = build(tickets);
    const html = renderToStaticMarkup(
      <TicketDetails
        counts={p.byNode['design']}
        bugs={p.bugs?.byNode['design']}
        also={alsoTouching(p, 'design')}
        progress={p}
        failed={false}
        now={Date.parse('2026-12-23T00:01:00Z')}
      />,
    );
    expect(html).toContain('Also touches');
    expect(html).toContain('counted in checks');
    expect(html).toContain('Example/app#2');
  });
});

describe('also labels that show nothing', () => {
  it('ignores an also label naming its own home, an unknown section or outside', () => {
    const p = build([
      issue('Example/app#4', ['area: checks', 'also: checks', 'also: web', 'also: outside']),
    ]);
    expect(p.alsoTouches).toEqual({});
    expect(keys(p.byNode['checks']?.tickets)).toEqual(['Example/app#4']);
  });

  it('changes nothing without the setting', () => {
    const tickets = [issue('Example/app#5', ['area: checks', 'also: design'])];
    const p = build(tickets, projectWith({ alsoLabel: undefined }));
    expect(p).not.toHaveProperty('alsoTouches');
    expect(keys(p.byNode['checks']?.tickets)).toEqual(['Example/app#5']);
    expect(keys(p.byNode['design']?.tickets)).toEqual([]);
  });
});
