// REAL (U6c.3a, U6c.3b and U6c.3c, BMO-58): the report the owner reads, as JSON and as Markdown.
import {
  BUDGET_MS,
  PLAN_PER_FILE_MS,
  REFERENCE_LOC,
  type BudgetReport,
  type Statement,
} from './budget';
import type { KindRow, SiteRow } from './compare';
import type { EngineDegradation } from './engine-run';
import type { GoldenProblem, GoldenResult } from './golden';
import type { Distribution, LatencyReport, MachineLoad } from './latency';
import type { OracleStats } from './oracle';

export interface HarnessReport {
  readonly corpus: string;
  readonly root: string;
  readonly sourceRoots: 'auto' | readonly string[];
  /**
   * The binary, its `--version` (U6c.3c: oracleVersion, decisions 154(5) and 159), the server it
   * named at initialize, and decision 141's pin.
   */
  readonly oracle: {
    readonly command: string;
    readonly version: string;
    readonly server: string;
    readonly pinned: string;
  };
  readonly files: number;
  /** Python's per-kind ceiling table (acceptance 3); TypeScript is `unmeasured until U9`. */
  readonly kinds: readonly KindRow[];
  readonly disagreements: readonly SiteRow[];
  /** U6c.3c (decision 151d): the rows whose verdict is `stub-alias`, in site order. */
  readonly stubAliases: readonly SiteRow[];
  readonly degradation: { readonly engine: EngineDegradation; readonly oracle: OracleStats };
  /** Present for a golden corpus. */
  readonly golden?: GoldenResult;
  /** 1 when there is a disagreement or a golden problem, else 0. */
  readonly exitCode: 0 | 1;
  /** U6c.3b (acceptance 4; decision 151a, f): the per-save loop. Never changes exitCode. */
  readonly latency?: LatencyReport;
  /** U6c.3b (decision 151b, c): the 2 s statement and the break points. */
  readonly budget?: BudgetReport;
}

function tableRow(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`;
}

function resolverTarget(resolver: SiteRow['resolver']): string {
  return resolver.status === 'resolved' ||
    resolver.status === 'ambiguous' ||
    resolver.status === 'external'
    ? resolver.target
    : resolver.status;
}

function formatOracleLocations(oracle: SiteRow['oracle']): string {
  if (oracle.kind === 'unanswered') return oracle.reason;
  return oracle.locations
    .map((loc) =>
      loc.filePath !== undefined ? `${loc.filePath}:${String(loc.range.startRow + 1)}` : loc.uri,
    )
    .join(', ');
}

/** One disagreement or stub-alias row, in the form both sections share. */
function formatSiteLine(row: SiteRow): string {
  return `- ${siteLabel(row)} ${row.site.kind} \`${row.site.name}\`: resolver ${resolverTarget(row.resolver)}, oracle ${formatOracleLocations(row.oracle)}`;
}

function formatGoldenProblem(p: GoldenProblem): string {
  if (p.problem === 'unlisted') {
    return `- unlisted ${siteLabel(p.row)} ${p.row.site.kind} got ${p.got}`;
  }
  if (p.problem === 'wrong-target') {
    return `- wrong-target ${p.ref.file}:${String(p.ref.line)}:${String(p.ref.column)} ${p.ref.kind} expected ${p.ref.target}, got ${p.got}`;
  }
  return `- no-site ${p.ref.file}:${String(p.ref.line)}:${String(p.ref.column)} ${p.ref.kind} expected ${p.ref.target}`;
}

function formatMachineLoad(m: MachineLoad): string {
  if ('unavailable' in m) {
    return `unavailable (${m.unavailable})`;
  }
  return `load ${String(m.loadavg[0])} ${String(m.loadavg[1])} ${String(m.loadavg[2])}, ${String(m.memAvailableMb)} MB available`;
}

function formatDistCells(dist: Distribution | null): readonly [string, string, string, string] {
  if (dist === null) return ['-', '-', '-', '-'];
  return [dist.p50.toFixed(1), dist.p95.toFixed(1), dist.p99.toFixed(1), dist.max.toFixed(1)];
}

