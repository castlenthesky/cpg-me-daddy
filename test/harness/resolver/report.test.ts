// report.ts (U6c.3a, BMO-58: acceptance 3 and 5 as report rows). Expected values: report.ts's docs.
import type { SourceRange, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { KindRow, SiteRow } from './compare';
import type { GoldenRef } from './golden';
import { percent, renderMarkdown, siteLabel, type HarnessReport } from './report';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const r = (sr: number, sc: number, er: number, ec: number): SourceRange => ({
  startRow: sr,
  startColumn: sc,
  endRow: er,
  endColumn: ec,
});
const kind = (k: KindRow['kind'], n: number, ceiling: number | null, recall: number | null) =>
  ({
    kind: k,
    sites: n,
    inside: n - 1,
    resolved: n - 2,
    agreeing: n - 3,
    disagreements: n - 4,
    ceiling,
    recall,
  }) satisfies KindRow;
const DISAGREE: SiteRow = {
  site: { file: wp('a.py'), row: 4, column: 2, kind: 'call', name: 'f' },
  resolver: { status: 'resolved', target: '`b.py`/g().' },
  oracle: {
    kind: 'answered',
    locations: [
      { uri: 'file:///w/b.py', filePath: wp('b.py'), range: r(10, 4, 10, 5) },
      { uri: 'file:///ts/x.pyi', range: r(0, 0, 0, 1) },
    ],
  },
  verdict: 'disagree',
};
const REF: GoldenRef = { file: 'a.py', line: 3, column: 4, kind: 'call', target: '`b.py`/f().' };
const REPORT: HarnessReport = {
  corpus: 'python-layered',
  root: '/w',
  sourceRoots: ['src', 'lib'],
  oracle: { command: '/bin/bp', server: 'basedpyright 1.40.2', pinned: '1.40.2' },
  files: 3,
  kinds: [
    kind('call', 10, 0.75, 2 / 3),
    kind('import', 9, 0, null),
    kind('receiver', 8, null, null),
    kind('receiver-type', 7, 1, 0),
    kind('base', 6, 0.5, 1),
  ],
  disagreements: [DISAGREE],
  degradation: {
    engine: {
      state: 'fail',
      degradedBatches: 1,
      backendRestarts: 2,
      backend: 'warming',
      timedOutSites: 3,
    },
    oracle: { timeouts: 4, restarts: 5, errors: 6 },
  },
  golden: {
    listed: 6,
    matched: 1,
    missed: 1,
    problems: [
      { problem: 'wrong-target', ref: REF, got: '`b.py`/g().' },
      { problem: 'no-site', ref: { ...REF, line: 9, column: 9 } },
      { problem: 'unlisted', row: DISAGREE, got: '`b.py`/g().' },
    ],
    oracleMismatches: [REF],
  },
  exitCode: 1,
};

describe('percent and siteLabel', () => {
  it.each<[number | null, string]>([
    [0.75, '75.0%'],
    [2 / 3, '66.7%'],
    [0, '0.0%'],
    [1, '100.0%'],
    [null, 'n/a'],
  ])('%s', (x, want) => {
    expect(percent(x)).toBe(want);
  });
  it('labels a site by its file, 1-based line and column', () => {
    expect(siteLabel(DISAGREE)).toBe('a.py:5:2');
  });
});

describe('renderMarkdown', () => {
  it('writes the header, the ceiling table, disagreements, degradation and golden, in order', () => {
    const md = renderMarkdown(REPORT);
    expect(md.endsWith('\n')).toBe(true);
    const expected = [
      '# Resolver harness: python-layered',
      '',
      '**FAIL**: 1 disagreements',
      'root /w',
      'source roots src, lib',
      'oracle basedpyright 1.40.2 (/bin/bp; pinned basedpyright 1.40.2)',
      '3 files indexed',
      '',
      '## Ceiling and recall',
      '',
      '| language | kind | sites | oracle in workspace | ceiling | resolved | agreeing | recall | disagreements |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| python | call | 10 | 9 | 75.0% | 8 | 7 | 66.7% | 6 |',
      '| python | import | 9 | 8 | 0.0% | 7 | 6 | n/a | 5 |',
      '| python | receiver | 8 | 7 | n/a | 6 | 5 | n/a | 4 |',
      '| python | receiver-type | 7 | 6 | 100.0% | 5 | 4 | 0.0% | 3 |',
      '| python | base | 6 | 5 | 50.0% | 4 | 3 | 100.0% | 2 |',
      '| typescript | all | unmeasured until U9 |  |  |  |  |  |  |',
      '',
      '## Disagreements',
      '',
      '- a.py:5:2 call `f`: resolver `b.py`/g()., oracle b.py:11, file:///ts/x.pyi',
      '',
      '## Degradation',
      '',
      '| row | value |',
      '| --- | --- |',
      '| resolution-health | fail |',
      '| degradedBatches | 1 |',
      '| timedOutSites | 3 |',
      '| backend restarts | 2 |',
      '| backend | warming |',
      '| oracle timeouts | 4 |',
      '| oracle restarts | 5 |',
      '| oracle errors | 6 |',
      '',
      '## Golden',
      '',
      '6 listed, 1 matched, 1 missed, 3 problems, 1 oracle mismatches',
      '- wrong-target a.py:3:4 call expected `b.py`/f()., got `b.py`/g().',
      '- no-site a.py:9:9 call expected `b.py`/f().',
      '- unlisted a.py:5:2 call got `b.py`/g().',
      '- oracle a.py:3:4 call expected `b.py`/f().',
      '',
    ].join('\n');
    expect(md).toBe(expected);
  });

  it('PASS or FAIL is the exit code: a golden-only failure is FAIL with 0 disagreements', () => {
    const md = renderMarkdown({ ...REPORT, disagreements: [], exitCode: 1 });
    expect(md.split('\n')[2]).toBe('**FAIL**: 0 disagreements');
  });

  it('a clean report without golden says PASS, auto, and none', () => {
    const { golden: _golden, ...rest } = REPORT;
    const md = renderMarkdown({ ...rest, sourceRoots: 'auto', disagreements: [], exitCode: 0 });
    const lines = md.split('\n');
    expect(lines.slice(0, 5)).toStrictEqual([
      '# Resolver harness: python-layered',
      '',
      '**PASS**: 0 disagreements',
      'root /w',
      'source roots auto',
    ]);
    const at = lines.indexOf('## Disagreements');
    expect(lines.slice(at, at + 4)).toStrictEqual(['## Disagreements', '', 'none', '']);
    expect(md).not.toContain('## Golden');
    expect(lines.at(-2)).toBe('| oracle errors | 6 |');
  });
});
