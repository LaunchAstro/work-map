import { describe, expect, it } from 'vitest';
import { emptyWorkCache, probeChanges, refreshWork } from '../src/readers/work-github.ts';
import { emptyCache, refresh } from '../src/readers/github.ts';
import { readShrinking, pager } from '../src/readers/page-retry.ts';
import { refreshMapGaps } from '../src/readers/map-gaps.ts';
import type { Project } from '../src/readers/project.ts';

// RELAYKICK1332: GitHub answers 502 when a PR card page (files, comments, timeline) is too big. The read
// halves the page size on each 502 down to a floor, backs off between tries, and carries on from the
// cursor it reached, never reading a page twice or starting over.
const project: Project = {
  version: 1,
  id: 'demo',
  title: 'Demo',
  roadmapRepo: 'Acme/roadmap',
  productRepo: 'Acme/app',
  repos: ['Acme/app'],
  files: { flow: 'a', audit: 'b', plan: 'c', mapping: 'd', sections: 'e' },
  lanePrefix: 'L-',
  laneRules: [],
  ticketConventions: {
    readyLabel: 'merge-ready',
    ticketLabels: [],
    mapLabel: 'map',
    ideaLabels: [],
    ideaPattern: 'idea',
    specLabels: [],
    specPattern: 'spec',
  },
  dependencies: [],
};
const t0 = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const MERGED = 60;

/** A fake GitHub whose merged-PR pages fail with 502 above `largest` PRs, from `from` onwards. */
function fakeGithub(largest: number, from = 0) {
  const asked: { offset: number; size: number; ok: boolean }[] = [];
  const run = async (args: readonly string[]): Promise<string> => {
    if (args[1] === 'rate_limit')
      return JSON.stringify({
        resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
      });
    const query = args.join(' ');
    const state = /pullRequests\(states:(\w+)/.exec(query)?.[1];
    const size = Number(/pullRequests\(states:\w+,first:(\d+)/.exec(query)?.[1] ?? 100);
    const cursor = args.find((a) => a.startsWith('cursor='));
    const offset = cursor ? Number(cursor.slice('cursor='.length)) : 0;
    const all =
      state === 'MERGED'
        ? Array.from({ length: MERGED }, (_u, i) => ({
            number: i + 1,
            title: `Merged ${i + 1}`,
            body: null,
            url: `https://github.com/Acme/app/pull/${i + 1}`,
            createdAt: iso(t0 - 30 * 86_400_000),
            updatedAt: iso(t0 - (i + 1) * 60_000),
            headRefName: `b-${i + 1}`,
            headRepository: { nameWithOwner: 'Acme/app' },
            labels: { totalCount: 0, nodes: [] },
            latestOpinionatedReviews: { totalCount: 0, nodes: [] },
            comments: { totalCount: 0, nodes: [] },
            closingIssuesReferences: { totalCount: 0, nodes: [] },
            timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] },
            files: { totalCount: 0, nodes: [] },
          }))
        : [];
    if (state === 'MERGED') {
      const ok = size <= largest || offset < from;
      asked.push({ offset, size, ok });
      if (!ok) throw new Error('Command failed: gh api graphql\ngh: HTTP 502');
    }
    const nodes = all.slice(offset, offset + size);
    const hasNextPage = offset + size < all.length;
    return JSON.stringify({
      data: {
        rateLimit: { remaining: 4900 },
        repository: {
          [state ? 'pullRequests' : 'issues']: {
            pageInfo: { hasNextPage, endCursor: hasNextPage ? String(offset + size) : null },
            nodes,
          },
        },
      },
    });
  };
  return { run, asked };
}