function formatStatement(s: Statement): string {
  const roleLabel =
    s.role === 'median' ? 'median-size file' : `nearest file to ${String(REFERENCE_LOC)} LOC`;
  const inProcess = s.inProcessMs === null ? 'n/a' : `${s.inProcessMs.toFixed(1)} ms`;
  return `- ${roleLabel} \`${s.file}\` (${String(s.loc)} LOC, ${String(s.sites)} sites): RESOLVE p95 ${s.resolveP95Ms.toFixed(1)} ms, T0->T3 ${s.totalMs.toFixed(1)} ms at p95: **${s.verdict}**; in-process resolve ${inProcess}`;
}

/** `(x * 100).toFixed(1)` followed by `%`; `n/a` for null. */
export function percent(x: number | null): string {
  return x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`;
}

/** `<file>:<row + 1>:<column>`. */
export function siteLabel(row: SiteRow): string {
  return `${row.site.file}:${String(row.site.row + 1)}:${String(row.site.column)}`;
}

/**
 * The Markdown, lines joined by `\n`: each heading is followed by one empty line and each section
 * (the header's lines after the title included) ends with one, so the text ends with `\n`. A table row is `| ` + its cells joined by ` | ` + ` |`, its header followed by a row of `---`
 * cells. In this order:
 * - `# Resolver harness: <corpus>`, then a line `**PASS**` or `**FAIL**` (exitCode) followed by
 *   `: <n> disagreements`, and lines `root <root>`, `source roots <auto | a, b>`, `oracle <server>
 *   (<command>; pinned basedpyright <pinned>)`, `oracle --version <version>` (U6c.3c), `<files>
 *   files indexed`.
 * - `## Ceiling and recall`: a table `| language | kind | sites | oracle in workspace | ceiling |
 *   resolved | agreeing | recall | disagreements | stub aliases |`, one `python` row per kind
 *   (percent() for ceiling and recall), then `| typescript | all | unmeasured until U9 |` padded
 *   with empty cells to ten.
 * - `## Disagreements`: `none` or one line per row `- <siteLabel> <kind> \`<name>\`: resolver
 *   <target>, oracle <uri or filePath:row+1 of each location, joined by ', '>`.
 * - `## Stub aliases` (U6c.3c, decision 151d): `none` or one line per stubAliases row, in the
 *   Disagreements line's form.
 * - `## Degradation`: a table `| row | value |` with, in order, `resolution-health`, `degradedBatches`,
 *   `timedOutSites`, `backend restarts`, `backend`, `oracle timeouts`, `oracle restarts`,
 *   `oracle errors`.
 * - With golden: `## Golden`, a line `<listed> listed, <matched> matched, <missed> missed, <problems>
 *   problems, <oracle mismatches> oracle mismatches`, then one line per problem (`- <problem> <file>:<line>:<column> <kind> expected <target>[, got <got>]`; an unlisted one uses its row's
 *   siteLabel and kind, `got <got>`), then one line per oracle mismatch (`- oracle <file>:<line>:<column> <kind> expected <target>`).
 *
 * Two sections after every other one, ms values `toFixed(1)` throughout.
 * - With latency: `## Latency per save`, a line `<rounds> rounds, <concurrency> asks in flight,
 *   <files> files saved; failures <timeout> timeout, <error> error, <unavailable> unavailable`, a
 *   line `machine before <m>; after <m>` (m: `load <1m> <5m> <15m>, <mb> MB available`, each number
 *   by String(); or `unavailable (<reason>)`), an empty line, then a table `| by | bucket | files |
 *   saves | file p50 | file p95 | file p99 | file max | site p50 | site p95 | site p99 | site max |`,
 *   one row per latency row, the four site cells `-` when perSite is null.
 * - With budget: `## The 2 s statement`, then these lines:
 *   - `fixed legs <fixedMs> ms (M-BUDGET-assembled less RESOLVE), against 2000 ms`;
 *   - per statement, `- <median-size file | nearest file to 1068 LOC> \`<file>\` (<loc> LOC, <sites>
 *     sites): RESOLVE p95 <x> ms, T0->T3 <t> ms at p95: **fits** | **fails**; in-process resolve
 *     <ms> ms` (`n/a` in place of `<ms> ms` when inProcessMs is null);
 *   - when some statement fails: `DQ-05 restated per measured budget: under 2 s at p95 for <the
 *     fitting buckets, each \`<by> <bucket>\`, joined by ', ', or none>; not for <the failing ones,
 *     likewise>`;
 *   - `break points: <a> ms + <b> ms per site (r2 <r>); perFileMs <PLAN_PER_FILE_MS> at <n> sites;
 *     the <2000 less fixedMs> ms RESOLVE budget at <m> sites; <d> sites per LOC` (a, b, n, m
 *     `toFixed(1)`, r `toFixed(3)`, d `toFixed(4)`, each `n/a` when null; with no fit the first
 *     clause is `no fit`);
 *   - `in-process resolve per file: p50 <> p95 <> p99 <> max <> ms over <n> files`, or
 *     `in-process resolve per file: n/a`;
 *   - an empty line, then a table `| by | bucket | RESOLVE p95 | T0->T3 p95 | verdict |`, one row per
 *     bucket verdict, and the section's closing empty line.
 */
export function renderMarkdown(report: HarnessReport): string {
  const verdict = report.exitCode === 0 ? '**PASS**' : '**FAIL**';
  const sourceRoots = report.sourceRoots === 'auto' ? 'auto' : report.sourceRoots.join(', ');

  const lines: string[] = [
    `# Resolver harness: ${report.corpus}`,
    '',
    `${verdict}: ${String(report.disagreements.length)} disagreements`,
    `root ${report.root}`,
    `source roots ${sourceRoots}`,
    `oracle ${report.oracle.server} (${report.oracle.command}; pinned basedpyright ${report.oracle.pinned})`,
    `oracle --version ${report.oracle.version}`,
    `${String(report.files)} files indexed`,
    '',
    '## Ceiling and recall',
    '',
    tableRow([
      'language',
      'kind',
      'sites',
      'oracle in workspace',
      'ceiling',
      'resolved',
      'agreeing',
      'recall',
      'disagreements',
      'stub aliases',
    ]),
    tableRow(['---', '---', '---', '---', '---', '---', '---', '---', '---', '---']),
    ...report.kinds.map((k) =>
      tableRow([
        'python',
        k.kind,
        String(k.sites),
        String(k.inside),
        percent(k.ceiling),
        String(k.resolved),
        String(k.agreeing),
        percent(k.recall),
        String(k.disagreements),
        String(k.stubAliases),
      ]),
    ),
    tableRow(['typescript', 'all', 'unmeasured until U9', '', '', '', '', '', '', '']),
    '',
    '## Disagreements',
    '',
  ];

  if (report.disagreements.length === 0) {
    lines.push('none');
  } else {
    for (const row of report.disagreements) {
      lines.push(formatSiteLine(row));
    }
  }

  lines.push('', '## Stub aliases', '');
  if (report.stubAliases.length === 0) {
    lines.push('none');
  } else {
    for (const row of report.stubAliases) {
      lines.push(formatSiteLine(row));
    }
  }

  const { engine, oracle } = report.degradation;
  lines.push(
    '',
    '## Degradation',
    '',
    tableRow(['row', 'value']),
    tableRow(['---', '---']),
    tableRow(['resolution-health', engine.state]),
    tableRow(['degradedBatches', String(engine.degradedBatches)]),
    tableRow(['timedOutSites', String(engine.timedOutSites)]),
    tableRow(['backend restarts', String(engine.backendRestarts)]),
    tableRow(['backend', engine.backend]),
    tableRow(['oracle timeouts', String(oracle.timeouts)]),
    tableRow(['oracle restarts', String(oracle.restarts)]),
    tableRow(['oracle errors', String(oracle.errors)]),
    '',
  );

  if (report.golden !== undefined) {
    const g = report.golden;
    lines.push(
      '## Golden',
      '',
      `${String(g.listed)} listed, ${String(g.matched)} matched, ${String(g.missed)} missed, ${String(g.problems.length)} problems, ${String(g.oracleMismatches.length)} oracle mismatches`,
    );
    for (const p of g.problems) {
      lines.push(formatGoldenProblem(p));
    }
    for (const m of g.oracleMismatches) {
      lines.push(
        `- oracle ${m.file}:${String(m.line)}:${String(m.column)} ${m.kind} expected ${m.target}`,
      );
    }
    lines.push('');
  }

  if (report.latency !== undefined) {
    const l = report.latency;
    lines.push(
      '## Latency per save',
      '',
      `${String(l.rounds)} rounds, ${String(l.concurrency)} asks in flight, ${String(l.files.length)} files saved; failures ${String(l.failures.timeout)} timeout, ${String(l.failures.error)} error, ${String(l.failures.unavailable)} unavailable`,
      `machine before ${formatMachineLoad(l.machine.before)}; after ${formatMachineLoad(l.machine.after)}`,
      '',
      tableRow([
        'by',
        'bucket',
        'files',
        'saves',
        'file p50',
        'file p95',
        'file p99',
        'file max',
        'site p50',
        'site p95',
        'site p99',
        'site max',
      ]),
      tableRow([
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
        '---',
      ]),
      ...l.rows.map((row) =>
        tableRow([
          row.by,
          row.bucket,
          String(row.files),
          String(row.saves),
          ...formatDistCells(row.perFile),
          ...formatDistCells(row.perSite),
        ]),
      ),
      '',
    );
  }

  if (report.budget !== undefined) {
    const b = report.budget;
    lines.push(
      '## The 2 s statement',
      '',
      `fixed legs ${b.fixedMs.toFixed(1)} ms (M-BUDGET-assembled less RESOLVE), against ${String(BUDGET_MS)} ms`,
      ...b.statements.map(formatStatement),
    );
    if (b.statements.some((s) => s.verdict === 'fails')) {
      const fitting = b.buckets
        .filter((bucket) => bucket.verdict === 'fits')
        .map((bucket) => `\`${bucket.by} ${bucket.bucket}\``);
      const failing = b.buckets
        .filter((bucket) => bucket.verdict === 'fails')
        .map((bucket) => `\`${bucket.by} ${bucket.bucket}\``);
      const fitText = fitting.length === 0 ? 'none' : fitting.join(', ');
      const failText = failing.length === 0 ? 'none' : failing.join(', ');
      lines.push(
        `DQ-05 restated per measured budget: under 2 s at p95 for ${fitText}; not for ${failText}`,
      );
    }
    const bp = b.breakPoints;
    const fitClause =
      bp.fit === null
        ? 'no fit'
        : `${bp.fit.interceptMs.toFixed(1)} ms + ${bp.fit.msPerSite.toFixed(1)} ms per site (r2 ${bp.fit.r2.toFixed(3)})`;
    const planSites = bp.sitesAtPlanPerFileMs === null ? 'n/a' : bp.sitesAtPlanPerFileMs.toFixed(1);
    const budgetSites = bp.sitesAtBudget === null ? 'n/a' : bp.sitesAtBudget.toFixed(1);
    const density = bp.sitesPerLoc === null ? 'n/a' : bp.sitesPerLoc.toFixed(4);
    const resolveBudgetMs = (BUDGET_MS - b.fixedMs).toFixed(1);
    lines.push(
      `break points: ${fitClause}; perFileMs ${String(PLAN_PER_FILE_MS)} at ${planSites} sites; the ${resolveBudgetMs} ms RESOLVE budget at ${budgetSites} sites; ${density} sites per LOC`,
    );
    const ip = b.inProcess;
    lines.push(
      ip === null
        ? 'in-process resolve per file: n/a'
        : `in-process resolve per file: p50 ${ip.p50.toFixed(1)} p95 ${ip.p95.toFixed(1)} p99 ${ip.p99.toFixed(1)} max ${ip.max.toFixed(1)} ms over ${String(ip.n)} files`,
    );
    lines.push(
      '',
      tableRow(['by', 'bucket', 'RESOLVE p95', 'T0->T3 p95', 'verdict']),
      tableRow(['---', '---', '---', '---', '---']),
      ...b.buckets.map((bucket) =>
        tableRow([
          bucket.by,
          bucket.bucket,
          bucket.resolveP95Ms.toFixed(1),
          bucket.totalMs.toFixed(1),
          bucket.verdict,
        ]),
      ),
      '',
    );
  }

  return lines.join('\n');
}
