import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { readProject } from '../src/readers/project.ts';
const fixture = {
  version: 1,
  id: 'synthetic',
  title: 'Synthetic',
  roadmapRepo: 'Example/plan',
  productRepo: 'Example/app',
  repos: ['Example/app'],
  files: {
    flow: 'flow.json',
    audit: 'audit.json',
    plan: 'plan.md',
    mapping: 'mapping.json',
    sections: 'sections.json',
  },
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
};
it('accepts the exact progress variants and rejects foreign repositories, malformed issue keys and mixed modes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ticket-config-'));
  const path = join(directory, 'project.json');
  const read = (progress: unknown) => {
    writeFileSync(path, JSON.stringify({ ...fixture, progress }));
    return readProject(path).project.progress;
  };
  expect(
    read({
      basis: 'ticket-count',
      repositories: { 'Example/app': 'build' },
      issues: { 'Example/app#1': 'outside' },
    })?.basis,
  ).toBe('ticket-count');
  expect(read({ basis: 'estimated-scope', scope: 'scope.json' })).toEqual({
    basis: 'estimated-scope',
    scope: 'scope.json',
  });
  for (const progress of [
    { basis: 'ticket-count', repositories: { 'Foreign/app': 'build' } },
    { basis: 'ticket-count', repositories: {}, issues: { 'Foreign/app#1': 'build' } },
    { basis: 'ticket-count', repositories: {}, issues: { '#1': 'build' } },
    { basis: 'ticket-count', repositories: {}, scope: 'scope.json' },
    { basis: 'estimated-scope', scope: 'scope.json', repositories: {} },
  ])
    expect(() => read(progress)).toThrow();
});

it('refuses a placement naming a section the diagram does not have (#193)', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ticket-config-'));
  const path = join(directory, 'project.json');
  writeFileSync(join(directory, 'flow.json'), JSON.stringify({ nodes: [{ id: 'build' }] }));
  const read = (placement: unknown) => {
    writeFileSync(
      path,
      JSON.stringify({
        ...fixture,
        progress: { basis: 'ticket-count', repositories: {}, placement },
      }),
    );
    return readProject(path).project.progress;
  };
  expect(
    read({ 'Example/app': { labels: { ui: 'build' }, titlePrefixes: { x: 'outside' } } }),
  ).toBeTruthy();
  expect(() => read({ 'Example/app': { labels: { ui: 'nowhere' } } })).toThrow(/nowhere/);
  expect(() => read({ 'Example/app': { titlePrefixes: { ui: 'nowhere' } } })).toThrow(/nowhere/);
});

it('takes the re-check settings beside ticket counting, with defaults (#204)', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ticket-config-'));
  const path = join(directory, 'project.json');
  const read = (recheck: unknown) => {
    writeFileSync(
      path,
      JSON.stringify({
        ...fixture,
        progress: {
          basis: 'ticket-count',
          repositories: {},
          unitAudit: { file: 'audit.json', unitPattern: '^(U\\d+):', recheck },
        },
      }),
    );
    const progress = readProject(path).project.progress;
    return progress?.basis === 'ticket-count' ? progress.unitAudit?.recheck : undefined;
  };
  expect(read({ enabled: true })).toEqual({
    enabled: true,
    dailyCalls: 20,
    confidence: 0.6,
    deepCalls: 40,
  });
  expect(read({ enabled: false, dailyCalls: 5, confidence: 0.7, deepCalls: 60 })).toEqual({
    enabled: false,
    dailyCalls: 5,
    confidence: 0.7,
    deepCalls: 60,
  });
  for (const bad of [{}, { enabled: true, dailyCalls: 0 }, { enabled: true, extra: 1 }])
    expect(() => read(bad)).toThrow();
});

it('still accepts the old re-check settings in either place, never both (#215)', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ticket-config-'));
  const path = join(directory, 'project.json');
  const read = (progress: Record<string, unknown>) => {
    writeFileSync(
      path,
      JSON.stringify({
        ...fixture,
        progress: { basis: 'ticket-count', repositories: {}, ...progress },
      }),
    );
    return readProject(path).project;
  };
  expect(read({ recheck: { enabled: true } }).progress).toMatchObject({
    recheck: { enabled: true, dailyCalls: 20, confidence: 0.6, deepCalls: 40 },
  });
  expect(
    read({ unitAudit: { file: 'a.json', unitPattern: '^(U\\d+):', recheck: { enabled: true } } })
      .progress,
  ).toMatchObject({ unitAudit: { recheck: { enabled: true, confidence: 0.6 } } });
  expect(() =>
    read({
      recheck: { enabled: true },
      unitAudit: { file: 'a.json', unitPattern: '^(U\\d+):' },
    }),
  ).toThrow();
});

