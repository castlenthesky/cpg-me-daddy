// graph_status's findings (sprint 93c, U11.6.1's MCP part; controller decision 304, Q5 and Q6; C-MCP
// I-34): `cpg analyze`'s findings for a file, a directory or the workspace, paged, each with its file's
// freshness, and with what the rules skipped as the frontier.

import { analyzeWorkspace } from '@cpg/engine';
import type {
  AnalyzeConfig,
  AnalyzeRuleId,
  AskGit,
  FindingConfidence,
  FindingCoverage,
  FindingSeverity,
} from '@cpg/engine';
import { compareCodeUnits } from '@cpg/model';
import type { GraphPayload, SourceRange } from '@cpg/model';
import { pageOf } from './page';
import type { CursorErrorCode } from './page';
import { workspacePathOf } from './paths';
import type { Freshness } from './paths';

/** The rule ids graph_status's findings may name, in `cpg analyze`'s order (AnalyzeRuleId's). */
export const FINDING_RULES = [
  'import-cycle',
  'hub',
  'unresolved-import',
  'size',
  'unreachable-code',
  'constant-condition',
  'always-raises',
  'centrality',
  'community',
  'undeclared-dependency',
  'unused-dependency',
  'duplicate-definition',
  'unused-function',
  'complexity',
  'cd-depth',
] as const satisfies readonly AnalyzeRuleId[];

/** Every AnalyzeRuleId is in FINDING_RULES: a new rule id does not compile until it is listed. */
type MissingRule = Exclude<AnalyzeRuleId, (typeof FINDING_RULES)[number]>;
const ALL_RULES_LISTED: [MissingRule] extends [never] ? true : never = true;
void ALL_RULES_LISTED;

const FINDINGS_DEFAULT_LIMIT = 50;
export const FINDINGS_MAX_LIMIT = 200;

/** The tally keys a rule leaves out by policy, not for want of an edge or a tier (step 5). */
const NOT_IN_FRONTIER: ReadonlySet<string> = new Set([
  'CFG endless-loop',
  'CFG no-body',
  'CFG seat-stub',
  'METHOD accessor',
  'METHOD below-top',
  'METHOD bundled',
  'METHOD complex',
  'METHOD constructor',
  'METHOD decorated',
  'METHOD exported',
  'METHOD exported-decorated',
  'METHOD exported-framework-file',
  'METHOD exported-imported',
  'METHOD exported-module-not-loaded',
  'METHOD exported-package-api',
  'METHOD exported-package-entry',
  'METHOD exported-test-only',
  'METHOD lambda',
  'METHOD object-member',
  'METHOD public-member',
  'METHOD python-dunder',
  'METHOD vendored',
]);

