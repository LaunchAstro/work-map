// SPDX-License-Identifier: AGPL-3.0-only
// Sync places each branch with unmerged work on the section that owns most of the files it changes
// against the default branch. A tie or no owned file is "not placed", never guessed. Each branch's
// answer is kept by its head commit, and a cap bounds the compare calls per Sync.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  currentBranches,
  placeBranches,
  type BranchCache,
  type BranchPlacement,
} from '../src/core/branches.ts';
import { parseBuildUnits, type Audit, type Flow } from '../src/core/plan.ts';
import type { SectionMapFile } from '../src/core/sections.ts';
import { buildSnapshot } from '../src/core/snapshot.ts';
import { refreshBranches } from '../src/readers/branches.ts';
import { readProject, type Project } from '../src/readers/project.ts';
import { BranchList, UnplacedBranches } from '../src/web/Branches.tsx';
import { Overview } from '../src/web/Overview.tsx';
import { currentSnapshot } from '../src/web/snapshot.ts';

const repo = 'Example/app';
const sha = (n: number): string => n.toString(16).padStart(40, '0');
const map: SectionMapFile = {
  repo,
  shared: ['package.json'],
  boxes: { checks: ['src/checks/**'], design: ['src/design/**'] },
};
const sections = ['checks', 'design'];
const cache = (entries: BranchCache['entries'], patch: Partial<BranchCache> = {}): BranchCache => ({
  schema: 'work-map-branches/1',
  repo,
  defaultBranch: 'main',
  checkedAt: '2026-12-23T00:00:00.000Z',
  cap: 200,
  entries,
  unread: [],
  note: null,
  ...patch,
});
const homeOf = (p: BranchPlacement, name: string) => p.branches.find((b) => b.name === name);

