// SPDX-License-Identifier: AGPL-3.0-only
//
// A long Sync's progress. The collector writes it to the data folder at each step; the page reads it while
// the Sync request is open, so a first full read (several minutes) says what it is doing.
import { z } from 'zod';

export type SyncStep =
  'cards' | 'map-gaps' | 'versions' | 'publishing' | 'after' | 'done' | 'failed';
export interface SyncProgress {
  readonly schema: 'work-map-sync-progress/1';
  readonly startedAt: string;
  readonly at: string;
  readonly step: SyncStep;
  /** Pages read for the cards, PRs read for map gaps; 0 otherwise. */
  readonly done: number;
  readonly total: number | null;
  /** The name of the step after Sync that is running (after-sync.ts), for the 'after' step. */
  readonly label?: string | undefined;
}
const time = z.string().refine((at) => Number.isFinite(Date.parse(at)));
export const SyncProgressSchema: z.ZodType<SyncProgress> = z.object({
  schema: z.literal('work-map-sync-progress/1'),
  startedAt: time,
  at: time,
  step: z.enum(['cards', 'map-gaps', 'versions', 'publishing', 'after', 'done', 'failed']),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().nullable(),
  label: z.string().max(60).optional(),
});

const count = (n: number): string => n.toLocaleString('en-AU');
function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

/** The busy line for a progress file, or null when it belongs to an earlier Sync or has finished. */
export function syncProgressMessage(
  value: unknown,
  requestedAt: number,
  now: number,
): string | null {
  const parsed = SyncProgressSchema.safeParse(value);
  if (!parsed.success) return null;
  const p = parsed.data;
  // The collector starts after the request; allow for clocks a few seconds apart.
  if (Date.parse(p.startedAt) < requestedAt - 5_000) return null;
  const took = elapsed(now - Date.parse(p.startedAt));
  switch (p.step) {
    case 'cards':
      return `Reading GitHub tickets and PRs: ${count(p.done)} pages · ${took}`;
    case 'map-gaps':
      return p.total === null
        ? `Reading map gaps · ${took}`
        : `Reading map gaps: ${count(p.done)} of ${count(p.total)} PRs · ${took}`;
    case 'versions':
      return `Checking site versions · ${took}`;
    case 'publishing':
      return `Publishing the map · ${took}`;
    case 'after':
      return `${p.label ?? 'Finishing'} after Sync · ${took}`;
    default:
      return null;
  }
}