describe('a PR card page GitHub answers with 502', () => {
  it('halves the page, backs off and carries on from where it was, reading every PR once', async () => {
    const github = fakeGithub(6, 25);
    const waits: number[] = [];
    const cache = await refreshWork({
      project,
      cache: emptyWorkCache('demo'),
      run: github.run,
      now: new Date(t0),
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(cache.error).toBeNull();
    expect(cache.mergedPrs).toHaveLength(MERGED);
    // The first page read fine; at 25 the 502s began: 25 failed, then 12, then 6 worked.
    expect(github.asked.slice(0, 4)).toEqual([
      { offset: 0, size: 25, ok: true },
      { offset: 25, size: 25, ok: false },
      { offset: 25, size: 12, ok: false },
      { offset: 25, size: 6, ok: true },
    ]);
    // Never a page read twice, never back to the start.
    const read = github.asked.filter((a) => a.ok).map((a) => a.offset);
    expect(new Set(read).size).toBe(read.length);
    expect(read).toEqual(read.toSorted((a, b) => a - b));
    // Each retry waited longer than the one before.
    expect(waits.length).toBe(2);
    expect(waits[1]!).toBeGreaterThan(waits[0]!);
  });

  it('stops at the floor and says which page size it reached', async () => {
    const github = fakeGithub(0);
    const cache = await refreshWork({
      project,
      cache: emptyWorkCache('demo'),
      run: github.run,
      now: new Date(t0),
      sleep: async () => {},
    });
    expect(cache.error).toMatch(/502.*page size 3/);
    expect(github.asked.map((a) => a.size)).toEqual([25, 12, 6, 3]);
  });

  it('does not retry an error that is not a 502', async () => {
    let calls = 0;
    const cache = await refreshWork({
      project,
      cache: emptyWorkCache('demo'),
      run: async (args) => {
        if (args[1] === 'rate_limit')
          return JSON.stringify({
            resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
          });
        if (/states:MERGED/.test(args.join(' '))) {
          calls++;
          throw new Error('gh: HTTP 401');
        }
        return JSON.stringify({
          data: {
            rateLimit: { remaining: 4900 },
            repository: {
              issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          },
        });
      },
      now: new Date(t0),
      sleep: async () => {},
    });
    expect(cache.error).toMatch(/401/);
    expect(calls).toBe(1);
  });
});

describe('an issue card page GitHub answers with 502', () => {
  it('halves the issue page too and carries on from its cursor, reading every issue once', async () => {
    const ISSUES = 250;
    const asked: { offset: number; size: number; ok: boolean }[] = [];
    const ticketProject: Project = {
      ...project,
      progress: { basis: 'ticket-count', repositories: { 'Acme/app': 'app' } },
    };
    const cache = await refreshWork({
      project: ticketProject,
      cache: emptyWorkCache('demo'),
      now: new Date(t0),
      sleep: async () => {},
      run: async (args) => {
        if (args[1] === 'rate_limit')
          return JSON.stringify({
            resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
          });
        const query = args.join(' ');
        const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
        if (/pullRequests\(states/.test(query))
          return JSON.stringify({
            data: { rateLimit: { remaining: 4900 }, repository: { pullRequests: empty } },
          });
        const size = Number(/issues\(first:(\d+)/.exec(query)?.[1] ?? 0);
        const cursor = args.find((a) => a.startsWith('cursor='));
        const offset = cursor ? Number(cursor.slice('cursor='.length)) : 0;
        const ok = size <= 25 || offset < 100;
        asked.push({ offset, size, ok });
        if (!ok) throw new Error('Command failed: gh api graphql\ngh: HTTP 502');
        const nodes = Array.from({ length: ISSUES }, (_u, i) => ({
          number: i + 1,
          title: `Issue ${i + 1}`,
          body: '',
          url: `https://github.com/Acme/app/issues/${i + 1}`,
          state: 'OPEN',
          stateReason: null,
          updatedAt: iso(t0 - (i + 1) * 60_000),
          repository: { nameWithOwner: 'Acme/app' },
          parent: null,
          labels: { totalCount: 0, nodes: [] },
          blockedBy: { totalCount: 0, nodes: [] },
          closedAt: null,
          duplicateOf: null,
          comments: { totalCount: 0, nodes: [] },
        })).slice(offset, offset + size);
        const hasNextPage = offset + size < ISSUES;
        return JSON.stringify({
          data: {
            rateLimit: { remaining: 4900 },
            repository: {
              issues: {
                pageInfo: { hasNextPage, endCursor: hasNextPage ? String(offset + size) : null },
                nodes,
              },
            },
          },
        });
      },
    });
    expect(cache.error).toBeNull();
    expect(Object.keys(cache.issues)).toHaveLength(ISSUES);
    expect(asked.slice(0, 4)).toEqual([
      { offset: 0, size: 100, ok: true },
      { offset: 100, size: 100, ok: false },
      { offset: 100, size: 50, ok: false },
      { offset: 100, size: 25, ok: true },
    ]);
    const read = asked.filter((a) => a.ok).map((a) => a.offset);
    expect(new Set(read).size).toBe(read.length);
  });
});

const offsetOf = (args: readonly string[], name = 'cursor'): number => {
  const c = args.find((a) => a.startsWith(`${name}=`));
  return c ? Number(c.slice(name.length + 1)) : 0;
};
const bad = (): never => {
  throw new Error('Command failed: gh api graphql\ngh: HTTP 502');
};

describe('the shared page reader', () => {
  it('passes a page through, halves on 502 or 504 or a timeout, and stops at the floor', async () => {
    const sizes: number[] = [];
    const p = pager(40);
    const text = await readShrinking({
      pager: p,
      what: 'a read',
      args: (size) => [String(size)],
      run: async ([size]) => {
        sizes.push(Number(size));
        if (Number(size) > 10) throw new Error(sizes.length === 1 ? 'HTTP 504' : 'timed out');
        return 'ok';
      },
      sleep: async () => {},
    });
    expect(text).toBe('ok');
    expect(sizes).toEqual([40, 20, 10]);
    expect(p.size).toBe(10);
  });
});

describe('the issue links sweep GitHub answers with 502', () => {
  it('halves the links page on the changed-only read and finishes it', async () => {
    const sizes: number[] = [];
    const issue = (n: number) => ({
      number: n,
      title: `Issue ${n}`,
      body: '',
      url: `https://github.com/Acme/app/issues/${n}`,
      state: 'OPEN',
      stateReason: null,
      updatedAt: iso(t0 - n * 60_000),
      repository: { nameWithOwner: 'Acme/app' },
      parent: null,
      labels: { totalCount: 0, nodes: [] },
      blockedBy: { totalCount: 0, nodes: [] },
      closedAt: null,
      duplicateOf: null,
      comments: { totalCount: 0, nodes: [] },
    });
    const run = async (args: readonly string[]): Promise<string> => {
      if (args[1] === 'rate_limit')
        return JSON.stringify({
          resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
        });
      const query = args.join(' ');
      const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
      if (/pullRequests\(states/.test(query))
        return JSON.stringify({
          data: { rateLimit: { remaining: 4900 }, repository: { pullRequests: empty } },
        });
      const size = Number(/issues\(first:(\d+)/.exec(query)?.[1] ?? 0);
      const offset = offsetOf(args);
      const all = Array.from({ length: 120 }, (_u, i) => issue(i + 1));
      if (query.includes('CREATED_AT')) {
        sizes.push(size);
        if (size > 30) bad();
        const nodes = all.slice(offset, offset + size).map((i) => ({
          number: i.number,
          repository: i.repository,
          parent: null,
          blockedBy: { totalCount: 0, nodes: [] },
        }));
        const more = offset + size < all.length;
        return JSON.stringify({
          data: {
            rateLimit: { remaining: 4900 },
            repository: {
              issues: {
                pageInfo: { hasNextPage: more, endCursor: more ? String(offset + size) : null },
                nodes,
              },
            },
          },
        });
      }
      const nodes = all.slice(offset, offset + size);
      const more = offset + size < all.length;
      return JSON.stringify({
        data: {
          rateLimit: { remaining: 4900 },
          repository: {
            issues: {
              pageInfo: { hasNextPage: more, endCursor: more ? String(offset + size) : null },
              nodes,
            },
          },
        },
      });
    };
    const first = await refreshWork({
      project,
      cache: emptyWorkCache('demo'),
      run,
      now: new Date(t0),
      sleep: async () => {},
    });
    expect(first.error).toBeNull();
    const second = await refreshWork({
      project,
      cache: first,
      run,
      now: new Date(t0 + 60_000),
      sleep: async () => {},
    });
    expect(second.error).toBeNull();
    expect(sizes.slice(0, 3)).toEqual([100, 50, 25]);
    expect(Object.keys(second.issues)).toHaveLength(120);
  });
});

describe('the change probe GitHub answers with 502', () => {
  it('halves the probe page and still answers', async () => {
    const sizes: number[] = [];
    const out = await probeChanges({
      repos: ['Acme/app'],
      since: t0 - 3_600_000,
      remaining: 5000,
      floor: 100,
      sleep: async () => {},
      run: async (args) => {
        const size = Number(/first:(\d+)/.exec(args.join(' '))?.[1] ?? 0);
        sizes.push(size);
        if (size > 50) bad();
        return JSON.stringify({
          data: {
            rateLimit: { remaining: 4900 },
            search: {
              issueCount: 1,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                { kind: 'Issue', updatedAt: iso(t0), repository: { nameWithOwner: 'Acme/app' } },
              ],
            },
          },
        });
      },
    });
    expect(sizes).toEqual([100, 50]);
    expect(out.changes?.get('Acme/app')?.issues).toBe(true);
  });
});

describe('the merges read GitHub answers with 502', () => {
  it('halves the merges page and carries on from its cursor', async () => {
    const asked: { offset: number; n: number; ok: boolean }[] = [];
    const merged = Array.from({ length: 80 }, (_u, i) => ({
      number: i + 1,
      title: `PR ${i + 1}`,
      body: 'Why: x',
      url: `https://github.com/Acme/app/pull/${i + 1}`,
      mergedAt: iso(t0 - (i + 1) * 60_000),
      updatedAt: iso(t0 - (i + 1) * 60_000),
      headRefName: `b-${i + 1}`,
      labels: { nodes: [] },
    }));
    const { cache, log } = await refresh({
      cache: emptyCache(),
      repo: 'Acme/app',
      now: new Date(t0),
      sleep: async () => {},
      run: async (args) => {
        if (args[1] === 'rate_limit')
          return JSON.stringify({
            resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
          });
        const n = Number(args.find((a) => a.startsWith('n='))?.slice(2) ?? 0);
        const offset = offsetOf(args, 'prCursor');
        const ok = n <= 12 || offset < 50;
        asked.push({ offset, n, ok });
        if (!ok) bad();
        const more = offset + n < merged.length;
        return JSON.stringify({
          data: {
            rateLimit: { cost: 1, remaining: 4900 },
            repository: {
              pullRequests: {
                pageInfo: { hasNextPage: more, endCursor: more ? String(offset + n) : null },
                nodes: merged.slice(offset, offset + n),
              },
            },
            search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          },
        });
      },
    });
    expect(log.error).toBeUndefined();
    expect(Object.keys(cache.prs)).toHaveLength(80);
    expect(asked.slice(0, 4)).toEqual([
      { offset: 0, n: 50, ok: true },
      { offset: 50, n: 50, ok: false },
      { offset: 50, n: 25, ok: false },
      { offset: 50, n: 12, ok: true },
    ]);
  });
});

describe('a map-gap batch GitHub answers with 502', () => {
  it('reads the batch again in halves and completes the report', async () => {
    const head = 'a'.repeat(40);
    const base = 'b'.repeat(40);
    const prs = Array.from({ length: 12 }, (_u, i) => ({
      key: `Demo/product#${i + 1}`,
      number: i + 1,
      headRefOid: head,
    }));
    const batches: number[] = [];
    const result = await refreshMapGaps({
      map: { repo: 'Demo/product', shared: [], boxes: { task: ['src/**'] } },
      prs,
      inventoryComplete: true,
      now: new Date(t0),
      sleep: async () => {},
      run: async (args) => {
        if (args[1] === 'rate_limit')
          return JSON.stringify({
            resources: { core: { remaining: 5000 }, graphql: { remaining: 5000 } },
          });
        const query = args.find((a) => a.startsWith('query=')) ?? '';
        const numbers = [...query.matchAll(/p(\d+): pullRequest/g)].map((m) => Number(m[1]));
        batches.push(numbers.length);
        if (numbers.length > 3) bad();
        return JSON.stringify({
          data: {
            rateLimit: { remaining: 4999 },
            repository: Object.fromEntries(
              numbers.map((n) => [
                `p${n}`,
                {
                  headRefOid: head,
                  baseRefOid: base,
                  ...(query.includes('files(')
                    ? {
                        files: {
                          totalCount: 1,
                          pageInfo: { hasNextPage: false, endCursor: null },
                          nodes: [{ path: `src/${n}.ts` }],
                        },
                      }
                    : {}),
                },
              ]),
            ),
          },
        });
      },
    });
    expect(result.report).toMatchObject({ complete: true, prsRead: 12 });
    expect(batches[0]).toBe(12);
    expect(Math.max(...batches.slice(1))).toBeLessThanOrEqual(12);
    expect(batches.filter((b) => b <= 3).length).toBeGreaterThan(0);
  });
});
