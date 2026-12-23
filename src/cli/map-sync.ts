import {
  currentTicketProgress,
  ticketCountMap,
  ticketProgressCurrent,
} from '../core/ticket-progress.ts';
import { SEAT_GAUGE_PENDING } from '../core/loading-bay.ts';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { SNAPSHOT_SCHEMA, AGENTS_SCHEMA } from '../core/contract.ts';
import type { SyncResult } from '../core/sync.ts';
import { currentVersions, siteVersionFindings } from '../core/versions.ts';
import type { SyncProgress } from '../core/sync-progress.ts';
import {
  readAfterSync,
  runAfterSync,
  type AfterSyncResult,
  type AfterSyncStep,
} from './after-sync.ts';

export type SyncSettings = {
  app: string;
  data: string;
  node: string;
  project: string;
  roadmap: string;
};
export type Collector = (mode: 'github' | 'agents', settings: SyncSettings) => Promise<void>;
export function isLocalReadRequest(req: Pick<IncomingMessage, 'headers'>, port: number): boolean {
  return (
    req.headers.host === `127.0.0.1:${port}` &&
    (req.headers.origin === undefined || req.headers.origin === `http://127.0.0.1:${port}`)
  );
}
export function isLocalSyncRequest(
  req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>,
  port: number,
): boolean {
  const origin = `http://127.0.0.1:${port}`;
  return (
    req.method === 'POST' &&
    req.url === '/sync' &&
    req.headers.host === `127.0.0.1:${port}` &&
    req.headers.origin === origin &&
    req.headers['x-work-map-sync'] === '1' &&
    req.headers['content-type'] === 'application/json' &&
    (req.headers['sec-fetch-site'] === undefined ||
      req.headers['sec-fetch-site'] === 'same-origin') &&
    req.headers['transfer-encoding'] === undefined &&
    (req.headers['content-length'] === undefined || req.headers['content-length'] === '0')
  );
}
/**
 * How long the Sync button's GitHub read may run. A first full read takes about eight minutes and its map gaps
 * several more; the collector gets the stop time and fits its map-gap read inside it.
 */
export const SYNC_DEADLINE_MS: number = 25 * 60_000;
export async function runCollector(
  mode: 'github' | 'agents',
  settings: SyncSettings,
  deadline: number = mode === 'github' ? SYNC_DEADLINE_MS : 300_000,
): Promise<void> {
  const stopAt = new Date(Date.now() + deadline).toISOString();
  const child = spawn(
    settings.node,
    [
      join(settings.app, 'src/cli/generate.ts'),
      mode,
      // #242: the Sync button reads the cards that changed too; the timer alone reads only the merge panel.
      ...(mode === 'github' ? ['--sync', '--stop-at', stopAt] : []),
      '--project',
      settings.project,
      '--repo-root',
      settings.roadmap,
      '--data',
      settings.data,
    ],
    { cwd: settings.app, detached: true, stdio: 'ignore' },
  );
  await new Promise<void>((resolve, reject) => {
    let expired = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals): void => {
      if (child.pid)
        try {
          process.kill(-child.pid, signal);
        } catch {}
    };
    const timer = setTimeout(() => {
      expired = true;
      kill('SIGTERM');
      escalation = setTimeout(() => kill('SIGKILL'), 500);
    }, deadline);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (escalation) clearTimeout(escalation);
      if (expired) kill('SIGKILL');
      if (expired) reject(new Error('Refresh timed out'));
      else if (code === 75) reject(new Error('Collectors are busy; try Sync again'));
      else if (code !== 0)
        reject(new Error(`${mode === 'github' ? 'GitHub' : 'Lane'} read failed`));
      else resolve();
    });
  });
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}
function writtenSince(value: unknown, since: number): value is string {
  return (
    typeof value === 'string' && Number.isFinite(Date.parse(value)) && Date.parse(value) >= since
  );
}
export function syncEvidence(
  snapshot: unknown,
  agents: unknown,
  githubStart: number,
  agentsStart: number,
  versions?: { required: boolean; value: unknown },
): SyncResult {
  const s = record(snapshot),
    a = record(agents);
  const run = record(record(record(s['sources'])['github'])['lastRun']);
  const work = record(s['work']);
  // An agents file without herdr (#310) reads as herdr not ok.
  const herdr: Record<string, unknown> =
    a['herdr'] === undefined ? { ok: false } : record(a['herdr']);
  const reasons: string[] = [];
  const warnings: string[] = [];
  const versionsRequired = versions?.required ?? false;
  const v = versionsRequired ? currentVersions(versions?.value) : null;
  if (
    s['schema'] !== SNAPSHOT_SCHEMA ||
    typeof s['id'] !== 'string' ||
    !Array.isArray(s['stages']) ||
    !s['prs'] ||
    typeof s['prs'] !== 'object' ||
    a['schema'] !== AGENTS_SCHEMA ||
    !Array.isArray(a['lanes'])
  )
    return { status: 'failed', reason: 'Published data has an invalid contract', versionsRequired };
  if (!writtenSince(s['generatedAt'], githubStart) || !writtenSince(run['at'], githubStart))
    reasons.push('GitHub data is not fresh');
  if (run['error'] || run['partial'] !== false || run['skipped'])
    reasons.push('GitHub read is incomplete');
  if (!writtenSince(work['at'], githubStart) || work['complete'] !== true || work['error'])
    reasons.push('Planning read is incomplete');
  if (ticketCountMap(s)) {
    const tickets = currentTicketProgress(s['ticketProgress']);
    if (!tickets || !ticketProgressCurrent(tickets) || !writtenSince(tickets.at, githubStart))
      reasons.push('Ticket issue census is incomplete');
  }
  const source = record(a['agentSource']);
  const intentionallyPending =
    source['state'] === 'pending' &&
    source['reason'] === SEAT_GAUGE_PENDING &&
    herdr['ok'] === false;
  if (
    !writtenSince(a['generatedAt'], agentsStart) ||
    (!intentionallyPending && (herdr['ok'] !== true || herdr['error']))
  )
    reasons.push('Lane read is incomplete');
  const notes: string[] = [];
  if (versionsRequired) {
    // #206: site versions are warnings or notes; they never make the whole Sync incomplete.
    const found = siteVersionFindings(v, githubStart);
    warnings.push(...found.warnings);
    notes.push(...found.notes);
  }
  const warned = {
    ...(warnings.length ? { warnings } : {}),
    ...(notes.length ? { notes } : {}),
  };
  return reasons.length
    ? { status: 'incomplete', reasons, versionsRequired, ...warned }
    : {
        status: 'complete',
        snapshotAt: String(s['generatedAt']),
        agentsAt: String(a['generatedAt']),
        versionsRequired,
        ...(v ? { versionsAt: v.checkedAt } : {}),
        ...warned,
      };
}
export type AfterSync = (step: AfterSyncStep, data: string) => Promise<AfterSyncResult>;
/** The page's progress line for a step after Sync; a courtesy, so a failed write is ignored. */
function afterProgress(data: string, step: 'after' | 'done', label?: string): void {
  const now = new Date().toISOString();
  const progress: SyncProgress = {
    schema: 'work-map-sync-progress/1',
    startedAt: now,
    at: now,
    step,
    done: 0,
    total: null,
    ...(label ? { label } : {}),
  };
  try {
    const tmp = join(data, `.sync-progress.json.${process.pid}`);
    writeFileSync(tmp, JSON.stringify(progress));
    renameSync(tmp, join(data, 'sync-progress.json'));
  } catch {}
}
/**
 * The steps in after-sync.json, run one at a time after a complete Sync only. A failed step, or a file that
 * cannot be read, becomes a warning: the Sync stays complete.
 */
