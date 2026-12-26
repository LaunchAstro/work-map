// SPDX-License-Identifier: AGPL-3.0-only
//
// The overview strip under the header: merge progress or project scope, the merge summary, and the
// placement counts (PRs not placed and map gaps, or tickets, PRs and files not placed apart).
import { FeatureMeters } from './FeatureMeters.tsx';
import { UnplacedBranches, unreadWords } from './Branches.tsx';
import { featureSummary } from './feature-summary.ts';
import { useMemo, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { PrView, Snapshot } from '../core/contract.ts';
import { currentMapGapReport } from '../core/map-gaps.ts';
import {
  ticketProgressCurrent,
  type MissingLabel,
  type TicketProgress,
} from '../core/ticket-progress.ts';
import {
  MERGE_RANGES,
  mergeAxis,
  mergeChart,
  mergeHours,
  type MergeChart,
  type MergeRange,
} from './activity.ts';
import { Bar, tipHandlers, type Tip, type TipControls } from './Bar.tsx';
import type { BarModel } from './bar-models.ts';
import { hasOutcomes, reports } from './outcomes.ts';
import { lastMergeAt, meters } from './meters.ts';
import { githubMetricsCurrent, githubMetricsShown } from './github-freshness.ts';
import { shortStamp, stoppedAgo } from './words.ts';
import { mapGapsCurrent } from './map-gap-freshness.ts';
import { stageMeters, type MeterData } from './stage.ts';
import { readOnce } from '../core/freshness.ts';

const RANGE_WORDS: Readonly<Record<MergeRange, readonly [short: string, long: string]>> = {
  '12h': ['12H', '12 hours'],
  '1d': ['1D', '1 day'],
  '30d': ['30D', '30 days'],
  all: ['ALL', 'All time'],
};
const EACH = { hour: 'Hourly', day: 'Daily', week: 'Weekly' } as const;
/** At most this many labels under the bars, so they never run into each other. */
const MOST_LABELS = 12;
const MISSING_WORDS: Readonly<Record<MissingLabel, string>> = {
  area: 'area label',
  type: 'type',
  grade: 'bug grade',
};

/** One labelled bar in the project scope header. */
function ProjectBar(
  props: TipControls & { readonly label: string; readonly id: string; readonly model: BarModel },
): ReactNode {
  return (
    <div className="m">
      <span className="ml">{props.label}</span>
      <Bar {...props} />
    </div>
  );
}

/**
 * The project's Progress: the equal-weight average of every section's scope, as the stage bars use.
 * Pending when the snapshot read failed, the work was never read, or any section has no scope weights;
 * between Syncs it keeps the last read (#242).
 */
function projectScope(s: Snapshot, failed: boolean, now: number): MeterData['scope'] {
  const nodes = s.stages.flatMap((stage) => stage.nodes);
  // The evidence's own time counts, not only the snapshot's: a regenerated snapshot can't
  // freshen old work.
  if (failed || !s.work || !readOnce(s.generatedAt, now) || !nodes.length) return undefined;
  if (!readOnce(s.work.at, now)) return undefined;
  return stageMeters(nodes, s.work.byNode, s.work.complete).scope;
}

function Pace({
  chart: { bars, each },
  tip,
  showTip,
  hideTip,
}: TipControls & { readonly chart: MergeChart }): ReactNode {
  const axis = mergeAxis(bars);
  const every = Math.ceil(bars.length / MOST_LABELS);
  return (
    <div className="pace">
      <div className="merge-chart">
        <div className="merge-axis" aria-label={`Quantity, 0 to ${axis.ceiling} merges`}>
          <span className="quantity">Quantity</span>
          {axis.ticks.map((tick) => (
            <span
              key={tick}
              className="merge-tick"
              style={{ bottom: `${(100 * tick) / axis.ceiling}%` }}
            >
              {tick}
            </span>
          ))}
        </div>
        <div
          className="merge-graph"
          aria-label={`${EACH[each]} merge activity, oldest first`}
          style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
        >
          <div className="merge-grid" aria-hidden="true">
            {axis.ticks.map((tick) => (
              <i key={tick} style={{ bottom: `${(100 * tick) / axis.ceiling}%` }} />
            ))}
          </div>
          {bars.map((bar, i) => {
            const words = `${bar.count} ${bar.count === 1 ? 'merge' : 'merges'}`;
            return (
              <button
                type="button"
                key={bar.start}
                aria-label={`${bar.span}: ${words}`}
                {...tipHandlers(`hour:${i}`, `${bar.span} · ${words}`, { tip, showTip, hideTip })}
              >
                <i
                  data-busy={each !== 'hour' || bar.count >= 4 ? 'yes' : 'no'}
                  style={{ height: `${(100 * bar.count) / axis.ceiling}%` }}
                />
              </button>
            );
          })}
        </div>
        <div
          className="merge-hours"
          aria-hidden="true"
          style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
        >
          {bars.map((bar, i) => (
            <span key={bar.start}>{(bars.length - 1 - i) % every === 0 ? bar.label : ''}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Overview({
  s,
  tickets,
  snapFailed,
  now,
  statsTab,
  setStatsTab,
  folded,
  setFolded,
  range,
  setRange,
  setTip,
  tip,
  showTip,
  hideTip,
  showUnmapped,
  setShowUnmapped,
}: TipControls & {
  readonly s: Snapshot;
  readonly tickets: TicketProgress | undefined;
  readonly snapFailed: string | null;
  readonly now: number;
  readonly statsTab: 'scope' | 'merges';
  readonly setStatsTab: Dispatch<SetStateAction<'scope' | 'merges'>>;
  readonly folded: boolean;
  readonly setFolded: (folded: boolean) => void;
  readonly range: MergeRange;
  readonly setRange: (range: MergeRange) => void;
  readonly setTip: Dispatch<SetStateAction<Tip | null>>;
  readonly showUnmapped: boolean;
  readonly setShowUnmapped: Dispatch<SetStateAction<boolean>>;
}): ReactNode {
  const projectWork = {
    scope: projectScope(s, snapFailed !== null, now),
    review: s.work?.review,
  };
  const shown = meters({
    tickets,
    work: projectWork,
    sections: null,
    failed: snapFailed !== null,
    now,
    lastMerge: lastMergeAt(s, null),
  });
  const chart = useMemo(() => mergeChart(s.prs, s.stats.at, range), [s.prs, s.stats.at, range]);
  const lastHour = mergeHours(s.prs, s.stats.at, 1).at(0)?.count;
  const show = (tab: 'scope' | 'merges'): void => {
    setStatsTab(tab);
    setFolded(false);
    setTip(null);
  };
  const metricsCurrent = githubMetricsCurrent(
    s.sources.github?.lastRun,
    snapFailed !== null,
    s.stats.at,
    now,
  );
  // #242: a skipped or failed merge read keeps the last good figures, labelled with their time.
  const metricsShown = githubMetricsShown(
    s.sources.github?.lastRun,
    snapFailed !== null,
    s.stats.at,
    now,
  );
  const metricsNote = metricsCurrent
    ? null
    : `as of ${shortStamp(s.stats.at)}, ${stoppedAgo(s.stats.at, now)}`;
  const queueTitle = s.stats.queueEntries?.length
    ? s.stats.queueEntries.map((e) => `${e.position}. #${e.number} ${e.title}`).join('\n')
    : undefined;
  const gapCandidate = currentMapGapReport(s.mapGaps);
  const gapReport = gapCandidate?.repo === s.sources.github?.repo ? gapCandidate : null;
  const gapsCurrent = mapGapsCurrent(
    gapReport,
    snapFailed !== null,
    s.sources.github?.repo ?? '',
    now,
  );
  const workShown = metricsShown && !!s.work?.complete && !s.work.error;
  // #5: a map placed by section counts tickets, PRs and files apart, with no plan-unit count.
  const offMap = s.work?.offMap;
  const prsShown = workShown && readOnce(s.work?.at, now);
  const ticketsShown =
    !!tickets &&
    snapFailed === null &&
    ticketProgressCurrent(tickets, now) &&
    !offMap?.unreadLabels.length;
  // Tickets missing an area, a type or a bug grade, named whenever the project sets `areaLabel`.
  const unlabelled = tickets?.unlabelled;
  const unlabelledShown = snapFailed === null && !!tickets && ticketProgressCurrent(tickets, now);
  const unmapped = s.unmapped.prs
    .map((n) => s.prs[String(n)])
    .filter((p): p is PrView => p !== undefined);
  return (
    <section className="strip" aria-label="Overall" data-folded={folded ? 'yes' : 'no'}>
      <div className="strip-tabs" aria-label="Project overview">
        <button type="button" aria-pressed={statsTab === 'merges'} onClick={() => show('merges')}>
          Merge progress
        </button>
        <button type="button" aria-pressed={statsTab === 'scope'} onClick={() => show('scope')}>
          Project scope
        </button>
        <button
          type="button"
          className="strip-fold"
          aria-expanded={!folded}
          aria-label={folded ? 'Show overview' : 'Hide overview'}
          title={folded ? 'Show overview' : 'Hide overview'}
          onClick={() => {
            setFolded(!folded);
            setTip(null);
          }}
        >
          {folded ? 'Show ▾' : 'Hide ▴'}
        </button>
      </div>
      {folded ? null : (
        <>
          <div className="overview-panel">
            {statsTab === 'scope' && hasOutcomes(s) ? (
              <div>
                {s.totals.days > 0 && (
                  <div className="scope-caption">
                    Estimated build{' '}
                    <span className="scope-estimate">{Math.round(s.totals.estimate.pct)}% · </span>
                    {s.totals.days} planned days · {s.totals.estimate.at ?? s.sources.audit.asAt}
                  </div>
                )}
                <strong>{reports(s, null, now, snapFailed !== null).title}</strong>
                <div className="scope-caption">
                  Issue census · {shortStamp(tickets?.at)}. Open a section for feature evidence,
                  blockers and checks. Ticket counts track work.
                </div>
              </div>
            ) : statsTab === 'scope' ? (
              <div className="overall-meters">
                {s.ticketClassification ? (
                  <>
                    <span className="feature-note">
                      A feature counts as done once its ticket is finished. Tickets not sorted yet
                      have no label saying what they are, so they are not counted.
                    </span>
                    <FeatureMeters counts={featureSummary(s, null, now, snapFailed !== null)} />
                    <span className="momentum">
                      {tickets?.at ? 'Checked ' + shortStamp(tickets.at) : 'Issue census pending'}
                    </span>
                  </>
                ) : (
                  <>
                    {' '}
                    <ProjectBar
                      label={shown.progress.label}
                      id="project:progress"
                      model={shown.progress}
                      tip={tip}
                      showTip={showTip}
                      hideTip={hideTip}
                    />
                    {shown.tickets ? (
                      <ProjectBar
                        label="Tickets"
                        id="project:tickets"
                        model={shown.tickets}
                        tip={tip}
                        showTip={showTip}
                        hideTip={hideTip}
                      />
                    ) : null}
                    <ProjectBar
                      label="Review"
                      id="project:review"
                      model={shown.review}
                      tip={tip}
                      showTip={showTip}
                      hideTip={hideTip}
                    />
                    {shown.momentum || shown.bugs ? (
                      <div className="momentum">
                        {[
                          shown.momentum,
                          shown.bugs
                            ? `${shown.bugs.open} open ${shown.bugs.open === 1 ? 'bug' : 'bugs'} · ${shown.bugs.fixed} completed`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : metricsShown ? (
              <>
                <div className="merge-ranges" role="group" aria-label="Merges over">
                  {MERGE_RANGES.map((choice) => (
                    <button
                      type="button"
                      key={choice}
                      aria-label={RANGE_WORDS[choice][1]}
                      aria-pressed={range === choice}
                      onClick={() => {
                        setRange(choice);
                        setTip(null);
                      }}
                    >
                      {RANGE_WORDS[choice][0]}
                    </button>
                  ))}
                </div>
                <Pace chart={chart} tip={tip} showTip={showTip} hideTip={hideTip} />
                {metricsNote ? (
                  <span className="merge-asof" role="status">
                    Merges {metricsNote}
                  </span>
                ) : null}
              </>
            ) : (
              <span role="status">Merge activity pending a fresh complete GitHub read</span>
            )}
          </div>
          <div className="merge-summary">
            <div className="m">
              <span
                className="ml"
                title={`Average merges per ${chart.per === 'hr' ? 'hour' : 'day'}, ${range === 'all' ? 'since the first merge read' : `over the last ${RANGE_WORDS[range][1]}`}`}
              >
                Average
              </span>
              <span className="big">
                {metricsShown && chart.average !== null ? chart.average.toFixed(1) : '—'}{' '}
                <small>/ {chart.per}</small>
              </span>
            </div>
            <div className="m">
              <span className="ml">Last hour</span>
              <span className="big">{metricsShown ? (lastHour ?? '—') : '—'}</span>
            </div>
            <div className="m" title={metricsShown ? queueTitle : undefined}>
              <span className="ml">Queued</span>
              <span className="big">{metricsShown ? (s.stats.queued ?? '—') : '—'}</span>
            </div>
          </div>
          <div className="status-column">
            <div className="placement-group">
              {offMap ? (
                <>
                  <button
                    type="button"
                    className="m gaps"
                    onClick={() => setShowUnmapped((v) => !v)}
                    title="Tickets no section could place"
                  >
                    <span className="ml">Tickets not placed</span>
                    <span className="big">{ticketsShown ? tickets.unplaced.length : '—'}</span>
                  </button>
                  <button
                    type="button"
                    className="m gaps"
                    onClick={() => setShowUnmapped((v) => !v)}
                    title="Open and merged PRs no section could place"
                  >
                    <span className="ml">PRs not placed</span>
                    <span className="big">{prsShown ? offMap.prs.length : '—'}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="m gaps"
                  onClick={() => setShowUnmapped((v) => !v)}
                  title="Merged and open PRs no section could place"
                >
                  <span className="ml">Not placed</span>
                  <span className="big">
                    {workShown ? s.unmapped.count + (s.work?.unplacedPrs.length ?? 0) : '—'}
                  </span>
                </button>
              )}
              {s.branches ? (
                <button
                  type="button"
                  className="m gaps"
                  onClick={() => setShowUnmapped((v) => !v)}
                  title={
                    unreadWords(s.branches) ??
                    'Branches with unmerged work no section could place, read on Sync'
                  }
                >
                  <span className="ml">Branches not placed</span>
                  <span className="big">
                    {s.branches.branches.filter((b) => b.home === null).length}
                  </span>
                  {s.branches.unread ? <small>{s.branches.unread} unread</small> : null}
                </button>
              ) : null}
              {unlabelled ? (
                <button
                  type="button"
                  className="m gaps"
                  onClick={() => setShowUnmapped((v) => !v)}
                  title="Open tickets missing an area label, a type or a bug grade"
                >
                  <span className="ml">Missing labels</span>
                  <span className="big">{unlabelledShown ? unlabelled.length : '—'}</span>
                </button>
              ) : null}
              <div
                className="m"
                title={
                  gapReport
                    ? `${gapReport.reason}. Read ${shortStamp(gapReport.checkedAt)}. ${gapReport.prsRead}/${gapReport.prsExpected} tracked product PRs inspected. Counts cover unique unmapped changed paths, not all repository files.${gapReport.lastKnown ? ` Last complete: ${gapReport.lastKnown.gapFiles} gaps at ${shortStamp(gapReport.lastKnown.at)}.` : ''}`
                    : 'Map gaps pending a complete PR-file census.'
                }
              >
                <span className="ml">{offMap ? 'Files not placed' : 'Map gaps'}</span>
                <span className="big">{gapsCurrent ? gapReport?.gapFiles : '—'}</span>
                {!gapsCurrent && <small>pending</small>}
              </div>
            </div>
          </div>
          {showUnmapped && offMap ? (
            <ul className="ov-list">
              {ticketsShown
                ? tickets.unplaced.map((t) => (
                    <li key={t.key}>
                      <a href={t.url} target="_blank" rel="noreferrer">
                        {t.key}
                      </a>{' '}
                      ticket · {t.title}
                    </li>
                  ))
                : null}
              {(prsShown ? offMap.prs : []).map((p) => (
                <li key={p.key}>
                  <a href={p.url} target="_blank" rel="noreferrer">
                    {p.key}
                  </a>{' '}
                  {p.state === 'OPEN' ? 'open' : 'merged'} · {p.title}
                </li>
              ))}
            </ul>
          ) : showUnmapped ? (
            <ul className="ov-list">
              {s.work?.unplacedPrs.map((p) => (
                <li key={p.key}>
                  <a href={p.url} target="_blank" rel="noreferrer">
                    {p.key}
                  </a>{' '}
                  open · {p.title}
                </li>
              ))}
              {unmapped.map((p) => (
                <li key={p.number}>
                  <a href={p.url} target="_blank" rel="noreferrer">
                    #{p.number}
                  </a>{' '}
                  {shortStamp(p.mergedAt)} · {p.title}
                </li>
              ))}
            </ul>
          ) : null}
          {showUnmapped && s.branches ? <UnplacedBranches branches={s.branches} /> : null}
          {showUnmapped && unlabelled && unlabelledShown ? (
            <ul className="ov-list" aria-label={`Tickets missing labels: ${unlabelled.length}`}>
              {unlabelled.map((t) => (
                <li key={t.key}>
                  <a href={t.url} target="_blank" rel="noreferrer">
                    {t.key}
                  </a>{' '}
                  {t.title} · missing {t.missing.map((m) => MISSING_WORDS[m]).join(', ')}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}
