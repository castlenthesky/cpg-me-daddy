// cpg query's rendering (U5.2.1), ported from 27361a3:packages/cli/src/commands/query-cmd.ts. The
// verb itself is runQuery in run.ts, which reaches FalkorDB only through CpgEngine.read. REAL.

import type { QueryResult } from '@cpg/engine';

/** null and undefined are empty; an object is its JSON; a scalar is its own text. */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value.toString();
  }
  return `[${typeof value}]`;
}

/**
 * A minimal column-aligned table: a header of `columns` (default: the first row's keys), then one
 * line per row, each column padded to its widest cell, two spaces between columns. `(0 rows)` for
 * no rows.
 */
export function formatTable(
  rows: readonly Readonly<Record<string, unknown>>[],
  columns: readonly string[] = Object.keys(rows[0] ?? {}),
): string {
  if (rows.length === 0) {
    return '(0 rows)';
  }
  const specs = columns.map((name) => ({
    name,
    width: Math.max(name.length, ...rows.map((row) => formatCell(row[name]).length)),
  }));
  const header = specs.map((c) => c.name.padEnd(c.width)).join('  ');
  const lines = rows.map((row) =>
    specs.map((c) => formatCell(row[c.name]).padEnd(c.width)).join('  '),
  );
  return [header, ...lines].join('\n');
}

/** The stderr line after a query: `-- <n> row(s) in <ms> ms`. */
export const queryStatusLine = (result: QueryResult): string =>
  `-- ${result.rowCount} row(s) in ${result.elapsedMs.toFixed(1)} ms`;

/** `--timeout <ms>`: a positive integer, or undefined for anything else (a usage error). */
export function parseTimeoutMs(raw: string): number | undefined {
  if (!/^\d+$/.test(raw)) return undefined;
  const ms = Number(raw);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
}
