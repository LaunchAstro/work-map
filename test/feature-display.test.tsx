// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { featureSummary, featureWords } from '../src/web/feature-summary.ts';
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
    expect(scope?.textContent).toContain('1/2 classified · 50%');
    expect(scope?.querySelector('.feature-row')?.textContent).not.toContain('untyped');
    expect(scope?.textContent).toContain('Major 1 · Minor 1 · Unclassified 1');
  }
  expect(root.querySelector('#n-tasks')?.textContent).toContain('1/1 classified · 100%');
  expect(root.querySelector('#n-fix')?.textContent).toContain('0/1 classified · 0%');
  expect(root.querySelector('#n-found')?.textContent).toContain('No features');
  expect(
    root.querySelector('.open-bugs,.review-meter,.progress-meter,.tickets-meter,.score-line'),
  ).toBeNull();
});
it('withholds failed and held figures without hiding unaffected sections', () => {
  expect(render(true).querySelectorAll('[role="meter"]')).toHaveLength(0);
  const root = render(false, { ...progress, pendingSections: ['tasks'] });
  expect(root.querySelector('.overall-meters')?.textContent).toContain('Pending');
  expect(root.querySelector('#n-tasks')?.textContent).not.toContain('Major 1');
  expect(root.querySelector('#n-fix')?.textContent).toContain('0/1 classified');
});
it('copies the same section counts and withholds them after a failed refresh', () => {
  const node = s.stages[1]!.nodes[0]!;
  const text = buildSectionBrief(s, node).source.join(' ');
  expect(text).toContain('1 completed · 0 open');
  expect(text).toContain('Classification incomplete');
  expect(text).not.toContain('%');
  expect(text).toContain('Major 1 · Minor 1 · Unclassified 1');
  expect(buildSectionBrief(s, node, true).source.join(' ')).not.toContain('1 completed');
});

it('explains the feature denominator once and avoids a false zero when every candidate is untyped', () => {
  const root = render(false, progress, {});
  const headline = root.querySelector('.overall-meters');
  expect(headline?.textContent).toContain(
    'Percentages appear only when classification is complete. Closed untyped tickets do not count as completed features.',
  );
  expect(root.querySelector('#n-tasks')?.textContent).toContain('3 untyped · 1 already closed');
  expect(root.querySelector('#n-tasks')?.textContent).not.toContain('No features');
  expect(root.querySelector('#n-tasks')?.textContent).toContain('Feature count pending');
  expect(root.querySelector('#n-tasks [role="meter"]')).toBeNull();
  expect(
    root.textContent?.split('Percentages appear only when classification is complete.'),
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
    expect(row?.textContent).toContain('0 completed · 1 open');
    expect(row?.textContent).toContain('Classification incomplete');
    expect(row?.textContent).toContain('28 untyped · 22 already closed');
    expect(row?.textContent).not.toContain('%');
    expect(row?.querySelector('.bar,[role="meter"],[aria-valuenow]')).toBeNull();
    expect(scope?.querySelectorAll('.bar')).toHaveLength(1);
    expect(scope?.textContent).toContain('Major 1 · Minor 1 · Unclassified 1');
  }
  expect(root.querySelector('#n-tasks')?.getAttribute('data-progress')).toBe('unknown');
  expect(root.querySelector('#n-tasks')?.getAttribute('aria-label')).toContain('22 already closed');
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
  expect(words(['tasks', 'fix'])).toContain('2 merged PRs (product)');
  expect(words(['tasks'])).toContain('2 merged PRs (product)');
  expect(words(['fix'])).toContain('0/1 classified · 0%');
  expect(words(['fix'])).toContain('2 merged PRs (product)');
  expect(words(['tasks'], false)).not.toContain('merged PR');
  expect(words(null)).not.toContain('merged PR');
  expect(
    featureWords(
      featureSummary(
        { ...s, work, sources: { ...s.sources, github: null } },
        ['tasks'],
        Date.parse(at),
        false,
      ),
    ),
  ).toContain('3 merged PRs (mapped)');
});
