// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readAfterSync, runAfterSync, type AfterSyncStep } from '../src/cli/after-sync.ts';
import { createMapSync } from '../src/cli/map-sync.ts';

const at = () => new Date().toISOString();
/** A collector that writes fresh data, complete or not. */
const collector =
  (data: string, calls: string[], complete = true) =>
  async (mode: 'github' | 'agents'): Promise<void> => {
    calls.push(mode);
    const t = at();
    writeFileSync(
      join(data, 'snapshot.json'),
      JSON.stringify({
        schema: 'work-map/4',
        id: 'fixture',
        stages: [],
        prs: {},
        generatedAt: t,
        sources: { github: { lastRun: { at: t, partial: !complete, skipped: false } } },
        work: { at: t, complete: true },
      }),
    );
    writeFileSync(
      join(data, 'agents.json'),
      JSON.stringify({
        schema: 'work-map-agents/2',
        lanes: [],
        generatedAt: t,
        herdr: { ok: true },
      }),
    );
  };
const settings = (data: string) => ({
  app: '.',
  data,
  node: process.execPath,
  project: 'fixed',
  roadmap: 'fixed',
});
const step = { name: 'Ticket labels', command: ['demo-sweep', '--write'] };
const folder = (config?: unknown): string => {
  const data = mkdtempSync(join(tmpdir(), 'after-sync-'));
  if (config !== undefined)
    writeFileSync(
      join(data, 'after-sync.json'),
      typeof config === 'string' ? config : JSON.stringify(config),
    );
  return data;
};

describe('the step after a complete Sync', () => {
  it('runs once, after both reads, and leaves a complete Sync complete', async () => {
    const data = folder({ steps: [step] });
    const calls: string[] = [];
    const sync = createMapSync(settings(data), collector(data, calls), async (s) => {
      calls.push(`after:${s.name}`);
      return { ok: true };
    });
    const result = await sync.run();
    expect(result.status).toBe('complete');
    expect(result.warnings).toBeUndefined();
    expect(calls).toEqual(['github', 'agents', 'after:Ticket labels']);
  });
  it('shows a failed step as a warning but never fails the Sync', async () => {
    const data = folder({ steps: [step] });
    const sync = createMapSync(settings(data), collector(data, []), async () => ({
      ok: false,
      reason: 'HTTP 502',
    }));
    const result = await sync.run();
    expect(result.status).toBe('complete');
    expect(result.warnings).toEqual(['Ticket labels failed: HTTP 502']);
  });
  it("notes the step's summary line after a complete Sync", async () => {
    const data = folder({ steps: [step] });
    const sync = createMapSync(settings(data), collector(data, []), async () => ({
      ok: true,
      summary: 'SWEEP Demo/repo open=4 complete=3 labelled=1 missing=0',
    }));
    const result = await sync.run();
    expect(result.status).toBe('complete');
    expect(result.notes).toEqual([
      'Ticket labels: SWEEP Demo/repo open=4 complete=3 labelled=1 missing=0',
    ]);
  });
  it('does not run after an incomplete Sync', async () => {
    const data = folder({ steps: [step] });
    const ran: string[] = [];
    const sync = createMapSync(settings(data), collector(data, [], false), async (s) => {
      ran.push(s.name);
      return { ok: true };
    });
    expect((await sync.run()).status).toBe('incomplete');
    expect(ran).toEqual([]);
  });
  it('runs nothing when the data folder has no after-sync.json', async () => {
    const data = folder();
    const ran: string[] = [];
    const sync = createMapSync(settings(data), collector(data, []), async (s) => {
      ran.push(s.name);
      return { ok: true };
    });
    const result = await sync.run();
    expect(result.status).toBe('complete');
    expect(result.warnings).toBeUndefined();
    expect(ran).toEqual([]);
  });
  it('warns on an unreadable after-sync.json and still completes', async () => {
    const data = folder('{broken');
    const sync = createMapSync(settings(data), collector(data, []), async () => ({ ok: true }));
    const result = await sync.run();
    expect(result.status).toBe('complete');
    expect(result.warnings).toEqual(['after-sync.json is not valid; no step ran after Sync']);
  });
  it('says what it is doing in the progress file while the step runs', async () => {
    const data = folder({ steps: [step] });
    let seen: unknown = null;
    const sync = createMapSync(settings(data), collector(data, []), async () => {
      seen = JSON.parse(readFileSync(join(data, 'sync-progress.json'), 'utf8'));
      return { ok: true };
    });
    await sync.run();
    expect(seen).toMatchObject({
      schema: 'work-map-sync-progress/1',
      step: 'after',
      label: 'Ticket labels',
    });
  });
});

describe('readAfterSync', () => {
  it('reads the steps, and none from a missing file', () => {
    expect(readAfterSync(folder())).toEqual({ steps: [] });
    expect(readAfterSync(folder({ steps: [step] }))).toEqual({ steps: [step] });
  });
  it('refuses a step without a command', () => {
    expect(readAfterSync(folder({ steps: [{ name: 'x', command: [] }] }))).toEqual({
      steps: [],
      invalid: true,
    });
  });
});

/** A step that runs a line of Node. */
const node = (code: string, timeoutMs?: number): AfterSyncStep => ({
  name: 'demo',
  command: [process.execPath, '-e', code],
  ...(timeoutMs ? { timeoutMs } : {}),
});

describe('runAfterSync', () => {
  it('is ok when the command exits 0', async () => {
    expect(await runAfterSync(node('process.exit(0)'), folder())).toEqual({ ok: true });
  });
  it("gives the command's last error line when it fails", async () => {
    expect(
      await runAfterSync(
        node('console.error("first\\nHTTP 502 on page 3"); process.exit(2)'),
        folder(),
      ),
    ).toEqual({ ok: false, reason: 'HTTP 502 on page 3' });
  });
  it('gives the last output line when a failing command prints no error', async () => {
    expect(
      await runAfterSync(
        node('console.log("FAILED Demo/repo#4 labels not shown after the write"); process.exit(2)'),
        folder(),
      ),
    ).toEqual({ ok: false, reason: 'FAILED Demo/repo#4 labels not shown after the write' });
  });
  it("keeps a passing command's last output line as its summary", async () => {
    expect(
      await runAfterSync(node('console.log("MISSING a\\nSWEEP Demo/repo open=2")'), folder()),
    ).toEqual({
      ok: true,
      summary: 'SWEEP Demo/repo open=2',
    });
  });
  it('gives the exit code when the command prints nothing', async () => {
    expect(await runAfterSync(node('process.exit(3)'), folder())).toEqual({
      ok: false,
      reason: 'exit 3',
    });
  });
  it('stops a command that runs past its time', async () => {
    expect(await runAfterSync(node('setTimeout(() => {}, 60_000)', 300), folder())).toEqual({
      ok: false,
      reason: 'timed out',
    });
  });
  it('reports a command that cannot start', async () => {
    const result = await runAfterSync(
      { name: 'demo', command: [join(folder(), 'no-such-command')] },
      folder(),
    );
    expect(result.ok).toBe(false);
  });
});