/** The note every findings answer carries (step 6). */
export const FINDINGS_NOTE =
  "These are cpg analyze's findings for the workspace's config, computed on the graph as it is. The frontier is what the rules skipped because the graph gave them no usable edge or no statement tier (CFG no-tier: a function with a body but no statement tier, such as one whose body is damaged or holds a using declaration) or could not say whether a function with no caller is used (METHOD name-read, name-read-elsewhere, outside-base and unread-file, and for an exported function exported-name-read, exported-name-read-elsewhere, exported-module-taken, exported-unread-file and exported-no-manifest: code writes its name or takes its whole module, code the graph does not hold may call it, or no manifest says who may import it) or what decides whether a line runs (CFG finally-label: a break or continue to a label goes to a finally; CFG unlocated: a line has no readable range) or whether hub leaves a function out of its fan-in rows that belongs there (METHOD name-candidates-over-cut: with every call that could reach it, an unresolved one that writes its name or one with several possible targets, it would pass the last row): it is counted over the whole graph, whatever path filters the rows. A signature with no body (CFG no-body: an overload, interface or abstract member) has nothing to analyse and is not in the frontier, and neither is a Python dunder method that duplicate-definition leaves out by design (METHOD python-dunder), nor a callback, IIFE or returned function it leaves out because its name says where it sits, not what it is (METHOD lambda), nor a stub that always-raises leaves out because its one statement throws an error labelled SEAT: (CFG seat-stub), nor a function that unused-function never judges because any code that holds it, or its object, may call it (METHOD exported, public-member, object-member, constructor, accessor and decorated), nor an exported function that it leaves out because an import, a test, a decorator or a framework takes it, a package offers it to others, or nothing loads its whole file (METHOD exported-imported, exported-test-only, exported-decorated, exported-framework-file, exported-package-api, exported-package-entry and exported-module-not-loaded), nor a function too complex for complexity's floor that it leaves out because it lists the highest first and stops at its top, or because it is in a bundle or in a directory of other people's code (METHOD below-top, bundled and vendored), nor a function with a line cd-depth would name that it leaves out for the same reasons or because it is above complexity's floor (METHOD complex), nor one with an endless loop, whose lines have no conditions to count (CFG endless-loop). complete is true only on a ready graph with no not-ready code file, an empty frontier and every listed file fresh on disk. A community's cohesion is the share of the edges touching it that stay inside it. Hub's method fan-in, centrality and community count a function read as a value (passed, stored, returned or rendered) as depended on by the code that reads it; a read the resolver could not link is in no row and not in the frontier. A row's coverage is how much of the code its rule could see, seen of total in its unit: calls in functions for centrality and community, calls for hub, functions with a statement tier for the flow rules. A row's confidence is what the calls around that one function or class leave open: callers, how many more could call it (more) by the unresolved calls that write its name (named) and could reach it (candidates), and how many of the resolved calls of that name do (reach of resolved); calls, how many of its own calls are unresolved or have several possible targets (ambiguous), how many callees it is known to have (known) and how many names those calls write that a function, class or field of the workspace has (more); file, the unresolved and ambiguous calls of its file. A number is listed in low, and a count written at least, when known is less than analyze.rules.hub.min_resolved or analyze.rules.centrality.min_resolved of known and more together. A candidate is a match of names, never an edge.";

