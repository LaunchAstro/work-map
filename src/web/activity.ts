import type { PrView } from '../core/contract.ts';
import {
  dayLabel,
  dayStart,
  hourLabel,
  hourSpan,
  hourStart,
  monthLabel,
  monthName,
} from '../core/time.ts';

export type MergeHour = { start: string; end: string; count: number };
export type MergeAxis = { readonly ceiling: number; readonly ticks: readonly number[] };

export function mergeAxis(hours: readonly Pick<MergeHour, 'count'>[]): MergeAxis {
  const max = Math.max(0, ...hours.map((hour) => hour.count));
  if (max === 0) return { ceiling: 1, ticks: [0, 1] };
  const target = Math.max(1, max / 3);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find((factor) => factor * magnitude >= target)! * magnitude;
  const ceiling = Math.ceil(max / step) * step;
  return { ceiling, ticks: Array.from({ length: ceiling / step + 1 }, (_, i) => i * step) };
}

export function mergeHours(
  prs: Readonly<Record<string, PrView>>,
  at: string,
  hours = 6,
): MergeHour[] {
  const end = Date.parse(at);
  if (!Number.isFinite(end)) return [];
  const hour = 3_600_000;
  return Array.from({ length: hours }, (_, i) => {
    const start = end - (hours - i) * hour;
    const until = start + hour;
    return {
      start: new Date(start).toISOString(),
      end: new Date(until).toISOString(),
      count: Object.values(prs).filter((pr) => {
        const merged = Date.parse(pr.mergedAt);
        return merged > start && merged <= until;
      }).length,
    };
  });
}

/**
 * #257: clock hours for the merge chart, oldest first, the newest being the hour so far. The hours are the
 * map zone's, which may be half an hour off UTC's or change length with daylight saving, so each bar starts
 * where that zone's clock started its hour.
 */
export function clockHours(
  prs: Readonly<Record<string, PrView>>,
  at: string,
  hours: number,
): MergeHour[] {
  const end = Date.parse(at);
  if (!Number.isFinite(end) || hours < 1) return [];
  const starts = [hourStart(end)];
  while (starts.length < hours) starts.unshift(hourStart(starts[0]! - 1));
  return starts.map((start, i) => {
    const until = starts[i + 1] ?? end;
    // Each bar starts on its hour; only the hour so far also holds the moment of the read.
    const last = i === hours - 1;
    return {
      start: new Date(start).toISOString(),
      end: new Date(until).toISOString(),
      count: Object.values(prs).filter((pr) => {
        const merged = Date.parse(pr.mergedAt);
        return merged >= start && (last ? merged <= until : merged < until);
      }).length,
    };
  });
}

/** How far back the merge chart reaches. */
export const MERGE_RANGES = ['12h', '1d', '30d', 'all'] as const;
export type MergeRange = (typeof MERGE_RANGES)[number];
export interface MergeBar extends MergeHour {
  readonly label: string;
  readonly span: string;
}
export interface MergeChart {
  readonly bars: readonly MergeBar[];
  readonly each: 'hour' | 'day' | 'month';
  /** Merges per hour or per day over the whole range; null with no bars. */
  readonly average: number | null;
  readonly per: 'hr' | 'day';
}

/** The starts of the last `count` days in the map's zone, oldest first, today's last. */
function dayStarts(end: number, count: number): number[] {
  const starts = [dayStart(end)];
  while (starts.length < count) starts.push(dayStart(starts.at(-1)! - 1));
  return starts.toReversed();
}

const monthOf = (at: number): string => monthName(new Date(at).toISOString());

/**
 * The merge chart for a range: clock hours for 12 hours and a day, the map's own days for 30, and
 * calendar months for every merge read, the first from its first merge and the newest so far.
 */
export function mergeChart(
  prs: Readonly<Record<string, PrView>>,
  at: string,
  range: MergeRange,
): MergeChart {
  const end = Date.parse(at);
  if (range === '12h' || range === '1d') {
    const hours = range === '12h' ? 12 : 24;
    const rolling = mergeHours(prs, at, hours);
    return {
      bars: clockHours(prs, at, hours).map(({ start, end: until, count }) => ({
        start,
        end: until,
        count,
        label: hourLabel(start),
        span: hourSpan(start, until),
      })),
      each: 'hour',
      average: rolling.length ? rolling.reduce((sum, hour) => sum + hour.count, 0) / hours : null,
      per: 'hr',
    };
  }
  if (!Number.isFinite(end)) return { bars: [], each: 'day', average: null, per: 'day' };
  const merges = Object.values(prs)
    .map((pr) => Date.parse(pr.mergedAt))
    .filter((merged) => merged <= end);
  let days = dayStarts(end, range === '30d' ? 30 : 1);
  if (range === 'all') {
    const first = dayStart(merges.reduce((least, merged) => Math.min(least, merged), end));
    const back = [days[0]!];
    while (back.at(-1)! > first) back.push(dayStart(back.at(-1)! - 1));
    days = back.toReversed();
  }
  const monthly = range === 'all';
  const starts = monthly
    ? days.filter((start, i) => i === 0 || monthOf(start) !== monthOf(days[i - 1]!))
    : days;
  const bars = starts.map((start, i) => {
    const until = starts[i + 1] ?? end;
    const last = i === starts.length - 1;
    const from = new Date(start).toISOString();
    return {
      start: from,
      end: new Date(until).toISOString(),
      count: merges.filter((merged) => merged >= start && (last || merged < until)).length,
      label: monthly ? monthLabel(from) : dayLabel(from),
      span: monthly ? monthName(from) : dayLabel(from),
    };
  });
  return {
    bars,
    each: monthly ? 'month' : 'day',
    average: bars.reduce((sum, bar) => sum + bar.count, 0) / days.length,
    per: 'day',
  };
}
