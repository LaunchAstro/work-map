import { FeatureMeters } from './FeatureMeters.tsx';
import type { FeatureSummary } from './feature-summary.ts';
import type { ReactNode } from 'react';
import {
  daysLeft,
  isAbsorbed,
  statusOf,
  ticketCensus,
  ticketProgressCurrent,
  type CensusKind,
  type ProgressTicket,
  type TicketCounts,
  type TicketProgress,
} from '../core/ticket-progress.ts';
import { shortStamp, ticketWords } from './words.ts';
import { CalloutGroup, HeaderCallout } from './Callout.tsx';

export function ticketSummary(counts: TicketCounts | undefined, current: boolean): string {
  const suffix = current ? '' : counts?.total ? ' · dated evidence' : ' · census pending';
  return ticketWords(counts) + suffix;
}
export function TicketDetails(props: {
  features?: FeatureSummary | undefined;
  counts: TicketCounts | undefined;
  /** The same scope's bug cards, when the project names bug labels. */
  bugs?: TicketCounts | undefined;
  /** The same scope's question cards, left out of every count. */
  questions?: readonly ProgressTicket[] | undefined;
  /** Tickets homed elsewhere whose also labels name this scope: listed, counted only at home. */
  also?: readonly ProgressTicket[] | undefined;
  progress: TicketProgress;
  failed: boolean;
  now: number;
}): ReactNode {
  const p = props.progress;
  const current = ticketProgressCurrent(p, props.now, props.failed);
  return (
    <div className="ticket-details">
      {props.features !== undefined ? (
        <>
          <FeatureMeters counts={props.features} />
          <p>
            {p.at ? 'Checked ' + shortStamp(p.at) + '. ' : ''}Only classified features count towards
            completion. Closed untyped tickets and merged PRs are shown separately. Bugs show open
            issues only. The inventory below includes other work.
          </p>
        </>
      ) : (
        <>
          <p>
            Ticket completion · {ticketSummary(props.counts, current)}.{' '}
            {p.at ? `GitHub checked ${shortStamp(p.at)}.` : 'Full issue census pending.'}{' '}
            {current ? 'Current issue census.' : 'Current percentage pending.'}
          </p>
          <p>
            Tickets include mapped work, specs and umbrella issues. Absorbed tickets follow their
            parent in the fraction. Only issues still open on GitHub count as open. Dropped tickets
            and questions are excluded. Bugs are counted separately.
          </p>
          <p>
            GitHub marks direct completions as closed with reason COMPLETED. Ticket closure does not
            establish reviewed, merged, deployed or live scope. Historical estimates can credit open
            work without acceptance or release evidence.
          </p>
          <p>
            Review shows the share of changed lines (additions plus deletions) on tracked open and
            merged PRs with a qualifying approval for the current revision. The map cannot verify
            reviewer independence.
          </p>
        </>
      )}
      {p.reason ? <p>{p.reason}</p> : null}
      <div className="brief-groups">
        <CalloutGroup
          title={props.counts?.absorbed ? 'Counted complete' : 'Completed'}
          count={props.counts?.completed ?? 0}
        >
          <TicketLinks
            tickets={props.counts?.tickets.filter((t) => statusOf(t) === 'done') ?? []}
          />
        </CalloutGroup>
        <CalloutGroup title="All mapped tickets" count={props.counts?.total ?? 0}>
          <TicketLinks
            tickets={props.counts?.tickets.filter((t) => statusOf(t) !== 'dropped') ?? []}
          />
        </CalloutGroup>
        {props.counts?.absorbed ? (
          <CalloutGroup title="Absorbed into a parent" count={props.counts.absorbed}>
            <TicketLinks tickets={props.counts.tickets.filter(isAbsorbed)} />
          </CalloutGroup>
        ) : null}
        {props.counts?.dropped ? (
          <CalloutGroup title="Dropped" count={props.counts.dropped}>
            <TicketLinks tickets={props.counts.tickets.filter((t) => statusOf(t) === 'dropped')} />
          </CalloutGroup>
        ) : null}
        {props.bugs ? (
          <CalloutGroup
            title={props.features !== undefined ? 'Bug history' : 'Bugs'}
            count={props.bugs.total}
          >
            <p>{ticketWords(props.bugs, true)}</p>
            <TicketLinks tickets={props.bugs.tickets} />
          </CalloutGroup>
        ) : null}
        {props.also?.length ? (
          <CalloutGroup title="Also touches, counted in its home section" count={props.also.length}>
            <ul>
              {props.also.map((ticket) => (
                <li key={ticket.key}>
                  <a href={ticket.url} target="_blank" rel="noreferrer">
                    {ticket.key} · {ticket.title}
                  </a>
                  <span>
                    {' '}
                    · {ticket.state} · counted in {ticket.section ?? 'no section'}
                  </span>
                </li>
              ))}
            </ul>
          </CalloutGroup>
        ) : null}
        {props.questions?.length ? (
          <CalloutGroup title="Questions left out" count={props.questions.length}>
            <TicketLinks tickets={props.questions} />
          </CalloutGroup>
        ) : null}
        <CalloutGroup
          title="Mapping exceptions"
          count={p.unplaced.length + p.missing.length + p.outside.length}
        >
          <p>
            {p.unplaced.length} not on the map · {p.missing.length} missing · {p.outside.length}{' '}
            outside
          </p>
          <TicketLinks tickets={[...p.unplaced, ...p.outside]} />
          {p.missing.map((key) => (
            <p key={key}>Configured ticket missing from census · {key}</p>
          ))}
        </CalloutGroup>
      </div>
    </div>
  );
}
function TicketLinks({ tickets }: { tickets: TicketCounts['tickets'] }): ReactNode {
  if (!tickets.length) return <p>No tickets.</p>;
  return (
    <ul>
      {tickets.map((ticket) => (
        <li key={ticket.key}>
          <a href={ticket.url} target="_blank" rel="noreferrer">
            {ticket.key} · {ticket.title}
          </a>
          <span>
            {' '}
            · {ticket.state}
            {ticket.stateReason ? ` / ${ticket.stateReason}` : ''}
            {ticket.follows
              ? ` · follows ${ticket.follows.parent} (${ticket.follows.note ?? ticket.follows.state ?? 'unread'})`
              : ''}{' '}
            · {ticket.mapping}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The header's Tickets button: the whole project's ticket inventory and mappings. */
export function TicketInventory(props: {
  features?: FeatureSummary | undefined;
  tickets: TicketProgress;
  failed: boolean;
  now: number;
}): ReactNode {
  const current = ticketProgressCurrent(props.tickets, props.now, props.failed);
  return (
    <HeaderCallout
      button="Tickets"
      label="Ticket inventory and mappings"
      title="Tickets"
      snapshot={
        props.tickets.at
          ? `GitHub checked ${shortStamp(props.tickets.at)}${current ? '' : ' · pending'}`
          : 'Issue census pending'
      }
    >
      <TicketDetails
        features={props.features}
        counts={props.tickets.totals}
        bugs={props.tickets.bugs?.totals}
        questions={props.tickets.skipped}
        progress={props.tickets}
        failed={props.failed}
        now={props.now}
      />
    </HeaderCallout>
  );
}

const KIND_WORDS: Readonly<Record<CensusKind, string>> = {
  build: 'Build work (the cards)',
  fixes: 'Fixes from checks',
  decisions: 'Decisions and questions',
  unplaced: 'Not on the map',
  outside: 'Outside the plan',
};
function dayWords(counts: TicketCounts | undefined): string | null {
  const left = daysLeft(counts);
  if (left === null || counts?.tickets.some((t) => t.share?.unit?.startsWith('section:')))
    return null;
  const days = Math.round(left);
  if (days === 0) return 'Est. <1 day left';
  return `Est. ${days} ${days === 1 ? 'day' : 'days'} left`;
}
/** Days of work left on a card (#232); nothing where the map has no unit days. */
export function DaysLeft(props: { counts: TicketCounts | undefined }): ReactNode {
  const left = dayWords(props.counts);
  return left === null ? null : (
    <p className="days-left" title="Estimated unit days less estimated build credit">
      {left}
    </p>
  );
}
/** The header's count of every ticket on the map's repositories, split by kind on hover (#225). */
export function AllTickets(props: {
  tickets: TicketProgress;
  failed: boolean;
  now: number;
}): ReactNode {
  if (!ticketProgressCurrent(props.tickets, props.now, props.failed)) return null;
  const c = ticketCensus(props.tickets);
  const left = dayWords(props.tickets.totals);
  const tip = [
    `Every ticket on this map's repositories: ${c.done} done · ${c.open} open.`,
    ...c.kinds.map((k) => `${KIND_WORDS[k.kind]}: ${k.done} done · ${k.open} open`),
    `Absorbed into open work: ${c.absorbedOpen}`,
    `Absorbed into done work: ${c.absorbedDone}`,
    `Dropped: ${c.dropped}`,
    ...(c.unknown ? [`Closure unknown: ${c.unknown}`] : []),
    'Ticket bars and estimated days cover mapped build work only.',
  ].join('\n');
  return (
    <span className="all-tickets" tabIndex={0} title={tip}>
      All tickets {c.done} done · {c.open} open
      {left === null ? null : ` · ${left}`}
    </span>
  );
}
