// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { featureSummary, featureWords, statusWords } from '../src/web/feature-summary.ts';
import { buildWork } from '../src/core/work.ts';
import { expect, it } from 'vitest';
import { buildSnapshot } from '../src/core/snapshot.ts';
import { parseBuildUnits, type Audit, type Flow } from '../src/core/plan.ts';
import {
  pendingTicketProgress,
  ticketCounts,
  type ProgressTicket,
} from '../src/core/ticket-progress.ts';
import { Board } from '../src/web/Board.tsx';
import { Overview } from '../src/web/Overview.tsx';
import { buildSectionBrief } from '../src/web/sectionBrief.ts';

const at = new Date().toISOString();
const fixture = (name: string) => readFileSync(import.meta.dirname + '/fixtures/' + name, 'utf8');
const base = buildSnapshot({
  audit: JSON.parse(fixture('audit.json')) as Audit,
  flow: JSON.parse(fixture('flow.json')) as Flow,
  plan: parseBuildUnits(fixture('build-units.md')),
  generatedAt: at,
});
const kinds = ['feature', 'feature', 'other', 'unknown', 'major', 'minor', 'bug', 'major'] as const;
const rows: ProgressTicket[] = kinds.map((_, i) => ({
  key: 'Example/api#' + (i + 1),
  url: 'https://github.com/Example/api/issues/' + (i + 1),
  title: 'Entry ' + i,
  mapping: 'section',
  section: i === 1 ? 'fix' : 'tasks',
  state: i === 0 || i === 7 ? 'CLOSED' : 'OPEN',
  stateReason: i === 0 || i === 7 ? 'COMPLETED' : null,
}));
const group = (list: ProgressTicket[]) => ({
  totals: ticketCounts(list, true),
  byNode: Object.fromEntries(
    ['found', 'tasks', 'fix'].map((id) => [
      id,
      ticketCounts(
        list.filter((t) => t.section === id),
        true,
      ),
    ]),
  ),
});
const progress = {
  ...pendingTicketProgress(),
  at,
  complete: true,
  reason: null,
  ...group(rows.slice(0, 4)),
  bugs: group(rows.slice(4)),
};
const s = {
  ...base,
  ticketProgress: progress,
  ticketClassification: Object.fromEntries(rows.map((t, i) => [t.key, kinds[i]!])),
};
const noop = () => {};
function render(failed = false, tickets = progress, classification = s.ticketClassification) {
  const root = document.createElement('div');
  const props = {
    s: { ...s, ticketProgress: tickets, ticketClassification: classification },
    tickets,
    now: Date.parse(at),
    snapFailed: failed ? 'failed' : null,
    tip: null,
    showTip: noop,
    hideTip: noop,
  };
  root.innerHTML = renderToStaticMarkup(
    <>
      <Overview
        {...props}
        statsTab="scope"
        setStatsTab={noop}
        folded={false}
        setFolded={() => {}}
        range="12h"
        setRange={() => {}}
        setTip={noop}
        showUnmapped={false}
        setShowUnmapped={noop}
      />
      <Board
        {...props}
        board={{ current: null }}
        svg={{ current: null }}
        labels={{ current: null }}
        view={{ x: 0, y: 0, scale: 1 }}
        inspected={null}
        open={null}
        related={new Set()}
        activate={noop}
        enter={noop}
        leave={noop}
        seatGauge={null}
      />
    </>,
  );
  return root;
}
it('shows one pair of unweighted meters per scope, excluding closed bugs and non-features', () => {
  const root = render(false, progress, { ...s.ticketClassification, 'Example/api#4': 'other' });
  for (const scope of [root.querySelector('.overall-meters'), root.querySelectorAll('.stage')[1]]) {
    expect(scope?.querySelectorAll('.bar')).toHaveLength(2);
    expect(scope?.textContent).toContain('1 of 2 built');
    expect(scope?.querySelector('.feature-row')?.textContent).not.toContain('not sorted');
    expect(scope?.textContent).toContain('3 to fix · 1 major · 1 not graded');
  }
  expect(root.querySelector('#n-tasks')?.textContent).toContain('1 of 1 built');
  expect(root.querySelector('#n-fix')?.textContent).toContain('0 of 1 built');
  expect(root.querySelector('#n-found')?.textContent).toContain('None listed');
  expect(
    root.querySelector('.open-bugs,.review-meter,.progress-meter,.tickets-meter,.score-line'),
  ).toBeNull();
});
it('withholds failed and held figures without hiding unaffected sections', () => {
  expect(render(true).querySelectorAll('[role="meter"]')).toHaveLength(0);
  const root = render(false, { ...progress, pendingSections: ['tasks'] });
  expect(root.querySelector('.overall-meters')?.textContent).toContain('Pending');
  expect(root.querySelector('#n-tasks')?.textContent).not.toContain('1 major');
  expect(root.querySelector('#n-fix')?.textContent).toContain('0 of 1 built');
});
it('copies the same section counts and withholds them after a failed refresh', () => {
  const node = s.stages[1]!.nodes[0]!;
  const text = buildSectionBrief(s, node).source.join(' ');
  expect(text).toContain('1 of 1 built');
  expect(text).toContain('1 ticket not sorted yet, 0 of them closed');
  expect(text).toContain('1 ticket to sort before we know');
  expect(text).not.toContain('%');
  expect(text).toContain('3 to fix · 1 major · 1 not graded');
  expect(buildSectionBrief(s, node, true).source.join(' ')).not.toContain('1 of 1 built');
});