/** graph_status's `findings` argument. */
export interface FindingsArgs {
  /** A workspace file or directory; absent: the whole workspace. */
  readonly path?: string | undefined;
  /** Only these rules' findings and tallies; absent: every rule. */
  readonly rules?: readonly AnalyzeRuleId[] | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/** One finding as graph_status lists it. */
interface FindingRow {
  /** `<rule>@<node_ids joined by ','>`: the page's row id. */
  readonly id: string;
  readonly rule: AnalyzeRuleId;
  readonly severity: FindingSeverity;
  readonly message: string;
  readonly file: string;
  /** The finding's range, 0-based as Finding.range (startRow, startColumn, endRow, endColumn). */
  readonly range: SourceRange;
  readonly node_ids: readonly string[];
  /** Its file's freshness on disk (paths.ts freshnessOf). */
  readonly freshness: Freshness;
  /** How much of the graph its rule could see (BMO-224); absent when the finding has none. */
  readonly coverage?: FindingCoverage;
  /** How far its numbers can be trusted (loop 14 decision 657); absent when the finding has none. */
  readonly confidence?: FindingConfidence;
}

/** One frontier entry: a rule's skipped count under one edge type and key. */
interface FindingsSkip {
  readonly rule: AnalyzeRuleId;
  readonly edge: string;
  readonly key: string;
  readonly count: number;
}

interface FindingsAnswer {
  readonly path: string | null;
  readonly rules: readonly AnalyzeRuleId[];
  readonly rules_run: readonly AnalyzeRuleId[];
  readonly complete: boolean;
  readonly total: number;
  readonly offset: number;
  readonly rows: readonly FindingRow[];
  readonly frontier: { readonly total: number; readonly kinds: readonly FindingsSkip[] };
  readonly note: string;
}

export type FindingsOutcome =
  | {
      readonly kind: 'answer';
      readonly answer: FindingsAnswer;
      /** node_ids[0] of each page row whose freshness is not 'fresh', in row order. */
      readonly stale: readonly string[];
      readonly truncated: boolean;
      readonly cursor: string | null;
    }
  | {
      readonly kind: 'refused';
      readonly code: CursorErrorCode | 'invalid-path';
      readonly message: string;
    };

/** What findingsOf reads besides the payload: the disk, through paths.ts, and the graph's trust. */
export interface FindingsContext {
  /** The workspace root, absolute (SourceStatus.root). */
  readonly root: string;
  /** The source's state: complete needs 'ready'. */
  readonly ready: boolean;
  /** indexOf(payload).notReadyFiles: complete needs 0. */
  readonly notReadyFiles: number;
  /** GraphSource.askGit. */
  readonly askGit?: AskGit | undefined;
  /** freshnessOf(await readDisk(root, file), indexOf(payload).files.get(file)) for one file. */
  readonly freshness: (file: string) => Promise<Freshness>;
}

/**
 * graph_status's findings (controller decision 304; C-MCP I-34). In order:
 * 1. The path: absent, the whole workspace (path null); else workspacePathOf(ctx.root, args.path),
 *    and null is refused `invalid-path`, "not a path inside the workspace: <args.path>" (as
 *    file_outline), before anything else.
 * 2. `analyzeWorkspace(payload, config, ctx.root, ..)` from @cpg/engine, the function `cpg analyze` runs, on
 *    the config the source loaded and with the host's git, so with the same config the findings are the CLI's,
 *    in its order. It keeps the result of one payload and config, and reads the files unused-function asks
 *    about again when that rule is chosen (loop 14 decision 665).
 * 3. rules: args.rules (duplicates once), else every rule, in FINDING_RULES order. rules_run: the
 *    chosen rules the result has a `skipped` entry for (the enabled ones), in that order.
 * 4. rows: the result's findings, in its order, whose ruleId is chosen and whose file is the path or
 *    starts with the path and '/' (every finding when the path is null). Each is { id
 *    (`<ruleId>@<nodeIds joined by ','>`), rule (ruleId), severity, message, file, range (the finding's
 *    range object as it is), node_ids (nodeIds), freshness (ctx.freshness(file), asked once per
 *    distinct file, in row order), coverage? (the finding's `coverage` as it is, only when present;
 *    no `coverage` key otherwise; BMO-224), confidence? (the same way; loop 14 decision 657) }.
 * 5. frontier: for each chosen rule in FINDING_RULES order with a skipped entry, each edge type of its
 *    tally in code-unit order, each key of that edge type in code-unit order, one { rule, edge, key,
 *    count } (a count of 0 is never listed, and every `(edge 'CFG', key 'no-body')` entry is left out
 *    — not listed and not in `total`: a bodiless signature has nothing to analyse; BMO-224; and so is
 *    every `(edge 'METHOD', key 'python-dunder')` entry: duplicate-definition leaves Python dunders
 *    out by policy, not for want of an edge or tier; decision 401; and every `(edge 'METHOD', key
 *    'lambda')` entry: duplicate-definition leaves callbacks, IIFEs and returned functions out by
 *    policy too; decisions 422, 425; and every `(edge 'CFG', key 'seat-stub')` entry: always-raises
 *    leaves labelled stubs out by policy; loop 13 decision 587; and every other METHOD key of
 *    NOT_IN_FRONTIER: unused-function never judges those functions, loop 13 decision 625, or knows who may use
 *    them, loop 14 decision 665, and complexity and
 *    cd-depth have their numbers, loop 14 decisions 647 and 651; and every `(edge 'CFG', key 'endless-loop')`
 *    entry: its lines have no conditions to count); total the sum of the listed counts. The tally is the whole
 *    graph's, whatever the path.
 * 6. complete: ctx.ready, ctx.notReadyFiles 0, frontier.total 0 (so neither bodiless METHODs nor
 *    Python dunders nor callbacks make `complete` false), and every row's freshness 'fresh' (all
 *    rows, not only the page's). note:
 *    FINDINGS_NOTE.
 * 7. The page: pageOf(rows, { tool: 'graph_status', args: { findings_path: the path, or '' when null,
 *    rules: the chosen rules joined by ',' }, limit: args.limit ?? FINDINGS_DEFAULT_LIMIT, cursor:
 *    args.cursor }); a refused cursor is refused with its code and message. The answer is { path,
 *    rules, rules_run, complete, total (every row's count), offset, rows (the page's), frontier, note },
 *    stale node_ids[0] of each page row whose freshness is not 'fresh', in row order, with the page's
 *    truncated and cursor.
 */
// REAL
export async function findingsOf(
  payload: GraphPayload,
  config: AnalyzeConfig,
  args: FindingsArgs,
  ctx: FindingsContext,
): Promise<FindingsOutcome> {
  let path: string | null = null;
  if (args.path !== undefined) {
    path = workspacePathOf(ctx.root, args.path);
    if (path === null) {
      return {
        kind: 'refused',
        code: 'invalid-path',
        message: `not a path inside the workspace: ${args.path}`,
      };
    }
  }
  const wanted = new Set<AnalyzeRuleId>(args.rules ?? FINDING_RULES);
  const result = await analyzeWorkspace(payload, config, ctx.root, {
    askGit: ctx.askGit,
    rules: wanted,
  });
  const rules = FINDING_RULES.filter((rule) => wanted.has(rule));
  const rulesRun = rules.filter((rule) => result.skipped[rule] !== undefined);

  const freshnessByFile = new Map<string, Freshness>();
  const rows: FindingRow[] = [];
  for (const finding of result.findings) {
    if (!wanted.has(finding.ruleId)) continue;
    if (path !== null && finding.file !== path && !finding.file.startsWith(`${path}/`)) continue;
    let freshness = freshnessByFile.get(finding.file);
    if (freshness === undefined) {
      freshness = await ctx.freshness(finding.file);
      freshnessByFile.set(finding.file, freshness);
    }
    rows.push({
      id: `${finding.ruleId}@${finding.nodeIds.join(',')}`,
      rule: finding.ruleId,
      severity: finding.severity,
      message: finding.message,
      file: finding.file,
      range: finding.range,
      node_ids: finding.nodeIds,
      freshness,
      ...(finding.coverage === undefined ? {} : { coverage: finding.coverage }),
      ...(finding.confidence === undefined ? {} : { confidence: finding.confidence }),
    });
  }

  const kinds: FindingsSkip[] = [];
  let frontierTotal = 0;
  for (const rule of rules) {
    const tally = result.skipped[rule];
    if (tally === undefined) continue;
    const edges = Object.entries(tally).toSorted((a, b) => compareCodeUnits(a[0], b[0]));
    for (const [edge, keys] of edges) {
      for (const key of Object.keys(keys).toSorted(compareCodeUnits)) {
        if (NOT_IN_FRONTIER.has(`${edge} ${key}`)) continue;
        const count = keys[key] ?? 0;
        if (count === 0) continue;
        kinds.push({ rule, edge, key, count });
        frontierTotal += count;
      }
    }
  }

  const complete =
    ctx.ready &&
    ctx.notReadyFiles === 0 &&
    frontierTotal === 0 &&
    rows.every((row) => row.freshness === 'fresh');

  const page = pageOf(rows, {
    tool: 'graph_status',
    args: { findings_path: path ?? '', rules: rules.join(',') },
    limit: args.limit ?? FINDINGS_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return { kind: 'refused', code: page.code, message: page.message };
  const stale = page.rows.flatMap((row) =>
    row.freshness === 'fresh' || row.node_ids[0] === undefined ? [] : [row.node_ids[0]],
  );
  return {
    kind: 'answer',
    answer: {
      path,
      rules,
      rules_run: rulesRun,
      complete,
      total: page.total,
      offset: page.offset,
      rows: page.rows,
      frontier: { total: frontierTotal, kinds },
      note: FINDINGS_NOTE,
    },
    stale,
    truncated: page.truncated,
    cursor: page.cursor,
  };
}
