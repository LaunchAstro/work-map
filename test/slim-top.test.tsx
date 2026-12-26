// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The top of the page stays out of the map's way: the Sync line is one line with its details behind a
// button, and the overview folds down to its tabs.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSnapshot } from '../src/core/snapshot.ts';
import { parseBuildUnits, type Audit, type Flow } from '../src/core/plan.ts';
import { monthName } from '../src/core/time.ts';
import type { MergeRange } from '../src/web/activity.ts';
import { Overview } from '../src/web/Overview.tsx';
import { SyncControls, type SyncUi } from '../src/web/Sync.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  },
);
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const button = (name: string | RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((b) => {
    const label = b.getAttribute('aria-label') ?? b.textContent ?? '';
    return typeof name === 'string' ? label === name : name.test(label);
  });
  if (!found) throw new Error(`No button ${String(name)}`);
  return found;
};
const click = (name: string | RegExp) => act(() => button(name).click());
const sync = (syncState: SyncUi) =>
  act(() => root.render(<SyncControls syncState={syncState} syncMap={async () => {}} />));
const line = () => host.querySelector('[role="status"]')?.textContent;

it.each([
  ['complete', '5 of 9 tickets done · 4 open · note: a sandbox differs', 'Synced'],
  ['complete', '5 of 9 tickets done · Site is behind (warning)', 'Synced, with a warning'],
  ['incomplete', 'Ticket completion pending · GitHub was slow', 'Sync incomplete'],
  ['failed', 'Sync request failed', 'Sync failed'],
] as const)(
  'a %s Sync says one short thing and keeps the rest a click away',
  (state, message, head) => {
    sync({ state, message });
    expect(line()).toBe(head);
    expect(host.textContent).not.toContain(message.split(' · ')[0]);
    click('Details');
    const rows = [...document.querySelectorAll('.callout li')].map((row) => row.textContent);
    expect(rows).toEqual(message.split(' · '));
    click(/^Close/);
    expect(document.querySelector('.callout')).toBeNull();
  },
);

it('shows progress while it runs, and nothing before the first Sync', () => {
  sync({ state: 'idle' });
  expect(line()).toBe('');
  expect(host.querySelectorAll('button')).toHaveLength(1);
  sync({ state: 'busy', message: 'Reading GitHub tickets and PRs: 3 pages · 5 s' });
  expect(line()).toBe('Reading GitHub tickets and PRs: 3 pages · 5 s');
  expect(host.querySelectorAll('button')).toHaveLength(1);
});

const at = new Date().toISOString();
const fixture = (name: string) => readFileSync(import.meta.dirname + '/fixtures/' + name, 'utf8');
const base = buildSnapshot({
  audit: JSON.parse(fixture('audit.json')) as Audit,
  flow: JSON.parse(fixture('flow.json')) as Flow,
  plan: parseBuildUnits(fixture('build-units.md')),
  generatedAt: at,
});
const pr = (n: number, daysAgo: number) => ({
  number: n,
  title: 'Change ' + n,
  url: 'https://github.com/Example/api/pull/' + n,
  mergedAt: new Date(Date.parse(at) - daysAgo * 86_400_000).toISOString(),
});
const snapshot = {
  ...base,
  stats: { ...base.stats, at },
  sources: {
    ...base.sources,
    github: { repo: 'Example/api', lastRun: { at, ok: true, skipped: null, error: null } },
  },
  prs: { 1: pr(1, 0.01), 2: pr(2, 5), 3: pr(3, 80) },
} as unknown as typeof base;
function overview(over: { folded?: boolean; range?: MergeRange } = {}) {
  const calls = { setFolded: vi.fn(), setRange: vi.fn(), setStatsTab: vi.fn() };
  act(() =>
    root.render(
      <Overview
        s={snapshot}
        tickets={undefined}
        snapFailed={null}
        now={Date.parse(at)}
        statsTab="merges"
        folded={over.folded ?? false}
        range={over.range ?? '12h'}
        {...calls}
        setTip={() => {}}
        tip={null}
        showTip={() => {}}
        hideTip={() => {}}
        showUnmapped={false}
        setShowUnmapped={() => {}}
      />,
    ),
  );
  return calls;
}

it('folds to its tabs, says so to a screen reader, and opens again from the button or a tab', () => {
  let calls = overview();
  expect(button('Hide overview').getAttribute('aria-expanded')).toBe('true');
  click('Hide overview');
  expect(calls.setFolded).toHaveBeenLastCalledWith(true);
  calls = overview({ folded: true });
  expect(host.querySelector('.overview-panel,.merge-summary,.status-column')).toBeNull();
  expect(button('Show overview').getAttribute('aria-expanded')).toBe('false');
  click('Show overview');
  expect(calls.setFolded).toHaveBeenLastCalledWith(false);
  click('Project scope');
  expect(calls.setStatsTab).toHaveBeenLastCalledWith('scope');
  expect(calls.setFolded).toHaveBeenLastCalledWith(false);
});

/** How many calendar months of the map's zone the last `days` days touch. */
function monthsBack(days: number): number {
  const month = (ago: number): string =>
    monthName(new Date(Date.parse(at) - ago * 86_400_000).toISOString());
  return new Set(Array.from({ length: days + 1 }, (_, ago) => month(ago))).size;
}
it.each([
  ['12h', 12, 1],
  ['1d', 24, 1],
  ['30d', 30, 2],
  ['all', monthsBack(80), 3],
] as const)('the %s range draws %i bars holding %i merges', (range, bars, merges) => {
  const calls = overview({ range });
  const drawn = [...host.querySelectorAll('.merge-graph button')];
  expect(drawn).toHaveLength(bars);
  const counted = drawn.map((b) =>
    Number(/: (\d+) merge/.exec(b.getAttribute('aria-label') ?? '')?.[1]),
  );
  expect(counted.reduce((a, b) => a + b, 0)).toBe(merges);
  expect(host.querySelector('.merge-ranges [aria-pressed="true"]')?.textContent).toBe(
    { '12h': '12H', '1d': '1D', '30d': '30D', all: 'ALL' }[range],
  );
  click('30 days');
  expect(calls.setRange).toHaveBeenLastCalledWith('30d');
});