it('accepts only qualified feature issue keys from configured repositories', () => {
  const directory = mkdtempSync(join(tmpdir(), 'reviewed-features-'));
  const path = join(directory, 'project.json');
  const read = (featureIssues: string[]) => {
    const progress = { basis: 'ticket-count', repositories: {}, bugLabels: ['bug'], featureIssues };
    writeFileSync(path, JSON.stringify({ ...fixture, progress }));
    return readProject(path).project.progress;
  };
  expect(read(['Example/app#10'])).toMatchObject({ featureIssues: ['Example/app#10'] });
  for (const key of ['#10', 'Example/app#0', 'Example/app#*', 'Other/app#10']) {
    expect(() => read([key])).toThrow();
  }
});

function classifiedProject(settings: Record<string, string[]>) {
  const path = join(mkdtempSync(join(tmpdir(), 'classified-project-')), 'project.json');
  const progress = { basis: 'ticket-count', repositories: {}, ...settings };
  writeFileSync(path, JSON.stringify({ ...fixture, progress }));
  return readProject(path).project.progress;
}

it('requires bug tracking for every classification opt-in, leaving ordinary projects unchanged', () => {
  const settings: Record<string, string[]>[] = [
    { featureLabels: ['feature'] },
    { featureIssues: ['Example/app#1'] },
    { featureUnits: ['U1'] },
    { majorBugLabels: ['critical'] },
    { minorBugLabels: ['minor'] },
  ];
  for (const setting of settings) {
    expect(() => classifiedProject(setting)).toThrow(/bugLabels/);
    expect(() => classifiedProject({ ...setting, bugLabels: [] })).toThrow(/bugLabels/);
  }
  expect(classifiedProject({ featureLabels: [], bugLabels: [] })).toBeTruthy();
  expect(classifiedProject({})).toBeTruthy();
});

it('rejects uncovered severity labels and accepts exact or enclosing bug prefixes', () => {
  for (const name of ['majorBugLabels', 'minorBugLabels']) {
    expect(() => classifiedProject({ bugLabels: ['bug'], [name]: ['bug:major'] })).toThrow(
      /bugLabels/,
    );
    expect(() =>
      classifiedProject({ bugLabels: ['severity:high'], [name]: ['severity:*'] }),
    ).toThrow(/bugLabels/);
    expect(() =>
      classifiedProject({ bugLabels: ['severity:*'], [name]: ['severity:high', 'other'] }),
    ).toThrow(/bugLabels/);
    expect(
      classifiedProject({
        bugLabels: ['bug', 'severity:*'],
        [name]: ['bug', 'severity:high', 'severity:low*'],
      }),
    ).toBeTruthy();
  }
});

it('accepts private type lists of qualified keys, each key in one list only', () => {
  const lists = ['bugIssues', 'majorBugIssues', 'minorBugIssues', 'otherIssues'];
  for (const name of lists) {
    expect(classifiedProject({ bugLabels: ['bug'], [name]: ['Example/app#10'] })).toMatchObject({
      [name]: ['Example/app#10'],
    });
    expect(() => classifiedProject({ [name]: ['Example/app#10'] })).toThrow(/bugLabels/);
    for (const key of ['#10', 'Example/app#0', 'Other/app#10'])
      expect(() => classifiedProject({ bugLabels: ['bug'], [name]: [key] })).toThrow();
  }
  for (const [a, b] of [
    ['featureIssues', 'bugIssues'],
    ['majorBugIssues', 'minorBugIssues'],
    ['otherIssues', 'majorBugIssues'],
  ])
    expect(() =>
      classifiedProject({ bugLabels: ['bug'], [a!]: ['Example/app#3'], [b!]: ['Example/app#3'] }),
    ).toThrow(/Example\/app#3/);
});
