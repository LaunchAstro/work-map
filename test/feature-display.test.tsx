// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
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
  const root = render();
  for (const scope of [root.querySelector('.overall-meters'), root.querySelectorAll('.stage')[1]]) {
    expect(scope?.querySelectorAll('.bar')).toHaveLength(2);
    expect(scope?.textContent).toContain('1/2 classified · 50%');
    expect(scope?.textContent).toContain('1 untyped');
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
  expect(text).toContain('1/1 classified · 100%');
  expect(text).toContain('Major 1 · Minor 1 · Unclassified 1');
  expect(buildSectionBrief(s, node, true).source.join(' ')).not.toContain('1/1 classified');
});

it('explains the feature denominator once and avoids a false zero when every candidate is untyped', () => {
  const root = render(false, progress, {});
  const headline = root.querySelector('.overall-meters');
  expect(headline?.textContent).toContain(
    'Only classified features count towards completion. Untyped tickets are excluded.',
  );
  expect(root.querySelector('#n-tasks')?.textContent).toContain('None classified · 3 untyped');
  expect(root.querySelector('#n-tasks')?.textContent).not.toContain('No features');
  expect(root.querySelector('#n-tasks [role="meter"]')).toBeNull();
  expect(root.textContent?.split('Untyped tickets are excluded.')).toHaveLength(2);
});
