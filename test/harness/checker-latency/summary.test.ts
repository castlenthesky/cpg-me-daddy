// BMO-161 RED (controller decision 323): the per-configuration summary and its markdown. Expected
// values from summary.ts's contract, computed by hand (nearest rank: ../resolver/latency.ts).
import { describe, expect, it } from 'vitest';
import type { ActionTiming } from './events';
import type { RunResult } from './run';
import { EMULATION_NOTE, renderSummary, summarize, type SummaryRow } from './summary';
import type { LinkTiming } from './timing';

const LOAD = { loadavg: [0.5, 0.5, 0.5] as const, memAvailableMb: 1000 };
const t = (live: number, done: number, cascadeFiles = 0, drainFiles = 0): ActionTiming => ({
  id: 0,
  live,
  pipeline: 1,
  done,
  cascadeEvents: cascadeFiles > 0 ? 1 : 0,
  cascadeFiles,
  drainFiles,
});
const lt = (file: string, ms: number): LinkTiming => ({
  link: 'python-path',
  file,
  sites: 1,
  answered: 1,
  timedOut: 0,
  ms,
});
const MIB = 1024;

function run(n: number, wallMs: number, linked: number, label = ''): RunResult {
  return {
    config: label === '' ? 'A' : 'G',
    label,
    run: n,
    load: { start: LOAD, end: LOAD },
    index: {
      wallMs,
      calls: 100,
      linked,
      edgesBy: { 'resolved python-path': linked },
      degradedBatches: 0,
      timedOutSites: 0,
      // Per file: a.py 3 + 2 = 5, b.py 10.
      links: [lt('a.py', 3), lt('a.py', 2), lt('b.py', 10)],
    },
    saves: [
      {
        file: 'a.py',
        bucket: '1-10',
        round: 1,
        timing: t(100, 150),
        links: [lt('a.py', 4), lt('a.py', 6)],
        callsEdges: { index: 3, now: 1 },
      },
      {
        file: 'b.py',
        bucket: '401+',
        round: 1,
        timing: t(300, 400),
        links: [lt('b.py', 20)],
        callsEdges: { index: 2, now: 2 },
      },
    ],
    cascades: [{ file: 'm.py', round: 1, change: 'add', timing: t(50, 500, 3, 1) }],
    renames: [
      {
        from: 'r.py',
        to: 'r_cpg161.py',
        move: 'rename',
        phase: 'away',
        round: 1,
        timing: t(20, 200, 1),
        restored: null,
      },
      {
        from: 'r_cpg161.py',
        to: 'r.py',
        move: 'rename',
        phase: 'back',
        round: 1,
        timing: t(20, 100, 2),
        restored: true,
      },
    ],
    memory: {
      restAfterReadyKiB: 800 * MIB,
      restAfterLoopsKiB: 900 * MIB,
      peakKiB: 1000 * MIB,
      hwmEngineKiB: 700 * MIB,
      hwmChildrenKiB: 300 * MIB,
    },
    closeMs: 50,
    serversLeft: 0,
  };
}

const same = (v: number) => ({ median: v, min: v, max: v, runs: 2 });
const row = (metric: string, spread: SummaryRow['spread']): SummaryRow => ({ metric, spread });

const EXPECTED = (suffix: string): SummaryRow[] =>
  [
    row('index wall ms', { median: 10000, min: 9000, max: 11000, runs: 2 }),
    row('index calls linked', { median: 75, min: 70, max: 80, runs: 2 }),
    row('index calls linked %', { median: 75, min: 70, max: 80, runs: 2 }),
    row('index timed-out sites', same(0)),
    row('index per-file resolve ms p50', same(5)),
    row('index per-file resolve ms p95', same(10)),
    row('index per-file resolve ms p99', same(10)),
    row('index per-file resolve ms max', same(10)),
    row('save live ms p50', same(100)),
    row('save live ms p95', same(300)),
    row('save live ms p99', same(300)),
    row('save live ms max', same(300)),
    row('save done ms p50', same(150)),
    row('save done ms p95', same(400)),
    row('save done ms p99', same(400)),
    row('save done ms max', same(400)),
    row('save live ms p95 1-10', same(100)),
    row('save live ms p95 401+', same(300)),
    row('save resolve ms p50', same(10)),
    row('save resolve ms p95', same(20)),
    row('save resolve ms p99', same(20)),
    row('save resolve ms max', same(20)),
    row('save CALLS edges lost', same(2)),
    row('cascade done ms p50', same(500)),
    row('cascade done ms max', same(500)),
    row('cascade files p50', same(4)),
    row('cascade files max', same(4)),
    row('rename done ms p50', same(100)),
    row('rename done ms max', same(200)),
    row('rename dependents p50', same(1)),
    row('rename dependents max', same(2)),
    row('rename not restored', same(0)),
    row('memory rest after ready MiB', same(800)),
    row('memory rest after loops MiB', same(900)),
    row('memory peak MiB', same(1000)),
    row('close ms', same(50)),
    row('servers left', same(0)),
  ].map((r) => ({ ...r, metric: `${r.metric}${suffix}` }));

