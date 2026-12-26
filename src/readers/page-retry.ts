// SPDX-License-Identifier: AGPL-3.0-only
//
// RELAYKICK1332: GitHub answers 502 (or 504, or "timed out") when a page of cards is too big to build
// in time, and one such page used to fail a whole Sync. Every paged read in the Sync fetch asks for its
// pages through `readShrinking`: on such an answer it halves that read's page, waits longer, and asks
// again from the same cursor, so the pages already read stand and the read never starts over. At the
// floor it stops and names the page size reached. Any other error is passed on at once.

/** GitHub's answers when a page took too long to build, and execFileSync's when a read's own limit stopped it. */
export const TOO_BIG: RegExp = /HTTP 50[24]\b|timed out|timeout|ETIMEDOUT|something went wrong/i;
export const PAGE_FLOOR: number = 3;
export const RETRY_MS: number = 2_000;

/** One paged read's page size, kept small for the rest of the read once halved. */
export interface Pager {
  size: number;
  readonly full: number;
}
export const pager = (full: number): Pager => ({ size: full, full });

export async function readShrinking(input: {
  pager: Pager;
  /** Names the read in the error at the floor, such as "Acme/app issues". */
  what: string;
  /** The arguments for one page of the given size, from the read's current cursor. */
  args: (size: number) => readonly string[];
  run: (args: readonly string[]) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
}): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each try depends on the last one failing
      return await input.run(input.args(input.pager.size));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!TOO_BIG.test(message)) throw error;
      if (input.pager.size <= PAGE_FLOOR)
        throw new Error(
          `GitHub kept answering 502 for ${input.what} at page size ${input.pager.size}`,
          { cause: error },
        );
      input.pager.size = Math.max(PAGE_FLOOR, Math.floor(input.pager.size / 2));
      // oxlint-disable-next-line no-await-in-loop -- back off before the smaller try
      await input.sleep(RETRY_MS * 2 ** attempt);
    }
  }
}

export const realSleep = (ms: number): Promise<void> =>
  new Promise<void>((done) => setTimeout(done, ms));
