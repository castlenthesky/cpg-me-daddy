// SEAT (U6c.3b, BMO-58 acceptance 4; controller decision 151a and f): the per-save latency loop
// against a warm document (SU-4), and the machine load recorded beside every timing run.
import type { WorkspacePath } from '@cpg/model';
import type { HarnessSite } from './compare';
import type { Oracle } from './oracle';

/** M-RESOLVE-warmup: 12 asks in flight within one save. */
export const SAVE_CONCURRENCY = 12;
/** Decision 151a: at least 3 rounds. */
export const DEFAULT_ROUNDS = 3;

/** p50, p95 and p99 by nearest rank, and the max, over `n` samples (ms). */
export interface Distribution {
  readonly n: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

/** One file the loop saved: its size and what each round measured. */
export interface FileLatency {
  readonly file: WorkspacePath;
  readonly loc: number;
  /** The file's ref sites: the asks of one save. */
  readonly sites: number;
  /** One per round, in round order: from didChange to the last of the file's replies. */
  readonly saveMs: readonly number[];
  /** Each answered ask (a `locations` reply), from its request to its reply; rounds in order. */
  readonly siteMs: readonly number[];
}

interface SaveFailures {
  readonly timeout: number;
  readonly error: number;
  readonly unavailable: number;
}

export interface SaveLoopResult {
  readonly rounds: number;
  readonly concurrency: number;
  /** In the order given. */
  readonly files: readonly FileLatency[];
  /** Failed replies in the loop, by reason; their asks are not in `siteMs`. */
  readonly failures: SaveFailures;
}

export interface SavedFile {
  readonly file: WorkspacePath;
  /** The file's current text: what each save sends. */
  readonly text: string;
  /** Asked in this order. */
  readonly sites: readonly HarnessSite[];
}

export interface SaveLoopInput {
  /** Already opened (didOpen) on every file: warm. */
  readonly oracle: Oracle;
  readonly files: readonly SavedFile[];
  readonly rounds: number;
  readonly concurrency: number;
  /** Milliseconds, monotonic. */
  readonly now: () => number;
}

export interface LatencyRow {
  readonly by: 'all' | 'loc' | 'sites';
  /** `all`, or a bucket label of LOC_BUCKETS or SITE_BUCKETS. */
  readonly bucket: string;
  readonly files: number;
  /** files × rounds. */
  readonly saves: number;
  /** Over every saveMs of the row's files. */
  readonly perFile: Distribution;
  /** Over every siteMs of the row's files; null when there is none. */
  readonly perSite: Distribution | null;
}

/** A /proc reading: the 1, 5 and 15 minute load averages and MemAvailable in MB, or why not. */
export type MachineLoad =
  | { readonly loadavg: readonly [number, number, number]; readonly memAvailableMb: number }
  | { readonly unavailable: string };

export interface LatencyReport {
  readonly rounds: number;
  readonly concurrency: number;
  /**
   * The `all` row, then the LOC rows, then the site-count rows, each in bucket order; a bucket with
   * no file is left out, and there are no rows at all when no file was saved.
   */
  readonly rows: readonly LatencyRow[];
  /** Each saved file without its siteMs, in loop order. */
  readonly files: readonly Omit<FileLatency, 'siteMs'>[];
  readonly failures: SaveFailures;
  /** Read just before the loop's first save and just after its last reply (decision 151f). */
  readonly machine: { readonly before: MachineLoad; readonly after: MachineLoad };
}

/** LOC buckets: label and lower bound, ascending; a value falls in the last bucket it reaches. */
export const LOC_BUCKETS: readonly (readonly [string, number])[] = [
  ['<100', 0],
  ['100-299', 100],
  ['300-999', 300],
  ['1000-2999', 1000],
  ['3000+', 3000],
];

/** Site-count buckets, as LOC_BUCKETS; 200 and 725 are M-BUDGET-break-points' two site counts. */
export const SITE_BUCKETS: readonly (readonly [string, number])[] = [
  ['<10', 0],
  ['10-49', 10],
  ['50-199', 50],
  ['200-724', 200],
  ['725+', 725],
];

function seat(name: string): never {
  throw new Error(`SEAT: ${name} (U6c.3b)`);
}

/** Lines as `wc -l` counts them (`\n`s), plus one for a last line with no `\n`. '' is 0. */
export function countLoc(_text: string): number {
  return seat('countLoc');
}

/** The label of the last bucket whose lower bound is <= value. */
export function bucketOf(_buckets: readonly (readonly [string, number])[], _value: number): string {
  return seat('bucketOf');
}

/**
 * Nearest rank over the values sorted ascending: pK is the value at index ceil(K/100 × n) − 1. max
 * is the largest. null for no values. The input is not reordered.
 */
export function distribution(_values: readonly number[]): Distribution | null {
  return seat('distribution');
}

/**
 * Decision 151a. For each round, for each file in order, one save at a time (a save starts after the
 * last reply of the one before): t0 = now(); `oracle.change(file, text)`; then every site is asked
 * with `oracle.ask`, in site order, at most `concurrency` in flight; an ask's ms is now() at its
 * reply less now() just before its request. A `locations` reply adds its ms to the file's siteMs;
 * a failed one counts in `failures` by its reason. The save's ms is now() after its last reply less
 * t0. A file with no site is still saved: its saveMs is the change alone.
 */
export async function runSaveLoop(_input: SaveLoopInput): Promise<SaveLoopResult> {
  return seat('runSaveLoop');
}

/**
 * The rows of `result` (see LatencyReport), each file in exactly one LOC row (by `loc`) and one
 * site-count row (by `sites`). files: result.files without siteMs; machine as given.
 */
export function summarizeLatency(
  _result: SaveLoopResult,
  _machine: LatencyReport['machine'],
): LatencyReport {
  return seat('summarizeLatency');
}

/**
 * `/proc/loadavg`'s first three fields and `/proc/meminfo`'s `MemAvailable: <kB> kB` as
 * floor(kB / 1024) MB, both through `readText`, loadavg first. A read that throws, or text it cannot parse, is
 * `unavailable` with a message naming the file (macOS has no /proc).
 */
export function readMachineLoad(_readText: (path: string) => string): MachineLoad {
  return seat('readMachineLoad');
}
