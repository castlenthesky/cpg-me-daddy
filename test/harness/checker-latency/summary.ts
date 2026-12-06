// REAL (BMO-161 RED, controller decision 323): the runs of one configuration, as the report reads them.
import { distribution } from '../resolver/latency';
import type { RunResult } from './run';
import { CALL_BUCKETS } from './sample';
import { spread } from './stats';

import type { Spread } from './stats';

export interface SummaryRow {
  /** The metric's name, then ` [<label>]` when the runs carry a label (decision 323 Q2). */
  readonly metric: string;
  readonly spread: Spread;
}

/**
 * Each metric computed per run, then spread() across runs; a metric with no value in some run is
 * left out of that run's values, and a row with no value in any run is left out. Rows in this order
 * (p<k> is distribution()'s nearest rank, ../resolver/latency.ts):
 * - `index wall ms`; `index calls linked` (linked); `index calls linked %` (100 * linked / calls);
 *   `index timed-out sites`;
 * - `index per-file resolve ms p50|p95|p99|max`: per file, the sum of its index link timings' ms;
 * - `save live ms p50|p95|p99|max`, `save done ms p50|p95|p99|max` over the saves' timings (nulls out);
 * - `save live ms p95 <bucket>` for each CALL_BUCKETS label some save has, in CALL_BUCKETS order;
 * - `save resolve ms p50|p95|p99|max`: per save, the sum of its link timings' ms;
 * - `save CALLS edges lost`: the sum over saves of max(0, index - now);
 * - `cascade done ms p50|max`, `cascade files p50|max` (cascadeFiles + drainFiles): only from runs
 *   with cascades;
 * - `rename done ms p50|max`, `rename dependents p50|max` (cascadeFiles + drainFiles),
 *   `rename not restored` (back phases with restored false): only from runs with renames;
 * - `memory rest after ready MiB`, `memory rest after loops MiB`, `memory peak MiB` (kB / 1024);
 * - `close ms`, `servers left`.
 */
export function summarize(runs: readonly RunResult[]): SummaryRow[] {
  const perRun = runs.map(metricsOf);
  const names: string[] = [];
  for (const m of perRun) for (const name of m.keys()) if (!names.includes(name)) names.push(name);
  const label = runs.find((r) => r.label !== '')?.label ?? '';
  const rows: SummaryRow[] = [];
  for (const name of names.toSorted((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))) {
    const values = perRun.flatMap((m) => {
      const v = m.get(name);
      return v === undefined ? [] : [v];
    });
    const s = spread(values);
    if (s !== null) rows.push({ metric: label === '' ? name : `${name} [${label}]`, spread: s });
  }
  return rows;
}

const DIST = ['p50', 'p95', 'p99', 'max'] as const;
const KIB = 1024;

/** The metric names in report order; bucket rows sit at their own place, in CALL_BUCKETS order. */
const ORDER: readonly string[] = [
  'index wall ms',
  'index calls linked',
  'index calls linked %',
  'index timed-out sites',
  ...DIST.map((d) => `index per-file resolve ms ${d}`),
  ...DIST.map((d) => `save live ms ${d}`),
  ...DIST.map((d) => `save done ms ${d}`),
  ...CALL_BUCKETS.map(([b]) => `save live ms p95 ${b}`),
  ...DIST.map((d) => `save resolve ms ${d}`),
  'save CALLS edges lost',
  'cascade done ms p50',
  'cascade done ms max',
  'cascade files p50',
  'cascade files max',
  'rename done ms p50',
  'rename done ms max',
  'rename dependents p50',
  'rename dependents max',
  'rename not restored',
  'memory rest after ready MiB',
  'memory rest after loops MiB',
  'memory peak MiB',
  'close ms',
  'servers left',
];

function sumBy(items: readonly { file: string; ms: number }[]): number[] {
  const m = new Map<string, number>();
  for (const i of items) m.set(i.file, (m.get(i.file) ?? 0) + i.ms);
  return [...m.values()];
}

const nonNull = (values: readonly (number | null)[]): number[] =>
  values.flatMap((v) => (v === null ? [] : [v]));

