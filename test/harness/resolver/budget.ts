// REAL (U6c.3b, BMO-58; controller decision 151b and c): the 2 s statement and the break points,
// re-cut from the measured per-save loop. It states numbers; it changes no code default.
import { CONFIG_DEFAULTS } from '@cpg/engine';
import type { WorkspacePath } from '@cpg/model';
import { distribution, type Distribution, type LatencyReport } from './latency';

/** DQ-05: T0->T3 < 2 s. */
export const BUDGET_MS = 2000;
/** M-BUDGET-assembled's reference save. */
export const REFERENCE_LOC = 1068;
/** The engine's built-in resolve.perFileMs, 900 ms since owner decision 3B. */
export const PLAN_PER_FILE_MS = CONFIG_DEFAULTS['resolve.perFileMs'];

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
  /**
   * Sites at which the fitted save reaches PLAN_PER_FILE_MS: (PLAN_PER_FILE_MS − a) / b; null
   * without a fit or when b <= 0.
   */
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

/** Ordinary least squares y = a + b·x; null for fewer than 2 distinct x. */
export function fitLine(points: readonly { readonly x: number; readonly y: number }[]): Fit | null {
  const n = points.length;
  if (n < 2) return null;
  const first = points[0];
  if (first === undefined || points.every((p) => p.x === first.x)) {
    return null;
  }

  let sumX = 0;
  let sumY = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let sxy = 0;
  let ssTot = 0;
  for (const p of points) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    ssTot += dy * dy;
  }
  if (sxx === 0) return null;

  const msPerSite = sxy / sxx;
  const interceptMs = meanY - msPerSite * meanX;
  const allSameY = points.every((p) => p.y === first.y);
  let r2: number;
  if (allSameY || ssTot === 0) {
    r2 = 1;
  } else {
    let ssRes = 0;
    for (const p of points) {
      const residual = p.y - (interceptMs + msPerSite * p.x);
      ssRes += residual * residual;
    }
    r2 = 1 - ssRes / ssTot;
  }

  return { interceptMs, msPerSite, r2 };
}

/**
 * Decision 151b and c. The files are `latency.files`, ordered by (loc, file).
 * - median: the file at index floor((n − 1) / 2) of that order.
 * - reference: the file with the least |loc − REFERENCE_LOC|, the first of that order on a tie.
 * Each gets a Statement; inProcessMs is `inProcess.get(file) ?? null`. breakPoints fit every
 * (sites, saveMs) pair of every file and round.
 */
export function budgetReport(
  latency: LatencyReport,
  inProcess: ReadonlyMap<WorkspacePath, number>,
): BudgetReport {
  const fixedMs = FIXED_LEGS.reduce((sum, leg) => sum + leg.ms, 0);

  const makeStatement = (
    role: Statement['role'],
    entry: LatencyReport['files'][number],
  ): Statement => {
    const resolveP95Ms = distribution(entry.saveMs)?.p95 ?? 0;
    const totalMs = fixedMs + resolveP95Ms;
    return {
      role,
      file: entry.file,
      loc: entry.loc,
      sites: entry.sites,
      resolveP95Ms,
      totalMs,
      verdict: totalMs < BUDGET_MS ? 'fits' : 'fails',
      inProcessMs: inProcess.get(entry.file) ?? null,
    };
  };

  const statements: Statement[] = [];
  if (latency.files.length > 0) {
    const ordered = latency.files.toSorted((a, b) => {
      if (a.loc !== b.loc) return a.loc - b.loc;
      if (a.file < b.file) return -1;
      if (a.file > b.file) return 1;
      return 0;
    });
    const medianFile = ordered[Math.floor((ordered.length - 1) / 2)];
    let referenceFile = ordered[0];
    if (referenceFile !== undefined) {
      let bestDist = Math.abs(referenceFile.loc - REFERENCE_LOC);
      for (let i = 1; i < ordered.length; i += 1) {
        const candidate = ordered[i];
        if (candidate === undefined) continue;
        const dist = Math.abs(candidate.loc - REFERENCE_LOC);
        if (dist < bestDist) {
          bestDist = dist;
          referenceFile = candidate;
        }
      }
    }
    if (medianFile !== undefined) statements.push(makeStatement('median', medianFile));
    if (referenceFile !== undefined) statements.push(makeStatement('reference', referenceFile));
  }

  const buckets: BucketVerdict[] = [];
  for (const row of latency.rows) {
    if (row.by !== 'loc' && row.by !== 'sites') continue;
    const resolveP95Ms = row.perFile.p95;
    const totalMs = fixedMs + resolveP95Ms;
    buckets.push({
      by: row.by,
      bucket: row.bucket,
      resolveP95Ms,
      totalMs,
      verdict: totalMs < BUDGET_MS ? 'fits' : 'fails',
    });
  }

  const points: { readonly x: number; readonly y: number }[] = [];
  let totalSites = 0;
  let totalLoc = 0;
  for (const entry of latency.files) {
    totalSites += entry.sites;
    totalLoc += entry.loc;
    for (const ms of entry.saveMs) {
      points.push({ x: entry.sites, y: ms });
    }
  }
  const fit = fitLine(points);
  const positiveSlope = fit !== null && fit.msPerSite > 0;
  const breakPoints: BreakPoints = {
    fit,
    sitesAtPlanPerFileMs: positiveSlope
      ? (PLAN_PER_FILE_MS - fit.interceptMs) / fit.msPerSite
      : null,
    sitesAtBudget: positiveSlope ? (BUDGET_MS - fixedMs - fit.interceptMs) / fit.msPerSite : null,
    sitesPerLoc: totalLoc === 0 ? null : totalSites / totalLoc,
  };

  return {
    fixedMs,
    statements,
    buckets,
    breakPoints,
    inProcess: distribution([...inProcess.values()]),
  };
}
