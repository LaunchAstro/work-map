// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';
import type { Snapshot } from '../core/contract.ts';
import { fresh } from '../core/freshness.ts';
import { ticketProgressCurrent } from '../core/ticket-progress.ts';
import type { BriefGroup, BriefRow, SectionBrief } from './sectionBrief.ts';
import { shortStamp } from './words.ts';

const iso = z.iso.datetime();
const text = z.string().trim().min(1);
const link = z.object({ title: text, url: z.string() });
const row = link.extend({
  key: text,
  url: z.string().nullable(),
  details: z.array(z.string()),
  links: z.array(link),
});
const group = z.object({ id: text, title: text, expanded: z.boolean(), rows: z.array(row) });
const schema = z.object({
  section: text,
  title: text,
  source: z.array(text),
  verifiedAt: iso.optional(),
  groups: z.array(group),
});
const captions = new Map([
  ['live', 'Live'],
  ['built', 'Source reference'],
  ['tested', 'Dated check'],
  ['remaining', 'Remaining'],
  ['unknown', 'Unknown'],
]);
const titles = {
  'next-up': 'Next step',
  live: 'Live with proof',
  built: 'Pinned source references',
  tested: 'Dated private checks, including failures',
  remaining: 'Unfinished or awaiting verification',
  unknown: 'Unknown',
  history: 'History',
};

export const hasOutcomes = (s: Snapshot): boolean => Object.hasOwn(s, 'outcomeBriefs');

// Polls replace snapshots. Panning and focus changes reuse the same object.
const parsed = new WeakMap<Snapshot, Map<string, SectionBrief | undefined>>();
function readBrief(s: Snapshot, section: string): SectionBrief | undefined {
  const cached = parsed.get(s);
  if (cached) return cached.get(section);
  const raw: unknown = 'outcomeBriefs' in s ? s.outcomeBriefs : undefined;
  if (!Array.isArray(raw)) return;
  const bySection = new Map<string, SectionBrief | undefined>();
  for (const item of raw) {
    const b = schema.safeParse(item).data;
    if (
      b &&
      !bySection.has(b.section) &&
      new Set(b.groups.map((g) => g.id)).size === b.groups.length
    )
      bySection.set(b.section, b);
    else if (typeof item?.section === 'string') bySection.set(item.section, undefined);
  }
  parsed.set(s, bySection);
  return bySection.get(section);
}

// Restrict new links in both the dialog and copied Markdown. Local export anchors
// have no target in the reader. File links must name the observed revision.
function safe(url: string | null, repo: string | undefined, rev?: string): string | null {
  const base = 'https://github.com/' + repo + '/';
  if (!repo || !/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repo) || !url?.startsWith(base)) return null;
  const path = url.slice(base.length);
  if (/^(issues|pull|actions\/runs)\/[1-9]\d*$/.test(path)) return url;
  return rev &&
    path.startsWith('blob/' + rev + '/') &&
    /^[\w./-]+(?:#L[1-9]\d*)?$/.test(path) &&
    path
      .split('#')[0]!
      .split('/')
      .every((p) => p && p !== '.' && p !== '..')
    ? url
    : null;
}

export function reports(
  s: Snapshot,
  section: string | null,
  now: number,
  failed: boolean,
): BriefGroup {
  const p = s.ticketProgress;
  const bugs = section === null ? p?.bugs?.totals : p?.bugs?.byNode[section];
  const nodes = hasOutcomes(s)
    ? []
    : section === null
      ? Object.values(s.work?.byNode ?? {})
      : [s.work?.byNode[section]];
  const planning = new Map<string, readonly string[]>();
  for (const node of nodes)
    for (const t of node?.planning.tickets ?? [])
      if (t.state === 'OPEN' && t.labels) planning.set(t.key, t.labels);
  const counts = new Map<string, number>();
  const rows: BriefRow[] = [];
  const seen = new Set<string>();
  for (const t of bugs?.tickets ?? []) {
    if (t.state !== 'OPEN' || seen.has(t.key)) continue;
    seen.add(t.key);
    const labels: unknown = 'labels' in t ? t.labels : planning.get(t.key);
    const levels = new Set(
      Array.isArray(labels)
        ? labels.filter((l) => typeof l === 'string' && l.startsWith('severity:'))
        : [],
    );
    const graded = s.ticketClassification?.[t.key];
    // A severity label wins; an unlabelled report takes its private grade by key.
    const level =
      levels.size === 1
        ? String([...levels][0]).slice('severity:'.length)
        : !levels.size && (graded === 'major' || graded === 'minor')
          ? graded
          : '';
    const name = /^[a-z0-9-]+$/i.test(level) ? level : 'unclassified';
    counts.set(name, (counts.get(name) ?? 0) + 1);
    const url =
      t.url === 'https://github.com/' + t.key.replace('#', '/issues/')
        ? safe(t.url, t.key.split('#')[0])
        : null;
    rows.push({ key: t.key, title: t.title, url, details: [name], links: [] });
  }
  const pending =
    !bugs ||
    !ticketProgressCurrent(p, now, failed) ||
    p?.pendingSections?.some((id) => section === null || id === section);
  const split = [...counts].toSorted(([a], [b]) => a.localeCompare(b)).map(([k, n]) => n + ' ' + k);
  const title =
    'Open bug reports · ' +
    (pending ? 'pending' : (split.join(' · ') || '0') + (fresh(p?.at, now) ? '' : ' · dated'));
  return { id: 'reports', title, rows, expanded: true };
}

export type Outcome = {
  readonly groups: BriefGroup[];
  readonly lines: string[];
  readonly bugs: string;
  readonly source: string[];
};