it('explains the feature denominator once and avoids a false zero when every candidate is untyped', () => {
  const root = render(false, progress, {});
  const headline = root.querySelector('.overall-meters');
  expect(headline?.textContent).toContain(
    'A feature counts as built once its ticket is finished. Other jobs are tidying, tests and documents.',
  );
  expect(root.querySelector('#n-tasks')?.textContent).toContain(
    'None listed\n+ 2 open, not sorted yet',
  );
  expect(root.querySelector('#n-tasks')?.textContent).toContain('2 tickets to sort before we know');
  expect(root.querySelector('#n-tasks [role="meter"]')).toBeNull();
  expect(
    root.textContent?.split('A feature counts as built once its ticket is finished.'),
  ).toHaveLength(2);
});

it('withholds a misleading zero for one open feature with 28 untyped tickets including 22 completions', () => {
  const untyped = Array.from({ length: 28 }, (_, i) => ({
    ...rows[0]!,
    key: 'Example/api#' + (i + 100),
    state: i < 22 ? 'CLOSED' : 'OPEN',
    stateReason: i < 22 ? 'COMPLETED' : null,
  }));
  const tickets = { ...progress, ...group([...untyped, { ...rows[1]!, section: 'tasks' }]) };
  const root = render(false, tickets, s.ticketClassification);
  for (const scope of [
    root.querySelector('.overall-meters'),
    root.querySelectorAll('.stage')[1],
    root.querySelector('#n-tasks'),
  ]) {
    const row = scope?.querySelector('.feature-row');
    expect(row?.textContent).toContain('0 of 1 built');
    expect(row?.textContent).toContain('+ 6 open, not sorted yet');
    expect(row?.textContent).not.toContain('%');
    expect(row?.querySelector('.bar,[role="meter"],[aria-valuenow]')).toBeNull();
    expect(scope?.querySelectorAll('.bar')).toHaveLength(1);
    expect(scope?.textContent).toContain('3 to fix · 1 major · 1 not graded');
  }
  expect(root.querySelector('#n-tasks')?.getAttribute('data-progress')).toBe('unknown');
  expect(root.querySelector('#n-tasks')?.getAttribute('aria-label')).toContain('22 of them closed');
});

it('draws the bar until the tickets not sorted yet are more than half as many as the known ones', () => {
  const built = Array.from({ length: 10 }, (_, i) => ({
    ...rows[0]!,
    key: 'Example/api#' + (i + 200),
  }));
  const loose = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...rows[0]!, key: 'Example/api#' + (i + 300) }));
  const classification = Object.fromEntries(built.map((t) => [t.key, 'feature' as const]));
  for (const [count, meters] of [
    [5, 1],
    [6, 0],
  ] as const) {
    const tickets = { ...progress, ...group([...built, ...loose(count)]), bugs: group([]) };
    const card = render(false, tickets, classification).querySelector('#n-tasks');
    const row = card?.querySelector('.feature-row');
    expect(card?.querySelector('.feature-status')?.textContent).toBe('All features built');
    // Closed ones leave nothing to do, so they are only in the hover.
    expect(row?.textContent).toBe('Features10 of 10 built');
    expect(row?.querySelector('span')?.getAttribute('title')).toContain(
      `${count} tickets not sorted yet, ${count} of them closed`,
    );
    expect(row?.querySelector('[role="meter"]')?.getAttribute('aria-valuenow') ?? '100').toBe(
      '100',
    );
    expect(row?.querySelectorAll('[role="meter"]')).toHaveLength(meters);
  }
});

