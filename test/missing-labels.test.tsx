// SPDX-License-Identifier: AGPL-3.0-only
// With `areaLabel` set, every open ticket missing an area label, a type or (for a bug) a grade is named
// on screen with what it lacks. Nothing is guessed and nothing is dropped. A security ticket needs no
// public grade.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../src/core/snapshot.ts';
import { parseBuildUnits, type Audit, type Flow } from '../src/core/plan.ts';
import { buildTicketProgress, currentTicketProgress } from '../src/core/ticket-progress.ts';
import type { WorkIssue } from '../src/core/work.ts';
import type { Project } from '../src/readers/project.ts';
import { Overview } from '../src/web/Overview.tsx';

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
    skipLabels: ['question'],
    majorBugLabels: ['severity:major'],
    minorBugLabels: ['severity:minor'],
    ...progress,
  },
});
const issue = (key: string, labels: string[], patch: Partial<WorkIssue> = {}): WorkIssue => ({
  key,
  title: `Task ${key.split('#')[1]}`,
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
const at = '2026-12-23T00:00:00.000Z';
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
    at,
    complete: true,
    error: null,
  })!;
const missingOf = (p: ReturnType<typeof build>, key: string) =>
  p.unlabelled?.find((t) => t.key === key)?.missing;

describe('an open ticket missing a label is named with what it lacks', () => {
  it('names a ticket with no area label naming one section or outside', () => {
    const p = build([
      issue('Example/app#1', ['type: feature']),
      issue('Example/app#2', ['area: checks', 'area: design', 'type: feature']),
      issue('Example/app#3', ['area: web', 'type: feature']),
      issue('Example/app#4', ['area: outside', 'type: feature']),
    ]);
    expect(missingOf(p, 'Example/app#1')).toEqual(['area']);
    expect(missingOf(p, 'Example/app#2')).toEqual(['area']);
    expect(missingOf(p, 'Example/app#3')).toEqual(['area']);
    expect(missingOf(p, 'Example/app#4')).toBeUndefined();
  });

  it('names a ticket with no type label and no key in the type lists; questions count as typed', () => {
    const p = build(
      [
        issue('Example/app#5', ['area: checks']),
        issue('Example/app#6', ['area: checks']),
        issue('Example/app#7', ['area: checks', 'question']),
        issue('Example/app#8', ['area: checks', 'type: other']),
      ],
      projectWith({ featureIssues: ['Example/app#6'] }),
    );
    expect(missingOf(p, 'Example/app#5')).toEqual(['type']);
    expect(missingOf(p, 'Example/app#6')).toBeUndefined();
    expect(missingOf(p, 'Example/app#7')).toBeUndefined();
    expect(missingOf(p, 'Example/app#8')).toBeUndefined();
  });

  it('names a bug with no grade by label or key list', () => {
    const p = build(
      [
        issue('Example/app#9', ['area: checks', 'type: bug']),
        issue('Example/app#10', ['area: checks', 'type: bug', 'severity:major']),
        issue('Example/app#11', ['area: checks', 'type: bug']),
        issue('Example/app#12', ['area: checks']),
        issue('Example/app#13', ['area: checks']),
      ],
      projectWith({
        minorBugIssues: ['Example/app#11'],
        bugIssues: ['Example/app#12'],
        majorBugIssues: ['Example/app#13'],
      }),
    );
    expect(missingOf(p, 'Example/app#9')).toEqual(['grade']);
    expect(missingOf(p, 'Example/app#10')).toBeUndefined();
    expect(missingOf(p, 'Example/app#11')).toBeUndefined();
    expect(missingOf(p, 'Example/app#12')).toEqual(['grade']);
    expect(missingOf(p, 'Example/app#13')).toBeUndefined();
  });

  it('asks no public grade of a security ticket', () => {
    const p = build([
      issue('Example/app#14', ['area: checks', 'type: bug', 'security']),
      issue('Example/app#15', ['area: checks', 'type: bug', 'sensitive']),
      issue('Example/app#16', ['type: bug', 'sensitive']),
    ]);
    expect(missingOf(p, 'Example/app#14')).toBeUndefined();
    expect(missingOf(p, 'Example/app#15')).toBeUndefined();
    // It still needs its area.
    expect(missingOf(p, 'Example/app#16')).toEqual(['area']);
  });

  it('lists every kind a ticket lacks, open tickets only, in key order', () => {
    const p = build([
      issue('Example/app#18', []),
      issue('Example/app#17', [], { state: 'CLOSED', stateReason: 'COMPLETED' }),
      issue('Example/app#19', ['type: bug']),
    ]);
    expect(p.unlabelled).toEqual([
      {
        key: 'Example/app#18',
        title: 'Task 18',
        url: 'https://github.com/Example/app/issues/18',
        missing: ['area', 'type'],
      },
      {
        key: 'Example/app#19',
        title: 'Task 19',
        url: 'https://github.com/Example/app/issues/19',
        missing: ['area', 'grade'],
      },
    ]);
    expect(currentTicketProgress(JSON.parse(JSON.stringify(p)))?.unlabelled).toEqual(p.unlabelled);
  });

  it('lists nothing without areaLabel', () => {
    const p = build([issue('Example/app#20', [])], projectWith({ areaLabel: undefined }));
    expect(p).not.toHaveProperty('unlabelled');
  });
});

const fx = (s: string): string => readFileSync(join(import.meta.dirname, 'fixtures', s), 'utf8');
describe('the Overview names them', () => {
  const snap = buildSnapshot({
    audit: JSON.parse(fx('audit.json')) as Audit,
    flow: JSON.parse(fx('flow.json')) as Flow,
    plan: parseBuildUnits(fx('build-units.md')),
    generatedAt: at,
    github: {
      repo: 'Example/app',
      prsThrough: null,
      issuesThrough: null,
      lastRun: { at, skipped: null, partial: false },
    },
    openState: { at, queued: 0 },
  });
  const render = (showUnmapped: boolean) =>
    renderToStaticMarkup(
      <Overview
        s={snap}
        tickets={build([issue('Example/app#21', ['type: feature']), issue('Example/app#22', [])])}
        snapFailed={null}
        now={Date.parse(at) + 60_000}
        statsTab="merges"
        setStatsTab={() => {}}
        folded={false}
        setFolded={() => {}}
        range="12h"
        setRange={() => {}}
        setTip={() => {}}
        tip={null}
        showTip={() => {}}
        hideTip={() => {}}
        showUnmapped={showUnmapped}
        setShowUnmapped={() => {}}
      />,
    );

  it('shows the count, and the list with key, title and what is missing', () => {
    expect(/Missing labels<\/span><span class="big">([^<]*)</.exec(render(false))?.[1]).toBe('2');
    const html = render(true);
    expect(html).toContain('Example/app#21');
    expect(html).toContain('Task 21 · missing area label');
    expect(html).toContain('Task 22 · missing area label, type');
  });
});
