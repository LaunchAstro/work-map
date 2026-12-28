// SPDX-License-Identifier: AGPL-3.0-only
import { readSeatGauge } from '../readers/seat-gauge.ts';
import { seatGaugePlacements } from '../core/seat-gauge.ts';
import { buildLoadingBay, SEAT_GAUGE_PENDING } from '../core/loading-bay.ts';
import { VersionSitesSchema, currentVersions, type VersionSite } from '../core/versions.ts';
import { failedVersions, refreshVersions } from '../readers/versions.ts';
import { prSectionsByFiles, readTree, refreshMapGaps } from '../readers/map-gaps.ts';
import { DEFAULT_COMPARE_CAP, refreshBranches } from '../readers/branches.ts';
import { placeBranches, readBranchCache } from '../core/branches.ts';
import { currentMapGapReport, mapGapCollectionFailure } from '../core/map-gaps.ts';
import { createHash } from 'node:crypto';
import type { SyncProgress, SyncStep } from '../core/sync-progress.ts';

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { readProject } from '../readers/project.ts';
import { refreshWork, emptyWorkCache, type WorkCache } from '../readers/work-github.ts';
import { readSourceFindings } from '../readers/source-findings.ts';
import { readBindings, resolveTransfers, outcomeBriefs } from '../core/outcomes.ts';
import { buildTicketProgress, currentTicketProgress } from '../core/ticket-progress.ts';
import { classificationEnabled, classifyTickets } from '../core/ticket-classification.ts';
import { buildWork, closingFrom, withWork } from '../core/work.ts';
import { readUnitScores, readUnitScoreStore } from '../readers/unit-audit.ts';
import { sectionScores } from '../core/unit-scores.ts';
import type { OpenScopeEstimate } from '../core/scope.ts';
import type { AgentsSnapshot } from '../core/contract.ts';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildAgents,
  emptyEventsState,
  foldEvents,
  lanePrBoxes,
  type EventsState,
} from '../core/agents.ts';
import type { GithubRunLog } from '../core/contract.ts';
import { checkTables, type Plan } from '../core/plan.ts';
import { buildSnapshot, type BoxEstimate } from '../core/snapshot.ts';
import type { Inference } from '../core/infer.ts';
import { issueBox, type IssueInfo, type IssuePlacement } from '../core/issues.ts';
import { idMatcher } from '../core/refs.ts';
import type { SectionMapFile } from '../core/sections.ts';
import {
  readConnectionsCache,
  readRepoMapCache,
  refreshConnections,
  refreshRepoMap,
  sectionMapNow,
  writeRepoStatus,
  REPO_MAP_COPY,
  type ConnectionsCache,
} from '../readers/repo-map.ts';
import type { Snapshot } from '../core/contract.ts';
import {
  currentCache,
  LIGHT_FLOOR,
  MIN_FLOOR,
  refresh,
  type GithubCache,
} from '../readers/github.ts';
import {
  githubScope,
  mergedSince,
  readsCards,
  SYNC_RETRY_MS,
  type GithubScope,
  type SyncMark,
} from '../core/refresh-scope.ts';
import {
  briefBoxes,
  newestRound,
  prBoxes,
  readFrom,
  readJson,
  readRoadmap,
} from '../readers/local.ts';

const app = fileURLToPath(new URL('../..', import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: 'string', default: join(app, '.data') },
    round: { type: 'string' },
    floor: { type: 'string', default: String(MIN_FLOOR) },
    'repo-root': { type: 'string' },
    project: { type: 'string', default: process.env['WORK_MAP_PROJECT'] },
    // #242: github alone is the automatic refresh (the merge panel; the cards only after a new merge).
    sync: { type: 'boolean', default: false },
    full: { type: 'boolean', default: false },
    // The Sync button's stop time (map-sync.ts): map gaps get what is left of it.
    'stop-at': { type: 'string' },
  },
});
const data = resolve(values.data);
if (!values.project) throw new Error('Pass --project CONFIG or set WORK_MAP_PROJECT');
const {
  project,
  root: repoRoot,
  securityGrades,
  branchExceptions,
  warnings: settingsWarnings,
} = readProject(values.project, values['repo-root']);
for (const warning of settingsWarnings) console.error(`Warning: ${warning}`);
mkdirSync(data, { recursive: true });
const syncMarker = join(data, 'sync-pending.json');
/**
 * After a failed or stopped Sync the timer neither publishes over it nor stops for good: every fifteen
 * minutes (from the Sync, then from its own last try) it reads as a Sync does, and success clears the mark.
 */
