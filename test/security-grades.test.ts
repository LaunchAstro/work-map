// SPDX-License-Identifier: AGPL-3.0-only
// A security ticket carries no public grade. Its grade comes from the optional private file
// security-grades.json beside the project's settings file, and counts like any other grade.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyTickets } from '../src/core/ticket-classification.ts';
import { buildTicketProgress } from '../src/core/ticket-progress.ts';
import type { WorkIssue } from '../src/core/work.ts';
import { readProject, type Project } from '../src/readers/project.ts';
import { featureCounts } from '../src/web/feature-counts.ts';

const project: Project = {
  version: 1,
  id: 'synthetic',
  title: 'Synthetic',
  roadmapRepo: 'Example/plan',
  productRepo: 'Example/app',
  repos: ['Example/app', 'Example/plan'],
  files: { flow: 'flow.json', audit: 'a', plan: 'p', mapping: 'm', sections: 's' },
  lanePrefix: '',
  laneRules: [],
  dependencies: [],
  ticketConventions: {
    readyLabel: 'ready',
    ticketLabels: [],
    mapLabel: 'map',
    ideaLabels: [],
    ideaPattern: '^Idea',
    specLabels: [],
    specPattern: '^Spec',
  },
  progress: {
    basis: 'ticket-count',
    repositories: {},
    areaLabel: 'area: ',
    bugLabels: ['type: bug', 'severity:*'],
    featureLabels: ['type: feature'],
    majorBugLabels: ['severity:major'],
    minorBugLabels: ['severity:minor'],
  },
};
const entry = (grade: string) => ({ grade, place: 'src/sign-in', reason: 'One line.' });
/** A settings folder holding project.json and, when given, security-grades.json. */
const folder = (grades?: unknown): string => {
  const dir = mkdtempSync(join(tmpdir(), 'security-grades-'));
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  if (grades !== undefined)
    writeFileSync(
      join(dir, 'security-grades.json'),
      typeof grades === 'string' ? grades : JSON.stringify(grades),
    );
  return join(dir, 'project.json');
};
const issue = (key: string, labels: string[]): WorkIssue => ({
  key,
  title: 'Task',
  body: '',
  url: `https://github.com/${key.replace('#', '/issues/')}`,
  state: 'OPEN',
  stateReason: null,
  parent: null,
  labels,
  blockedBy: [],
  contextComplete: true,
});
const issues = Object.fromEntries(
  [
    issue('Example/app#1', ['area: checks', 'type: bug', 'security']),
    issue('Example/app#2', ['area: checks', 'type: bug', 'sensitive']),
    issue('Example/app#3', ['area: checks', 'type: bug']),
  ].map((i) => [i.key, i]),
);
const census = buildTicketProgress({
  project,
  plan: { units: {}, tickets: {}, unitIssues: {} },
  nodes: [{ id: 'checks', units: [] }],
  maps: {},
  issues,
  at: '2026-12-23T00:00:00Z',
  complete: true,
  error: null,
})!;

describe('the private security grades file', () => {
  it('grades a security ticket from the file, and the grade counts in its section', () => {
    const read = readProject(
      folder({
        grades: {
          'Example/app#1': entry('major'),
          'Example/app#2': entry('minor'),
          // Only a security ticket takes its grade from the file.
          'Example/app#3': entry('major'),
        },
      }),
    );
    expect(read.warnings).toEqual([]);
    expect(read.securityGrades).toEqual({
      'Example/app#1': 'major',
      'Example/app#2': 'minor',
      'Example/app#3': 'major',
    });
    const classes = classifyTickets(census, issues, project, read.securityGrades);
    expect(classes).toMatchObject({
      'Example/app#1': 'major',
      'Example/app#2': 'minor',
      'Example/app#3': 'bug',
    });
    expect(featureCounts(census.byNode['checks'], census.bugs?.byNode['checks'], classes)).toEqual(
      expect.objectContaining({ major: 1, minor: 1, unclassified: 1 }),
    );
  });

  it('warns about an invalid file and reads no grades from it, never stopping', () => {
    for (const bad of [
      '{ not json',
      { grades: { 'Example/app#1': 'major' } },
      { grades: { 'Example/app#1': { grade: 'severe', place: 'src', reason: 'r' } } },
      { grades: { 'Example/app#1': { grade: 'major', reason: 'r' } } },
      { grades: { 'Example/app#1': { grade: 'major', place: 'src', reason: '' } } },
      { grades: { 'not a key': entry('major') } },
    ]) {
      const read = readProject(folder(bad));
      expect(read.securityGrades).toEqual({});
      expect(read.warnings).toHaveLength(1);
      expect(read.warnings[0]).toContain('security-grades.json');
    }
  });

  it('changes nothing when the file is absent', () => {
    const read = readProject(folder());
    expect(read.securityGrades).toEqual({});
    expect(read.warnings).toEqual([]);
    expect(classifyTickets(census, issues, project, read.securityGrades)).toEqual(
      classifyTickets(census, issues, project),
    );
    expect(classifyTickets(census, issues, project)['Example/app#1']).toBe('bug');
  });
});
