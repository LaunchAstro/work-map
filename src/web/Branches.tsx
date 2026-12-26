// SPDX-License-Identifier: AGPL-3.0-only
//
// Branches with unmerged work: a section's own list, and the ones no section places with why.
import type { ReactNode } from 'react';
import type { BranchPlacement, BranchView } from '../core/branches.ts';

const plural = (n: number, word: string, many = `${word}s`): string =>
  `${n} ${n === 1 ? word : many}`;

function BranchLink({ branch }: { branch: BranchView }): ReactNode {
  return (
    <a href={branch.url} target="_blank" rel="noreferrer">
      {branch.name}
    </a>
  );
}

/** Branches whose home is this section, each with its files changed and commits ahead. */
export function BranchList(props: { branches: BranchPlacement; section: string }): ReactNode {
  const own = props.branches.branches.filter((b) => b.home === props.section);
  if (!own.length) return <p>No branches with unmerged work.</p>;
  return (
    <ul>
      {own.map((b) => (
        <li key={b.name}>
          <BranchLink branch={b} /> · {plural(b.files, 'file')} changed ·{' '}
          {plural(b.ahead, 'commit')} ahead
        </li>
      ))}
    </ul>
  );
}

/** How many branches this Sync left unread, or null when it read them all. */
export function unreadWords(branches: BranchPlacement): string | null {
  return branches.unread
    ? `${plural(branches.unread, 'branch', 'branches')} left unread: the cap of ${plural(branches.cap, 'compare call')} per Sync was reached, the Sync ran out of time or a compare failed; a later Sync reads them`
    : null;
}

/** Branches no section places, with why, and how many were left unread. */
export function UnplacedBranches(props: { branches: BranchPlacement }): ReactNode {
  const loose = props.branches.branches.filter((b) => b.home === null);
  const unread = unreadWords(props.branches);
  return (
    <ul className="ov-list" aria-label={`Branches not placed: ${loose.length}`}>
      {loose.map((b) => (
        <li key={b.name}>
          <BranchLink branch={b} /> branch · not placed: {b.why}
        </li>
      ))}
      {unread ? <li>{unread}</li> : null}
      {props.branches.note ? <li>{props.branches.note}</li> : null}
    </ul>
  );
}
