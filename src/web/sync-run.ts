// SPDX-License-Identifier: AGPL-3.0-only
//
// One Sync's outcome, as a plain function (#181): asks the server to re-read GitHub and the round context,
// then re-reads the map data. Its fetcher and data reads are passed in, so it is tested without React.
import type { AgentsSnapshot, Snapshot } from '../core/contract.ts';
import { SyncResultSchema, type SyncResult } from '../core/sync.ts';
import { ticketCountMap } from '../core/ticket-progress.ts';
import type { VersionsSnapshot } from '../core/versions.ts';
import { mapPath } from './map-path.ts';
import { ticketSyncOutcome } from './ticket-sync.ts';
import { syncProgressMessage } from '../core/sync-progress.ts';

export type SyncUi =
  | { state: 'idle' }
  | {
      state: 'busy' | 'complete' | 'incomplete' | 'failed';
      message: string;
    };
export interface SyncSources {
  readonly snapshot: () => Promise<Snapshot>;
  readonly agents: () => Promise<AgentsSnapshot>;
  readonly versions: () => Promise<VersionsSnapshot>;
  /** The collector's progress file, read while the Sync request is open. */
  readonly progress?: (() => Promise<unknown>) | undefined;
}

/** Whether the browser's site versions are as new as this completed Sync says they must be. */
function versionsCurrent(
  result: Extract<SyncResult, { status: 'complete' }>,
  read: PromiseSettledResult<VersionsSnapshot> | undefined,
): boolean {
  if (read?.status !== 'fulfilled') return !result.versionsRequired;
  const { checkedAt, error, sites } = read.value;
  if (
    result.versionsRequired &&
    (!result.versionsAt ||
      sites.length === 0 ||
      Date.parse(checkedAt) < Date.parse(result.versionsAt))
  )
    return false;
  return (
    !error &&
    // A sandbox on another build is only a note.
    sites.every((site) => site.state === 'current' || site.role === 'sandbox') &&
    !(sites.length > 0 && Date.parse(checkedAt) < Date.parse(result.snapshotAt) - 60_000)
  );
}

/**
 * The Sync line's last state, or null when the caller stopped listening. `progress` gets the busy states
 * on the way. Site version faults are a warning on the line, never a reason for incomplete (#206).
 */
export async function runSync(input: {
  readonly fetcher: typeof fetch;
  readonly search: string;
  readonly sources: SyncSources;
  readonly progress: (state: SyncUi) => void;
  readonly live?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
  /** How often the progress file is read while the Sync runs. */
  readonly pollMs?: number | undefined;
}): Promise<SyncUi | null> {
  const live = input.live ?? (() => true);
  const now = input.now ?? Date.now;
  const requestedAt = now();
  const syncRequestedAt = new Date(requestedAt).toISOString();
  input.progress({ state: 'busy', message: 'Reading GitHub and round context…' });
  // A first full read takes minutes: show the collector's own progress until the request answers.
  let open = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  const readProgress = input.sources.progress;
  const poll = async (read: () => Promise<unknown>): Promise<void> => {
    await new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, input.pollMs ?? 2_000);
    });
    if (!open) return;
    const message = syncProgressMessage(await read().catch(() => null), requestedAt, now());
    if (open && message && live()) input.progress({ state: 'busy', message });
    if (open) await poll(read);
  };
  if (readProgress) void poll(readProgress).catch(() => {});
  try {
    let response: Response;
    try {
      response = await input.fetcher(mapPath('/sync', input.search), {
        method: 'POST',
        credentials: 'omit',
        headers: { 'X-Work-Map-Sync': '1', 'Content-Type': 'application/json' },
      });
    } finally {
      // Stop polling now: the map is read straight away, and `open` keeps a late progress read off the line.
      open = false;
      clearTimeout(timer);
      wake?.();
    }
    if (!response.ok) throw new Error('Sync request failed');
    const parsed = SyncResultSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error('Sync response unavailable');
    const result = parsed.data;
    const reads = await Promise.allSettled([input.sources.snapshot(), input.sources.agents()]);
    const versionRead = await Promise.allSettled([input.sources.versions()]);
    if (!live()) return null;
    const serverWarnings = result.warnings ?? [];
    const refreshedSnapshot = reads[0];
    if (
      result.status === 'incomplete' &&
      refreshedSnapshot?.status === 'fulfilled' &&
      ticketCountMap(refreshedSnapshot.value)
    ) {
      const warnings = [...result.reasons, ...serverWarnings];
      if (reads[1]?.status === 'rejected') warnings.push('Round context browser read pending');
      if (result.versionsRequired && versionRead[0]?.status === 'rejected')
        warnings.push('Site version browser read pending');
      const outcome = ticketSyncOutcome(
        refreshedSnapshot.value,
        null,
        syncRequestedAt,
        now(),
        warnings,
      );
      return {
        state: 'incomplete',
        message: `${outcome.message} · Seat Gauge checked separately`,
      };
    }
    if (reads.some((read) => read.status === 'rejected'))
      throw new Error('Sync finished; map read failed');
    if (result.status !== 'complete')
      return {
        state: result.status === 'incomplete' ? 'incomplete' : 'failed',
        message:
          result.status === 'incomplete'
            ? 'Sync incomplete; source data is pending'
            : 'Sync failed; try again',
      };
    const [snapshotRead, agentsRead] = reads;
    if (
      snapshotRead?.status !== 'fulfilled' ||
      agentsRead?.status !== 'fulfilled' ||
      !Number.isFinite(Date.parse(snapshotRead.value.generatedAt)) ||
      !Number.isFinite(Date.parse(agentsRead.value.generatedAt)) ||
      Date.parse(snapshotRead.value.generatedAt) < Date.parse(result.snapshotAt) ||
      Date.parse(agentsRead.value.generatedAt) < Date.parse(result.agentsAt)
    )
      throw new Error('Updated data is still pending');
    // Say which site differs and why; a sandbox difference is a plain note.
    const versionWarning = serverWarnings.length
      ? serverWarnings.map((warning) => ` · ${warning} (warning)`).join('')
      : !versionsCurrent(result, versionRead[0])
        ? ' · site versions pending (warning)'
        : '';
    const versionNote = (result.notes ?? []).map((note) => ` · note: ${note}`).join('');
    const gaps = snapshotRead.value.mapGaps;
    const readWarning =
      gaps && !gaps.complete
        ? gaps.prsExpected > 0 && gaps.prsRead < gaps.prsExpected
          ? ` · map gaps ${gaps.prsRead.toLocaleString('en-AU')} of ${gaps.prsExpected.toLocaleString('en-AU')} PRs read; Sync again to continue`
          : ' · map gaps pending'
        : '';
    if (ticketCountMap(snapshotRead.value)) {
      const outcome = ticketSyncOutcome(snapshotRead.value, null, syncRequestedAt, now());
      return {
        state: outcome.status === 'complete' && !readWarning ? 'complete' : 'incomplete',
        message: `${outcome.message}${readWarning}${versionWarning}${versionNote} · Seat Gauge checked separately`,
      };
    }
    return {
      state: readWarning ? 'incomplete' : 'complete',
      message: `GitHub up to date${readWarning}${versionWarning}${versionNote} · Seat Gauge checked separately`,
    };
  } catch (error) {
    return { state: 'failed', message: error instanceof Error ? error.message : 'Sync failed' };
  }
}
