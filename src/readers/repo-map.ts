// SPDX-License-Identifier: AGPL-3.0-only
//
// code-factory#39: the product repository's own section map file (`repo-map/1`, written and checked by
// Code Factory's repo-map tool) is the source of the section paths. Each Sync reads it at the default
// branch; the data folder keeps the last good copy, so a missing or broken file never blanks the map.
// The settings' section map keeps only its map issues (`maps`); its paths are used only until a
// repository copy has been read once.
import { join } from 'node:path';
import { z } from 'zod';
import type { SectionMapFile } from '../core/sections.ts';

export const REPO_MAP_PATH = 'docs/map/sections.json';

const glob = z.string().min(1).max(1024);
const RepoMapSchema = z.object({
  schema: z.literal('repo-map/1'),
  shared: z.array(glob),
  sections: z.array(
    z.object({
      id: z.string().min(1),
      paths: z.array(glob),
    }),
  ),
});

export interface RepoMapCache {
  readonly schema: 'work-map-repo-map/1';
  readonly repo: string;
  /** When the last good copy was read; null when none ever was. */
  readonly readAt: string | null;
  readonly shared: readonly string[];
  /** Section id to its path globs, in file order. */
  readonly boxes: Readonly<Record<string, readonly string[]>>;
  /** Why the latest read did not replace the copy; null when it did. */
  readonly note: string | null;
  readonly checkedAt: string;
}
const CacheSchema = z.object({
  schema: z.literal('work-map-repo-map/1'),
  repo: z.string(),
  readAt: z.string().nullable(),
  shared: z.array(glob),
  boxes: z.record(z.string(), z.array(glob)),
  note: z.string().nullable(),
  checkedAt: z.string(),
});

/** The cache in the data folder, or null when it is missing or not one. */
export function readRepoMapCache(value: unknown): RepoMapCache | null {
  const parsed = CacheSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parse(text: string): Pick<RepoMapCache, 'shared' | 'boxes'> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('it is not JSON');
  }
  const file = RepoMapSchema.safeParse(json);
  if (!file.success)
    throw new Error(
      `it is not a repo-map/1 file (${file.error.issues[0]?.path.join('.') || 'schema'})`,
    );
  const ids = file.data.sections.map((s) => s.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) throw new Error(`section ${twice} is listed twice`);
  return {
    shared: file.data.shared,
    boxes: Object.fromEntries(file.data.sections.map((s) => [s.id, s.paths])),
  };
}

