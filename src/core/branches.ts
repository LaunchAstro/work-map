// SPDX-License-Identifier: AGPL-3.0-only
//
// Branches with unmerged work. Sync reads, for each branch but the default, the files it changes
// against the default branch (readers/branches.ts). A branch's home is the section that owns most of
// those files under the section map; shared files and files no section owns are left out. A tie, or no
// owned file at all, is "not placed" and says so. An entry in branch-exceptions.json wins.
import { z } from 'zod';
import { compileSectionMap, ownerOf, type SectionMapFile } from './sections.ts';

const repository = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
const revision = z.string().regex(/^[a-f0-9]{40}$/);
/** A branch name as git allows it, kept to one printable line. */
export const branchName: z.ZodType<string> = z
  .string()
  .min(1)
  .max(255)
  .refine((s) => /^[^\s~^:?*[\\\p{Cc}]+$/u.test(s) && !s.includes('..'));
const file = z.string().min(1).max(2048);

/** The last answer per branch, kept in the data folder by head commit so an unmoved branch is not re-read. */
export interface BranchCache {
  readonly schema: 'work-map-branches/1';
  readonly repo: string;
  readonly defaultBranch: string | null;
  readonly checkedAt: string;
  /** The compare calls one Sync may make. */
  readonly cap: number;
  /** Branch name to its head, commits ahead of the default branch and the files it changes. */
  readonly entries: Readonly<
    Record<
      string,
      { readonly head: string; readonly ahead: number; readonly files: readonly string[] }
    >
  >;
  /** Branches whose head moved or is new, left unread by the cap or a failed compare. */
  readonly unread: readonly string[];
  /** Why the branch list itself could not be read; null when it was. */
  readonly note: string | null;
}
export const BranchCacheSchema: z.ZodType<BranchCache> = z.strictObject({
  schema: z.literal('work-map-branches/1'),
  repo: repository,
  defaultBranch: branchName.nullable(),
  checkedAt: z.iso.datetime(),
  cap: z.number().int().nonnegative(),
  entries: z.record(
    branchName,
    z.strictObject({
      head: revision,
      ahead: z.number().int().nonnegative(),
      files: z.array(file).max(3000),
    }),
  ),
  unread: z.array(branchName),
  note: z.string().nullable(),
});
export function readBranchCache(value: unknown): BranchCache | null {
  const parsed = BranchCacheSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface BranchException {
  readonly home: string;
  readonly reason: string;
}
/** `<owner/repo>:<branch>` to the home it is given and why. */
export type BranchExceptions = Readonly<Record<string, BranchException>>;
export const BranchExceptionsSchema: z.ZodType<{ branches: Record<string, BranchException> }> =
  z.strictObject({
    branches: z.record(
      z.string().refine((key) => {
        const at = key.indexOf(':');
        return (
          at > 0 &&
          repository.safeParse(key.slice(0, at)).success &&
          branchName.safeParse(key.slice(at + 1)).success
        );
      }),
      z.strictObject({ home: z.string().trim().min(1), reason: z.string().trim().min(1) }),
    ),
  });

export interface BranchView {
  readonly name: string;
  readonly url: string;
  readonly ahead: number;
  /** Files changed against the default branch. */
  readonly files: number;
  /** A section id, `outside`, or null when not placed. */
  readonly home: string | null;
  readonly why: string;
}
export interface BranchPlacement {
  readonly repo: string;
  readonly checkedAt: string;
  readonly cap: number;
  /** Branches left unread this Sync. */
  readonly unread: number;
  readonly note: string | null;
  readonly branches: readonly BranchView[];
}
const BranchPlacementSchema: z.ZodType<BranchPlacement> = z.strictObject({
  repo: repository,
  checkedAt: z.iso.datetime(),
  cap: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
  note: z.string().nullable(),
  branches: z.array(
    z.strictObject({
      name: branchName,
      url: z.string().startsWith('https://github.com/'),
      ahead: z.number().int().positive(),
      files: z.number().int().nonnegative(),
      home: z.string().nullable(),
      why: z.string(),
    }),
  ),
});
/** The snapshot's branches, or null when they are not the right shape. */
export function currentBranches(value: unknown): BranchPlacement | null {
  const parsed = BranchPlacementSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Each branch ahead of the default branch, with its home or why it has none. */
export function placeBranches(input: {
  cache: BranchCache;
  map: SectionMapFile;
  /** The diagram's section ids. */
  sections: readonly string[];
  exceptions: BranchExceptions;
}): BranchPlacement {
  const { cache } = input;
  const compiled = compileSectionMap(input.map);
  const onDiagram = new Set(input.sections);
  const branches = Object.entries(cache.entries)
    .filter(([, entry]) => entry.ahead > 0)
    .map(([name, entry]): BranchView => {
      const view = (home: string | null, why: string): BranchView => ({
        name,
        url: `https://github.com/${cache.repo}/tree/${name.split('/').map(encodeURIComponent).join('/')}`,
        ahead: entry.ahead,
        files: entry.files.length,
        home,
        why,
      });
      const key = `${cache.repo}:${name}`;
      const exception = Object.hasOwn(input.exceptions, key) ? input.exceptions[key] : undefined;
      if (exception && (exception.home === 'outside' || onDiagram.has(exception.home)))
        return view(exception.home, `branch exception: ${exception.reason}`);
      const owned = new Map<string, number>();
      for (const path of entry.files) {
        const owner = ownerOf(compiled, path);
        if (owner && owner !== 'shared') owned.set(owner, (owned.get(owner) ?? 0) + 1);
      }
      if (!owned.size) return view(null, 'changes no file a section owns');
      const most = Math.max(...owned.values());
      const top = [...owned].filter(([, n]) => n === most).map(([id]) => id);
      if (top.length > 1)
        return view(
          null,
          `a tie between ${top.toSorted().join(' and ')} at ${plural(most, 'file')} each`,
        );
      const home = top[0]!;
      if (!onDiagram.has(home)) return view(null, `its section ${home} is not on the diagram`);
      return view(home, `${plural(most, 'file')} of ${entry.files.length} in ${home}`);
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return {
    repo: cache.repo,
    checkedAt: cache.checkedAt,
    cap: cache.cap,
    unread: cache.unread.length,
    note: cache.note,
    branches,
  };
}
