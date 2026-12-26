// SPDX-License-Identifier: AGPL-3.0-only
// The merge chart's ranges: 12 hours, 1 day, 30 days and every merge read, in the map's own days.
import { afterEach, expect, it } from 'vitest';
import type { PrView } from '../src/core/contract.ts';
import { dayStart, showTimesIn } from '../src/core/time.ts';
import { mergeChart } from '../src/web/activity.ts';

afterEach(() => showTimesIn(undefined));
const merged = (...times: string[]): Record<string, PrView> =>
  Object.fromEntries(times.map((mergedAt, i) => [String(i), { mergedAt } as PrView]));
const total = (chart: ReturnType<typeof mergeChart>) =>
  chart.bars.reduce((sum, bar) => sum + bar.count, 0);

it('draws 12 and 24 clock hours, and averages by the hour', () => {
  const prs = merged('2026-10-19T03:10:00Z', '2026-10-18T10:00:00Z', '2026-10-17T10:00:00Z');
  const half = mergeChart(prs, '2026-10-19T03:30:00Z', '12h');
  const day = mergeChart(prs, '2026-10-19T03:30:00Z', '1d');
  expect([half.bars.length, total(half), half.average, half.per]).toEqual([12, 1, 1 / 12, 'hr']);
  expect([day.bars.length, total(day), day.average, day.per]).toEqual([24, 2, 2 / 24, 'hr']);
});

it('draws 30 days that turn at the map zone midnight, the newest one today so far', () => {
  // 14:00Z is midnight in UTC+10: a second apart, two different days.
  const prs = merged('2026-10-18T13:59:59Z', '2026-10-18T14:00:00Z', '2026-09-01T00:00:00Z');
  const chart = mergeChart(prs, '2026-10-19T03:30:00Z', '30d');
  expect(chart.bars).toHaveLength(30);
  expect(chart.bars.slice(-2).map((bar) => bar.count)).toEqual([1, 1]);
  expect(chart.bars.at(-1)?.start).toBe('2026-10-18T14:00:00.000Z');
  expect(chart.bars.at(-1)?.end).toBe('2026-10-19T03:30:00.000Z');
  expect(chart.bars.at(-1)?.label).toBe('19 Oct');
  expect([chart.average, chart.per]).toEqual([2 / 30, 'day']);
});

it('draws every merge by the calendar month, an empty month included', () => {
  const at = '2026-10-19T03:30:00Z';
  // 14:00Z on the 31st is already the 1st in UTC+10.
  const chart = mergeChart(
    merged(
      '2026-07-20T03:00:00Z',
      '2026-08-31T13:59:59Z',
      '2026-09-30T14:00:00Z',
      '2026-10-19T03:00:00Z',
    ),
    at,
    'all',
  );
  expect(chart.each).toBe('month');
  expect(chart.bars.map((bar) => [bar.label, bar.span, bar.count])).toEqual([
    ['Jul', 'July 2026', 1],
    ['Aug', 'August 2026', 1],
    ['Sept', 'September 2026', 0],
    ['Oct', 'October 2026', 2],
  ]);
  expect(chart.bars.at(-1)?.end).toBe('2026-10-19T03:30:00.000Z');
  expect(chart.per).toBe('day');
  // The same month a year apart is two bars.
  const years = mergeChart(merged('2025-10-19T03:00:00Z', '2026-10-19T03:00:00Z'), at, 'all');
  expect(years.bars).toHaveLength(13);
  expect([years.bars[0]?.span, years.bars.at(-1)?.span]).toEqual(['October 2025', 'October 2026']);
});

it('has no bars without a time or a merge, and never counts one after the read', () => {
  expect(mergeChart({}, 'unknown', '30d').bars).toEqual([]);
  expect(mergeChart({}, '2026-10-19T03:30:00Z', 'all').bars).toHaveLength(1);
  expect(total(mergeChart(merged('2026-10-19T04:00:00Z'), '2026-10-19T03:30:00Z', 'all'))).toBe(0);
});

it('finds each midnight across daylight saving, a midnight the clock skips included', () => {
  showTimesIn({ timeZone: 'Australia/Sydney', locale: 'en-AU' });
  // 4 October 2026 has 23 hours in Sydney.
  const start = dayStart(Date.parse('2026-10-04T12:00:00Z'));
  expect(new Date(start).toISOString()).toBe('2026-10-03T14:00:00.000Z');
  expect(new Date(dayStart(start - 1)).toISOString()).toBe('2026-10-02T14:00:00.000Z');
  expect(new Date(dayStart(Date.parse('2026-10-05T01:00:00Z'))).toISOString()).toBe(
    '2026-10-04T13:00:00.000Z',
  );
  // Beirut's clock jumps from midnight to 1 am on 29 March 2026.
  showTimesIn({ timeZone: 'Asia/Beirut', locale: 'en-AU' });
  expect(new Date(dayStart(Date.parse('2026-03-29T10:00:00Z'))).toISOString()).toBe(
    '2026-03-28T22:00:00.000Z',
  );
});