export function outcome(
  s: Snapshot,
  section: string,
  now: number,
  failed: boolean,
): Outcome | undefined {
  if (!hasOutcomes(s)) return;
  const brief = readBrief(s, section);
  const source = brief?.source ?? [];
  const fields = source.flatMap(
    (line) => /^Observed (\S+) at ([a-f0-9]{40})$/.exec(line)?.slice(1) ?? [line],
  );
  const times = fields.filter((line) => iso.safeParse(line).success);
  const revisions = fields.filter((line) => /^[a-f0-9]{40}$/.test(line));
  const at = times.length === 1 ? times[0] : undefined;
  const rev = revisions.length === 1 ? revisions[0] : undefined;
  const run = s.sources.github?.lastRun;
  const work = s.work;
  const checked = brief?.verifiedAt ?? at;
  const current =
    !!rev &&
    !!at &&
    !!checked &&
    fresh(checked, now) &&
    Date.parse(at) <= Date.parse(checked) &&
    Date.parse(checked) <= Date.parse(s.generatedAt) &&
    (!brief?.verifiedAt || (checked === s.ticketProgress?.at && checked === work?.at)) &&
    fresh(s.generatedAt, now) &&
    Date.parse(at) <= Date.parse(s.generatedAt) &&
    !failed &&
    !source.some((line) => /\b(stale|incomplete|failed)\b/i.test(line)) &&
    !brief?.groups.some(
      (g) =>
        g.id === 'unknown' &&
        g.rows.some((r) => r.details.some((d) => /^Stale or incomplete checkpoint/i.test(d))),
    ) &&
    (!run || fresh(run.at, now)) &&
    !run?.error &&
    !run?.partial &&
    !run?.skipped &&
    !work?.error &&
    (!work ||
      (work.complete &&
        fresh(work.at, now) &&
        (!work.lastFailure || Date.parse(work.lastFailure.at) <= Date.parse(work.at)))) &&
    (!s.ticketProgress ||
      (ticketProgressCurrent(s.ticketProgress, now) &&
        Date.parse(s.ticketProgress.at ?? '') >= Date.parse(at) &&
        !s.ticketProgress.pendingSections?.includes(section)));
  const base = 'https://github.com/' + s.sources.github?.repo + '/';
  const receipts = Object.values(work?.byNode ?? {}).flatMap((node) => node.review.prs);
  const prerequisite = (l: { title: string; url: string }) => {
    const key = l.title.match(/^Prerequisite (.+#[1-9]\d*)$/)?.[1];
    const repo = key?.split('#')[0];
    return (
      repo &&
      Array.isArray(s.issueRepositories) &&
      s.issueRepositories.includes(repo) &&
      l.url === 'https://github.com/' + key?.replace('#', '/issues/') &&
      safe(l.url, repo)
    );
  };
  const accept = (url: string | null) => {
    const pr = url?.match(/^(.*\/pull\/[1-9]\d*)#issuecomment-[1-9]\d*$/)?.[1];
    return pr &&
      safe(pr, s.sources.github?.repo) &&
      receipts?.some((p) => p.url === pr && p.receiptUrl === url)
      ? url
      : safe(url, s.sources.github?.repo, rev);
  };
  const buckets = new Map<string, BriefRow[]>();
  for (const g of brief?.groups ?? []) {
    if (!Object.hasOwn(titles, g.id)) continue;
    for (const item of g.rows) {
      const links = item.links.filter((l) => accept(l.url) || prerequisite(l));
      const proved = links.some(
        (l) =>
          /^live proof$/i.test(l.title) &&
          l.url.startsWith(base) &&
          /^(issues|actions\/runs)\/[1-9]\d*$/.test(l.url.slice(base.length)),
      );
      const id = g.id === 'live' && (!current || !proved) ? 'unknown' : g.id;
      const rows = buckets.get(id) ?? [];
      const [repo, num] = item.key.split('#');
      const matches = item.url === 'https://github.com/' + repo + '/issues/' + num;
      const url = g.id === 'history' && matches ? safe(item.url, repo) : accept(item.url);
      const mismatch = g.id === 'next-up' && num && !matches;
      rows.push({ ...item, url: mismatch ? null : url, links });
      buckets.set(id, rows);
    }
  }
  const groups: BriefGroup[] = [];
  const lines: string[] = [];
  for (const [id, label] of Object.entries(titles)) {
    const rows = buckets.get(id);
    if (!rows?.length) {
      if (id === 'live') lines.push('Live unknown');
      continue;
    }
    const title = (current || id === 'history' || id === 'unknown' ? '' : 'Dated · ') + label;
    groups.push({
      id,
      title,
      rows,
      expanded:
        id !== 'history' &&
        (id === 'next-up' || brief?.groups.find((g) => g.id === id)?.expanded !== false),
    });
    const prefix = captions.get(id);
    if (prefix) lines.push(prefix + ' · ' + rows[0]!.title);
  }
  const next = buckets.get('next-up')?.[0];
  lines.push(next ? (current ? 'Next · ' : 'Recheck · ') + next.title : 'Next step unknown');
  if (!current && brief) lines.unshift(at ? 'Evidence · ' + shortStamp(at) : 'Evidence undated');
  const bugs = reports(s, section, now, failed);
  if (bugs.rows.length) groups.splice(groups[0]?.id === 'next-up' ? 1 : 0, 0, bugs);
  return {
    groups,
    lines,
    bugs: bugs.title,
    source: [
      [
        current ? 'Source dated' : 'Dated or missing evidence',
        at ? shortStamp(at) : 'time unknown',
        rev?.slice(0, 8) ?? 'revision unknown',
        !buckets.has('live') ? 'Live unknown' : '',
        !next ? 'Next step unknown' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      ...(brief?.verifiedAt ? ['Issue verification · ' + brief.verifiedAt] : []),
      ...source,
    ],
  };
}
