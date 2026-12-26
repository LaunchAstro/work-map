// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';
import type { Project } from '../readers/project.ts';
import type { WorkCache } from '../readers/work-github.ts';
import { readOnce } from './freshness.ts';
import type { NodeView } from './contract.ts';
import type { TicketProgress } from './ticket-progress.ts';
import type { WorkIssue, WorkView } from './work.ts';

type Link = { title: string; url: string };
type Row = { key: string; title: string; url: string | null; details: string[]; links: Link[] };
type Group = { id: string; title: string; expanded: boolean; rows: Row[] };
export type SectionBrief = {
  section: string;
  title: string;
  source: string[];
  groups: Group[];
  verifiedAt?: string;
};

const text = z.string().min(1).max(1500);
const key = z.string().regex(/^[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+#[1-9]\d*$/);
const transfer = z.strictObject({
  source: key,
  sourceId: text,
  target: key,
  targetId: text,
  section: text,
  closed: z.boolean(),
});
export type Transfer = {
  source: string;
  sourceId: string;
  target: string;
  targetId: string;
  section: string;
  closed: boolean;
};
const focus = z.strictObject({
  key,
  id: text,
  updated: z.iso.datetime(),
  action: text,
  details: z.array(text),
  feature: text,
  remaining: text,
  evidence: text,
  checks: z.array(text),
  blockers: z.array(key),
  changes: z.array(z.strictObject({ key, updated: z.iso.datetime() })),
  files: z.array(
    z.strictObject({
      title: text,
      path: z.string().regex(/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*(?:#L[1-9]\d*)?$/),
    }),
  ),
});
const schema = z.strictObject({
  project: text,
  product: text,
  roadmap: text,
  at: z.iso.datetime(),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  transfers: z.array(transfer),
  sections: z.record(z.string(), focus),
});
type Focus = {
  key: string;
  id: string;
  updated: string;
  action: string;
  details: string[];
  feature: string;
  remaining: string;
  evidence: string;
  checks: string[];
  blockers: string[];
  changes: { key: string; updated: string }[];
  files: { title: string; path: string }[];
};
type Bindings = {
  project: string;
  product: string;
  roadmap: string;
  at: string;
  revision: string;
  transfers: Transfer[];
  sections: Record<string, Focus>;
};
export function readBindings(raw: unknown, project: Project): Bindings | null {
  if (raw === null) return null;
  const b = schema.parse(raw);
  if (
    b.project !== project.id ||
    b.product !== project.productRepo ||
    b.roadmap !== project.roadmapRepo ||
    b.product === b.roadmap ||
    project.progress?.basis !== 'ticket-count' ||
    ![b.product, b.roadmap].every((r) => project.repos.includes(r))
  )
    throw new Error('Outcome bindings do not match this project');
  return b;
}

const issueUrl = (k: string) => 'https://github.com/' + k.replace('#', '/issues/');
function owners(p: TicketProgress) {
  return new Map(
    [
      ...p.totals.tickets,
      ...(p.bugs?.totals.tickets ?? []),
      ...(p.skipped ?? []),
      ...p.outside,
      ...p.unplaced,
    ].map((t) => [t.key, t.section]),
  );
}
const endpoints = (t: Transfer) => [t.source, t.target, t.sourceId, t.targetId];
type Resolution = { historical: Set<string>; unresolved: Transfer[] };
export function resolveTransfers(
  pairs: Transfer[],
  project: Project,
  issues: Readonly<Record<string, WorkIssue>>,
  inventory: TicketProgress,
): Resolution {
  const placed = owners(inventory);
  const historical = new Set<string>();
  const unresolved: Transfer[] = [];
  const counts = new Map<string, number>();
  const used = new Set<string>(),
    conflicts = new Set<string>();
  for (const t of pairs)
    for (const k of endpoints(t)) {
      if (used.has(k)) conflicts.add(k);
      used.add(k);
    }
  for (const i of Object.values(issues))
    if (i.nodeId) counts.set(i.nodeId, (counts.get(i.nodeId) ?? 0) + 1);
  const matches = (k: string, repo: string, id: string, state: string) => {
    const i = issues[k];
    return (
      k.startsWith(repo + '#') &&
      i?.key === k &&
      i.url === issueUrl(k) &&
      i.nodeId === id &&
      counts.get(id) === 1 &&
      i.state === state &&
      i.stateReason !== 'REOPENED'
    );
  };
  for (const t of pairs) {
    if (
      !endpoints(t).some((k) => conflicts.has(k)) &&
      matches(t.source, project.roadmapRepo, t.sourceId, 'OPEN') &&
      matches(t.target, project.productRepo, t.targetId, t.closed ? 'CLOSED' : 'OPEN') &&
      (t.closed ||
        (placed.get(t.target) === t.section && Object.hasOwn(inventory.byNode, t.section)))
    )
      historical.add(t.source);
    else unresolved.push(t);
  }
  return { historical, unresolved };
}

export function outcomeBriefs(
  b: Bindings,
  resolution: Resolution,
  nodes: NodeView[],
  cache: WorkCache,
  work: WorkView,
  progress: TicketProgress,
  failed: boolean,
): SectionBrief[] {
  const placed = owners(progress);
  const stale =
    failed ||
    cache.project !== b.project ||
    !!work.lastFailure ||
    !work.complete ||
    !progress.complete ||
    !readOnce(progress.at, Date.now()) ||
    !readOnce(b.at, Date.parse(progress.at ?? ''));
  const receipts = Object.values(work.byNode).flatMap((node) => node.review.prs);
  const root = 'https://github.com/' + b.product;
  return nodes.map(({ id, title, units }) => {
    const f = Object.hasOwn(b.sections, id) ? b.sections[id] : undefined;
    const groups: Group[] = [];
    function add(group: string, name: string, rows: Row[], expanded = true) {
      if (rows.length) groups.push({ id: group, title: name, expanded, rows });
    }
    const source = [b.at, b.revision];
    let verifiedAt: string | undefined;
    const unknown = [
      'Live behaviour is unverified. A source file or test definition alone cannot confirm it.',
    ];
    if (stale) unknown.push('Stale or incomplete checkpoint. Refresh before acting.');
    if (f) {
      const i = cache.issues[f.key];
      const links = f.files.map((file) => ({
        title: file.title,
        url: root + '/blob/' + b.revision + '/' + file.path,
      }));
      const current =
        !stale &&
        i?.nodeId === f.id &&
        i.key === f.key &&
        i.url === issueUrl(f.key) &&
        f.key.startsWith(b.product + '#') &&
        i.contextComplete &&
        i.state === 'OPEN' &&
        i.stateReason !== 'REOPENED' &&
        i.updatedAt === f.updated &&
        placed.get(i.key) === id &&
        f.changes.every((c) =>
          cache.prs.some((pr) => pr.key === c.key && pr.updatedAt === c.updated),
        ) &&
        f.blockers.every(
          (k) =>
            cache.issues[k]?.state === 'OPEN' &&
            i.blockedBy.some((d) => d.key === k && d.state === 'OPEN'),
        ) &&
        i.blockedBy.every((d) => d.state !== 'OPEN' || f.blockers.includes(d.key));
      if (current) {
        verifiedAt = progress.at ?? undefined;
        const refs = f.blockers.map((k) => ({ title: 'Prerequisite ' + k, url: issueUrl(k) }));
        for (const c of f.changes) {
          const url = 'https://github.com/' + c.key.replace('#', '/pull/');
          refs.push({ title: 'Change ' + c.key, url });
          const receipt = receipts.find(
            (pr) => pr.key === c.key && pr.url === url && pr.receiptUrl,
          )?.receiptUrl;
          if (
            receipt?.startsWith(url + '#') &&
            /^#issuecomment-[1-9]\d*$/.test(receipt.slice(url.length))
          )
            refs.push({ title: 'Review receipt', url: receipt });
        }
        add('next-up', 'Next step', [
          {
            key: f.key,
            title: f.action,
            url: i.url,
            details: f.details,
            links: [...links, ...refs],
          },
        ]);
        add('remaining', 'Unfinished or awaiting verification', [
          { key: f.key, title: f.remaining, url: i.url, details: [], links: refs },
        ]);
      } else unknown.push('Recheck the owner, prerequisites and acceptance before selecting work.');
      const scope = [...new Set(units.map((u) => u.title.replace(/ \(\d+ of \d+\)$/i, '')))];
      add('built', 'Pinned source references', [
        {
          key: id,
          title: f.feature,
          url: links[0]?.url ?? null,
          details: [f.evidence, ...scope.map((name) => 'Planned scope · ' + name)],
          links,
        },
      ]);
      if (f.checks.length)
        add(
          'tested',
          'Dated private checks',
          [
            {
              key: id,
              title: 'Private results, including failures',
              url: null,
              details: f.checks,
              links: links.filter((l) => l.title.startsWith('test')),
            },
          ],
          false,
        );
    } else unknown.push('No dated feature evidence for this section.');
    add('unknown', 'Unknowns', [
      { key: id, title: unknown[0]!, url: null, details: unknown.slice(1), links: [] },
    ]);
    const history = b.transfers.filter(
      (t) =>
        (Object.hasOwn(progress.byNode, t.section)
          ? t.section
          : (nodes.find((n) => n.id === placed.get(t.target))?.id ?? nodes[0]?.id)) === id,
    );
    add(
      'history',
      'Transfer history',
      history.map((t) => ({
        key: t.source,
        title: resolution.historical.has(t.source)
          ? t.closed
            ? 'Closed record'
            : 'Transferred'
          : 'Unresolved identity or placement',
        url: issueUrl(t.source),
        details: [],
        links: [{ title: t.target, url: issueUrl(t.target) }],
      })),
      false,
    );
    return { section: id, title, source, groups, ...(verifiedAt ? { verifiedAt } : {}) };
  });
}
