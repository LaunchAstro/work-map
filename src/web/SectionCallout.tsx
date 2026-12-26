// SPDX-License-Identifier: AGPL-3.0-only
import { featureSummary } from './feature-summary.ts';
import { useState, type ReactNode } from 'react';
import type { NodeView, Snapshot } from '../core/contract.ts';
import {
  alsoTouching,
  pendingTicketProgress,
  ticketCountMap,
  ticketProgressCurrent,
} from '../core/ticket-progress.ts';
import { hasOutcomes } from './outcomes.ts';
import { Callout, CalloutGroup } from './Callout.tsx';
import { buildSectionBrief, sectionBriefMarkdown } from './sectionBrief.ts';
import { DaysLeft, TicketDetails } from './TicketProgress.tsx';
import { BranchList } from './Branches.tsx';
import { shortStamp, type View } from './words.ts';

export function SectionCallout(props: {
  n: NodeView;
  snapshot: Snapshot;
  snapshotFailed: boolean;
  anchor: HTMLElement;
  viewport: HTMLElement;
  view: View;
  close: () => void;
  keyboard: boolean;
  ticketFailed: boolean;
  now: number;
}): ReactNode {
  const [copyFailed, setCopyFailed] = useState(false);
  const { n } = props;
  const connections = props.snapshot.sectionConnections?.[n.id];
  const titleOf = new Map(
    props.snapshot.stages.flatMap((stage) => stage.nodes.map((node) => [node.id, node.title])),
  );
  const brief = buildSectionBrief(
    props.snapshot,
    n,
    props.snapshotFailed || props.ticketFailed,
    props.now,
  );
  const opted = hasOutcomes(props.snapshot);
  const inventory = (
    <>
      {!props.snapshot.ticketClassification &&
      props.snapshot.ticketProgress &&
      ticketProgressCurrent(props.snapshot.ticketProgress, props.now, props.ticketFailed) ? (
        <DaysLeft counts={props.snapshot.ticketProgress.byNode[n.id]} />
      ) : null}
      {ticketCountMap(props.snapshot) ? (
        <TicketDetails
          features={
            props.snapshot.ticketClassification
              ? featureSummary(props.snapshot, [n.id], props.now, props.ticketFailed)
              : undefined
          }
          counts={props.snapshot.ticketProgress?.byNode[n.id]}
          bugs={props.snapshot.ticketProgress?.bugs?.byNode[n.id]}
          questions={props.snapshot.ticketProgress?.skipped?.filter((t) => t.section === n.id)}
          also={
            props.snapshot.ticketProgress
              ? alsoTouching(props.snapshot.ticketProgress, n.id)
              : undefined
          }
          progress={props.snapshot.ticketProgress ?? pendingTicketProgress()}
          failed={props.ticketFailed}
          now={props.now}
        />
      ) : null}
    </>
  );
  return (
    <Callout
      label={`${n.title} details`}
      title={n.title}
      section={n.id}
      snapshot={`Snapshot ${shortStamp(props.snapshot.generatedAt)}`}
      anchor={props.anchor}
      container={props.viewport}
      side="beside"
      watch={props.view}
      keyboard={props.keyboard}
      copy={() => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(sectionBriefMarkdown(brief));
            setCopyFailed(false);
          } catch {
            setCopyFailed(true);
          }
        })();
      }}
      close={props.close}
    >
      <p className="section-context">{n.text}</p>
      {connections ? (
        <p className="section-connections">
          {connections.length
            ? `Imports from: ${connections.map((id) => titleOf.get(id) ?? id).join(', ')}`
            : 'Imports from no other section'}
        </p>
      ) : null}
      {opted ? <p>{brief.source[0]}</p> : inventory}
      {copyFailed ? <p role="alert">Couldn’t copy the section context.</p> : null}
      <div className="brief-groups">
        {brief.groups
          .filter((group) => group.id !== 'ticket-progress')
          .map((group) => (
            <CalloutGroup
              key={group.id}
              title={group.title}
              count={
                opted &&
                ['live', 'built', 'tested', 'remaining', 'unknown', 'reports'].includes(group.id)
                  ? undefined
                  : group.rows.length
              }
              open={group.expanded}
            >
              {group.rows.length ? (
                group.rows.map((row, position) => (
                  <div className="brief-row" key={row.key + '-' + position}>
                    <div className="brief-key">{row.key}</div>
                    {row.url ? (
                      <a
                        className="brief-row-title"
                        href={row.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {row.title}
                      </a>
                    ) : (
                      <strong className="brief-row-title">{row.title}</strong>
                    )}
                    {row.details.map((detail, index) => (
                      <p key={index}>{detail}</p>
                    ))}
                    {row.links.length ? (
                      <div className="brief-row-links">
                        {row.links.map((link, i) => (
                          <a key={link.url + i} href={link.url} target="_blank" rel="noreferrer">
                            {link.title}
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="brief-empty">No records supplied.</p>
              )}
            </CalloutGroup>
          ))}
        {opted && <CalloutGroup title="Ticket counts and mapping">{inventory}</CalloutGroup>}
        {props.snapshot.branches ? (
          <CalloutGroup
            title="Branches with unmerged work"
            count={props.snapshot.branches.branches.filter((b) => b.home === n.id).length}
          >
            <BranchList branches={props.snapshot.branches} section={n.id} />
          </CalloutGroup>
        ) : null}
        <CalloutGroup title="Sources and status">
          {brief.source.map((source, index) => (
            <p key={index}>{source}</p>
          ))}
        </CalloutGroup>
      </div>
    </Callout>
  );
}
