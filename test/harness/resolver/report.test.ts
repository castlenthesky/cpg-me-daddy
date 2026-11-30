// report.ts (U6c.3a, BMO-58: acceptance 3 and 5 as report rows). Expected values: report.ts's docs.
import type { SourceRange, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { BudgetReport, Statement } from './budget';
import type { KindRow, SiteRow } from './compare';
import type { GoldenRef } from './golden';
import type { LatencyReport } from './latency';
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
    stubAliases: n - 5,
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
/** U6c.3c: a stub alias, its oracle answer two outside stubs. */
const STUB: SiteRow = {
  site: { file: wp('b.py'), row: 7, column: 5, kind: 'import', name: 'warn' },
  resolver: { status: 'resolved', target: '`warnings.py`/warn().' },
  oracle: {
    kind: 'answered',
    locations: [
      { uri: 'file:///ts/_warnings.pyi', range: r(40, 8, 40, 12) },
      { uri: 'file:///ts2/_warnings.pyi', range: r(3, 4, 3, 8) },
    ],
  },
  verdict: 'stub-alias',
};
/** Round two (review B): a second stub alias, given first, so the list's own order shows. */
const STUB_C: SiteRow = {
  site: { file: wp('c.py'), row: 1, column: 6, kind: 'base', name: 'Mapping' },
  resolver: { status: 'resolved', target: '`_collections_abc.py`/Mapping#' },
  oracle: {
    kind: 'answered',
    locations: [{ uri: 'file:///ts/typing.pyi', range: r(877, 6, 877, 13) }],
  },
  verdict: 'stub-alias',
};
const VERSION = 'basedpyright 1.40.2; based on pyright 1.1.414';
const REF: GoldenRef = { file: 'a.py', line: 3, column: 4, kind: 'call', target: '`b.py`/f().' };
const REPORT: HarnessReport = {
  corpus: 'python-layered',
  root: '/w',
  sourceRoots: ['src', 'lib'],
  oracle: { command: '/bin/bp', version: VERSION, server: 'basedpyright 1.40.2', pinned: '1.40.2' },
  files: 3,
  kinds: [
    kind('call', 10, 0.75, 2 / 3),
    kind('import', 9, 0, null),
    kind('receiver', 8, null, null),
    kind('receiver-type', 7, 1, 0),
    kind('base', 6, 0.5, 1),
  ],
  disagreements: [DISAGREE],
  stubAliases: [STUB_C, STUB],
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
  it('writes the header, the ceiling table, disagreements, stub aliases, degradation and golden, in order', () => {
    const md = renderMarkdown(REPORT);
    expect(md.endsWith('\n')).toBe(true);
    const expected = [
      '# Resolver harness: python-layered',
      '',
      '**FAIL**: 1 disagreements',
      'root /w',
      'source roots src, lib',
      'oracle basedpyright 1.40.2 (/bin/bp; pinned basedpyright 1.40.2)',
      `oracle --version ${VERSION}`,
      '3 files indexed',
      '',
      '## Ceiling and recall',
      '',
      '| language | kind | sites | oracle in workspace | ceiling | resolved | agreeing | recall | disagreements | stub aliases |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| python | call | 10 | 9 | 75.0% | 8 | 7 | 66.7% | 6 | 5 |',
      '| python | import | 9 | 8 | 0.0% | 7 | 6 | n/a | 5 | 4 |',
      '| python | receiver | 8 | 7 | n/a | 6 | 5 | n/a | 4 | 3 |',
      '| python | receiver-type | 7 | 6 | 100.0% | 5 | 4 | 0.0% | 3 | 2 |',
      '| python | base | 6 | 5 | 50.0% | 4 | 3 | 100.0% | 2 | 1 |',
      '| typescript | all | unmeasured until U9 |  |  |  |  |  |  |  |',
      '',
      '## Disagreements',
      '',
      '- a.py:5:2 call `f`: resolver `b.py`/g()., oracle b.py:11, file:///ts/x.pyi',
      '',
      '## Stub aliases',
      '',
      '- c.py:2:6 base `Mapping`: resolver `_collections_abc.py`/Mapping#, oracle file:///ts/typing.pyi',
      '- b.py:8:5 import `warn`: resolver `warnings.py`/warn()., oracle file:///ts/_warnings.pyi, file:///ts2/_warnings.pyi',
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

  it('a stub alias is no disagreement in the header (U6c.3c)', () => {
    const md = renderMarkdown({ ...REPORT, disagreements: [], exitCode: 0 });
    expect(md.split('\n')[2]).toBe('**PASS**: 0 disagreements');
    expect(md).toContain('\n## Stub aliases\n\n- c.py:2:6 base `Mapping`: ');
  });

  it('a clean report without golden says PASS, auto, and none', () => {
    const { golden: _golden, ...rest } = REPORT;
    const md = renderMarkdown({
      ...rest,
      sourceRoots: 'auto',
      disagreements: [],
      stubAliases: [],
      exitCode: 0,
    });
    const lines = md.split('\n');
    expect(lines.slice(0, 5)).toStrictEqual([
      '# Resolver harness: python-layered',
      '',
      '**PASS**: 0 disagreements',
      'root /w',
      'source roots auto',
    ]);
    const at = lines.indexOf('## Disagreements');
    expect(lines.slice(at, at + 8)).toStrictEqual([
      '## Disagreements',
      '',
      'none',
      '',
      '## Stub aliases',
      '',
      'none',
      '',
    ]);
    expect(md).not.toContain('## Golden');
    expect(lines.at(-2)).toBe('| oracle errors | 6 |');
  });
});

const LATENCY: LatencyReport = {
  rounds: 3,
  concurrency: 12,
  rows: [
    {
      by: 'all',
      bucket: 'all',
      files: 2,
      saves: 6,
      perFile: { n: 6, p50: 120.24, p95: 900, p99: 950.5, max: 1000 },
      perSite: { n: 40, p50: 14.96, p95: 58.6, p99: 110, max: 542.3 },
    },
    {
      by: 'loc',
      bucket: '<100',
      files: 1,
      saves: 3,
      perFile: { n: 3, p50: 20, p95: 30, p99: 31, max: 32 },
      perSite: null,
    },
  ],
  files: [
    { file: wp('a.py'), loc: 50, sites: 5, saveMs: [20, 30, 32] },
    { file: wp('b.py'), loc: 1065, sites: 436, saveMs: [900, 1000, 950.5] },
  ],
  failures: { timeout: 1, error: 2, unavailable: 3 },
  machine: {
    before: { loadavg: [0.42, 0.66, 1.3], memAvailableMb: 13312 },
    after: { unavailable: 'no /proc/loadavg' },
  },
};
const verdict = (
  by: 'loc' | 'sites',
  bucket: string,
  p95: number,
  v: 'fits' | 'fails',
): BudgetReport['buckets'][number] => ({
  by,
  bucket,
  resolveP95Ms: p95,
  totalMs: p95 + 196,
  verdict: v,
});
const MEDIAN: Statement = {
  role: 'median',
  file: wp('m.py'),
  loc: 250,
  sites: 120,
  resolveP95Ms: 310.04,
  totalMs: 506.04,
  verdict: 'fits',
  inProcessMs: 4.56,
};
const REFERENCE: Statement = {
  role: 'reference',
  file: wp('big.py'),
  loc: 1065,
  sites: 436,
  resolveP95Ms: 1900,
  totalMs: 2096,
  verdict: 'fails',
  inProcessMs: null,
};
const BUDGET: BudgetReport = {
  fixedMs: 196,
  statements: [MEDIAN, REFERENCE],
  buckets: [
    verdict('loc', '<100', 30, 'fits'),
    verdict('loc', '1000-2999', 1900, 'fails'),
    verdict('sites', '<10', 30, 'fits'),
    verdict('sites', '200-724', 1900, 'fails'),
  ],
  breakPoints: {
    fit: { interceptMs: 80.04, msPerSite: 2.5, r2: 0.8123 },
    // Owner decision 3B: perFileMs 900, (900 − 80.04) / 2.5.
    sitesAtPlanPerFileMs: 327.98,
    sitesAtBudget: 689.58,
    sitesPerLoc: 0.55851,
  },
  inProcess: { n: 4, p50: 2.04, p95: 9.96, p99: 12.34, max: 20.06 },
};

describe('renderMarkdown latency and the 2 s statement (U6c.3b)', () => {
  it('appends both sections after every other one', () => {
    const md = renderMarkdown({ ...REPORT, latency: LATENCY, budget: BUDGET });
    const added = [
      '## Latency per save',
      '',
      '3 rounds, 12 asks in flight, 2 files saved; failures 1 timeout, 2 error, 3 unavailable',
      'machine before load 0.42 0.66 1.3, 13312 MB available; after unavailable (no /proc/loadavg)',
      '',
      '| by | bucket | files | saves | file p50 | file p95 | file p99 | file max | site p50 | site p95 | site p99 | site max |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| all | all | 2 | 6 | 120.2 | 900.0 | 950.5 | 1000.0 | 15.0 | 58.6 | 110.0 | 542.3 |',
      '| loc | <100 | 1 | 3 | 20.0 | 30.0 | 31.0 | 32.0 | - | - | - | - |',
      '',
      '## The 2 s statement',
      '',
      'fixed legs 196.0 ms (M-BUDGET-assembled less RESOLVE), against 2000 ms',
      '- median-size file `m.py` (250 LOC, 120 sites): RESOLVE p95 310.0 ms, T0->T3 506.0 ms at p95: **fits**; in-process resolve 4.6 ms',
      '- nearest file to 1068 LOC `big.py` (1065 LOC, 436 sites): RESOLVE p95 1900.0 ms, T0->T3 2096.0 ms at p95: **fails**; in-process resolve n/a',
      'DQ-05 restated per measured budget: under 2 s at p95 for `loc <100`, `sites <10`; not for `loc 1000-2999`, `sites 200-724`',
      'break points: 80.0 ms + 2.5 ms per site (r2 0.812); perFileMs 900 at 328.0 sites; the 1804.0 ms RESOLVE budget at 689.6 sites; 0.5585 sites per LOC',
      'in-process resolve per file: p50 2.0 p95 10.0 p99 12.3 max 20.1 ms over 4 files',
      '',
      '| by | bucket | RESOLVE p95 | T0->T3 p95 | verdict |',
      '| --- | --- | --- | --- | --- |',
      '| loc | <100 | 30.0 | 226.0 | fits |',
      '| loc | 1000-2999 | 1900.0 | 2096.0 | fails |',
      '| sites | <10 | 30.0 | 226.0 | fits |',
      '| sites | 200-724 | 1900.0 | 2096.0 | fails |',
      '',
    ];
    expect(md).toBe(`${renderMarkdown(REPORT)}\n${added.join('\n')}`);
  });

  it('restates DQ-05 only when a statement fails; no fit, no times and no saves read n/a', () => {
    const quiet: BudgetReport = {
      fixedMs: 150.5,
      statements: [MEDIAN],
      buckets: [verdict('loc', '3000+', 5000, 'fails')],
      breakPoints: {
        fit: null,
        sitesAtPlanPerFileMs: null,
        sitesAtBudget: null,
        sitesPerLoc: null,
      },
      inProcess: null,
    };
    const { golden: _golden, ...rest } = REPORT;
    const md = renderMarkdown({ ...rest, budget: quiet });
    expect(md).not.toContain('## Latency per save');
    expect(md).not.toContain('DQ-05 restated');
    const at = md.split('\n').indexOf('## The 2 s statement');
    expect(md.split('\n').slice(at)).toStrictEqual([
      '## The 2 s statement',
      '',
      'fixed legs 150.5 ms (M-BUDGET-assembled less RESOLVE), against 2000 ms',
      '- median-size file `m.py` (250 LOC, 120 sites): RESOLVE p95 310.0 ms, T0->T3 506.0 ms at p95: **fits**; in-process resolve 4.6 ms',
      'break points: no fit; perFileMs 900 at n/a sites; the 1849.5 ms RESOLVE budget at n/a sites; n/a sites per LOC',
      'in-process resolve per file: n/a',
      '',
      '| by | bucket | RESOLVE p95 | T0->T3 p95 | verdict |',
      '| --- | --- | --- | --- | --- |',
      '| loc | 3000+ | 5000.0 | 5196.0 | fails |',
      '',
    ]);
  });

  it('says none when no bucket fits, or none fails', () => {
    const allFail = renderMarkdown({
      ...REPORT,
      budget: {
        ...BUDGET,
        statements: [REFERENCE],
        buckets: [verdict('loc', '3000+', 5000, 'fails')],
      },
    });
    expect(allFail).toContain(
      '\nDQ-05 restated per measured budget: under 2 s at p95 for none; not for `loc 3000+`\n',
    );
    const allFit = renderMarkdown({
      ...REPORT,
      budget: {
        ...BUDGET,
        statements: [REFERENCE],
        buckets: [verdict('sites', '<10', 30, 'fits')],
      },
    });
    expect(allFit).toContain(
      '\nDQ-05 restated per measured budget: under 2 s at p95 for `sites <10`; not for none\n',
    );
  });

  it('restates DQ-05 when only the median-size file fails', () => {
    const md = renderMarkdown({
      ...REPORT,
      budget: {
        ...BUDGET,
        statements: [
          { ...MEDIAN, verdict: 'fails' },
          { ...REFERENCE, verdict: 'fits' },
        ],
      },
    });
    expect(md).toContain('\nDQ-05 restated per measured budget: under 2 s at p95 for `loc <100`');
  });

  it('a fit that never reaches a budget prints n/a for both site counts', () => {
    const md = renderMarkdown({
      ...REPORT,
      budget: {
        ...BUDGET,
        breakPoints: {
          fit: { interceptMs: 600, msPerSite: -10, r2: 1 },
          sitesAtPlanPerFileMs: null,
          sitesAtBudget: null,
          sitesPerLoc: 0.25,
        },
      },
    });
    expect(md).toContain(
      '\nbreak points: 600.0 ms + -10.0 ms per site (r2 1.000); perFileMs 900 at n/a sites; the 1804.0 ms RESOLVE budget at n/a sites; 0.2500 sites per LOC\n',
    );
  });

  it('a corpus with no saved file keeps both sections, their tables empty', () => {
    const { golden: _golden, ...rest } = REPORT;
    const md = renderMarkdown({
      ...rest,
      latency: { ...LATENCY, rows: [], files: [] },
      budget: { ...BUDGET, statements: [], buckets: [] },
    });
    const lines = md.split('\n');
    const at = lines.indexOf('## Latency per save');
    expect(lines.slice(at)).toStrictEqual([
      '## Latency per save',
      '',
      '3 rounds, 12 asks in flight, 0 files saved; failures 1 timeout, 2 error, 3 unavailable',
      'machine before load 0.42 0.66 1.3, 13312 MB available; after unavailable (no /proc/loadavg)',
      '',
      '| by | bucket | files | saves | file p50 | file p95 | file p99 | file max | site p50 | site p95 | site p99 | site max |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '',
      '## The 2 s statement',
      '',
      'fixed legs 196.0 ms (M-BUDGET-assembled less RESOLVE), against 2000 ms',
      'break points: 80.0 ms + 2.5 ms per site (r2 0.812); perFileMs 900 at 328.0 sites; the 1804.0 ms RESOLVE budget at 689.6 sites; 0.5585 sites per LOC',
      'in-process resolve per file: p50 2.0 p95 10.0 p99 12.3 max 20.1 ms over 4 files',
      '',
      '| by | bucket | RESOLVE p95 | T0->T3 p95 | verdict |',
      '| --- | --- | --- | --- | --- |',
      '',
    ]);
  });

  it('writes the machine reading after the loop too; no budget, no statement', () => {
    const md = renderMarkdown({
      ...REPORT,
      latency: {
        ...LATENCY,
        machine: {
          before: { unavailable: 'no /proc/meminfo' },
          after: { loadavg: [3, 2.5, 1], memAvailableMb: 4000 },
        },
      },
    });
    expect(md).toContain(
      '\nmachine before unavailable (no /proc/meminfo); after load 3 2.5 1, 4000 MB available\n',
    );
    expect(md).not.toContain('## The 2 s statement');
  });
});
