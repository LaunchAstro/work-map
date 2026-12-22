// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { outcomeBriefs } from '../src/core/outcomes.ts';
import { reviewView } from '../src/core/coverage.ts';
import { createRoot } from 'react-dom/client';
import { buildSectionBrief, sectionBriefMarkdown } from '../src/web/sectionBrief.ts';
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildSnapshot } from '../src/core/snapshot.ts';
import { pendingTicketProgress, ticketCounts } from '../src/core/ticket-progress.ts';
import { Board } from '../src/web/Board.tsx';

const at = '2026-04-20T00:00:00Z';
const now = Date.parse(at);
const revision = 'a'.repeat(40);
const repo = 'example/tools';
const issue = 'https://github.com/example/tools/issues/';
const node = { id: 'a', title: 'Tools', text: 'Edit files', row: 1, units: [] };
const group = (id: string, title: string, url: string | null = null) => ({
  id,
  title: id,
  expanded: true,
  rows: [
    {
      key: id,
      title,
      url,
      details: ['Check the saved file'],
      links: [{ title: 'Live proof', url: issue + '1' }],
    },
  ],
});
const brief = {
  section: node.id,
  title: node.title,
  source: [`Observed ${at} at ${revision}`, `Issue checkpoint ${at}`],
  groups: [
    group('live', 'Save'),
    group('built', 'Undo'),
    group('tested', 'Sort'),
    group('remaining', 'Export'),
    group('next-up', 'Unblock export', issue + '2'),
  ],
};
const bugs = ticketCounts(
  [['major', 'major'], ['minor'], [], ['minor', 'major'], ['major']].map((labels, i) => ({
    key: repo + '#' + (i + 3),
    title: 'Report',
    url: issue + (i + 3),
    state: i === 4 ? 'CLOSED' : 'OPEN',
    stateReason: i === 4 ? 'COMPLETED' : null,
    mapping: 'manual',
    section: 'a',
    labels: labels.map((l) => 'severity:' + l),
  })),
  true,
);
const snapshot = {
  ...buildSnapshot({
    generatedAt: at,
    github: { repo, prsThrough: null, issuesThrough: null, lastRun: { at } },
    audit: { asAt: '20 April 2026', units: {} },
    plan: { units: {}, tickets: {}, unitIssues: {} },
    flow: {
      title: 'Tools',
      lede: '',
      stages: ['Stage'],
      nodes: [{ ...node, repo, stage: 1 }],
      wires: [],
    },
  }),
  ticketProgress: {
    ...pendingTicketProgress(),
    at,
    complete: true,
    reason: null,
    byNode: { a: ticketCounts([], true) },
    bugs: { totals: bugs, byNode: { a: bugs } },
  },
};
const n = snapshot.stages[0]!.nodes[0]!;
const view = { x: 0, y: 0, scale: 1 };
const noop = () => {};
function board(extra: object, time = now, activate: (id: string, mode: string) => void = noop) {
  const s = { ...snapshot, ...extra };
  return (
    <Board
      s={s}
      board={{ current: null }}
      svg={{ current: null }}
      labels={{ current: null }}
      view={view}
      inspected={null}
      open={null}
      related={new Set()}
      activate={activate}
      enter={noop}
      leave={noop}
      tip={null}
      showTip={noop}
      hideTip={noop}
      tickets={s.ticketProgress}
      snapFailed={null}
      now={time}
      seatGauge={null}
    />
  );
}
const card = (extra: object, time = now) => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(board(extra, time));
  return host;
};
it('keeps ordinary meters but leads opted-in cards with named functionality and open reports', () => {
  assert(card({}).querySelector('.progress-meter'));
  const host = card({ outcomeBriefs: [brief] });
  assert.match(host.textContent, /Live · Save/);
  assert.match(host.textContent, /Source reference · Undo/);
  assert.match(host.textContent, /Dated check · Sort/);
  assert.doesNotMatch(host.textContent, /Built · Undo|Privately tested/);
  assert.equal(host.querySelectorAll('.progress-meter,.review-meter,.tickets-meter').length, 0);
  assert.match(
    host.textContent,
    /Undo.*Sort.*Export.*Unblock export.*1 major.*1 minor.*2 unclassified/,
  );
});
it('grades an unlabelled open report from the private severity list, never over a label', () => {
  const host = card({
    outcomeBriefs: [brief],
    ticketClassification: { [repo + '#5']: 'minor', [repo + '#3']: 'minor' },
  });
  assert.match(host.textContent, /Undo.*Sort.*1 major.*2 minor.*1 unclassified/);
});
it('lets outcome evidence replace feature meters when a project opts into both', () => {
  const classified = card({ ticketClassification: {} });
  assert(classified.querySelector('.feature-row'));
  assert.equal(classified.querySelectorAll('.progress-meter').length, 0);
  const both = card({ ticketClassification: {}, outcomeBriefs: [brief] });
  assert.match(both.textContent, /Live · Save/);
  assert.equal(
    both.querySelectorAll('.feature-row,.progress-meter,.review-meter,.tickets-meter').length,
    0,
  );
  assert.equal(both.querySelector('.node')?.getAttribute('data-progress'), 'unknown');
  assert.doesNotMatch(both.querySelector('.node')?.getAttribute('aria-label') ?? '', /Features /);
});
it('withholds live credit for stale, ambiguous, unsupported or missing evidence', () => {
  for (const briefs of [
    [],
    null,
    [brief, brief],
    [{ ...brief, source: [] }],
    [{ ...brief, source: [revision, '2026-04-20T01:00:00Z'] }],
    [{ ...brief, groups: [{ ...group('live', 'Save'), rows: [null] }] }],
  ]) {
    assert.match(card({ outcomeBriefs: briefs }).textContent, /Live unknown/);
  }
  assert.match(card({ outcomeBriefs: [brief] }, now + 600001).textContent, /Live unknown/);
  const pending = { ...snapshot.ticketProgress, pendingSections: ['a'] };
  assert.match(
    card({ outcomeBriefs: [brief], ticketProgress: pending }).textContent,
    /reports · pending/,
  );
  const zero = { ...pending, pendingSections: [], bugs: { byNode: { a: ticketCounts([], true) } } };
  assert.match(card({ outcomeBriefs: [], ticketProgress: zero }).textContent, /reports · 0/);
});
it('keeps safe evidence and holds, including in Copy, without trusting links or raw markup', () => {
  const source = 'https://github.com/example/tools/blob/' + revision + '/src/save.ts';
  const bad = [
    '#old',
    'javascript:alert(1)',
    'https://github.com@evil.invalid/x',
    'https://github.com/example/tools/issues/1#old',
    source + '/../x',
  ];
  const row = {
    ...brief.groups[0]!.rows[0]!,
    title: '<img src=x>',
    url: '#old',
    details: ['Hold for acceptance'],
    links: [...bad, source, source + '/issues/2', 'https://github.com/example/tools/pull/2'].map(
      (url) => ({ title: 'Live proof', url }),
    ),
  };
  const supplied = {
    ...brief,
    groups: [{ ...group('live', 'Save'), rows: [row] }, ...brief.groups.slice(1)],
  };
  const s = { ...snapshot, outcomeBriefs: [supplied] };
  const text = sectionBriefMarkdown(buildSectionBrief(s, n, false, now));
  for (const url of bad) assert(!text.includes(url));
  assert(text.includes(source));
  assert(text.includes('Hold for acceptance'));
  assert(text.includes('\\<img src=x\\>'));
  assert.doesNotMatch(text, /(?:^|[^\\])(?:\\\\)*<img/i);
  assert.match(card(s).textContent, /Live unknown/);
  assert.match(card(s).innerHTML, /&lt;img/);
  const original = { ...snapshot, outcomeBriefs: [brief] };
  assert(!buildSectionBrief(original, n, true, now).groups.some((g) => g.id === 'live'));
});
it('uses the verified census for a dated action and keeps declared prerequisites in Copy', () => {
  const roadmap = 'example/plan';
  const blocker = {
    key: roadmap + '#1',
    url: 'https://github.com/example/plan/issues/1',
    title: 'Dependency',
    state: 'OPEN',
    body: '',
    parent: null,
    labels: [],
    contextComplete: true,
    blockedBy: [],
  };
  const focus = {
    ...blocker,
    key: repo + '#2',
    nodeId: 'owner',
    url: issue + '2',
    updatedAt: at,
    blockedBy: [blocker],
  };
  const work = {
    at,
    complete: true,
    error: null,
    byNode: {},
    review: reviewView([], true),
    unplacedPrs: [],
    wires: [],
  };
  const totals = ticketCounts(
    [{ ...focus, mapping: 'manual', stateReason: null, section: 'a' }],
    true,
  );
  const ticketProgress = { ...snapshot.ticketProgress, totals, byNode: { a: totals } };
  const briefs = outcomeBriefs(
    {
      project: 'demo',
      product: repo,
      roadmap,
      revision,
      at: '2026-04-19T00:00:00Z',
      transfers: [],
      sections: {
        a: {
          key: focus.key,
          id: focus.nodeId,
          updated: at,
          action: 'Check dependency',
          details: [],
          feature: 'Save',
          evidence: 'Handler only',
          remaining: 'Screen',
          checks: ['Failed input check'],
          blockers: [blocker.key],
          changes: [],
          files: [],
        },
      },
    },
    { historical: new Set(), unresolved: [] },
    [n],
    {
      version: 2,
      project: 'demo',
      at,
      complete: true,
      error: null,
      prs: [],
      issues: { [focus.key]: focus, [blocker.key]: blocker },
    },
    work,
    ticketProgress,
    false,
  );
  const s = {
    ...snapshot,
    work,
    ticketProgress,
    outcomeBriefs: briefs,
    issueRepositories: [repo, roadmap],
  };
  const host = card(s);
  assert.match(host.textContent, /Next · Check dependency/);
  assert.match(host.textContent, /Live unknown/);
  const copy = (repos: string[]) =>
    sectionBriefMarkdown(buildSectionBrief({ ...s, issueRepositories: repos }, n, false, now));
  const text = copy([repo, roadmap]);
  assert(text.includes(blocker.url));
  assert(!copy([repo]).includes(blocker.url));
  assert(text.includes('Failed input check'));
  assert.doesNotMatch(text, /Privately tested|Built · live proof pending/);
});

it('opens the selected section by keyboard', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const actions: string[] = [];
  const onOpen = (id: string, mode: string) => actions.push(id + mode);
  act(() => root.render(board({ outcomeBriefs: [brief] }, now, onOpen)));
  const button = host.querySelector<HTMLElement>('.node')!;
  assert.equal(button.tabIndex, 0);
  assert.match(button.getAttribute('aria-label') ?? '', /1 major/);
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(actions, ['akeyboard']);
  act(() => root.unmount());
});
