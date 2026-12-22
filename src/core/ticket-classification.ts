import type { Project } from '../readers/project.ts';
import { closedAside } from './absorption.ts';
import type { TicketClass, TicketClassification } from './contract.ts';
import { matches, privateType, typeLists, type TicketProgress } from './ticket-progress.ts';
import type { WorkIssue } from './work.ts';

export function classificationEnabled(project: Project): boolean {
  const rules = project.progress;
  return (
    rules?.basis === 'ticket-count' &&
    [
      ...typeLists(rules),
      rules.featureLabels,
      rules.featureUnits,
      rules.majorBugLabels,
      rules.minorBugLabels,
    ].some((list) => !!list?.length)
  );
}

/** Classify only placed rows from this census. Keep raw issue labels out of the snapshot. */
export function classifyTickets(
  progress: TicketProgress,
  issues: Readonly<Record<string, WorkIssue>>,
  project: Project,
): TicketClassification {
  const rules = project.progress;
  if (rules?.basis !== 'ticket-count') return {};
  const classes: Record<string, TicketClass> = {};
  const reviewed = new Set(rules.featureIssues);
  const containers = new Set(Object.values(issues).map((issue) => issue.parent));
  const conventions = project.ticketConventions;
  const idea = new RegExp(conventions.ideaPattern, 'i');
  const spec = new RegExp(conventions.specPattern, 'i');
  const unit = rules.unitAudit && new RegExp(rules.unitAudit.unitPattern);
  for (const row of progress.totals.tickets) {
    const issue = issues[row.key];
    classes[row.key] = 'unknown';
    if (!issue?.contextComplete || issue.key !== row.key) continue;
    const { labels, title } = issue;
    if (matches(labels, rules.bugLabels) || matches(labels, rules.skipLabels)) continue;
    if (
      row.follows ||
      row.absorbedInto ||
      closedAside(row.state, row.stateReason) ||
      containers.has(row.key) ||
      labels.includes(conventions.mapLabel) ||
      labels.some(
        (name) => conventions.ideaLabels.includes(name) || conventions.specLabels.includes(name),
      ) ||
      idea.test(title) ||
      spec.test(title) ||
      matches(labels, rules.otherLabels) ||
      privateType(rules, row.key, labels) === 'other'
    ) {
      classes[row.key] = 'other';
      continue;
    }
    // A title alone, an estimate, a parent or an inherited section score proves nothing.
    const id = row.share?.unit;
    const owned =
      id &&
      !id.startsWith('section:') &&
      row.share?.by &&
      unit?.exec(title)?.[1] === id &&
      rules.featureUnits?.includes(id);
    if (reviewed.has(row.key) || owned || matches(labels, rules.featureLabels))
      classes[row.key] = 'feature';
  }
  for (const row of progress.bugs?.totals.tickets ?? []) {
    const issue = issues[row.key];
    classes[row.key] = 'unknown';
    if (!issue?.contextComplete || issue.key !== row.key) continue;
    let major = matches(issue.labels, rules.majorBugLabels);
    let minor = matches(issue.labels, rules.minorBugLabels);
    // A severity label wins; with none, the private grade by key, then ungraded.
    if (!major && !minor) {
      const grade = rules.majorBugIssues?.includes(row.key)
        ? 'major'
        : rules.minorBugIssues?.includes(row.key)
          ? 'minor'
          : undefined;
      major = grade === 'major';
      minor = grade === 'minor';
    }
    classes[row.key] = major === minor ? 'bug' : major ? 'major' : 'minor';
  }
  return classes;
}
