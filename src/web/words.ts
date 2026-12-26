// SPDX-License-Identifier: AGPL-3.0-only
//
// The words the diagram shows, kept apart from the drawing so they are tested.

import {
  asideWords,
  isAbsorbed,
  statusOf,
  type ProgressTicket,
  type TicketCounts,
} from '../core/ticket-progress.ts';
import { shortTime, stamp } from '../core/time.ts';

export interface View {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}
export const pct = (n: number): string => `${Math.round(n)}%`;

/** A time in the map's zone, for example "14 Oct, 12:40 am". */
export const shortStamp = (iso: string | null | undefined): string =>
  iso ? shortTime(iso) : 'not yet';
/** The callout time format, shared by the loading bay and Seat Gauge. */
export const time = (at: string | null): string => (at ? stamp(at) : 'Pending');

export function stoppedAgo(stoppedAt: string, now: number): string {
  const stopped = Date.parse(stoppedAt);
  if (!Number.isFinite(stopped) || !Number.isFinite(now)) return 'unknown time';
  const elapsed = now - stopped;
  if (elapsed < 0) return 'timestamp ahead of clock';
  if (elapsed < 60_000) return 'just now';
  const [count, unit] =
    elapsed < 3_600_000
      ? [Math.floor(elapsed / 60_000), 'minute']
      : elapsed < 86_400_000
        ? [Math.floor(elapsed / 3_600_000), 'hour']
        : [Math.floor(elapsed / 86_400_000), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/**
 * A ticket card's frozen score: the newest share a re-check or deep sync scored, or null when none did.
 * The audit is retired, so the line only dates the score.
 */
export function scoredLine(
  tickets: readonly Pick<ProgressTicket, 'share'>[] | undefined,
): { readonly label: string; readonly title: string } | null {
  let newest: string | null = null;
  for (const { share } of tickets ?? [])
    if (
      (share?.by === 'luna' || share?.by === 'deep') &&
      share.at &&
      Number.isFinite(Date.parse(share.at))
    )
      if (!newest || Date.parse(share.at) > Date.parse(newest)) newest = share.at;
  if (!newest) return null;
  const when = shortTime(newest);
  return {
    label: `Estimate ${when.split(',')[0]}`,
    title: `Latest stored re-check, ${when}. Earlier estimates may also contribute.`,
  };
}

/** The issue's own state, separate from any completion inherited from a parent. */
export function directCounts(counts: TicketCounts): { open: number; completed: number } {
  let open = 0;
  let completed = 0;
  for (const ticket of counts.tickets) {
    if (isAbsorbed(ticket)) continue;
    const status = statusOf(ticket);
    if (status === 'open') open++;
    if (status === 'done') completed++;
  }
  return { open, completed };
}

/** Keep the meter fraction and explain which tickets actually remain open. */
export function ticketWords(counts: TicketCounts | undefined, bugs = false): string {
  if (!counts?.total) return 'No mapped tickets' + asideWords(counts);
  const direct = directCounts(counts);
  const fraction = `${counts.completed}/${counts.total}`;
  const completion = bugs
    ? `${direct.completed} completed`
    : counts.absorbed
      ? `${fraction} counted complete (${direct.completed} direct, ${counts.completed - direct.completed} via parent)`
      : `${fraction} completed`;
  const unknown = counts.unknown ? ` · ${counts.unknown} closure unknown` : '';
  return `${completion} · ${direct.open} open${asideWords({ ...counts, audited: 0 })}${unknown}`;
}

const grouped = (value: number): string => value.toLocaleString('en-AU');

/** The whole map's tickets after a Sync, for a reader who knows none of the map's own terms. */
export function ticketDoneWords(counts: TicketCounts): string {
  if (!counts.total) return 'No tickets on the map';
  return [
    `${grouped(counts.completed)} of ${grouped(counts.total)} tickets done`,
    `${grouped(directCounts(counts).open)} open`,
    counts.absorbed ? `${grouped(counts.absorbed)} folded into a bigger ticket` : null,
    counts.dropped ? `${grouped(counts.dropped)} closed without being done, not counted` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}