async function withAfterSync(
  result: SyncResult,
  data: string,
  after: AfterSync,
): Promise<SyncResult> {
  if (result.status !== 'complete') return result;
  const { steps, invalid } = readAfterSync(data);
  const warnings = [...(result.warnings ?? [])];
  const notes = [...(result.notes ?? [])];
  if (invalid) warnings.push('after-sync.json is not valid; no step ran after Sync');
  // One step at a time, in the file's order.
  const failed = await steps.reduce<Promise<string[]>>(async (earlier, step) => {
    const list = await earlier;
    afterProgress(data, 'after', step.name);
    const done = await after(step, data).catch((error: unknown): AfterSyncResult => ({
      ok: false,
      reason: error instanceof Error ? error.message.slice(0, 180) : 'did not run',
    }));
    if (done.ok) {
      if (done.summary) notes.push(`${step.name}: ${done.summary}`);
      return list;
    }
    return [...list, `${step.name} failed: ${done.reason}`];
  }, Promise.resolve([]));
  warnings.push(...failed);
  if (steps.length) afterProgress(data, 'done');
  return {
    ...result,
    ...(warnings.length ? { warnings } : {}),
    ...(notes.length ? { notes } : {}),
  };
}
export function createMapSync(
  settings: SyncSettings,
  collect: Collector = runCollector,
  after: AfterSync = runAfterSync,
): { run(): Promise<SyncResult> } {
  let running: Promise<SyncResult> | null = null;
  const run = (): Promise<SyncResult> => {
    if (running) return running;
    running = (async (): Promise<SyncResult> => {
      const versionsRequired = existsSync(join(settings.data, 'versions.config.json'));
      try {
        const githubStart = Date.now();
        await collect('github', settings);
        const agentsStart = Date.now();
        await collect('agents', settings);
        const [s, a] = await Promise.all(
          ['snapshot.json', 'agents.json'].map(
            async (name) =>
              JSON.parse(await readFile(join(settings.data, name), 'utf8')) as unknown,
          ),
        );
        let v: unknown = null;
        if (versionsRequired) {
          try {
            v = JSON.parse(await readFile(join(settings.data, 'versions.json'), 'utf8'));
          } catch {}
        }
        const evidence = syncEvidence(s, a, githubStart, agentsStart, {
          required: versionsRequired,
          value: v,
        });
        return await withAfterSync(evidence, settings.data, after);
      } catch (error) {
        return {
          status: 'failed',
          reason: error instanceof Error ? error.message.slice(0, 180) : 'Refresh failed',
          versionsRequired,
        };
      }
    })().finally(() => {
      running = null;
    });
    return running;
  };
  return { run };
}