const pendingSync = readJson<SyncMark | null>(syncMarker, null);
const lastTry = Math.max(
  Date.parse(pendingSync?.started ?? '') || 0,
  Date.parse(pendingSync?.retriedAt ?? '') || 0,
);
const timerRetry =
  positionals[0] === 'github' &&
  !values.sync &&
  !values.full &&
  existsSync(syncMarker) &&
  Date.now() - lastTry >= SYNC_RETRY_MS;
/**
 * Nobody has to press Sync: when the last complete one is this old, the timer reads as a Sync does.
 * WORK_MAP_SYNC_MINUTES=0 leaves it to the button. A time ahead of the clock counts by its distance,
 * so a clock set back does not stop it.
 */
function timerSyncIsDue(): boolean {
  const minutes = Number(process.env['WORK_MAP_SYNC_MINUTES']?.trim() || 30);
  if (!Number.isInteger(minutes) || minutes < 0)
    throw new Error('WORK_MAP_SYNC_MINUTES must be a whole number of minutes, or 0');
  const last = readJson<{ at?: string } | null>(join(data, 'last-sync.json'), null);
  const age = Math.abs(Date.now() - (Date.parse(last?.at ?? '') || 0));
  return minutes > 0 && age >= minutes * 60_000;
}
let timerSync =
  positionals[0] === 'github' &&
  !values.sync &&
  !values.full &&
  !existsSync(syncMarker) &&
  timerSyncIsDue();
let explicitSync =
  positionals[0] === 'github' && (values.sync || values.full || timerRetry || timerSync);
// generate.ts holds snapshot.lockf across the whole read, so a mark found here is a Sync that did not finish.
const waitingForRetry = positionals[0] === 'github' && !explicitSync && existsSync(syncMarker);
if (timerRetry)
  writeAtomic('sync-pending.json', { ...pendingSync, retriedAt: new Date().toISOString() });
else if (explicitSync)
  writeAtomic('sync-pending.json', {
    started: new Date().toISOString(),
    ...(timerSync ? { timer: true } : {}),
  } satisfies SyncMark);
else if (positionals[0] === 'snapshot' && existsSync(syncMarker))
  throw new Error('Previous Sync incomplete. Run Sync again before refreshing the snapshot.');
// The timer's Sync is said on the page only once it has failed: then its mark is any failed Sync's.
process.on('exit', (code) => {
  const mark = timerSync && code !== 0 ? readJson<SyncMark | null>(syncMarker, null) : null;
  if (mark)
    writeAtomic('sync-pending.json', {
      started: mark.started ?? new Date().toISOString(),
    } satisfies SyncMark);
});
const bindings =
  positionals[0] === 'agents'
    ? null
    : readBindings(readJson<unknown>(join(data, 'outcome-briefs.json'), null), project);
const mappingPath = resolve(repoRoot, project.files.mapping);
const sectionPath = resolve(repoRoot, project.files.sections);
/**
 * code-factory#39: the section map in use: the product repository's own file as last read on Sync,
 * with the settings' map issues; the settings map until a repository copy has been read.
 */
const currentSectionMap = (): SectionMapFile | null =>
  sectionMapNow(
    readJson<SectionMapFile | null>(sectionPath, null),
    readRepoMapCache(readJson<unknown>(join(data, 'repo-map.json'), null)),
    project.productRepo,
  );
/** code-factory#45: the product repository's connections, when a good copy was read. */
const sectionConnectionsOf = (
  cache: ConnectionsCache | null,
): { sectionConnections?: Readonly<Record<string, readonly string[]>> } =>
  cache?.repo === project.productRepo && cache.sections
    ? { sectionConnections: cache.sections }
    : {};
