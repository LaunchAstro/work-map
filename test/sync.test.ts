import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createMapSync,
  isLocalSyncRequest,
  isLocalReadRequest,
  runCollector,
  SYNC_DEADLINE_MS,
  syncEvidence,
} from '../src/cli/map-sync.ts';
import { SyncResultSchema } from '../src/core/sync.ts';

const now = Date.now();
const at = new Date(now + 1000).toISOString();
const snapshot = {
  schema: 'work-map/4',
  id: 'fixture',
  stages: [],
  prs: {},
  generatedAt: at,
  sources: { github: { lastRun: { at, partial: false, skipped: false } } },
  work: { at, complete: true },
};
const agents = { schema: 'work-map-agents/2', lanes: [], generatedAt: at, herdr: { ok: true } };

/** One site row of a versions read. */
const site = (
  name: string,
  role: 'live' | 'sandbox' | undefined,
  sha: string,
  merges: number | null,
  reason = '',
) => ({
  name,
  origin: `https://${name}`,
  buildUrl: `https://${name}/build.json`,
  ...(role ? { role } : {}),
  state: merges === null ? 'pending' : 'current',
  build: sha.slice(0, 12),
  sha,
  merges,
  reason,
  lastKnown: null,
});
describe('manual data sync', () => {
  it('rejects foreign, parameterised, body-carrying and unmarked requests', () => {
    const req = {
      method: 'POST',
      url: '/sync',
      headers: {
        host: '127.0.0.1:4317',
        origin: 'http://127.0.0.1:4317',
        'x-work-map-sync': '1',
        'content-type': 'application/json',
      },
    };
    expect(isLocalSyncRequest(req, 4317)).toBe(true);
    expect(isLocalReadRequest({ headers: { host: '127.0.0.1:4317' } }, 4317)).toBe(true);
    expect(isLocalReadRequest({ headers: { host: 'foreign.test:4317' } }, 4317)).toBe(false);
    expect(
      isLocalReadRequest(
        { headers: { host: '127.0.0.1:4317', origin: 'https://foreign.test' } },
        4317,
      ),
    ).toBe(false);
    for (const changed of [
      { method: 'GET' },
      { url: '/sync?command=anything' },
      { headers: { ...req.headers, origin: 'https://foreign.test' } },
      { headers: { ...req.headers, host: 'foreign.test:4317' } },
      { headers: { ...req.headers, 'content-length': '2' } },
      { headers: { ...req.headers, 'transfer-encoding': 'chunked' } },
      { headers: { ...req.headers, 'x-work-map-sync': undefined } },
      { headers: { ...req.headers, 'sec-fetch-site': 'cross-site' } },
    ])
      expect(isLocalSyncRequest({ ...req, ...changed }, 4317)).toBe(false);
  });
  it('requires fresh complete GitHub, planning and herdr evidence even after exit zero', () => {
    expect(syncEvidence(snapshot, agents, now, now).status).toBe('complete');
    expect(syncEvidence({ ...snapshot, schema: 'old' }, agents, now, now).status).toBe('failed');
    for (const s of [
      { ...snapshot, generatedAt: new Date(now - 1).toISOString() },
      { ...snapshot, sources: { github: { lastRun: { at, skipped: true, partial: false } } } },
      { ...snapshot, sources: { github: { lastRun: { at, partial: true } } } },
      { ...snapshot, work: { at, complete: false, error: 'context unavailable' } },
    ])
      expect(syncEvidence(s, agents, now, now).status).toBe('incomplete');
    expect(syncEvidence(snapshot, { ...agents, herdr: { ok: false } }, now, now).status).toBe(
      'incomplete',
    );
  });
  it('joins concurrent requests, resets after completion and does not invoke inference', async () => {
    const data = mkdtempSync(join(tmpdir(), 'map-sync-'));
    const calls: string[] = [];
    const sync = createMapSync(
      { app: '.', data, node: process.execPath, project: 'fixed', roadmap: 'fixed' },
      async (mode) => {
        calls.push(mode);
        await new Promise((resolve) => setTimeout(resolve, 15));
        const freshAt = new Date().toISOString();
        writeFileSync(
          join(data, 'snapshot.json'),
          JSON.stringify({
            ...snapshot,
            generatedAt: freshAt,
            sources: { github: { lastRun: { at: freshAt, partial: false } } },
            work: { at: freshAt, complete: true },
          }),
        );
        writeFileSync(
          join(data, 'agents.json'),
          JSON.stringify({ ...agents, generatedAt: freshAt }),
        );
      },
    );
    const a = sync.run(),
      b = sync.run();
    expect(a).toBe(b);
    expect((await a).status).toBe('complete');
    expect(calls).toEqual(['github', 'agents']);
    await sync.run();
    expect(calls).toEqual(['github', 'agents', 'github', 'agents']);
  });
  it('fails on a failed GitHub read without reading lanes, and starts nothing else', async () => {
    const calls: string[] = [];
    const sync = createMapSync(
      {
        app: '.',
        data: mkdtempSync(join(tmpdir(), 'map-sync-')),
        node: process.execPath,
        project: 'fixed',
        roadmap: 'fixed',
      },
      async (mode) => {
        calls.push(mode);
        throw new Error('GitHub read failed');
      },
    );
    expect(await sync.run()).toEqual({
      status: 'failed',
      reason: 'GitHub read failed',
      versionsRequired: false,
    });
    expect(calls).toEqual(['github']);
  });
  it.each(['missing', 'malformed', 'pending', 'old', 'current', 'disabled'])(
    'checks configured version publication during Sync: %s',
    async (kind) => {
      const data = mkdtempSync(join(tmpdir(), 'map-version-sync-'));
      if (kind !== 'disabled') writeFileSync(join(data, 'versions.config.json'), '[]');
      const sync = createMapSync(
        { app: '.', data, node: process.execPath, project: 'fixed', roadmap: 'fixed' },
        async () => {
          const freshAt = new Date().toISOString();
          writeFileSync(
            join(data, 'snapshot.json'),
            JSON.stringify({
              ...snapshot,
              generatedAt: freshAt,
              sources: { github: { lastRun: { at: freshAt, partial: false } } },
              work: { at: freshAt, complete: true },
            }),
          );
          writeFileSync(
            join(data, 'agents.json'),
            JSON.stringify({ ...agents, generatedAt: freshAt }),
          );
          if (kind === 'malformed') writeFileSync(join(data, 'versions.json'), '{broken');
          else if (kind !== 'missing' && kind !== 'disabled')
            writeFileSync(
              join(data, 'versions.json'),
              JSON.stringify({
                schema: 'work-map-versions/1',
                repo: 'Demo/product',
                checkedAt: kind === 'old' ? '2020-01-01T00:00:00Z' : freshAt,
                main: 'a'.repeat(40),
                sites: [
                  {
                    name: 'Demo',
                    origin: 'https://demo.example.com',
                    buildUrl: 'https://demo.example.com/build.json',
                    state: kind === 'pending' ? 'pending' : 'current',
                    build: 'a'.repeat(12),
                    sha: 'a'.repeat(40),
                    merges: kind === 'pending' ? null : 0,
                    reason: '',
                    lastKnown: null,
                  },
                ],
              }),
            );
        },
      );
      // #206: a site version fault is a warning beside a complete Sync, never a reason for incomplete.
      const result = await sync.run();
      expect(result).toMatchObject({ status: 'complete', versionsRequired: kind !== 'disabled' });
      // The warning names what is wrong instead of saying the read is incomplete.
      expect(result.warnings).toEqual(
        {
          missing: ['Site versions could not be read'],
          malformed: ['Site versions could not be read'],
          pending: ['Demo (live) version is pending'],
          old: ['Site versions were not read in this Sync'],
          current: undefined,
          disabled: undefined,
        }[kind],
      );
    },
  );
  it('gives a Sync collector a long bounded deadline and passes its stop time on, so a first full read fits one press', async () => {
    const app = mkdtempSync(join(tmpdir(), 'map-sync-stop-'));
    const { mkdirSync, readFileSync } = await import('node:fs');
    mkdirSync(join(app, 'src/cli'), { recursive: true });
    const argv = join(app, 'argv.json');
    writeFileSync(
      join(app, 'src/cli/generate.ts'),
      `require('fs').writeFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv.slice(2)));`,
    );
    // A first full read takes about eight minutes, map gaps more: the old five-minute cut-off stopped it.
    expect(SYNC_DEADLINE_MS).toBeGreaterThanOrEqual(20 * 60_000);
    expect(SYNC_DEADLINE_MS).toBeLessThanOrEqual(30 * 60_000);
    const before = Date.now();
    await runCollector('github', {
      app,
      data: app,
      project: 'fixed',
      roadmap: 'fixed',
      node: process.execPath,
    });
    const args = JSON.parse(readFileSync(argv, 'utf8')) as string[];
    expect(args.slice(0, 2)).toEqual(['github', '--sync']);
    const stopAt = Date.parse(args[args.indexOf('--stop-at') + 1] ?? '');
    expect(stopAt).toBeGreaterThanOrEqual(before + SYNC_DEADLINE_MS);
    expect(stopAt).toBeLessThanOrEqual(Date.now() + SYNC_DEADLINE_MS);
  });
  describe('the live site is judged, a sandbox only noted', () => {
    const main = 'a'.repeat(40);
    const old = 'b'.repeat(40);
    const evidence = (sites: unknown[]) =>
      syncEvidence(snapshot, agents, now, now, {
        required: true,
        value: {
          schema: 'work-map-versions/1',
          repo: 'Demo/product',
          checkedAt: at,
          main,
          sites,
        },
      });
    const offMain = 'Served revision is not an ancestor of main';
    it('a sandbox on a build off main is a plain note on a complete Sync, never a warning', () => {
      const result = evidence([
        site('shop.example.com', 'live', main, 0),
        site('sandbox.example.com', 'sandbox', old, null, offMain),
      ]);
      expect(result).toMatchObject({ status: 'complete' });
      expect(result.warnings).toBeUndefined();
      expect(result.notes).toEqual([
        'sandbox.example.com (sandbox) runs a build that is not on main (bbbbbbbb)',
      ]);
    });
    it('the live site off main is named with the reason', () => {
      const result = evidence([
        site('shop.example.com', 'live', old, null, offMain),
        site('sandbox.example.com', 'sandbox', main, 0),
      ]);
      expect(result).toMatchObject({ status: 'complete' });
      expect(result.warnings).toEqual([
        'shop.example.com (live) runs a build that is not on main (bbbbbbbb)',
      ]);
      expect(result.notes).toBeUndefined();
    });
    it('the live site behind main says by how many merged PRs; a site with no role counts as live', () => {
      const result = evidence([site('shop.example.com', undefined, main, 3)]);
      expect(result.warnings).toEqual(['shop.example.com (live) is 3 merged PRs behind main']);
    });
  });
  it('times out an owned child group including a resistant descendant before allowing another run', async () => {
    const app = mkdtempSync(join(tmpdir(), 'map-sync-child-'));
    const { mkdirSync, existsSync } = await import('node:fs');
    mkdirSync(join(app, 'src/cli'), { recursive: true });
    const marker = join(app, 'orphan');
    const ready = join(app, 'ready');
    writeFileSync(
      join(app, 'src/cli/generate.ts'),
      `import { spawn } from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(ready)},'ready');process.on('SIGTERM',()=>{});setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker)},'orphan'),900);setInterval(()=>{},100);`)}], {stdio:'ignore'});process.on('SIGTERM',()=>{});setInterval(()=>{},100);`,
    );
    await expect(
      runCollector(
        'github',
        { app, data: app, project: 'fixed', roadmap: 'fixed', node: process.execPath },
        250,
      ),
    ).rejects.toThrow('timed out');
    expect(existsSync(ready)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(marker)).toBe(false);
  });
  it('kernel locks serialize publication, allow shared readers and reject checkout mutation while read-owned', async () => {
    const data = mkdtempSync(join(tmpdir(), 'map-lock-'));
    const script = resolvePath('ops/hold-lock.pl');
    const start = (shared: boolean, ms: number): Promise<number> =>
      new Promise((resolve) => {
        const child = spawn('perl', [
          script,
          join(data, 'lock'),
          '0',
          ...(shared ? ['--shared'] : []),
          process.execPath,
          '-e',
          `setTimeout(()=>{},${ms})`,
        ]);
        child.on('exit', (code) => resolve(code ?? 1));
      });
    const held = start(true, 250);
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(await start(true, 20)).toBe(0);
    expect(await start(false, 20)).toBe(75);
    expect(await held).toBe(0);
    expect(await start(false, 20)).toBe(0);
  });
});

it('keeps GitHub Sync independent of intentionally pending Seat Gauge data', async () => {
  const { SEAT_GAUGE_PENDING } = await import('../src/core/loading-bay.ts');
  expect(
    syncEvidence(
      snapshot,
      {
        ...agents,
        herdr: { ok: false, error: SEAT_GAUGE_PENDING },
        agentSource: { state: 'pending', reason: SEAT_GAUGE_PENDING },
      },
      now,
      now,
    ).status,
  ).toBe('complete');
});

it('the shared Sync reply schema refuses unreadable completion times', () => {
  expect(
    SyncResultSchema.safeParse({
      status: 'complete',
      snapshotAt: 'not-a-time',
      agentsAt: 'not-a-time',
      versionsRequired: false,
    }).success,
  ).toBe(false);
});

it('every Sync reply the server builds is one the screen reads', async () => {
  const replies = [
    syncEvidence(snapshot, agents, now, now),
    syncEvidence({ ...snapshot, schema: 'old' }, agents, now, now),
    syncEvidence({ ...snapshot, work: { at, complete: false } }, agents, now, now),
    syncEvidence(snapshot, agents, now, now, { required: true, value: null }),
  ];
  const data = mkdtempSync(join(tmpdir(), 'map-sync-'));
  const sync = createMapSync(
    { app: '.', data, node: process.execPath, project: 'fixed', roadmap: 'fixed' },
    async () => {
      throw new Error('Collector failed');
    },
  );
  replies.push(await sync.run());
  writeFileSync(join(data, 'versions.config.json'), '[]');
  replies.push(await sync.run());
  for (const reply of replies)
    expect(SyncResultSchema.safeParse(reply).success, JSON.stringify(reply)).toBe(true);
});
