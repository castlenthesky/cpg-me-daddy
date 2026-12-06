// SEAT (BMO-161 RED, controller decision 323): the runs of one configuration, as the report reads them.
import type { RunResult } from './run';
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
export function summarize(_runs: readonly RunResult[]): SummaryRow[] {
  throw new Error('SEAT: summarize');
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
export function renderSummary(
  _config: string,
  _label: string,
  _rows: readonly SummaryRow[],
): string {
  throw new Error('SEAT: renderSummary');
}
