// budget.ts (U6c.3b, BMO-58; controller decision 151b and c). Expected values: budget.ts's docs,
// M-BUDGET-assembled's legs (06-measurements: 74 + 100 + 5 + 8 + 8 + 1 = 196 ms), DQ-05's "< 2 s",
// and least squares worked by hand.
import type { WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { budgetReport, FIXED_LEGS, fitLine } from './budget';
import type { LatencyReport, LatencyRow } from './latency';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const file = (name: string, loc: number, sites: number, saveMs: number[]) => ({
  file: wp(name),
  loc,
  sites,
  saveMs,
});
/** A row whose perFile percentiles are all `p95`. */
const row = (by: LatencyRow['by'], bucket: string, p95: number): LatencyRow => ({
  by,
  bucket,
  files: 1,
  saves: 3,
  perFile: { n: 3, p50: p95, p95, p99: p95, max: p95 },
  perSite: null,
});
const latency = (
  files: ReturnType<typeof file>[],
  rows: readonly LatencyRow[] = [],
): LatencyReport => ({
  rounds: 3,
  concurrency: 12,
  rows,
  files,
  failures: { timeout: 0, error: 0, unavailable: 0 },
  machine: { before: { unavailable: 'x' }, after: { unavailable: 'x' } },
});
const NO_TIMES: ReadonlyMap<WorkspacePath, number> = new Map();

describe('fitLine (least squares)', () => {
  it('fits a line exactly, and noisy points by hand', () => {
    const exact = fitLine([
      { x: 0, y: 100 },
      { x: 10, y: 200 },
      { x: 20, y: 300 },
    ]);
    expect(exact?.interceptMs).toBeCloseTo(100, 9);
    expect(exact?.msPerSite).toBeCloseTo(10, 9);
    expect(exact?.r2).toBeCloseTo(1, 9);
    // mean x 2, mean y 10/3; Sxy 3, Sxx 2: b 1.5, a 1/3; SSres 1/6, SStot 14/3: r2 27/28.
    const noisy = fitLine([
      { x: 1, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 5 },
    ]);
    expect(noisy?.interceptMs).toBeCloseTo(1 / 3, 9);
    expect(noisy?.msPerSite).toBeCloseTo(1.5, 9);
    expect(noisy?.r2).toBeCloseTo(27 / 28, 9);
  });

  it('is null below two distinct x, and r2 is 1 when every y is equal', () => {
    expect(fitLine([])).toBeNull();
    expect(fitLine([{ x: 3, y: 4 }])).toBeNull();
    expect(
      fitLine([
        { x: 5, y: 1 },
        { x: 5, y: 9 },
      ]),
    ).toBeNull();
    const level = fitLine([
      { x: 1, y: 7 },
      { x: 2, y: 7 },
    ]);
    expect(level?.interceptMs).toBeCloseTo(7, 9);
    expect(level?.msPerSite).toBeCloseTo(0, 9);
    expect(level?.r2).toBe(1);
  });
});

const v = (by: 'loc' | 'sites', bucket: string, p95: number, verdict: 'fits' | 'fails') => ({
  by,
  bucket,
  resolveP95Ms: p95,
  totalMs: p95 + 196,
  verdict,
});

describe('budgetReport (decision 151b)', () => {
  it('holds M-BUDGET-assembled’s legs other than RESOLVE, as 06-measurements lists them', () => {
    expect(FIXED_LEGS).toStrictEqual([
      { leg: 'FSEvents T0->T1', ms: 74 },
      { leg: 'debounce trailing', ms: 100 },
      { leg: 'parse', ms: 5 },
      { leg: 'extract + seal + link', ms: 8 },
      { leg: 'write, one atomic statement', ms: 8 },
      { leg: 'read-back', ms: 1 },
    ]);
  });

  it('states the lower-median file and the file nearest 1068 LOC at p95 against 2 s', () => {
    const rows = [
      row('all', 'all', 6000),
      row('loc', '<100', 80),
      row('loc', '300-999', 500),
      row('loc', '1000-2999', 2300),
      row('loc', '3000+', 6000),
      row('sites', '10-49', 80),
      row('sites', '50-199', 500),
      row('sites', '200-724', 2300),
      row('sites', '725+', 6000),
    ];
    const report = budgetReport(
      latency(
        [
          file('t.py', 3000, 2000, [5000, 6000, 5500]),
          file('r.py', 1100, 700, [2100, 2300, 1950]),
          file('s.py', 50, 10, [60, 80, 70]),
          file('p.py', 400, 100, [300, 500, 400]),
        ],
        rows,
      ),
      new Map([
        [wp('p.py'), 12.5],
        [wp('s.py'), 3],
      ]),
    );
    expect(report.fixedMs).toBe(196);
    expect(report.statements).toStrictEqual([
      {
        role: 'median',
        file: 'p.py',
        loc: 400,
        sites: 100,
        resolveP95Ms: 500,
        totalMs: 696,
        verdict: 'fits',
        inProcessMs: 12.5,
      },
      {
        role: 'reference',
        file: 'r.py',
        loc: 1100,
        sites: 700,
        resolveP95Ms: 2300,
        totalMs: 2496,
        verdict: 'fails',
        inProcessMs: null,
      },
    ]);
    expect(report.buckets).toStrictEqual([
      v('loc', '<100', 80, 'fits'),
      v('loc', '300-999', 500, 'fits'),
      v('loc', '1000-2999', 2300, 'fails'),
      v('loc', '3000+', 6000, 'fails'),
      v('sites', '10-49', 80, 'fits'),
      v('sites', '50-199', 500, 'fits'),
      v('sites', '200-724', 2300, 'fails'),
      v('sites', '725+', 6000, 'fails'),
    ]);
  });

  it('orders by LOC then path: a LOC tie goes to the path, a distance tie to the smaller file', () => {
    const report = budgetReport(
      latency([
        file('m2.py', 200, 20, [1, 2, 3]),
        file('a.py', 1076, 30, [4, 5, 6]),
        file('m1.py', 200, 40, [7, 8, 9]),
        file('z.py', 1060, 50, [10, 11, 12]),
      ]),
      NO_TIMES,
    );
    expect(report.statements.map((s) => [s.role, s.file])).toStrictEqual([
      ['median', 'm2.py'],
      ['reference', 'z.py'],
    ]);
    // Two files at the reference's own LOC: the path decides.
    const same = budgetReport(
      latency([
        file('b.py', 1068, 60, [1, 2, 3]),
        file('a.py', 1068, 70, [4, 5, 6]),
        file('c.py', 10, 80, [7, 8, 9]),
      ]),
      NO_TIMES,
    );
    expect(same.statements.map((s) => [s.role, s.file])).toStrictEqual([
      ['median', 'a.py'],
      ['reference', 'a.py'],
    ]);
  });

  it('takes the p95 of a file’s saves, not its slowest', () => {
    // 20 saves of 10..200 ms: p95 is rank 19 (190), p99 and max 200.
    const saves = Array.from({ length: 20 }, (_, i) => 200 - 10 * i);
    const report = budgetReport(latency([file('w.py', 700, 250, saves)]), NO_TIMES);
    expect(report.statements.map((s) => [s.resolveP95Ms, s.totalMs])).toStrictEqual([
      [190, 386],
      [190, 386],
    ]);
  });

  it('holds each bucket’s p95 against the budget, not its median or its tail', () => {
    // Sabotage gap (post-implementation): every other row here has equal percentiles.
    const skewed: LatencyRow = {
      by: 'sites',
      bucket: '725+',
      files: 7,
      saves: 21,
      perFile: { n: 21, p50: 100, p95: 1900, p99: 1950, max: 2000 },
      perSite: null,
    };
    const report = budgetReport(latency([], [skewed]), NO_TIMES);
    expect(report.buckets).toStrictEqual([
      { by: 'sites', bucket: '725+', resolveP95Ms: 1900, totalMs: 2096, verdict: 'fails' },
    ]);
  });

  it('fits only under 2000 ms: a total of exactly 2000 fails', () => {
    const report = budgetReport(
      latency(
        [file('edge.py', 900, 300, [1804, 1804, 1804])],
        [row('loc', '300-999', 1803.5), row('sites', '200-724', 1804)],
      ),
      NO_TIMES,
    );
    expect(report.statements.map((s) => [s.totalMs, s.verdict])).toStrictEqual([
      [2000, 'fails'],
      [2000, 'fails'],
    ]);
    expect(report.buckets).toStrictEqual([
      { by: 'loc', bucket: '300-999', resolveP95Ms: 1803.5, totalMs: 1999.5, verdict: 'fits' },
      { by: 'sites', bucket: '200-724', resolveP95Ms: 1804, totalMs: 2000, verdict: 'fails' },
    ]);
  });

  it('has no sites per LOC when the saved files have no lines', () => {
    const report = budgetReport(latency([file('e.py', 0, 0, [5, 6, 7])]), NO_TIMES);
    expect(report.breakPoints.sitesPerLoc).toBeNull();
  });

  it('is empty when nothing was saved', () => {
    expect(budgetReport(latency([]), NO_TIMES)).toStrictEqual({
      fixedMs: 196,
      statements: [],
      buckets: [],
      breakPoints: {
        fit: null,
        sitesAtPlanPerFileMs: null,
        sitesAtBudget: null,
        sitesPerLoc: null,
      },
      inProcess: null,
    });
  });

  it('spreads the in-process resolve times of every file the engine timed', () => {
    const times = new Map([
      [wp('a.py'), 5],
      [wp('b.py'), 15],
      [wp('c.py'), 10],
    ]);
    expect(budgetReport(latency([]), times).inProcess).toStrictEqual({
      n: 3,
      p50: 10,
      p95: 15,
      p99: 15,
      max: 15,
    });
  });
});

describe('budgetReport break points (decision 151c)', () => {
  it('fits every save, not each file once, and finds where it reaches 900 ms and 1804 ms', () => {
    // Saves at 50 sites: 150, 250, 200; at 150 sites: 350, 450, 400. b 2, a 100;
    // SSres 10,000, SStot 70,000: r2 6/7. perFileMs 900 (owner decision 3B, the engine's default):
    // (900 − 100) / 2 = 400; (1804 − 100) / 2 = 852.
    const { breakPoints } = budgetReport(
      latency([file('x.py', 300, 50, [150, 250, 200]), file('y.py', 500, 150, [350, 450, 400])]),
      NO_TIMES,
    );
    expect(breakPoints.fit?.interceptMs).toBeCloseTo(100, 9);
    expect(breakPoints.fit?.msPerSite).toBeCloseTo(2, 9);
    expect(breakPoints.fit?.r2).toBeCloseTo(6 / 7, 9);
    expect(breakPoints.sitesAtPlanPerFileMs).toBeCloseTo(400, 9);
    expect(breakPoints.sitesAtBudget).toBeCloseTo(852, 9);
    // Σ sites 200 over Σ LOC 800, each file once.
    expect(breakPoints.sitesPerLoc).toBeCloseTo(0.25, 9);
  });

  it('has no break point when saves do not grow with sites, and no fit for one site count', () => {
    const falling = budgetReport(
      latency([file('f.py', 100, 10, [500, 500, 500]), file('g.py', 300, 20, [400, 400, 400])]),
      NO_TIMES,
    ).breakPoints;
    expect(falling.fit?.msPerSite).toBeCloseTo(-10, 9);
    expect([falling.sitesAtPlanPerFileMs, falling.sitesAtBudget]).toStrictEqual([null, null]);
    const flat = budgetReport(
      latency([file('f.py', 100, 10, [300, 300, 300]), file('g.py', 300, 20, [300, 300, 300])]),
      NO_TIMES,
    ).breakPoints;
    expect(flat.fit?.msPerSite).toBeCloseTo(0, 9);
    expect(flat.fit?.r2).toBe(1);
    expect([flat.sitesAtPlanPerFileMs, flat.sitesAtBudget]).toStrictEqual([null, null]);
    const one = budgetReport(
      latency([file('f.py', 100, 10, [300, 320, 310]), file('g.py', 300, 10, [400, 410, 420])]),
      NO_TIMES,
    ).breakPoints;
    expect(one).toStrictEqual({
      fit: null,
      sitesAtPlanPerFileMs: null,
      sitesAtBudget: null,
      sitesPerLoc: 0.05,
    });
  });
});