function metricsOf(run: RunResult): Map<string, number> {
  const out = new Map<string, number>();
  const dist = (
    prefix: string,
    values: readonly number[],
    keys: readonly (typeof DIST)[number][],
  ) => {
    const d = distribution(values);
    if (d === null) return;
    for (const k of keys) out.set(`${prefix} ${k}`, d[k]);
  };

  out.set('index wall ms', run.index.wallMs);
  out.set('index calls linked', run.index.linked);
  if (run.index.calls > 0) {
    out.set('index calls linked %', (100 * run.index.linked) / run.index.calls);
  }
  out.set('index timed-out sites', run.index.timedOutSites);
  dist('index per-file resolve ms', sumBy(run.index.links), DIST);

  dist('save live ms', nonNull(run.saves.map((s) => s.timing.live)), DIST);
  dist('save done ms', nonNull(run.saves.map((s) => s.timing.done)), DIST);
  for (const [bucket] of CALL_BUCKETS) {
    const d = distribution(
      nonNull(run.saves.filter((s) => s.bucket === bucket).map((s) => s.timing.live)),
    );
    if (d !== null) out.set(`save live ms p95 ${bucket}`, d.p95);
  }
  dist(
    'save resolve ms',
    run.saves.map((s) => s.links.reduce((sum, l) => sum + l.ms, 0)),
    DIST,
  );
  if (run.saves.length > 0) {
    out.set(
      'save CALLS edges lost',
      run.saves.reduce((sum, s) => sum + Math.max(0, s.callsEdges.index - s.callsEdges.now), 0),
    );
  }

  if (run.cascades.length > 0) {
    dist('cascade done ms', nonNull(run.cascades.map((c) => c.timing.done)), ['p50', 'max']);
    dist(
      'cascade files',
      run.cascades.map((c) => c.timing.cascadeFiles + c.timing.drainFiles),
      ['p50', 'max'],
    );
  }
  if (run.renames.length > 0) {
    dist('rename done ms', nonNull(run.renames.map((r) => r.timing.done)), ['p50', 'max']);
    dist(
      'rename dependents',
      run.renames.map((r) => r.timing.cascadeFiles + r.timing.drainFiles),
      ['p50', 'max'],
    );
    out.set(
      'rename not restored',
      run.renames.filter((r) => r.phase === 'back' && r.restored === false).length,
    );
  }

  out.set('memory rest after ready MiB', run.memory.restAfterReadyKiB / KIB);
  out.set('memory rest after loops MiB', run.memory.restAfterLoopsKiB / KIB);
  out.set('memory peak MiB', run.memory.peakKiB / KIB);
  out.set('close ms', run.closeMs);
  out.set('servers left', run.serversLeft);
  return out;
}

function format(n: number): string {
  return n.toFixed(1).replace(/\.0$/, '');
}

/** What the emulation leaves out (decision 323 Q2), printed under every labelled table. */
export const EMULATION_NOTE =
  'Emulated session server: one checker kept open across passes by the harness, not 91b. Not measured: a server start or restart inside a session, a crash, and memory over a long session.';

/**
 * Markdown lines, each ending `\n`: `## <config>` (plus ` (<label>)` when labelled), an empty line,
 * `| metric | median | min | max | runs |`, `|---|---|---|---|---|`, then `| <metric> | <median> |
 * <min> | <max> | <runs> |` per row, numbers as toFixed(1) with a trailing `.0` dropped; when
 * labelled, then an empty line and EMULATION_NOTE.
 */
export function renderSummary(config: string, label: string, rows: readonly SummaryRow[]): string {
  const lines = [
    `## ${config}${label === '' ? '' : ` (${label})`}\n`,
    '\n',
    '| metric | median | min | max | runs |\n',
    '|---|---|---|---|---|\n',
    ...rows.map(
      (r) =>
        `| ${r.metric} | ${format(r.spread.median)} | ${format(r.spread.min)} | ${format(r.spread.max)} | ${String(r.spread.runs)} |\n`,
    ),
  ];
  if (label !== '') lines.push('\n', `${EMULATION_NOTE}\n`);
  return lines.join('');
}
