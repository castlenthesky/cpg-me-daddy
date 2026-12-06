// SEAT (BMO-161 RED, controller decision 323): what the checker-latency harness samples from an A
// index (the switch off) of the workspace, the same files for every configuration.
import type { GraphPayload } from '@cpg/model';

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
export function rank(_seed: string, _key: string): string {
  throw new Error('SEAT: rank');
}

/**
 * One row per node of type `MODULE` whose id is `file:<f>:MODULE:$root` with `<f>` ending `.py`
 * (a `.pyi` stub is not one), in code-unit order of `<f>`:
 * - calls: the nodes of type `CALL` whose id starts `file:<f>:`;
 * - importers: the distinct `<s>` of edges of type `IMPORTS` whose source id starts `file:<s>:`, whose
 *   target starts `` `<f>`/ ``, and with `<s>` other than `<f>`;
 * - loc: countLoc(readText(f)) (test/harness/resolver/latency.ts).
 */
export function fileRows(_payload: GraphPayload, _readText: (file: string) => string): FileRow[] {
  throw new Error('SEAT: fileRows');
}

/**
 * The per-save sample: bucket by bucket in CALL_BUCKETS order (a row's bucket is the last whose
 * lowest count is <= its calls; rows with 0 calls are in none), each bucket's rows in ascending
 * rank(seed, file); the first `perBucket` of each bucket, and every row of SAMPLE_ALL_BUCKET.
 */
export function sampleSaves(_rows: readonly FileRow[], _seed: string, _perBucket = 5): FileRow[] {
  throw new Error('SEAT: sampleSaves');
}

/**
 * The cascade sample: every row with more than 20 importers, in ascending rank(seed, file); then the
 * first 2, in the same order, of the rows with 6 to 20 importers.
 */
export function sampleCascade(_rows: readonly FileRow[], _seed: string): FileRow[] {
  throw new Error('SEAT: sampleCascade');
}

/**
 * The rename sample, in this order: the first 2 by ascending rank(seed, file) of the rows with 0
 * importers; the first 2 the same way of the rows with 1 to 5; then the 2 rows with the most
 * importers (ties in ascending rank). A row is taken once: a later group skips a row taken earlier.
 */
export function sampleRenames(_rows: readonly FileRow[], _seed: string): FileRow[] {
  throw new Error('SEAT: sampleRenames');
}