const none = {
  completed: 0,
  total: 0,
  major: 0,
  minor: 0,
  unclassified: 0,
  unknown: 0,
  unknownCompleted: 0,
  unknownOpen: 0,
  otherOpen: 0,
  merged: 0,
  touched: false as boolean | null,
};
it.each([
  ['Not read yet', null],
  ['Not started', { ...none, total: 8 }],
  // Merged PRs not read: a section is never called not started on a guess.
  ['8 features left to build', { ...none, total: 8, merged: null, touched: null }],
  ['8 features left to build', { ...none, total: 8, touched: true }],
  ['1 feature left to build', { ...none, total: 3, completed: 2, minor: 4 }],
  ['All features built, fixes left', { ...none, total: 3, completed: 3, minor: 4 }],
  ['All features built, fixes left', { ...none, total: 3, completed: 3, otherOpen: 1 }],
  ['All features built', { ...none, total: 3, completed: 3 }],
  [
    '2 tickets to sort before we know',
    { ...none, total: 3, completed: 3, unknown: 2, unknownOpen: 2 },
  ],
  ['No features left to build, fixes left', { ...none, major: 2, unknown: 2, merged: 117 }],
  ['No features on the list', none],
] as const)('a card says where it stands: %s', (words, summary) => {
  expect(statusWords(summary)).toBe(words);
});

it('shows distinct merged product PRs separately for complete reviews with incomplete classification or no completed features', () => {
  const nodes = base.stages.flatMap((stage) => stage.nodes);
  const source = buildWork({
    project: JSON.parse(
      readFileSync(import.meta.dirname + '/../examples/demo/roadmap/project.json', 'utf8'),
    ),
    nodes,
    issues: {},
    prs: [],
    maps: {},
    plan: parseBuildUnits(fixture('build-units.md')),
    at,
    complete: true,
    error: null,
  });
  const byNode = Object.fromEntries(
    Object.entries(source.byNode).map(([id, n]) => [
      id,
      {
        ...n,
        review: {
          ...n.review,
          complete: id !== 'found',
          prs: [
            'Example/api#12',
            'Example/docs#12',
            'Example/API#12',
            'Example/api#13',
            'Example/api#15',
          ].map((key) => ({
            key,
            title: 'Change',
            url: '',
            state: key.endsWith('#15') ? ('OPEN' as const) : ('MERGED' as const),
            review: 'reviewed' as const,
            marked: false,
            receiptUrl: null,
            reason: '',
            labels: [],
            changedLines: 1,
          })),
        },
      },
    ]),
  );
  const work = { ...source, byNode };
  const snapshot = {
    ...s,
    work,
    sources: {
      ...s.sources,
      github: { repo: 'Example/api', lastRun: null, issuesThrough: at, prsThrough: at },
    },
  };
  const words = (sections: string[] | null, complete = true) =>
    featureWords(
      featureSummary({ ...snapshot, work: { ...work, complete } }, sections, Date.parse(at), false),
    );
  expect(words(['tasks', 'fix'])).toContain('2 PRs merged');
  expect(words(['tasks'])).toContain('2 PRs merged');
  expect(words(['fix'])).toContain('0 of 1 built');
  expect(words(['fix'])).toContain('2 PRs merged');
  // Work has begun once any PR stands on a section: an open one, or one merged in another repository.
  const status = (prs: readonly { key: string; state: 'OPEN' | 'MERGED' }[], complete = true) => {
    const rest = byNode['fix']!.review.prs[0]!;
    const fix = {
      ...byNode['fix']!,
      review: { ...byNode['fix']!.review, complete, prs: prs.map((p) => ({ ...rest, ...p })) },
    };
    const read = { ...snapshot, work: { ...work, byNode: { ...byNode, fix } } };
    return statusWords(featureSummary(read, ['fix'], Date.parse(at), false));
  };
  expect(status([])).toBe('Not started');
  expect(status([{ key: 'Example/api#21', state: 'OPEN' }])).toBe('1 feature left to build');
  expect(status([{ key: 'Example/docs#21', state: 'MERGED' }])).toBe('1 feature left to build');
  expect(status([], false)).toBe('1 feature left to build');
  expect(words(['tasks'], false)).not.toContain('merged');
  expect(words(null)).not.toContain('merged');
  expect(
    featureWords(
      featureSummary(
        { ...s, work, sources: { ...s.sources, github: null } },
        ['tasks'],
        Date.parse(at),
        false,
      ),
    ),
  ).toContain('3 PRs merged');
});
