// REAL (BMO-161 RED, controller decision 323): what the checker-latency harness samples from an A
// index (the switch off) of the workspace, the same files for every configuration.
import { createHash } from 'node:crypto';
import type { GraphPayload } from '@cpg/model';
import { countLoc } from '../resolver/latency';

/** One Python file of the A index. */
export interface FileRow {
  readonly file: string;
  /** countLoc of its text (the resolver harness's rule). */
  readonly loc: number;
  /** Its CALL nodes. */
  readonly calls: number;
  /** The distinct other files with an IMPORTS edge into one of its SYMBOLs. */
  readonly importers: number;
}

/** [label, the lowest call count]; a file with no call is in no bucket. */
export const CALL_BUCKETS: readonly (readonly [string, number])[] = [
  ['1-10', 1],
  ['11-30', 11],
  ['31-70', 31],
  ['71-150', 71],
  ['151-400', 151],
  ['401+', 401],
];

/** Every file of this bucket is sampled for saves, not perBucket of them. */
export const SAMPLE_ALL_BUCKET = '401+';

/** The lowercase hex sha256 of `<seed>:<key>` (UTF-8): the harness's only randomness. */
export function rank(seed: string, key: string): string {
  return createHash('sha256').update(`${seed}:${key}`, 'utf8').digest('hex');
}

const byRank =
  (seed: string) =>
  (a: FileRow, b: FileRow): number => {
    const ra = rank(seed, a.file);
    const rb = rank(seed, b.file);
    return ra < rb ? -1 : ra > rb ? 1 : 0;
  };

function bucketOfCalls(calls: number): string | null {
  let label: string | null = null;
  for (const [name, lowest] of CALL_BUCKETS) if (lowest <= calls) label = name;
  return label;
}

const MODULE_ID = /^file:(.+\.py):MODULE:\$root$/;
const FILE_PREFIX = /^file:(.+?):/;

/**
 * One row per node of type `MODULE` whose id is `file:<f>:MODULE:$root` with `<f>` ending `.py`
 * (a `.pyi` stub is not one), in code-unit order of `<f>`:
 * - calls: the nodes of type `CALL` whose id starts `file:<f>:`;
 * - importers: the distinct `<s>` of edges of type `IMPORTS` whose source id starts `file:<s>:`, whose
 *   target starts `` `<f>`/ ``, and with `<s>` other than `<f>`;
 * - loc: countLoc(readText(f)) (test/harness/resolver/latency.ts).
 */
export function fileRows(payload: GraphPayload, readText: (file: string) => string): FileRow[] {
  const files: string[] = [];
  for (const node of payload.nodes) {
    if (node.type !== 'MODULE') continue;
    const m = MODULE_ID.exec(node.id);
    if (m?.[1] !== undefined) files.push(m[1]);
  }
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const calls = new Map<string, number>(files.map((f) => [f, 0]));
  for (const node of payload.nodes) {
    if (node.type !== 'CALL') continue;
    for (const f of files) {
      if (node.id.startsWith(`file:${f}:`)) calls.set(f, (calls.get(f) ?? 0) + 1);
    }
  }
  const importers = new Map<string, Set<string>>(files.map((f) => [f, new Set()]));
  for (const edge of payload.edges) {
    if (edge.type !== 'IMPORTS') continue;
    const s = FILE_PREFIX.exec(edge.source)?.[1];
    if (s === undefined) continue;
    for (const f of files) {
      if (s !== f && edge.target.startsWith(`\`${f}\`/`)) importers.get(f)?.add(s);
    }
  }
  return files.map((file) => ({
    file,
    loc: countLoc(readText(file)),
    calls: calls.get(file) ?? 0,
    importers: importers.get(file)?.size ?? 0,
  }));
}

/**
 * The per-save sample: bucket by bucket in CALL_BUCKETS order (a row's bucket is the last whose
 * lowest count is <= its calls; rows with 0 calls are in none), each bucket's rows in ascending
 * rank(seed, file); the first `perBucket` of each bucket, and every row of SAMPLE_ALL_BUCKET.
 */
export function sampleSaves(rows: readonly FileRow[], seed: string, perBucket = 5): FileRow[] {
  const out: FileRow[] = [];
  for (const [name] of CALL_BUCKETS) {
    const inBucket = rows.filter((r) => bucketOfCalls(r.calls) === name).toSorted(byRank(seed));
    out.push(...(name === SAMPLE_ALL_BUCKET ? inBucket : inBucket.slice(0, perBucket)));
  }
  return out;
}

/**
 * The cascade sample: every row with more than 20 importers, in ascending rank(seed, file); then the
 * first 2, in the same order, of the rows with 6 to 20 importers.
 */
export function sampleCascade(rows: readonly FileRow[], seed: string): FileRow[] {
  const sorted = rows.toSorted(byRank(seed));
  return [
    ...sorted.filter((r) => r.importers > 20),
    ...sorted.filter((r) => r.importers >= 6 && r.importers <= 20).slice(0, 2),
  ];
}

/**
 * The rename sample, in this order: the first 2 by ascending rank(seed, file) of the rows with 0
 * importers; the first 2 the same way of the rows with 1 to 5; then the 2 rows with the most
 * importers (ties in ascending rank). A row is taken once: a later group skips a row taken earlier.
 */
export function sampleRenames(rows: readonly FileRow[], seed: string): FileRow[] {
  const sorted = rows.toSorted(byRank(seed));
  const out: FileRow[] = [];
  const take = (pool: readonly FileRow[], n: number): void => {
    let taken = 0;
    for (const r of pool) {
      if (taken >= n) break;
      if (out.includes(r)) continue;
      out.push(r);
      taken += 1;
    }
  };
  take(
    sorted.filter((r) => r.importers === 0),
    2,
  );
  take(
    sorted.filter((r) => r.importers >= 1 && r.importers <= 5),
    2,
  );
  take(
    sorted.toSorted((a, b) => b.importers - a.importers),
    2,
  );
  return out;
}
