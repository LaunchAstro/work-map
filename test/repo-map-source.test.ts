import { describe, expect, it } from 'vitest';
import { compileSectionMap, ownerOf, type SectionMapFile } from '../src/core/sections.ts';
import { refreshRepoMap, sectionMapNow, writeRepoStatus } from '../src/readers/repo-map.ts';

// code-factory#39: on Sync the Work Map reads the section paths from the product repository's own
// section map file (repo-map/1), keeps the last good copy, and uses the settings copy only when no
// repository copy was ever read.
const repoFile = (sections: { id: string; paths: string[] }[], shared = ['*.md']) =>
  JSON.stringify({
    schema: 'repo-map/1',
    about: 'synthetic',
    shared,
    sections: sections.map((s) => ({ ...s, title: s.id, does: 'synthetic' })),
  });
const settingsMap: SectionMapFile = {
  repo: 'Example/app',
  maps: { 'Example/plan#9': 'design' },
  shared: ['*.md'],
  boxes: { design: ['src/ui/**'], checks: ['test/**'] },
};
const answering =
  (text: string) =>
  async (args: readonly string[]): Promise<string> => {
    expect(args).toContain('repos/Example/app/contents/docs/map/sections.json');
    return text;
  };
const failing = (message: string) => async (): Promise<string> => {
  throw new Error(message);
};
const now = new Date('2026-12-23T03:00:00Z');
const run = (): never => {
  throw new Error('exit 2');
};

describe('the Sync reads section paths from the repository (code-factory#39)', () => {
  it('turns the repository file into the section map, keeping the settings map issues', async () => {
    const cache = await refreshRepoMap({
      repo: 'Example/app',
      run: answering(
        repoFile([
          { id: 'design', paths: ['src/ui/**'] },
          { id: 'checks', paths: ['test/**'] },
        ]),
      ),
      previous: null,
      now,
    });
    expect(cache.note).toBeNull();
    const map = sectionMapNow(settingsMap, cache, 'Example/app')!;
    expect(map.boxes).toEqual({ design: ['src/ui/**'], checks: ['test/**'] });
    expect(map.maps).toEqual({ 'Example/plan#9': 'design' });
    expect(map.repo).toBe('Example/app');
  });

  it('places every path the same way with the settings copy of the paths removed', async () => {
    const cache = await refreshRepoMap({
      repo: 'Example/app',
      run: answering(
        repoFile([
          { id: 'design', paths: ['src/ui/**'] },
          { id: 'checks', paths: ['test/**'] },
        ]),
      ),
      previous: null,
      now,
    });
    const stripped: SectionMapFile = { ...settingsMap, boxes: {}, shared: [] };
    const fromRepo = compileSectionMap(sectionMapNow(stripped, cache, 'Example/app')!);
    const fromSettings = compileSectionMap(settingsMap);
    for (const path of ['src/ui/Button.tsx', 'test/a.test.ts', 'README.md', 'other/x.ts'])
      expect(ownerOf(fromRepo, path)).toBe(ownerOf(fromSettings, path));
  });

  it('says so and keeps the last good map when the repository has no map file', async () => {
    const good = await refreshRepoMap({
      repo: 'Example/app',
      run: answering(repoFile([{ id: 'design', paths: ['src/**'] }])),
      previous: null,
      now,
    });
    const after = await refreshRepoMap({
      repo: 'Example/app',
      run: failing('gh: Not Found (HTTP 404)'),
      previous: good,
      now,
    });
    expect(after.note).toMatch(/no section map file/i);
    expect(sectionMapNow(settingsMap, after, 'Example/app')!.boxes).toEqual({
      design: ['src/**'],
    });
  });

  it('refuses a malformed file with the reason and keeps the last good map', async () => {
    const good = await refreshRepoMap({
      repo: 'Example/app',
      run: answering(repoFile([{ id: 'design', paths: ['src/**'] }])),
      previous: null,
      now,
    });
    const bads = ['{', JSON.stringify({ schema: 'repo-map/2', shared: [], sections: [] })];
    const results = await Promise.all(
      bads.map((bad) =>
        refreshRepoMap({ repo: 'Example/app', run: answering(bad), previous: good, now }),
      ),
    );
    for (const after of results) {
      expect(after.note).toMatch(/refused/i);
      expect(sectionMapNow(settingsMap, after, 'Example/app')!.boxes).toEqual({
        design: ['src/**'],
      });
    }
  });

  it('uses the settings copy only when no repository copy was ever read', async () => {
    const never = await refreshRepoMap({
      repo: 'Example/app',
      run: failing('gh: Not Found (HTTP 404)'),
      previous: null,
      now,
    });
    expect(sectionMapNow(settingsMap, never, 'Example/app')).toEqual(settingsMap);
    expect(sectionMapNow(settingsMap, null, 'Example/app')).toEqual(settingsMap);
  });

  it('works with no settings section map at all', async () => {
    const cache = await refreshRepoMap({
      repo: 'Example/app',
      run: answering(repoFile([{ id: 'design', paths: ['src/**'] }])),
      previous: null,
      now,
    });
    expect(sectionMapNow(null, cache, 'Example/app')).toEqual({
      repo: 'Example/app',
      maps: {},
      shared: ['*.md'],
      boxes: { design: ['src/**'] },
    });
  });

  it('ignores a cached copy read from another repository', async () => {
    const other = await refreshRepoMap({
      repo: 'Example/other',
      run: async () => repoFile([{ id: 'design', paths: ['lib/**'] }]),
      previous: null,
      now,
    });
    expect(sectionMapNow(settingsMap, other, 'Example/app')).toEqual(settingsMap);
  });
});

describe('after a complete Sync the status file is written for the operator (code-factory#39)', () => {
  it('runs repo-map status into the data folder with the accepted map copy', () => {
    const calls: (readonly string[])[] = [];
    const said = writeRepoStatus({
      tool: '/tools/repo-map.mjs',
      data: '/data',
      hasCopy: true,
      run: (args) => calls.push(args),
    });
    expect(calls).toEqual([
      [
        '/tools/repo-map.mjs',
        'status',
        '--root',
        '/data',
        '--map',
        'repo-map-sections.json',
        '--snapshot',
        '/data/snapshot.json',
        '--cache',
        '/data/work-cache.json',
        '--out',
        'status.md',
      ],
    ]);
    expect(said).toMatch(/written to status.md/);
  });

  it('writes nothing, saying why, without the tool, without a map copy, or when the tool fails', () => {
    expect(writeRepoStatus({ tool: undefined, data: '/d', hasCopy: true, run })).toMatch(/not set/);
    expect(writeRepoStatus({ tool: '/t', data: '/d', hasCopy: false, run })).toMatch(
      /no section map/,
    );
    expect(writeRepoStatus({ tool: '/t', data: '/d', hasCopy: true, run })).toMatch(/failed/);
  });

  it('hands over the accepted file text, and nothing for a refused one', async () => {
    const seen: string[] = [];
    const text = repoFile([{ id: 'design', paths: ['src/**'] }]);
    await refreshRepoMap({
      repo: 'Example/app',
      run: answering(text),
      previous: null,
      now,
      accepted: (t) => seen.push(t),
    });
    await refreshRepoMap({
      repo: 'Example/app',
      run: answering('{'),
      previous: null,
      now,
      accepted: (t) => seen.push(t),
    });
    expect(seen).toEqual([text]);
  });
});
