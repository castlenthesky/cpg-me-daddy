// SEAT (U6c.3b, BMO-58; controller decision 151b and c): the 2 s statement and the break points,
// re-cut from the measured per-save loop. It states numbers; it changes no code default.
import type { WorkspacePath } from '@cpg/model';
import type { Distribution, LatencyReport } from './latency';

/** DQ-05: T0->T3 < 2 s. */
export const BUDGET_MS = 2000;
/** M-BUDGET-assembled's reference save. */
export const REFERENCE_LOC = 1068;
/** M-BUDGET-break-points' perFileMs (a plan figure; not yet a code setting, U8). */
export const PLAN_PER_FILE_MS = 500;

/** M-BUDGET-assembled's legs other than RESOLVE (06-measurements), in its order; 196 ms in all. */
export const FIXED_LEGS: readonly { readonly leg: string; readonly ms: number }[] = [
  { leg: 'FSEvents T0->T1', ms: 74 },
  { leg: 'debounce trailing', ms: 100 },
  { leg: 'parse', ms: 5 },
  { leg: 'extract + seal + link', ms: 8 },
  { leg: 'write, one atomic statement', ms: 8 },
  { leg: 'read-back', ms: 1 },
];

export interface Statement {
  readonly role: 'median' | 'reference';
  readonly file: WorkspacePath;
  readonly loc: number;
  readonly sites: number;
  /** The RESOLVE leg: p95 (nearest rank) of the file's saveMs. */
  readonly resolveP95Ms: number;
  /** FIXED_LEGS' sum plus resolveP95Ms. */
  readonly totalMs: number;
  /** fits when totalMs < BUDGET_MS. */
  readonly verdict: 'fits' | 'fails';
  /** The engine's in-process resolve of the same file (EngineRun.resolveMs); null when absent. */
  readonly inProcessMs: number | null;
}

/** Least squares of per-save ms on site count, over every save. */
export interface Fit {
  readonly interceptMs: number;
  readonly msPerSite: number;
  /** 1 − SSres/SStot; 1 when SStot is 0. */
  readonly r2: number;
}

interface BreakPoints {
  /** null when the saves have fewer than 2 distinct site counts. */
  readonly fit: Fit | null;
  /** Sites at which the fitted save reaches PLAN_PER_FILE_MS: (500 − a) / b; null without a fit or when b <= 0. */
  readonly sitesAtPlanPerFileMs: number | null;
  /** Sites at which the fitted save reaches BUDGET_MS less the fixed legs (1,804 ms); null as above. */
  readonly sitesAtBudget: number | null;
  /** Σ sites / Σ loc over the saved files; null when Σ loc is 0. */
  readonly sitesPerLoc: number | null;
}

/** One latency row (LOC or site-count bucket) held against the budget at p95. */
interface BucketVerdict {
  readonly by: 'loc' | 'sites';
  readonly bucket: string;
  /** The row's perFile p95. */
  readonly resolveP95Ms: number;
  readonly totalMs: number;
  readonly verdict: 'fits' | 'fails';
}

export interface BudgetReport {
  readonly fixedMs: number;
  /** median first, then reference; [] when nothing was saved. */
  readonly statements: readonly Statement[];
  /** Every `loc` and `sites` row of the latency report, in its order. */
  readonly buckets: readonly BucketVerdict[];
  readonly breakPoints: BreakPoints;
  /** The engine's in-process resolve ms per file, over every file in resolveMs; null when empty. */
  readonly inProcess: Distribution | null;
}

function seat(name: string): never {
  throw new Error(`SEAT: ${name} (U6c.3b)`);
}

/** Ordinary least squares y = a + b·x; null for fewer than 2 distinct x. */
export function fitLine(
  _points: readonly { readonly x: number; readonly y: number }[],
): Fit | null {
  return seat('fitLine');
}

/**
 * Decision 151b and c. The files are `latency.files`, ordered by (loc, file).
 * - median: the file at index floor((n − 1) / 2) of that order.
 * - reference: the file with the least |loc − REFERENCE_LOC|, the first of that order on a tie.
 * Each gets a Statement; inProcessMs is `inProcess.get(file) ?? null`. breakPoints fit every
 * (sites, saveMs) pair of every file and round.
 */
export function budgetReport(
  _latency: LatencyReport,
  _inProcess: ReadonlyMap<WorkspacePath, number>,
): BudgetReport {
  return seat('budgetReport');
}