/** Read the repository's section map at its default branch; on failure keep `previous`, saying why. */
export async function refreshRepoMap(input: {
  repo: string;
  run: (args: readonly string[]) => Promise<string>;
  previous: RepoMapCache | null;
  now: Date;
  /** Called with the file's text when it is read and accepted. */
  accepted?: (text: string) => void;
}): Promise<RepoMapCache> {
  const checkedAt = input.now.toISOString();
  const kept = (note: string): RepoMapCache =>
    input.previous && input.previous.repo === input.repo
      ? { ...input.previous, note, checkedAt }
      : {
          schema: 'work-map-repo-map/1',
          repo: input.repo,
          readAt: null,
          shared: [],
          boxes: {},
          note,
          checkedAt,
        };
  let text: string;
  try {
    text = await input.run([
      'api',
      `repos/${input.repo}/contents/${REPO_MAP_PATH}`,
      '-H',
      'Accept: application/vnd.github.raw',
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return kept(
      /\b404\b|not found/i.test(message)
        ? `No section map file at ${REPO_MAP_PATH} in ${input.repo}; the last good map is kept`
        : `Section map read failed; the last good map is kept`,
    );
  }
  try {
    const parsed = parse(text);
    input.accepted?.(text);
    return {
      schema: 'work-map-repo-map/1',
      repo: input.repo,
      readAt: checkedAt,
      ...parsed,
      note: null,
      checkedAt,
    };
  } catch (error) {
    return kept(
      `Section map refused: ${error instanceof Error ? error.message : String(error)}; the last good map is kept`,
    );
  }
}

/**
 * The section map a Sync uses: the repository copy's paths with the settings' map issues, or the
 * settings map when no repository copy was ever read for the product repository.
 */
export function sectionMapNow(
  settings: SectionMapFile | null,
  cache: RepoMapCache | null,
  productRepo: string,
): SectionMapFile | null {
  if (!cache || cache.repo !== productRepo || cache.readAt === null) return settings;
  return {
    repo: productRepo,
    maps: settings?.maps ?? {},
    shared: cache.shared,
    boxes: cache.boxes,
  };
}

export const CONNECTIONS_PATH = 'docs/map/connections.md';

export interface ConnectionsCache {
  readonly schema: 'work-map-connections/1';
  readonly repo: string;
  /** Section id to the sections its code imports from; null when no good copy was ever read. */
  readonly sections: Readonly<Record<string, readonly string[]>> | null;
  readonly note: string | null;
  readonly checkedAt: string;
}
const ConnectionsSchema = z.object({
  schema: z.literal('work-map-connections/1'),
  repo: z.string(),
  sections: z.record(z.string(), z.array(z.string())).nullable(),
  note: z.string().nullable(),
  checkedAt: z.string(),
});
export function readConnectionsCache(value: unknown): ConnectionsCache | null {
  const parsed = ConnectionsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The generated file's "Sections" list: `- <id> → <id>, <id>` or `- <id> → nothing`. */
function parseConnections(text: string): Record<string, string[]> | null {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === '## Sections');
  if (start < 0) return null;
  const out: Record<string, string[]> = {};
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    const m = /^- ([A-Za-z0-9_-]+) → (.+)$/.exec(line.trim());
    if (!m) continue;
    const to = m[2]!.trim();
    out[m[1]!] = to === 'nothing' ? [] : to.split(',').map((s) => s.trim().replaceAll('`', ''));
  }
  return Object.keys(out).length ? out : null;
}

/** Read the repository's connections file; on failure keep `previous`, saying why. */
export async function refreshConnections(input: {
  repo: string;
  run: (args: readonly string[]) => Promise<string>;
  previous: ConnectionsCache | null;
  now: Date;
}): Promise<ConnectionsCache> {
  const checkedAt = input.now.toISOString();
  const keep = (note: string): ConnectionsCache => ({
    schema: 'work-map-connections/1',
    repo: input.repo,
    sections: input.previous?.repo === input.repo ? input.previous.sections : null,
    note,
    checkedAt,
  });
  let text: string;
  try {
    text = await input.run([
      'api',
      `repos/${input.repo}/contents/${CONNECTIONS_PATH}`,
      '-H',
      'Accept: application/vnd.github.raw',
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return keep(
      /\b404\b|not found/i.test(message)
        ? `No connections file at ${CONNECTIONS_PATH} in ${input.repo}; the last good copy is kept`
        : 'Connections read failed; the last good copy is kept',
    );
  }
  const sections = parseConnections(text);
  return sections
    ? { schema: 'work-map-connections/1', repo: input.repo, sections, note: null, checkedAt }
    : keep('The connections file has no Sections list; the last good copy is kept');
}

export const REPO_MAP_COPY = 'repo-map-sections.json';
export const STATUS_FILE = 'status.md';

/**
 * code-factory#39: after a complete Sync, Code Factory's `repo-map status` writes the repository's
 * status file into the data folder, from the accepted section map copy and the new snapshot, for an
 * operator to commit by an ordinary pull request. Nothing is written to GitHub. Without the tool,
 * or without an accepted copy, it does nothing and says why.
 */
export function writeRepoStatus(input: {
  tool: string | undefined;
  data: string;
  hasCopy: boolean;
  run: (args: readonly string[]) => void;
}): string {
  if (!input.tool) return 'Status file not written: WORK_MAP_REPO_MAP_TOOL is not set';
  if (!input.hasCopy) return 'Status file not written: no section map was read from the repository';
  try {
    input.run([
      input.tool,
      'status',
      '--root',
      input.data,
      '--map',
      REPO_MAP_COPY,
      '--snapshot',
      join(input.data, 'snapshot.json'),
      '--cache',
      join(input.data, 'work-cache.json'),
      '--out',
      STATUS_FILE,
    ]);
    return `Status file written to ${STATUS_FILE} in the data folder`;
  } catch {
    return 'Status file not written: repo-map status failed';
  }
}
