import { describe, expect, it } from 'vitest';
import { emptyWorkCache, refreshWork } from '../src/readers/work-github.ts';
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
