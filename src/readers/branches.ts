// SPDX-License-Identifier: AGPL-3.0-only
//
// The branch read on Sync: the repository's branches, and for each one but the default whose head is
// new or moved, the files it changes against the default branch (GitHub's compare endpoint). Each
// answer is kept by head commit, so a Sync re-reads only branches that moved, and `cap` bounds the
// compare calls one Sync makes and `stopAt` its time; the rest are named as unread and read on a later Sync.
//
// Cost: REST only, no GraphQL points. One call for the default branch, one per hundred branches, and
// at most `cap` compare calls (each 502 retry counts against the cap).
import { z } from 'zod';
import { branchName, type BranchCache } from '../core/branches.ts';
import { RETRY_MS, TOO_BIG, realSleep } from './page-retry.ts';

export const DEFAULT_COMPARE_CAP = 200;
const PAGE = 100;
/** Stops a runaway listing: 5,000 branches. */
const MAX_PAGES = 50;
const TRIES = 3;

const revision = z.string().regex(/^[a-f0-9]{40}$/);
const listing = z.array(z.object({ name: z.string(), sha: z.string() }));
const compareAnswer = z.object({
  ahead_by: z.number().int().nonnegative(),
  files: z.array(z.string().min(1).max(2048)).max(3000),
});

export async function refreshBranches(input: {
  repo: string;
  run: (args: readonly string[]) => Promise<string>;
  previous: BranchCache | null;
  /** The compare calls this Sync may make. */
  cap: number;
  now: Date;
  /** No compare starts after this time (ms); the branches left are unread. Unset, only the cap bounds the read. */
  stopAt?: number | undefined;
  clock?: () => number;
  /** Waits before a compare GitHub answered 502 for is asked again; real time by default. */
  sleep?: (ms: number) => Promise<void>;
}): Promise<BranchCache> {
  const { repo, run } = input;
  const sleep = input.sleep ?? realSleep;
  const clock = input.clock ?? Date.now;
  const stopAt = input.stopAt ?? Infinity;
  const checkedAt = input.now.toISOString();
  const prior = input.previous?.repo === repo ? input.previous : null;
  const kept = (note: string): BranchCache => ({
    schema: 'work-map-branches/1',
    repo,
    defaultBranch: prior?.defaultBranch ?? null,
    checkedAt,
    cap: input.cap,
    entries: prior?.entries ?? {},
    unread: prior?.unread ?? [],
    note,
  });
  let defaultBranch: string;
  const branches: { name: string; head: string }[] = [];
  try {
    const repository = z
      .object({ default_branch: branchName })
      .parse(
        JSON.parse(
          await run(['api', `repos/${repo}`, '--jq', '{default_branch: .default_branch}']),
        ),
      );
    defaultBranch = repository.default_branch;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const rows = listing.parse(
        JSON.parse(
          // oxlint-disable-next-line no-await-in-loop -- each page follows the last
          await run([
            'api',
            `repos/${repo}/branches?per_page=${PAGE}&page=${page}`,
            '--jq',
            '[.[] | {name: .name, sha: .commit.sha}]',
          ]),
        ),
      );
      for (const row of rows)
        if (branchName.safeParse(row.name).success && revision.safeParse(row.sha).success)
          branches.push({ name: row.name, head: row.sha });
      if (rows.length < PAGE) break;
    }
  } catch {
    return kept('Branch list read failed; the last branches read are kept');
  }
  const entries: Record<string, BranchCache['entries'][string]> = {};
  const unread: string[] = [];
  let calls = 0;
  for (const branch of branches.toSorted((a, b) => a.name.localeCompare(b.name))) {
    if (branch.name === defaultBranch) continue;
    const before =
      prior && prior.defaultBranch === defaultBranch && Object.hasOwn(prior.entries, branch.name)
        ? prior.entries[branch.name]
        : undefined;
    if (before?.head === branch.head) {
      entries[branch.name] = before;
      continue;
    }
    let answer: z.infer<typeof compareAnswer> | null = null;
    for (let attempt = 0; attempt < TRIES && calls < input.cap && clock() < stopAt; attempt++) {
      calls++;
      try {
        answer = compareAnswer.parse(
          JSON.parse(
            // oxlint-disable-next-line no-await-in-loop -- one compare at a time keeps within the cap
            await run([
              'api',
              `repos/${repo}/compare/${encodeURIComponent(defaultBranch)}...${branch.head}?per_page=100`,
              '--jq',
              '{ahead_by: .ahead_by, files: [.files[]?.filename]}',
            ]),
          ),
        );
        break;
      } catch (error) {
        if (!TOO_BIG.test(error instanceof Error ? error.message : String(error))) break;
        // oxlint-disable-next-line no-await-in-loop -- back off before asking again
        await sleep(RETRY_MS * 2 ** attempt);
      }
    }
    if (answer)
      entries[branch.name] = {
        head: branch.head,
        ahead: answer.ahead_by,
        files: [...new Set(answer.files)],
      };
    else unread.push(branch.name);
  }
  return {
    schema: 'work-map-branches/1',
    repo,
    defaultBranch,
    checkedAt,
    cap: input.cap,
    entries,
    unread,
    note: null,
  };
}
