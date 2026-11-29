// REAL (U6c.3b, BMO-58 acceptance 4; controller decision 151a and f): the per-save latency loop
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

const LOADAVG_PATH = '/proc/loadavg';
const MEMINFO_PATH = '/proc/meminfo';
const LOADAVG_NUM_RE = /^\d+(?:\.\d+)?$/;
const MEM_AVAILABLE_RE = /^MemAvailable:\s+(\d+)\s+kB\s*$/m;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Lines as `wc -l` counts them (`\n`s), plus one for a last line with no `\n`. '' is 0. */
export function countLoc(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') lines += 1;
  }
  return text.endsWith('\n') ? lines : lines + 1;
}

/** The label of the last bucket whose lower bound is <= value. */
export function bucketOf(buckets: readonly (readonly [string, number])[], value: number): string {
  for (let i = buckets.length - 1; i >= 0; i -= 1) {
    const entry = buckets[i];
    if (entry !== undefined && entry[1] <= value) {
      return entry[0];
    }
  }
  return buckets[0]?.[0] ?? '';
}

/**
 * Nearest rank over the values sorted ascending: pK is the value at index ceil(K/100 × n) − 1. max
 * is the largest. null for no values. The input is not reordered.
 */
export function distribution(values: readonly number[]): Distribution | null {
  const n = values.length;
  if (n === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const rank = (k: number): number => {
    const idx = Math.ceil((k * n) / 100) - 1;
    return sorted[idx] ?? sorted[n - 1] ?? 0;
  };
  return {
    n,
    p50: rank(50),
    p95: rank(95),
    p99: rank(99),
    max: sorted[n - 1] ?? 0,
  };
}

/**
 * Decision 151a. For each round, for each file in order, one save at a time (a save starts after the
 * last reply of the one before): t0 = now(); `oracle.change(file, text)`; then every site is asked
 * with `oracle.ask`, in site order, at most `concurrency` in flight; an ask's ms is now() at its
 * reply less now() just before its request. A `locations` reply adds its ms to the file's siteMs;
 * a failed one counts in `failures` by its reason. The save's ms is now() after its last reply less
 * t0. A file with no site is still saved: its saveMs is the change alone.
 */
export async function runSaveLoop(input: SaveLoopInput): Promise<SaveLoopResult> {
  const accumulators = input.files.map((file) => ({
    file: file.file,
    loc: countLoc(file.text),
    sites: file.sites.length,
    saveMs: [] as number[],
    siteMs: [] as number[],
  }));
  const failures = { timeout: 0, error: 0, unavailable: 0 };

  /* oxlint-disable no-await-in-loop */
  for (let round = 0; round < input.rounds; round += 1) {
    for (let fileIdx = 0; fileIdx < input.files.length; fileIdx += 1) {
      const saved = input.files[fileIdx];
      const acc = accumulators[fileIdx];
      if (saved === undefined || acc === undefined) continue;

      const t0 = input.now();
      input.oracle.change(saved.file, saved.text);

      if (saved.sites.length > 0) {
        const limit = Math.max(1, Math.min(input.concurrency, saved.sites.length));
        let next = 0;
        const worker = async (): Promise<void> => {
          while (next < saved.sites.length) {
            const idx = next;
            next += 1;
            const site = saved.sites[idx];
            if (site === undefined) break;
            const askStart = input.now();
            const reply = await input.oracle.ask(site);
            const askMs = input.now() - askStart;
            if (reply.kind === 'locations') {
              acc.siteMs.push(askMs);
            } else {
              failures[reply.reason] += 1;
            }
          }
        };
        await Promise.all(Array.from({ length: limit }, () => worker()));
      }

      acc.saveMs.push(input.now() - t0);
    }
  }
  /* oxlint-enable no-await-in-loop */

  return {
    rounds: input.rounds,
    concurrency: input.concurrency,
    files: accumulators,
    failures,
  };
}

function buildLatencyRow(
  by: LatencyRow['by'],
  bucket: string,
  group: readonly FileLatency[],
  rounds: number,
): LatencyRow | undefined {
  const allSaveMs: number[] = [];
  const allSiteMs: number[] = [];
  for (const entry of group) {
    for (const ms of entry.saveMs) allSaveMs.push(ms);
    for (const ms of entry.siteMs) allSiteMs.push(ms);
  }
  const perFile = distribution(allSaveMs);
  if (perFile === null) return undefined;
  return {
    by,
    bucket,
    files: group.length,
    saves: group.length * rounds,
    perFile,
    perSite: distribution(allSiteMs),
  };
}

/**
 * The rows of `result` (see LatencyReport), each file in exactly one LOC row (by `loc`) and one
 * site-count row (by `sites`). files: result.files without siteMs; machine as given.
 */
export function summarizeLatency(
  result: SaveLoopResult,
  machine: LatencyReport['machine'],
): LatencyReport {
  const rows: LatencyRow[] = [];
  if (result.files.length > 0) {
    const allRow = buildLatencyRow('all', 'all', result.files, result.rounds);
    if (allRow !== undefined) rows.push(allRow);

    const byLoc = new Map<string, FileLatency[]>();
    const bySites = new Map<string, FileLatency[]>();
    for (const entry of result.files) {
      const locBucket = bucketOf(LOC_BUCKETS, entry.loc);
      const locList = byLoc.get(locBucket);
      if (locList !== undefined) locList.push(entry);
      else byLoc.set(locBucket, [entry]);

      const siteBucket = bucketOf(SITE_BUCKETS, entry.sites);
      const siteList = bySites.get(siteBucket);
      if (siteList !== undefined) siteList.push(entry);
      else bySites.set(siteBucket, [entry]);
    }

    for (const [label] of LOC_BUCKETS) {
      const group = byLoc.get(label);
      if (group === undefined || group.length === 0) continue;
      const row = buildLatencyRow('loc', label, group, result.rounds);
      if (row !== undefined) rows.push(row);
    }

    for (const [label] of SITE_BUCKETS) {
      const group = bySites.get(label);
      if (group === undefined || group.length === 0) continue;
      const row = buildLatencyRow('sites', label, group, result.rounds);
      if (row !== undefined) rows.push(row);
    }
  }

  return {
    rounds: result.rounds,
    concurrency: result.concurrency,
    rows,
    files: result.files.map(({ file, loc, sites, saveMs }) => ({
      file,
      loc,
      sites,
      saveMs: [...saveMs],
    })),
    failures: result.failures,
    machine,
  };
}

/**
 * `/proc/loadavg`'s first three fields and `/proc/meminfo`'s `MemAvailable: <kB> kB` as
 * floor(kB / 1024) MB, both through `readText`, loadavg first. A read that throws, or text it cannot parse, is
 * `unavailable` with a message naming the file (macOS has no /proc).
 */
export function readMachineLoad(readText: (path: string) => string): MachineLoad {
  let loadText: string;
  try {
    loadText = readText(LOADAVG_PATH);
  } catch (error: unknown) {
    return { unavailable: `${LOADAVG_PATH}: ${errorMessage(error)}` };
  }

  const fields = loadText.trim().split(/\s+/);
  const [f0, f1, f2] = fields;
  if (
    fields.length < 3 ||
    f0 === undefined ||
    f1 === undefined ||
    f2 === undefined ||
    !LOADAVG_NUM_RE.test(f0) ||
    !LOADAVG_NUM_RE.test(f1) ||
    !LOADAVG_NUM_RE.test(f2)
  ) {
    return { unavailable: `${LOADAVG_PATH}: unparsable loadavg` };
  }
  const n0 = Number(f0);
  const n1 = Number(f1);
  const n2 = Number(f2);
  if (!Number.isFinite(n0) || !Number.isFinite(n1) || !Number.isFinite(n2)) {
    return { unavailable: `${LOADAVG_PATH}: unparsable loadavg` };
  }

  let memText: string;
  try {
    memText = readText(MEMINFO_PATH);
  } catch (error: unknown) {
    return { unavailable: `${MEMINFO_PATH}: ${errorMessage(error)}` };
  }

  const match = MEM_AVAILABLE_RE.exec(memText);
  if (match?.[1] === undefined) {
    return { unavailable: `${MEMINFO_PATH}: MemAvailable not found` };
  }
  const kb = Number(match[1]);
  if (!Number.isFinite(kb)) {
    return { unavailable: `${MEMINFO_PATH}: unparsable MemAvailable` };
  }

  return {
    loadavg: [n0, n1, n2],
    memAvailableMb: Math.floor(kb / 1024),
  };
}