/** Branches with unmerged work placed against the section map in use, when Sync has read them. */
const branchesOf = (
  map: SectionMapFile | null,
  sections: readonly string[],
): { branches?: ReturnType<typeof placeBranches> } => {
  const cache = readBranchCache(readJson<unknown>(join(data, 'branches.json'), null));
  return map?.repo === project.productRepo && cache?.repo === project.productRepo
    ? { branches: placeBranches({ cache, map, sections, exceptions: branchExceptions }) }
    : {};
};
/** The sections that own at least one path glob; nothing without a section map. */
const ownedSectionsOf = (map: SectionMapFile | null): { ownedSections?: string[] } =>
  map
    ? {
        ownedSections: Object.entries(map.boxes).flatMap(([id, globs]) =>
          globs.length ? [id] : [],
        ),
      }
    : {};
const syncStartedAt = new Date().toISOString();
/** A Sync's progress for the page (sync-progress.ts); the timer writes none. */
function syncProgress(step: SyncStep, done = 0, total: number | null = null): void {
  if (!explicitSync) return;
  try {
    writeAtomic('sync-progress.json', {
      schema: 'work-map-sync-progress/1',
      startedAt: syncStartedAt,
      at: new Date().toISOString(),
      step,
      done,
      total,
    } satisfies SyncProgress);
  } catch {
    // Progress is a courtesy; the read goes on without it.
  }
}
/** Map gaps' bound: 45 seconds for the timer's runs, the rest of the Sync's time (less two minutes) for Sync. */
const MAP_GAP_MIN_MS = 45_000;
const MAP_GAP_MAX_MS = 15 * 60_000;
function mapGapBudget(): number {
  if (!explicitSync) return MAP_GAP_MIN_MS;
  const stopAt = Date.parse(values['stop-at'] ?? '');
  const left = Number.isFinite(stopAt) ? stopAt - Date.now() - 120_000 : 10 * 60_000;
  return Math.max(MAP_GAP_MIN_MS, Math.min(MAP_GAP_MAX_MS, left));
}
/** When the branch read must stop so versions and publishing still fit in the Sync; none for a timer retry. */
const BRANCH_RESERVE_MS = 90_000;
function branchStop(): number | undefined {
  const stopAt = Date.parse(values['stop-at'] ?? '');
  return Number.isFinite(stopAt) ? stopAt - BRANCH_RESERVE_MS : undefined;
}
function writeAtomic(name: string, value: unknown): void {
  const path = join(data, name);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

function prepareSnapshot(
  cache: GithubCache,
  workCache = readJson<WorkCache>(join(data, 'work-cache.json'), emptyWorkCache(project.id)),
): Snapshot {
  const files = readRoadmap(repoRoot, mappingPath, project.files);
  const snap = buildSnapshot({
    project,
    audit: files.audit,
    flow: files.flow,
    plan: files.plan,
    mapping: files.mapping,
    prs: Object.values(cache.prs),
    switchOns: Object.values(cache.switchOns),
    generatedAt: new Date().toISOString(),
    roadmapCommit: files.commit,
    github: {
      repo: project.productRepo,
      prsThrough: cache.prsWatermark,
      issuesThrough: cache.issuesWatermark,
      lastRun: cache.lastRun,
    },
    inferred: readJson<Record<string, Inference>>(join(data, 'inferred.json'), {}),
    estimates: readJson<Record<string, BoxEstimate>>(join(data, 'estimates.json'), {}),
    sourceFindings: readSourceFindings(data),
    openState: cache.openState ?? null,
  });
  const sectionMap = currentSectionMap();
  const maps = sectionMap?.maps ?? {};
  const nodes = snap.stages.flatMap((stage) => stage.nodes);
  const owner = new Map(nodes.flatMap((n) => n.units.map((u) => [u.id, n.id] as const)));
  const boxes = new Set(files.flow.nodes.map((n) => n.id));
  const events = readJson<EventsState>(join(data, 'agents-state.json'), emptyEventsState());
  const prLanes = lanePrBoxes({
    events,
    plan: files.plan,
    owner,
    boxes,
    issueBox: issueBoxes(workCache.issues, maps, files.plan, owner, boxes),
    briefBox: events.file
      ? briefBoxes(
          dirname(events.file),
          Object.keys(events.lanes),
          files.plan,
          owner,
          project.lanePrefix,
        )
      : new Map(),
    laneRules: project.laneRules,
    lanePrefix: project.lanePrefix,
    repository: project.productRepo,
  });
  const census: Parameters<typeof buildTicketProgress>[0] = {
    project,
    plan: files.plan,
    nodes,
    closing: closingFrom({
      project,
      plan: files.plan,
      nodes,
      maps,
      issues: workCache.issues,
      prs: workCache.prs,
      closedBy: workCache.mergedPrs ?? [],
      mergedPrs: Object.values(snap.prs),
      prLanes,
    }),
    ...(project.progress?.basis === 'ticket-count' && project.progress.unitAudit
      ? {
          unitScores: readUnitScores(repoRoot, project.progress.unitAudit.file, {
            store: join(data, 'unit-scores.json'),
            floor: project.progress.unitAudit.recheck?.confidence,
          }),
        }
      : project.progress?.basis === 'ticket-count' && project.progress.recheck
        ? {
            // #215: a map without build units takes each section's score from the store.
            sectionScores: sectionScores(
              readUnitScoreStore(join(data, 'unit-scores.json')),
              nodes.map((node) => node.id),
              project.progress.recheck.confidence,
            ),
          }
        : {}),
    issues: workCache.issues,
    maps,
    at: workCache.issueCensus?.at ?? workCache.at,
    complete: workCache.issueCensus?.complete ?? false,
    error:
      workCache.issueCensus?.error ?? (workCache.issueCensus ? null : 'Full issue census pending'),
  };
  const inventory = buildTicketProgress(census);
  const transfers =
    bindings && inventory
      ? resolveTransfers(bindings.transfers, project, workCache.issues, inventory)
      : null;
  const ticketProgress = transfers
    ? buildTicketProgress({
        ...census,
        historical: transfers.historical,
        ...(transfers.unresolved.length
          ? { complete: false, error: 'Unresolved transfers, check history' }
          : {}),
      })
    : inventory;
  const work = buildWork({
    ticketProgress,
    historical: transfers?.historical,
    ...(bindings && transfers
      ? {
          transfers: new Map(
            bindings.transfers
              .filter((t) => transfers.historical.has(t.source))
              .map((t) => [t.source, t.target] as const),
          ),
          prInventory: inventory,
        }
      : {}),
    project,
    plan: files.plan,
    nodes,
    issues: workCache.issues,
    prs: workCache.prs,
    mergedPrs: Object.values(snap.prs),
    trackedMergedPrs: workCache.mergedPrs ?? [],
    openEstimates: readJson<Record<string, OpenScopeEstimate>>(
      join(data, 'open-scope-estimates.json'),
      {},
    ),
    prLanes,
    prFiles: prSectionsByFiles(
      readJson<unknown>(join(data, 'map-gap-cache.json'), null),
      sectionMap,
    ),
    maps,
    ...ownedSectionsOf(sectionMap),
    specDocuments: workCache.specDocuments,
    at: workCache.at,
    complete: workCache.complete,
    error: workCache.error,
    lastFailure: workCache.lastFailure,
  });
  const gaps = currentMapGapReport(readJson<unknown>(join(data, 'map-gaps.json'), null));
  const mapGaps =
    sectionMap &&
    gaps?.repo === project.productRepo &&
    gaps.mapDigest === createHash('sha256').update(JSON.stringify(sectionMap)).digest('hex')
      ? gaps
      : null;
  if (
    explicitSync &&
    project.progress?.basis === 'ticket-count' &&
    (!ticketProgress?.complete || !currentTicketProgress(ticketProgress))
  )
    throw new Error('Ticket census incomplete. Last checkpoint retained.');
  return withWork(
    {
      ...snap,
      ...(bindings && transfers && ticketProgress
        ? {
            issueRepositories: project.repos,
            outcomeBriefs: outcomeBriefs(
              bindings,
              transfers,
              nodes,
              workCache,
              work,
              ticketProgress,
              !!cache.lastRun?.error,
            ),
          }
        : {}),
      generatedAt: new Date().toISOString(),
      mapGaps,
      ...branchesOf(
        sectionMap,
        nodes.map((node) => node.id),
      ),
      ...sectionConnectionsOf(
        readConnectionsCache(readJson<unknown>(join(data, 'repo-connections.json'), null)),
      ),
      title: project.title,
      loadingBay: buildLoadingBay(workCache, project.ledgerPrReadyLabel ?? null),
      ...(project.progress ? { progressBasis: project.progress.basis } : {}),
      ...(ticketProgress ? { ticketProgress } : {}),
      ...(ticketProgress && classificationEnabled(project)
        ? {
            ticketClassification: classifyTickets(
              ticketProgress,
              workCache.issues,
              project,
              securityGrades,
            ),
          }
        : {}),
    },
    work,
  );
}

// Publish the snapshot last. Keep the previous bytes until both caches are in place.
function publish(cache: GithubCache, work: WorkCache, readCards: boolean): void {
  const snapshot = prepareSnapshot(cache, work);
  const next = new Map<string, unknown>([['github-cache.json', cache]]);
  if (readCards) next.set('work-cache.json', work);
  const previous = new Map<string, Buffer | null>();
  for (const name of next.keys()) {
    const path = join(data, name);
    previous.set(name, existsSync(path) ? readFileSync(path) : null);
  }
  const written: string[] = [];
  try {
    for (const [name, value] of next) {
      writeAtomic(name, value);
      written.push(name);
    }
    writeAtomic('snapshot.json', snapshot);
  } catch (error) {
    for (const name of written.toReversed()) {
      const path = join(data, name);
      const bytes = previous.get(name);
      if (!bytes) rmSync(path, { force: true });
      else {
        const tmp = path + '.' + process.pid + '.restore';
        writeFileSync(tmp, bytes);
        renameSync(tmp, path);
      }
    }
    throw error;
  }
  if (explicitSync) {
    rmSync(syncMarker, { force: true });
    writeAtomic('last-sync.json', { at: syncStartedAt });
    if (snapshot.ticketProgress?.complete !== false)
      console.log(
        writeRepoStatus({
          tool: process.env['WORK_MAP_REPO_MAP_TOOL'],
          data,
          hasCopy: existsSync(join(data, REPO_MAP_COPY)),
          run: (args) => {
            execFileSync(process.execPath, [...args], { stdio: 'ignore', timeout: 30_000 });
          },
        }),
      );
  }
}

type GhRun = (args: readonly string[], timeout?: number, maxBuffer?: number) => Promise<string>;

const ghRun: GhRun = async (args, timeout, maxBuffer = 256 * 1024 * 1024) =>
  execFileSync('gh', [...args], {
    encoding: 'utf8',
    maxBuffer,
    ...(timeout === undefined ? {} : { timeout }),
  });

function issueBoxes(
  issues: Record<string, IssueInfo>,
  maps: Readonly<Record<string, string>>,
  plan: Plan,
  owner: ReadonlyMap<string, string>,
  boxes: ReadonlySet<string>,
): Map<string, IssuePlacement> {
  const matcher = idMatcher([...Object.keys(plan.tickets), ...Object.keys(plan.units)]);
  const out = new Map<string, IssuePlacement>();
  for (const k of Object.keys(issues)) {
    const b = issueBox(k, issues, maps, boxes, plan, owner, matcher);
    if (b) out.set(k, b);
  }
  return out;
}

/** Map gaps and site versions: read on Sync only (#242). */
async function refreshExtras(work: WorkCache, tagged: (reader: string) => GhRun): Promise<void> {
  let previousGapReport: unknown = null;
  try {
    previousGapReport = readJson<unknown>(join(data, 'map-gaps.json'), null);
    try {
      writeAtomic(
        'repo-map.json',
        await refreshRepoMap({
          repo: project.productRepo,
          run: (args) => tagged('repoMap')(args, 15_000, 8 * 1024 * 1024),
          previous: readRepoMapCache(readJson<unknown>(join(data, 'repo-map.json'), null)),
          now: new Date(),
          accepted: (text) => writeAtomic(REPO_MAP_COPY, JSON.parse(text)),
        }),
      );
    } catch {}
    try {
      writeAtomic(
        'repo-connections.json',
        await refreshConnections({
          repo: project.productRepo,
          run: (args) => tagged('repoMap')(args, 15_000, 8 * 1024 * 1024),
          previous: readConnectionsCache(
            readJson<unknown>(join(data, 'repo-connections.json'), null),
          ),
          now: new Date(),
        }),
      );
    } catch {}
    const map = currentSectionMap();
    if (map?.repo === project.productRepo) {
      syncProgress('map-gaps');
      const gaps = await refreshMapGaps({
        map,
        prs: [...(work.mergedPrs ?? []), ...work.prs],
        inventoryComplete: work.complete,
        run: (args, timeoutMs) => tagged('mapGaps')(args, timeoutMs, 8 * 1024 * 1024),
        now: new Date(),
        previousCache: readJson<unknown>(join(data, 'map-gap-cache.json'), null),
        previousReport: previousGapReport,
        budgetMs: mapGapBudget(),
        tracked: await readTree(map.repo, (args) =>
          tagged('mapGaps')(args, 15_000, 16 * 1024 * 1024),
        ),
        progress: (read, expected) => syncProgress('map-gaps', read, expected),
      });
      writeAtomic('map-gap-cache.json', gaps.cache);
      writeAtomic('map-gaps.json', gaps.report);
      try {
        // Branches with unmerged work: only branches whose head moved are compared, up to the cap.
        writeAtomic(
          'branches.json',
          await refreshBranches({
            repo: project.productRepo,
            run: (args) => tagged('branches')(args, 15_000, 8 * 1024 * 1024),
            previous: readBranchCache(readJson<unknown>(join(data, 'branches.json'), null)),
            cap: project.branchCompareCap ?? DEFAULT_COMPARE_CAP,
            stopAt: branchStop(),
            now: new Date(),
          }),
        );
      } catch {}
    } else writeAtomic('map-gaps.json', null);
  } catch {
    writeAtomic(
      'map-gaps.json',
      mapGapCollectionFailure(previousGapReport, project.productRepo, new Date()),
    );
  }
  let previousVersions = null;
  try {
    previousVersions = currentVersions(readJson<unknown>(join(data, 'versions.json'), null));
  } catch {}
  const configPath = join(data, 'versions.config.json');
  let sites: readonly VersionSite[];
  try {
    if (!existsSync(configPath)) {
      if (existsSync(join(data, 'versions.json')))
        writeAtomic('versions.json', {
          schema: 'work-map-versions/1',
          repo: project.productRepo,
          checkedAt: new Date().toISOString(),
          main: null,
          sites: [],
        });
      return;
    }
    sites = VersionSitesSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')));
  } catch {
    writeAtomic('versions.json', {
      schema: 'work-map-versions/1',
      repo: project.productRepo,
      checkedAt: new Date().toISOString(),
      main: null,
      sites: [],
      error: 'Version configuration is invalid; site comparison is pending',
    });
    return;
  }
  // TN-50: a read that breaks keeps the last sites, pending with their dates, not an empty card.
  syncProgress('versions');
  const checkedAt = new Date();
  try {
    const versions = await refreshVersions({
      repo: project.productRepo,
      sites,
      run: (args) => tagged('versions')(args, 5_000, 8 * 1024 * 1024),
      now: checkedAt,
      previous: previousVersions,
    });
    writeAtomic('versions.json', versions);
  } catch {
    writeAtomic(
      'versions.json',
      failedVersions(
        project.productRepo,
        previousVersions,
        checkedAt,
        'Version read failed; site comparison is pending',
      ),
    );
  }
}

async function github(): Promise<void> {
  const cachePath = join(data, 'github-cache.json');
  const cache = currentCache(readJson<unknown>(cachePath, null));
  const started = Date.now();
  const githubCalls = { restRateLimit: 0, graphql: 0, restOther: 0 };
  // #242: every GraphQL call's cost, by the part of the map it reads for.
  const points: Record<string, number[]> = {};
  const tagged =
    (reader: string): GhRun =>
    async (args, timeout, maxBuffer) => {
      if (args[1] === 'rate_limit') githubCalls.restRateLimit++;
      else if (args[1] === 'graphql') githubCalls.graphql++;
      else githubCalls.restOther++;
      const out = await ghRun(args, timeout, maxBuffer);
      if (args[1] === 'graphql') {
        const cost = /"rateLimit":\{"cost":(\d+)/.exec(out.slice(0, 200))?.[1];
        // -1 marks a call whose cost the answer did not carry; the log counts them apart.
        (points[reader] ??= []).push(cost === undefined ? -1 : Number(cost));
      }
      return out;
    };
  let scope: GithubScope = githubScope({
    sync: values.sync || timerRetry || timerSync,
    full: values.full,
  });
  if (!timerSync) syncProgress('cards');
  const asked = Math.max(MIN_FLOOR, Number(values.floor) || MIN_FLOOR);
  // A timer retry of a failed Sync keeps the timer's larger reserve for the people using GitHub.
  const floor = scope === 'timer' || timerRetry || timerSync ? Math.max(LIGHT_FLOOR, asked) : asked;
  const res = await refresh({
    cache,
    run: tagged('merges'),
    floor,
    now: new Date(),
    repo: project.productRepo,
    switchOnTitle: project.switchOnTitle,
  });
  // Too few points left for the timer's Sync: nobody asked for it, so it is no failed one. This run goes
  // on as an ordinary one, and the next tries again.
  if (timerSync && res.log.skipped) {
    timerSync = false;
    explicitSync = false;
    scope = 'timer';
    rmSync(syncMarker, { force: true });
  }
  if (timerSync) syncProgress('cards');
  const oldWork = readJson<WorkCache>(join(data, 'work-cache.json'), emptyWorkCache(project.id));
  const readCards = readsCards(scope, oldWork, project.id);
  const work = readCards
    ? await refreshWork({
        project,
        cache: oldWork,
        verifyTransfers: !!bindings,
        run: tagged('cards'),
        now: new Date(),
        scope: scope === 'full' ? 'all' : 'changed',
        floor,
        progress: (pages) => syncProgress('cards', pages),
        // Search can lag a merge by seconds; after one, the product repository is read directly.
        ...(mergedSince(res.cache.prs, oldWork.at) ? { alwaysRead: [project.productRepo] } : {}),
      })
    : oldWork;
  if (work.error) console.error(work.error);
  const log: GithubRunLog & {
    ms?: number;
    prsCached?: number;
    snapshotError?: string;
    githubCalls: typeof githubCalls;
    scope: GithubScope;
    cardsRead: boolean;
    cardsReread?: readonly string[];
    graphqlPoints: number;
    graphqlCosts: Record<string, number[]>;
    graphqlCostUnknown: number;
    syncRetry?: boolean;
  } = {
    ...res.log,
    ...(timerRetry ? { syncRetry: true } : {}),
    ...(timerSync ? { timerSync: true } : {}),
    githubCalls,
    scope,
    cardsRead: readCards,
    ...(readCards && work.lastScope && !work.lastFailure
      ? { cardsReread: work.lastScope.reread }
      : {}),
    graphqlPoints: Object.values(points)
      .flat()
      .reduce((sum, cost) => sum + Math.max(0, cost), 0),
    graphqlCosts: points,
    graphqlCostUnknown: Object.values(points)
      .flat()
      .filter((cost) => cost < 0).length,
    prsCached: Object.keys(res.cache.prs).length,
  };
  try {
    if (
      explicitSync &&
      (res.log.error !== undefined ||
        res.log.partial ||
        res.log.skipped ||
        (readCards && (!work.complete || work.error || work.lastFailure)))
    )
      throw new Error('GitHub or planning read incomplete. Last checkpoint retained.');
    if (explicitSync) await refreshExtras(work, tagged);
    syncProgress('publishing');
    publish(res.cache, work, readCards);
  } catch (error) {
    log.snapshotError = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  }
  if (log.error !== undefined || log.snapshotError !== undefined) process.exitCode = 1;
  syncProgress(process.exitCode === 1 ? 'failed' : 'done');
  log.ms = Date.now() - started;
  appendFileSync(join(data, 'runs.jsonl'), `${JSON.stringify(log)}\n`);
  console.log(JSON.stringify(log));
}

function agents(): void {
  const files = readRoadmap(repoRoot, mappingPath, project.files);
  const { owner } = checkTables(files.audit, files.flow, files.plan);
  let st = readJson<EventsState>(join(data, 'agents-state.json'), emptyEventsState());
  if (st.version !== 2) st = emptyEventsState();
  // OA_ROUND_ROOT is the older name, still set by jobs installed before WORK_MAP_ROUND_ROOT.
  // An empty value counts as unset.
  const base =
    process.env['WORK_MAP_ROUND_ROOT'] || process.env['OA_ROUND_ROOT'] || join(repoRoot, '.local');
  const file = values.round ? join(values.round, 'events.log') : newestRound(base);
  let round: { events: string; lastEventAt: string | null } | null = null;
  if (file && existsSync(file)) {
    let { text, reset } = readFrom(file, st.file === file ? st.offset : 0);
    if (reset) {
      st = emptyEventsState();
      text = readFrom(file, 0).text;
    }
    st = foldEvents(st, file, text, files.plan, project.productRepo);
    writeAtomic('agents-state.json', st);
    round = { events: file.replace(homedir(), '~'), lastEventAt: st.lastAt };
  }
  const before = readJson<AgentsSnapshot | null>(join(data, 'agents.json'), null);
  const boxes = new Set(files.flow.nodes.map((n) => n.id));
  const workFile = readJson<unknown>(join(data, 'work-cache.json'), undefined);
  const lastSnapshot = readJson<unknown>(join(data, 'snapshot.json'), null);
  const current = buildAgents({
    prefix: project.lanePrefix,
    laneRules: project.laneRules,
    events: st,
    round,
    herdr: { ok: false, error: SEAT_GAUGE_PENDING },
    plan: files.plan,
    owner,
    now: new Date(),
    boxes,
    briefBox: file
      ? briefBoxes(dirname(file), Object.keys(st.lanes), files.plan, owner, project.lanePrefix)
      : new Map(),
    prBox: prBoxes(lastSnapshot as Snapshot | null, owner),
    issueBox: issueBoxes(
      ((workFile === undefined ? emptyWorkCache(project.id) : workFile) as WorkCache).issues,
      currentSectionMap()?.maps ?? {},
      files.plan,
      owner,
      boxes,
    ),
  });
  writeAtomic('agents.json', {
    ...current,
    lanes: current.lanes.map((lane) => Object.assign({}, lane, { state: 'unknown' as const })),
    seatGauge: readSeatGauge(
      project,
      boxes,
      workFile ?? null,
      before?.seatGauge,
      seatGaugePlacements(lastSnapshot, project.id, new Date()),
    ),
    agentSource: { state: 'pending', reason: SEAT_GAUGE_PENDING },
  });
}

const mode = positionals[0];
if (mode === 'github' && waitingForRetry)
  console.log(
    `Previous Sync incomplete; the timer retries it as a Sync from ${new Date(lastTry + SYNC_RETRY_MS).toISOString()}`,
  );
else if (mode === 'github') await github();
else if (mode === 'agents') agents();
else if (mode === 'snapshot')
  writeAtomic(
    'snapshot.json',
    prepareSnapshot(currentCache(readJson<unknown>(join(data, 'github-cache.json'), null))),
  );
else {
  console.error(
    'usage: node src/cli/generate.ts github|agents|snapshot --project CONFIG [--data DIR] [--round DIR] [--floor N] [--repo-root DIR]',
  );
  process.exitCode = 2;
}