describe('summarize', () => {
  it('every metric per run, spread across runs, in the contract order', () => {
    expect(summarize([run(1, 9000, 70), run(2, 11000, 80)])).toEqual(EXPECTED(''));
  });

  it('labelled runs: every metric carries the label', () => {
    const label = 'emulated session server';
    expect(summarize([run(1, 9000, 70, label), run(2, 11000, 80, label)])).toEqual(
      EXPECTED(' [emulated session server]'),
    );
  });

  it('a null live save is left out of the distribution; a run without cascades or renames has no such rows', () => {
    const base = run(1, 9000, 70);
    const first = base.saves[0];
    if (first === undefined) throw new Error('no save');
    const savesOnly: RunResult = {
      ...base,
      // Round two (review B5): two null saves, so null read as 0 would make p50 0 ([0, 0, 100, 300]).
      saves: [
        ...base.saves,
        { ...first, timing: { ...t(0, 0), live: null, done: null } },
        { ...first, timing: { ...t(0, 0), live: null, done: null } },
      ],
      cascades: [],
      renames: [],
    };
    const rows = summarize([savesOnly]);
    expect(
      rows.filter((r) => r.metric.startsWith('cascade') || r.metric.startsWith('rename')),
    ).toEqual([]);
    expect(rows.find((r) => r.metric === 'save live ms p50')?.spread).toEqual({
      median: 100,
      min: 100,
      max: 100,
      runs: 1,
    });
  });

  // Round two (reviews A9, B6): a metric missing from one run is left out of that run's values.
  it('a run without cascades adds no value to the cascade rows of runs that have them', () => {
    const without: RunResult = { ...run(2, 11000, 80), cascades: [] };
    const rows = summarize([run(1, 9000, 70), without]);
    expect(rows.find((r) => r.metric === 'cascade done ms p50')?.spread).toEqual({
      median: 500,
      min: 500,
      max: 500,
      runs: 1,
    });
    expect(rows.find((r) => r.metric === 'index wall ms')?.spread.runs).toBe(2);
  });

  // BMO-161 post (sabotage Y3): a save that gains edges loses none.
  it('a save that gains CALLS edges counts 0 lost, not a negative', () => {
    const base = run(1, 9000, 70);
    const gained: RunResult = {
      ...base,
      saves: base.saves.map((s) =>
        s.file === 'b.py' ? { ...s, callsEdges: { index: 2, now: 5 } } : s,
      ),
    };
    expect(
      summarize([gained]).find((r) => r.metric === 'save CALLS edges lost')?.spread.median,
    ).toBe(2);
  });

  // BMO-161 post (sabotage Y10): the bucket row is the bucket's p95, not its p50.
  it('the bucket row is the p95 of the bucket saves', () => {
    const base = run(1, 9000, 70);
    const first = base.saves[0];
    if (first === undefined) throw new Error('no save');
    const two: RunResult = { ...base, saves: [...base.saves, { ...first, timing: t(200, 250) }] };
    // 1-10 holds live 100 and 200: nearest rank p95 is 200, p50 100.
    expect(summarize([two]).find((r) => r.metric === 'save live ms p95 1-10')?.spread.median).toBe(
      200,
    );
  });

  // BMO-161 post (sabotage Y11): rows keep the contract order when the first run lacks a metric.
  it('rows are in the contract order when only a later run has renames', () => {
    const without: RunResult = { ...run(1, 9000, 70), renames: [] };
    const rows = summarize([without, run(2, 11000, 80)]);
    expect(rows.map((r) => r.metric)).toEqual(EXPECTED('').map((r) => r.metric));
  });

  // BMO-161 post (sabotage Y13): no calls, no linked % row.
  it('an index with no calls has no linked % row', () => {
    const base = run(1, 9000, 0);
    const none: RunResult = { ...base, index: { ...base.index, calls: 0, linked: 0 } };
    expect(summarize([none]).map((r) => r.metric)).not.toContain('index calls linked %');
  });

  it('a broken restore is counted', () => {
    const base = run(1, 9000, 70);
    const broken: RunResult = {
      ...base,
      renames: base.renames.map((r) => (r.phase === 'back' ? { ...r, restored: false } : r)),
    };
    expect(summarize([broken]).find((r) => r.metric === 'rename not restored')?.spread.median).toBe(
      1,
    );
  });
});

describe('renderSummary', () => {
  const rows = [
    row('index wall ms [emulated session server]', {
      median: 10000,
      min: 9000,
      max: 11000,
      runs: 2,
    }),
    row('x [emulated session server]', { median: 2.26, min: 0.04, max: 3, runs: 2 }),
  ];

  it('labelled: the title names the label, the table, then the note', () => {
    expect(renderSummary('G', 'emulated session server', rows)).toBe(
      [
        '## G (emulated session server)',
        '',
        '| metric | median | min | max | runs |',
        '|---|---|---|---|---|',
        '| index wall ms [emulated session server] | 10000 | 9000 | 11000 | 2 |',
        '| x [emulated session server] | 2.3 | 0 | 3 | 2 |',
        '',
        EMULATION_NOTE,
        '',
      ].join('\n'),
    );
  });

  it('unlabelled: no label, no note', () => {
    expect(renderSummary('A', '', [row('close ms', same(50))])).toBe(
      [
        '## A',
        '',
        '| metric | median | min | max | runs |',
        '|---|---|---|---|---|',
        '| close ms | 50 | 50 | 50 | 2 |',
        '',
      ].join('\n'),
    );
  });

  it('the note names what the emulation leaves out', () => {
    expect(EMULATION_NOTE).toContain('not 91b');
    for (const left of ['start or restart', 'crash', 'long session']) {
      expect(EMULATION_NOTE).toContain(left);
    }
  });
});
