// graph_status's findings (sprint 93c, U11.6.1's MCP part; controller decision 304, Q5 and Q6; C-MCP
// I-34): `cpg analyze`'s findings for a file, a directory or the workspace, paged, each with its file's
// freshness, and with what the rules skipped as the frontier.

import { analyze } from '@cpg/engine';
import type { AnalyzeConfig, AnalyzeResult, AnalyzeRuleId, FindingSeverity } from '@cpg/engine';
import type { GraphPayload, SourceRange } from '@cpg/model';
import type { CursorErrorCode } from './page';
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
] as const satisfies readonly AnalyzeRuleId[];

/** Every AnalyzeRuleId is in FINDING_RULES: a new rule id does not compile until it is listed. */
type MissingRule = Exclude<AnalyzeRuleId, (typeof FINDING_RULES)[number]>;
const ALL_RULES_LISTED: [MissingRule] extends [never] ? true : never = true;
void ALL_RULES_LISTED;

export const FINDINGS_DEFAULT_LIMIT = 50;
export const FINDINGS_MAX_LIMIT = 200;

/** The note every findings answer carries (step 6). */
export const FINDINGS_NOTE =
  "These are cpg analyze's findings for the workspace's config, computed on the graph as it is. The frontier is what the rules skipped because the graph gave them no usable edge or no statement tier (CFG no-tier: a function with no statement tier, such as a nested function or any TypeScript function): it is counted over the whole graph, whatever path filters the rows. complete is true only on a ready graph with no not-ready code file, an empty frontier and every listed file fresh on disk.";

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
export interface FindingRow {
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
}

/** One frontier entry: a rule's skipped count under one edge type and key. */
export interface FindingsSkip {
  readonly rule: AnalyzeRuleId;
  readonly edge: string;
  readonly key: string;
  readonly count: number;
}

export interface FindingsAnswer {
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
  /** freshnessOf(await readDisk(root, file), indexOf(payload).files.get(file)) for one file. */
  readonly freshness: (file: string) => Promise<Freshness>;
}

/**
 * The analyze result of `payload` under `config`, computed once per (payload object, config object)
 * pair and kept while both live: a memory store's generation shares one payload object, so its
 * findings are computed once per generation.
 */
// SEAT: sprint 93c (findingsOf's doc, step 2).
export function analyzed(payload: GraphPayload, config: AnalyzeConfig): AnalyzeResult {
  void analyze;
  void payload;
  void config;
  throw new Error('SEAT: analyzed (sprint 93c)');
}

/**
 * graph_status's findings (controller decision 304; C-MCP I-34). In order:
 * 1. The path: absent, the whole workspace (path null); else workspacePathOf(ctx.root, args.path),
 *    and null is refused `invalid-path`, "not a path inside the workspace: <args.path>" (as
 *    file_outline), before anything else.
 * 2. `analyzed(payload, config)`: `analyze` from @cpg/engine, the function `cpg analyze` runs, on the
 *    config the source loaded, so with the same config the findings are the CLI's, in its order.
 * 3. rules: args.rules (duplicates once), else every rule, in FINDING_RULES order. rules_run: the
 *    chosen rules the result has a `skipped` entry for (the enabled ones), in that order.
 * 4. rows: the result's findings, in its order, whose ruleId is chosen and whose file is the path or
 *    starts with the path and '/' (every finding when the path is null). Each is { id
 *    (`<ruleId>@<nodeIds joined by ','>`), rule (ruleId), severity, message, file, range (the finding's
 *    range object as it is), node_ids (nodeIds), freshness (ctx.freshness(file), asked once per
 *    distinct file, in row order) }.
 * 5. frontier: for each chosen rule in FINDING_RULES order with a skipped entry, each edge type of its
 *    tally in code-unit order, each key of that edge type in code-unit order, one { rule, edge, key,
 *    count } (a count of 0 is never listed); total the sum of the counts. The tally is the whole
 *    graph's, whatever the path.
 * 6. complete: ctx.ready, ctx.notReadyFiles 0, frontier.total 0, and every row's freshness 'fresh'
 *    (all rows, not only the page's). note: FINDINGS_NOTE.
 * 7. The page: pageOf(rows, { tool: 'graph_status', args: { findings_path: the path, or '' when null,
 *    rules: the chosen rules joined by ',' }, limit: args.limit ?? FINDINGS_DEFAULT_LIMIT, cursor:
 *    args.cursor }); a refused cursor is refused with its code and message. The answer is { path,
 *    rules, rules_run, complete, total (every row's count), offset, rows (the page's), frontier, note },
 *    stale node_ids[0] of each page row whose freshness is not 'fresh', in row order, with the page's
 *    truncated and cursor.
 */
// SEAT: sprint 93c.
export function findingsOf(
  payload: GraphPayload,
  config: AnalyzeConfig,
  args: FindingsArgs,
  ctx: FindingsContext,
): Promise<FindingsOutcome> {
  void payload;
  void config;
  void args;
  void ctx;
  return Promise.reject(new Error('SEAT: findingsOf (sprint 93c)'));
}