describe('a branch is placed by the files it changes', () => {
  it('sits on the section that owns most of its files; shared and unowned files are left out', () => {
    const p = placeBranches({
      cache: cache({
        'fix/one': {
          head: sha(1),
          ahead: 3,
          files: [
            'src/checks/a.ts',
            'src/checks/b.ts',
            'src/design/c.ts',
            'package.json',
            'README.md',
          ],
        },
      }),
      map,
      sections,
      exceptions: {},
    });
    expect(homeOf(p, 'fix/one')).toMatchObject({ home: 'checks', ahead: 3, files: 5 });
  });

  it('places nothing on a tie or with no owned file, and says why', () => {
    const p = placeBranches({
      cache: cache({
        tie: { head: sha(2), ahead: 1, files: ['src/checks/a.ts', 'src/design/b.ts'] },
        loose: { head: sha(3), ahead: 1, files: ['package.json', 'docs/x.md'] },
      }),
      map,
      sections,
      exceptions: {},
    });
    expect(homeOf(p, 'tie')?.home).toBeNull();
    expect(homeOf(p, 'tie')?.why).toMatch(/tie.*checks.*design/);
    expect(homeOf(p, 'loose')?.home).toBeNull();
    expect(homeOf(p, 'loose')?.why).toMatch(/no file a section owns/);
  });

  it('takes an exception over the computed home, outside included', () => {
    const p = placeBranches({
      cache: cache({
        a: { head: sha(4), ahead: 1, files: ['src/checks/a.ts'] },
        b: { head: sha(5), ahead: 1, files: ['src/checks/a.ts', 'src/design/b.ts'] },
        c: { head: sha(6), ahead: 1, files: ['src/checks/a.ts'] },
      }),
      map,
      sections,
      exceptions: {
        [`${repo}:a`]: { home: 'design', reason: 'Moves the design tokens.' },
        [`${repo}:b`]: { home: 'outside', reason: 'Release tooling.' },
        // An exception naming no section on the diagram is ignored.
        [`${repo}:c`]: { home: 'web', reason: 'Old name.' },
      },
    });
    expect(homeOf(p, 'a')).toMatchObject({ home: 'design', why: expect.stringContaining('Moves') });
    expect(homeOf(p, 'b')?.home).toBe('outside');
    expect(homeOf(p, 'c')?.home).toBe('checks');
    expect(currentBranches(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });
});

/** A fake GitHub: the default branch, one page of branches, and a compare answer per head. */
const github = (
  branches: { name: string; head: string }[],
  compares: Record<string, { ahead: number; files: string[] }>,
) => {
  const calls: string[] = [];
  const run = async (args: readonly string[]): Promise<string> => {
    const path = args[1] ?? '';
    calls.push(path);
    if (path === `repos/${repo}`) return JSON.stringify({ default_branch: 'main' });
    if (path.startsWith(`repos/${repo}/branches`))
      return JSON.stringify(branches.map((b) => ({ name: b.name, sha: b.head })));
    const head = /compare\/main\.\.\.([a-f0-9]{40})/.exec(path)?.[1];
    const answer = head ? compares[head] : undefined;
    if (!answer) throw new Error('HTTP 404');
    return JSON.stringify({ ahead_by: answer.ahead, files: answer.files });
  };
  return { run, calls, compares: () => calls.filter((c) => c.includes('/compare/')).length };
};

describe('the branch read on Sync', () => {
  const now = new Date('2026-12-23T00:00:00.000Z');
  const branches = [
    { name: 'main', head: sha(10) },
    { name: 'feat/a', head: sha(11) },
    { name: 'feat/b', head: sha(12) },
    { name: 'merged', head: sha(13) },
  ];
  const compares = {
    [sha(11)]: { ahead: 2, files: ['src/checks/a.ts'] },
    [sha(12)]: { ahead: 1, files: ['src/design/b.ts'] },
    [sha(13)]: { ahead: 0, files: [] },
  };

  it('compares each branch but the default, keeping only those ahead', async () => {
    const gh = github(branches, compares);
    const read = await refreshBranches({ repo, run: gh.run, previous: null, cap: 200, now });
    expect(gh.compares()).toBe(3);
    expect(Object.keys(read.entries).toSorted()).toEqual(['feat/a', 'feat/b', 'merged']);
    expect(read.entries['feat/a']).toEqual({ head: sha(11), ahead: 2, files: ['src/checks/a.ts'] });
    const placed = placeBranches({ cache: read, map, sections, exceptions: {} });
    // A branch with nothing the default branch lacks is not shown.
    expect(placed.branches.map((b) => b.name)).toEqual(['feat/a', 'feat/b']);
  });

  it('skips the compare for a branch whose head has not moved', async () => {
    const first = await refreshBranches({
      repo,
      run: github(branches, compares).run,
      previous: null,
      cap: 200,
      now,
    });
    const moved = branches.map((b) => (b.name === 'feat/b' ? { ...b, head: sha(14) } : b));
    const gh = github(moved, { ...compares, [sha(14)]: { ahead: 2, files: ['src/design/c.ts'] } });
    const second = await refreshBranches({ repo, run: gh.run, previous: first, cap: 200, now });
    expect(gh.compares()).toBe(1);
    expect(gh.calls.some((c) => c.includes(sha(14)))).toBe(true);
    expect(second.entries['feat/a']).toEqual(first.entries['feat/a']);
    expect(second.entries['feat/b']?.head).toBe(sha(14));
  });

  it('stops at the cap, names the branches left unread, and the screen says how many', async () => {
    const gh = github(branches, compares);
    const read = await refreshBranches({ repo, run: gh.run, previous: null, cap: 1, now });
    expect(gh.compares()).toBe(1);
    expect(read.unread).toHaveLength(2);
    const placed = placeBranches({ cache: read, map, sections, exceptions: {} });
    expect(placed.unread).toBe(2);
    const html = renderToStaticMarkup(<UnplacedBranches branches={placed} />);
    expect(html).toContain('2 branches left unread');
    expect(html).toContain('1 compare');
  });

  it("stops when the Sync's time runs out, so a slow read never costs the whole Sync", async () => {
    let time = 0;
    const gh = github(branches, compares);
    const input = {
      repo,
      run: async (args: readonly string[]): Promise<string> => {
        if (args[1]?.includes('/compare/')) time += 10_000;
        return gh.run(args);
      },
      previous: null,
      cap: 200,
      now,
      clock: () => time,
      stopAt: 15_000,
    };
    const read = await refreshBranches(input);
    expect(gh.compares()).toBe(2);
    expect(Object.keys(read.entries)).toEqual(['feat/a', 'feat/b']);
    expect(read.unread).toEqual(['merged']);
  });
});

describe('what the page shows', () => {
  const placed = placeBranches({
    cache: cache({
      'feat/a': { head: sha(1), ahead: 4, files: ['src/checks/a.ts', 'src/checks/b.ts'] },
      tie: { head: sha(2), ahead: 1, files: ['src/checks/a.ts', 'src/design/b.ts'] },
    }),
    map,
    sections,
    exceptions: {},
  });

  it("lists a section's branches with files changed and commits ahead", () => {
    const html = renderToStaticMarkup(<BranchList branches={placed} section="checks" />);
    expect(html).toContain('feat/a');
    expect(html).toContain('2 files changed');
    expect(html).toContain('4 commits ahead');
    expect(html).not.toContain('tie');
  });

  it('lists the branches not placed, with why', () => {
    const html = renderToStaticMarkup(<UnplacedBranches branches={placed} />);
    expect(html).toContain('tie');
    expect(html).toMatch(/tie between checks and design/);
    expect(html).not.toContain('feat/a');
  });
});

const fx = (s: string): string => readFileSync(join(import.meta.dirname, 'fixtures', s), 'utf8');
describe('the Overview', () => {
  const at = '2026-12-23T00:00:00.000Z';
  const snap = buildSnapshot({
    audit: JSON.parse(fx('audit.json')) as Audit,
    flow: JSON.parse(fx('flow.json')) as Flow,
    plan: parseBuildUnits(fx('build-units.md')),
    generatedAt: at,
    github: {
      repo,
      prsThrough: null,
      issuesThrough: null,
      lastRun: { at, skipped: null, partial: false },
    },
    openState: { at, queued: 0 },
  });
  const branches = placeBranches({
    cache: cache(
      { tie: { head: sha(2), ahead: 1, files: ['src/checks/a.ts', 'src/design/b.ts'] } },
      { unread: ['late'] },
    ),
    map,
    sections,
    exceptions: {},
  });
  const render = (value: unknown, showUnmapped: boolean) =>
    renderToStaticMarkup(
      <Overview
        s={currentSnapshot(JSON.parse(JSON.stringify(value)))!}
        tickets={undefined}
        snapFailed={null}
        now={Date.parse(at) + 60_000}
        statsTab="merges"
        setStatsTab={() => {}}
        folded={false}
        setFolded={() => {}}
        range="12h"
        setRange={() => {}}
        setTip={() => {}}
        tip={null}
        showTip={() => {}}
        hideTip={() => {}}
        showUnmapped={showUnmapped}
        setShowUnmapped={() => {}}
      />,
    );

  it('counts the branches not placed, says how many were unread, and lists them with why', () => {
    const closed = render({ ...snap, branches }, false);
    expect(/Branches not placed<\/span><span class="big">([^<]*)</.exec(closed)?.[1]).toBe('1');
    expect(closed).toContain('1 unread');
    const open = render({ ...snap, branches }, true);
    expect(open).toContain('tie between checks and design');
    expect(open).toContain('1 branch left unread');
  });

  it('drops branches of the wrong shape from a snapshot, keeping the rest', () => {
    expect(render({ ...snap, branches: { nope: true } }, false)).not.toContain('Branches');
  });
});

describe('the branch exceptions file', () => {
  const project: Project = {
    version: 1,
    id: 'synthetic',
    title: 'Synthetic',
    roadmapRepo: 'Example/plan',
    productRepo: repo,
    repos: [repo],
    files: { flow: 'flow.json', audit: 'a', plan: 'p', mapping: 'm', sections: 's' },
    lanePrefix: '',
    laneRules: [],
    dependencies: [],
    ticketConventions: {
      readyLabel: 'ready',
      ticketLabels: [],
      mapLabel: 'map',
      ideaLabels: [],
      ideaPattern: '^Idea',
      specLabels: [],
      specPattern: '^Spec',
    },
  };
  const folder = (exceptions?: unknown): string => {
    const dir = mkdtempSync(join(tmpdir(), 'branch-exceptions-'));
    writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
    if (exceptions !== undefined)
      writeFileSync(
        join(dir, 'branch-exceptions.json'),
        typeof exceptions === 'string' ? exceptions : JSON.stringify(exceptions),
      );
    return join(dir, 'project.json');
  };

  it('reads a valid file, and an absent one as none', () => {
    const entry = { home: 'checks', reason: 'One line.' };
    expect(
      readProject(folder({ branches: { [`${repo}:feat/a`]: entry } })).branchExceptions,
    ).toEqual({ [`${repo}:feat/a`]: entry });
    const absent = readProject(folder());
    expect(absent.branchExceptions).toEqual({});
    expect(absent.warnings).toEqual([]);
  });

  it('warns about an invalid file and keeps no exceptions from it, never stopping', () => {
    for (const bad of [
      '{ nope',
      { branches: { [`${repo}:feat/a`]: { home: 'checks' } } },
      { branches: { 'no-colon': { home: 'checks', reason: 'r' } } },
    ]) {
      const read = readProject(folder(bad));
      expect(read.branchExceptions).toEqual({});
      expect(read.warnings).toEqual([expect.stringContaining('branch-exceptions.json')]);
    }
  });
});
