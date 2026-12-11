// path_between (U10.1 part 2d, sprint 90k, C-MCP I-33; owner decision 279, controller decisions 280,
// 283, 292 and 293; the reach mode, sprint 90l): the shortest paths between two nodes, or, with no
// `to`, every node reached from one (impact_of_change), over chosen layers of the graph (calls, imports,
// inherits, cfg, cdg, dfg), read from the payload as every other tool reads it, so it answers on
// both stores. A path is only ever made of edges the graph holds, each walked along or against its
// direction by a fixed table; what the search could not follow is counted in a frontier, so "no
// path" is never read as "unreachable".

import type { GraphPayload } from '@cpg/model';
import { callIndexOf, followAliases } from './calls';
import type { CallIndex } from './calls';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import { fileNotReady, indexOf } from './graph-index';
import { pageOf, tokensOf } from './page';
import type { GraphIndex } from './graph-index';
import { freshnessOf, readDisk, workspacePathOf } from './paths';
import { graphUnavailable } from './symbols';

/** The layers, in the order a step's `layer` is chosen when its edge belongs to several. */
export const PATH_LAYERS = ['calls', 'imports', 'inherits', 'cfg', 'cdg', 'dfg'] as const;
type PathLayer = (typeof PATH_LAYERS)[number];

const PATH_DEFAULT_LAYERS: readonly PathLayer[] = ['calls'];
const PATH_DEFAULT_DEPTH = 40;
export const PATH_MAX_DEPTH = 200;
export const PATH_MAX_PATHS = 10;
/** The search stops after this many visited nodes (its frontier counts the `budget` kind). */
export const PATH_MAX_VISITED = 250_000;
/** How many ids a frontier kind samples. */
const PATH_FRONTIER_SAMPLE = 5;
/** The reach mode's default layers (impact: calls and imports) and its page sizes. */
const PATH_REACH_DEFAULT_LAYERS: readonly PathLayer[] = ['calls', 'imports'];
const PATH_REACH_DEFAULT_LIMIT = 50;
export const PATH_REACH_MAX_LIMIT = 200;

export interface PathArgs {
  /** A node id or SYMBOL fqn; exactly one of `from` and `at` (sprint 93c). */
  readonly from?: string | undefined;
  /** A line of a workspace file standing for `from` (sprint 93c, the locator A1 to A6): reach mode only. */
  readonly at?: PathAt | undefined;
  /** Absent: the reach mode (sprint 90l). */
  readonly to?: string | undefined;
  readonly layers?: readonly PathLayer[] | undefined;
  readonly direction?: 'forward' | 'backward' | undefined;
  readonly max_depth?: number | undefined;
  readonly paths?: number | undefined;
  /** The reach mode's page: at most this many rows, and the cursor of the page before. */
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  /**
   * The reach mode's view (I2, decision 359a): 'impact', declarations grouped by file and ranked by
   * hops; 'rows', every node reached (sprint 90l). Absent: reachView's default.
   */
  readonly view?: PathView | undefined;
  /** The impact view only: list declarations at most this many hops away (1 to PATH_MAX_HOPS). */
  readonly max_hops?: number | undefined;
  /** The impact view only: list declarations in this workspace file or under this directory. */
  readonly path?: string | undefined;
}

/** The reach mode's two views (I2). */
export const PATH_VIEWS = ['impact', 'rows'] as const;
type PathView = (typeof PATH_VIEWS)[number];
/** Layers whose dependence is between declarations: the impact view's, and at's scope rule (I2). */
const DECLARATION_LAYERS: ReadonlySet<PathLayer> = new Set(['calls', 'imports', 'inherits']);
/** The impact view's page: at most this many declarations by default, within this token budget. */
const PATH_IMPACT_DEFAULT_LIMIT = 100;
const PATH_IMPACT_BUDGET_TOKENS = 2400;
/** max_hops' upper bound. */
export const PATH_MAX_HOPS = 50;
/** The impact view's frontier samples per kind. */
const IMPACT_FRONTIER_SAMPLE = 3;
/** The impact view's row tuple, in order (V5). */
const IMPACT_COLUMNS = ['hops', 'kind', 'name', 'line', 'via', 'certain'] as const;
/** The language families no IMPORTS, LOADS, CALLS or INHERITS_FROM edge joins (I2, decision 359a). */
const LANGUAGE_FAMILY: Readonly<Record<string, string>> = {
  python: 'python',
  typescript: 'script',
  tsx: 'script',
  javascript: 'script',
};

/** A line, and optionally a column, of a workspace file: both 1-based, as an editor shows them. */
interface PathAt {
  readonly file: string;
  readonly line: number;
  readonly column?: number | undefined;
}

/** Labels that are declarations (graph-index.ts's rule) and statement-tier labels. */
const DECLARATION = ['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER'] as const;
const STATEMENT = ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT'] as const;

/**
 * One row of the step table: an edge of `type` from a node labelled one of `source` to one labelled
 * one of `target`, walked `along` its direction (source to target) or against it (target to
 * source) when the search goes forward. Backward, every row is walked the other way.
 */
interface StepRule {
  readonly layer: PathLayer | 'bridge';
  readonly type: string;
  readonly source: readonly string[];
  readonly target: readonly string[];
  readonly along: boolean;
  /** The reach mode's orientation: as path mode, flipped, or not taken (R0). */
  readonly reach: 'same' | 'flip' | 'none';
}

/**
 * The step table (controller decision 283). Bridge rows apply only when `calls` and a statement
 * layer are both chosen: HAS_CALL with cfg or cdg, HAS_PARAM with dfg (bridgeApplies). The imports
 * layer's IMPORTS_PACKAGE row (schema version 15, ND-17, U8b) goes from an IMPORT to the PACKAGE it
 * imports, a PACKAGE named by its id (its purl) as any node: backward reach from a package is its
 * importers, their modules and what depends on them.
 */
// REAL
const STEP_TABLE: readonly StepRule[] = [
  {
    layer: 'calls',
    type: 'IN_SCOPE',
    source: ['CALL'],
    target: ['METHOD', 'MODULE'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'calls',
    type: 'CALLS',
    source: ['CALL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'calls',
    type: 'ALIAS_OF',
    source: ['SYMBOL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'calls',
    type: 'DEFINES',
    source: DECLARATION,
    target: ['SYMBOL'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'DECLARES',
    source: DECLARATION,
    target: [...DECLARATION, 'IMPORT'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'IMPORTS',
    source: ['IMPORT'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'LOADS',
    source: ['IMPORT'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'IMPORTS_PACKAGE',
    source: ['IMPORT'],
    target: ['PACKAGE'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'ALIAS_OF',
    source: ['SYMBOL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'DEFINES',
    source: DECLARATION,
    target: ['SYMBOL'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'DECLARES',
    source: DECLARATION,
    target: DECLARATION,
    along: false,
    reach: 'none',
  },
  {
    layer: 'inherits',
    type: 'INHERITS_FROM',
    source: ['TYPE_DECL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'inherits',
    type: 'ALIAS_OF',
    source: ['SYMBOL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'inherits',
    type: 'DEFINES',
    source: ['TYPE_DECL'],
    target: ['SYMBOL'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'cfg',
    type: 'CFG',
    source: ['METHOD', ...STATEMENT],
    target: [...STATEMENT, 'METHOD_RETURN'],
    along: true,
    reach: 'same',
  },
  { layer: 'cdg', type: 'CDG', source: STATEMENT, target: STATEMENT, along: true, reach: 'flip' },
  {
    layer: 'dfg',
    type: 'REACHING_DEF',
    source: ['MEMBER', 'PARAM', ...STATEMENT],
    target: ['CALL', 'STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    along: true,
    reach: 'flip',
  },
  {
    layer: 'bridge',
    type: 'HAS_CALL',
    source: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    target: ['CALL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'bridge',
    type: 'HAS_PARAM',
    source: ['METHOD'],
    target: ['PARAM'],
    along: true,
    reach: 'same',
  },
];

/** The answer's notes, each added by the rule beside it (pathBetween's doc, step 7). */
// REAL
export const PATH_NOTES = {
  dfg: "dfg is REACHING_DEF. In Python it is statement-level inside a METHOD with a statement tier: from a parameter, a statement or a body import to each statement that reads the name and each call taking it as a bare argument. Where there is no tier (module and class bodies, a method the tier skips) and in all of TypeScript it is the sparse rule: from a METHOD parameter, or the last module-level MEMBER of a name, to a call argument that names it; TypeScript has statement layers (cfg and cdg) but no statement-level dfg yet. A step marked crossing module-data-flow comes from that module-level rule. With calls, a method reaches each of its parameters (HAS_PARAM), not the one a given argument binds: a path through a callee's parameter does not say the argument flows into it.",
  statements:
    'cfg and cdg exist in a METHOD with a statement tier, in Python and TypeScript, nested functions included; a function written inline in a statement, module and class bodies, a JavaScript function, and a method the tier skips (damaged code) have none, so they have no control flow to follow (frontier kind no-statement-tier).',
  noReturn:
    'A path never comes back from a callee to its call site: the graph holds no return edge, so calls steps only go down a call chain (forward) or up it (backward).',
  shortest:
    'Only shortest paths are returned: a longer path between the same nodes is never listed.',
  packageInit:
    "A Python package's __init__.py runs before any module inside the package is imported, but the graph holds no edge for that (C-RESOLVE INV-30): a module inside a package whose __init__.py this answer reaches can depend on it without being listed.",
  reach:
    'Impact by these layers only: a change can also matter through what the graph does not hold (dynamic calls, reflection, text matches); the frontier counts only what the graph marks as unfollowed.',
} as const;

/** The answer's verdicts (pathBetween's doc, step 6). */
// REAL
export const PATH_VERDICTS = {
  found: 'found',
  frontier: 'no path among the edges the graph holds',
  complete: 'no path in these layers',
  noFrom: 'from is not a node id, SYMBOL fqn or code file the graph holds',
  noTo: 'to is not a node id or SYMBOL fqn the graph holds',
  reachComplete: 'every node these layers reach within max_depth',
  reachLowerBound: 'a lower bound: the frontier counts what the search could not follow',
  reachEmpty: 'complete and empty: these layers reach nothing within max_depth',
  reachIndexing: 'a lower bound: the graph is still indexing, so it may lack edges',
  reachStale: 'a lower bound: the answer holds code that changed on disk since it was indexed',
  severalAtLine:
    'several statements start at this line: ask again with from set to one of located.candidates, or with a column',
  noTier:
    'this line is in code with no statement tier (a function written inline in a statement, a module or class body, a JavaScript function, or a method the tier skips): the graph holds no statement-level flow for it',
} as const;

/**
 * The verdict of a reach answer whose families hold `count` not-ready code FILEs (I2, decision 359a):
 * 'a lower bound: the graph is partly unreadable: <count> code FILE(s) of this answer's languages are
 * not ready (graph_status lists them), so it may lack edges' ("FILE" for 1, "FILEs" otherwise).
 */
// REAL
export function reachUnreadable(count: number): string {
  return `a lower bound: the graph is partly unreadable: ${count} code ${count === 1 ? 'FILE' : 'FILEs'} of this answer's languages are not ready (graph_status lists them), so it may lack edges`;
}

/** invalid-arguments' messages (pathBetween's doc, step 0). */
// REAL
export const PATH_INVALID = {
  pathsInReach:
    'paths applies only with to: without to the answer lists every node reached, paged by limit and cursor',
  pagingInPath: 'limit and cursor apply only without to: an answer with to is not paged',
  cfgInReach:
    'cfg is execution order, not dependence: for impact use cdg and dfg (cfg works with to)',
  fromOrAt: 'give exactly one of from and at',
  atWithTo: 'at applies only without to: it locates the statement the reach mode starts from',
  viewInPath: 'view applies only without to: an answer with to lists paths',
  impactLayers:
    "the impact view takes calls, imports and inherits only: cdg and dfg are statement-level, use view 'rows'",
  impactOnly: "max_hops and path apply only to the impact view (view 'impact')",
} as const;

/**
 * The reach mode's view when `view` is absent (I2): 'impact' when every chosen layer (default
 * PATH_REACH_DEFAULT_LAYERS) is in DECLARATION_LAYERS, else 'rows'.
 */
// REAL
function reachView(args: PathArgs): PathView {
  if (args.view !== undefined) return args.view;
  const chosen = args.layers ?? PATH_REACH_DEFAULT_LAYERS;
  return chosen.every((l) => DECLARATION_LAYERS.has(l)) ? 'impact' : 'rows';
}

/**
 * invalid-arguments' message when `at` names a line, in a function with a statement tier, where no
 * statement starts and that no multi-line statement spans (A4): `<file>:<line>` (and `:<column>` when
 * given) is named, never the enclosing def.
 */
// REAL
export function noStatementAt(file: string, line: number, column: number | undefined): string {
  const where = column === undefined ? `${file}:${line}` : `${file}:${line}:${column}`;
  return `${where} starts no statement the graph holds (a blank line, a comment, a decorator, or a line inside a compound statement's block or header): give the line where a statement starts`;
}

/** invalid-arguments' message when `at` names a line that no declaration of the graph spans (A2). */
// REAL
export function noCodeAt(file: string, line: number): string {
  return `${file}:${line} is in no module, class or function the graph holds: the file is not indexed, failed to parse, or is shorter`;
}

/** The frontier kinds, in the order the answer lists them. */
const FRONTIER_KINDS = [
  'call-no-edge',
  'callee-not-method',
  'import-no-edge',
  'base-no-edge',
  'symbol-no-declaration',
  'alias-ambiguous',
  'no-statement-tier',
  'unattributed-call',
  'unattributed-import',
  'depth-limit',
  'budget',
] as const;

/**
 * path_between's answer (C-MCP I-33), under source.status() read first; one source.read(). A
 * rejected read is `read-failed` with the error's message (String() of a non-Error); a null read is
 * graphUnavailable(state, error), as callers_of's prologue.
 *
 * 0. Arguments, checked after status() and before the read: `paths` given with `to` absent is an
 *    errorEnvelope(state, 'invalid-arguments', PATH_INVALID.pathsInReach); `limit` or `cursor` given
 *    with `to` present is invalid-arguments with PATH_INVALID.pagingInPath. Nothing is read.
 * 1. Endpoints (decision 292, as callers_of's resolveTarget). `from` and `to` are each resolved on
 *    its own. A name that is the id of a payload node (the first in payload order) names that node,
 *    except that a SYMBOL node stands for the declaration it resolves to (callIndexOf's
 *    followAliases, then declarationOf); a name that is no node id but an exact SYMBOL fqn
 *    (symbolByFqn) stands for that SYMBOL's declaration the same way; a SYMBOL that resolves to no
 *    declaration (an external or unresolved name, or an alias with several targets) is answered by
 *    the SYMBOL followAliases ends on; else nothing. With either missing, nothing is
 *    searched: found false,
 *    verdict PATH_VERDICTS.noFrom (checked first) or noTo, paths [], length null, frontier
 *    { total: 0, kinds: [] }, searched { visited: 0, depth: 0, cut: 'none' }.
 * 2. Steps. The layers chosen (default PATH_DEFAULT_LAYERS; duplicates count once) admit their rows
 *    of STEP_TABLE; a bridge row is admitted only when `calls` is chosen with cfg or cdg (HAS_CALL)
 *    or with dfg (HAS_PARAM). From a node X the search may take a payload edge E of row R when E's
 *    type is R's type and, going forward with R.along (or backward with !R.along), E.source is X,
 *    X's label is in R.source and E.target's label is in R.target, the next node being E.target;
 *    going forward with !R.along (or backward with R.along), E.target is X, X's label is in R.target
 *    and E.source's label is in R.source, the next node being E.source. A node's label is its
 *    payload `type`; an edge whose other end is not a payload node is never taken. The step's
 *    `along` is whether it went from E.source to E.target, and its `layer` is the first admitted row
 *    that allows it, in STEP_TABLE order. An edge allowed by two rows is still one step, and an edge
 *    with the same (type, source, target) as an earlier payload edge is no step of its own.
 *    The ALIAS_OF rule, as followAliases: an ALIAS_OF edge is taken only when its source SYMBOL has
 *    exactly one ALIAS_OF target (callIndexOf's aliasOf) and no declaration DEFINES it (declarationOf);
 *    the same test applies to the edge's source going backward.
 * 3. Search. Breadth-first from `from`, depth by depth, each node visited once (at its least
 *    depth). Visit order is the order nodes are first reached: depth d's nodes are expanded in visit
 *    order, each taking its steps in the order below. Expanding a node at depth d takes its steps when d < max_depth (default
 *    PATH_DEFAULT_DEPTH), in order of (edge type, the next node's id, the edge's payload index), each
 *    in code-unit order; every step from depth d to a node at depth d + 1 is kept (the shortest-path
 *    DAG). Once `to` is visited at depth d, the other nodes at depth d - 1 are still expanded but no
 *    node at depth d is (every shortest path into `to` is then known). The search also stops when
 *    nothing is left to expand, or at max_depth. A new node is visited only while fewer than
 *    PATH_MAX_VISITED are; a step that would visit one more stops the search there (cut 'budget':
 *    the nodes visited and not yet expanded stay so; found is still true when `to` was visited). `searched` is { visited (nodes visited, `from` included), depth (the deepest depth
 *    visited), cut: 'budget' when the budget stopped it, else 'depth' when step 5 counts a node as
 *    depth-limit, else 'none' }. `from` equal to `to` is a
 *    path of length 0.
 * 4. Paths. Of the shortest paths from `from` to `to` (every step from depth i to depth i + 1), the
 *    first `paths` (default 1, at most PATH_MAX_PATHS) in order: compared step by step from `from`,
 *    by (edge type, the next node's id, the edge's payload index). Each is { length (its steps),
 *    certain (false when a step's status is 'ambiguous'), nodes (length + 1 of them, from `from` to
 *    `to`), steps }. A node is { id, label, name (data.name when a string, else null), file
 *    (data.file when a string, else null), range (data.range when a string, else null), method }.
 *    `method` is the METHOD the node sits in: the node's own id for a METHOD; for a STATEMENT,
 *    CONTROL_STRUCTURE, RETURN, METHOD_RETURN or IMPORT, the source of the first CONTAINS edge into
 *    it (for an IMPORT with none, the source of the first DECLARES edge into it when that is a
 *    METHOD, else null); for a PARAM, the source of the first HAS_PARAM edge into it; for a CALL,
 *    the target of its first IN_SCOPE edge when that is a METHOD (a lambda's calls are its
 *    METHOD's), else null; else null (a MODULE, TYPE_DECL, MEMBER, SYMBOL).
 *    A step is { type, source (E.source), target (E.target), along, layer, status (E.data.status
 *    when a string, else null), alternatives (for a CALLS step, how many distinct SYMBOL nodes its
 *    CALL's CALLS edges reach; else null), crossing, variables }. variables (sprint 93c, decision 304 Q4): for a
 *    REACHING_DEF step, the distinct string data.variable of every payload REACHING_DEF edge from
 *    E.source to E.target, in payload order (one step may carry several names: the edge list keeps one
 *    edge per (definition, use, variable)); else null. crossing: 'call' for a CALLS step; 'module-data-flow' for
 *    a REACHING_DEF step whose E.source's method is null and E.target's is not, in either direction
 *    (controller decision 283, Q1); else null.
 * 5. Frontier. Every kind but depth-limit and budget is read on every visited node other than `to`
 *    and other than the nodes the budget left unexpanded (those count as budget only), nodes at
 *    max_depth and at `to`'s depth included; each node counted once per kind. By FRONTIER_KINDS
 *    order, only kinds with a count, each { kind, count, sample (the first PATH_FRONTIER_SAMPLE ids,
 *    in visit order) }; total sums the counts.
 *    - call-no-edge (calls chosen): a CALL with no CALLS edge to a SYMBOL node.
 *    - callee-not-method (calls chosen): a TYPE_DECL or MEMBER that DEFINES a SYMBOL some CALLS edge
 *      targets (a constructor call or a callable value: no edge leads on to the code that runs).
 *    - import-no-edge (imports chosen): an IMPORT whose data.target_symbol is a string list with an
 *      entry '' (a site that wrote no IMPORTS edge, C-RESOLVE INV-28), or that has no IMPORTS edge
 *      and a data.resolution_status list.
 *    - base-no-edge (inherits chosen): a TYPE_DECL whose data.base_target_symbol is a string list
 *      with an entry '' (INV-29).
 *    - symbol-no-declaration: a SYMBOL that no DEFINES edge from a declaration reaches and that has
 *      no ALIAS_OF target (an external or unindexed symbol).
 *    - alias-ambiguous: a SYMBOL with two or more ALIAS_OF targets (step 2's rule).
 *    - no-statement-tier (cfg, cdg or dfg chosen; dfg since sprint 93c, decision 304 Q3, amending
 *      decision 283's "never under dfg alone"): code with no statement tier, whose flow the graph
 *      holds only sparsely or not at all. A METHOD with no CONTAINS edge from it counts itself; any
 *      other node whose step-4 method is such a METHOD counts that METHOD (sampled by its id, though
 *      it may not be visited); a MODULE or TYPE_DECL (a module or class body), and a MEMBER, CALL or
 *      IMPORT whose step-4 method is null (module or class body code), counts itself. Each id once.
 *    - depth-limit (R1, controller decision 293): `to` not reached, a node at max_depth with a step,
 *      by step 2's rule in the walk's own layers and direction (ambiguous CALLS and ALIAS_OF
 *      included), to a node the search did not visit at any depth. A step to a visited node can
 *      reach nothing the answer lacks. The node's other kinds are read as for any visited node.
 *    - budget: each node queued and not expanded when the budget stopped the search.
 * 6. Verdict: PATH_VERDICTS.found when a path was found; else frontier when the frontier's total is
 *    above 0; else complete. Never "unreachable".
 * 7. notes, in this order: PATH_NOTES.dfg when dfg is chosen; statements when cfg or cdg is;
 *    noReturn when calls is chosen with cfg, cdg or dfg; shortest when `paths` is above 1.
 * 8. result { from (step 4's node, or null), to (likewise), layers (the chosen ones, in PATH_LAYERS
 *    order), direction (default 'forward'), max_depth, found, verdict, length (the paths' length, or
 *    null), paths, frontier, searched, notes } in pagedEnvelope(state, result, stale, { truncated:
 *    false, cursor: null }, indexOf(payload).notReadyFiles): `stale` is every node on a returned path
 *    whose data.status is a string other than 'ready', or that has a string data.file and is stale
 *    by Declaration.stale's revision rule (no FILE at that path, or its data.revision_id and the
 *    FILE's not both strings and equal); each id once, in path order.
 *
 * The reach mode (sprint 90l, impact_of_change; controller decisions 283, 293, 296, 298, 299): `to`
 * absent. Steps 0 to 3 and 5 as above, with no `to` (nothing stops the search early, and no node is
 * `to`), except where R0 and R3 say otherwise:
 * R0. Dependency directions (decision 296). backward follows only dependents ("what can break if
 *     `from` changes"), forward only dependencies ("what `from` depends on"). Each STEP_TABLE row reads
 *     as "A depends on B" one way: in reach mode a row's step 2 direction is the reach direction for
 *     every row but CDG and REACHING_DEF, whose direction is flipped (forward in reach walks them as
 *     backward in step 2, and backward as forward: the controlled statement depends on its
 *     controller, the use on its definition); imports' DECLARES row from a declaration to a
 *     declaration walked against its edge (90k's "up" row) is not taken at all (a member depends on
 *     neither its container nor its siblings; DECLARES down from a container to what it declares
 *     stays). So backward: DEFINES to the SYMBOL, CALLS against to the call, IN_SCOPE to the method or
 *     module making it, IMPORTS (and IMPORTS_PACKAGE) against to the import, DECLARES against up to the container (from an
 *     IMPORT or a declaration), INHERITS_FROM against to the subclass, HAS_CALL against to the
 *     statement, HAS_PARAM against to the method, CDG and REACHING_DEF along. Bridge admission is step
 *     2's. Path mode keeps STEP_TABLE as it stands.
 *     A chosen `cfg` is refused (decision 298), with step 0's checks before the read:
 *     errorEnvelope(state, 'invalid-arguments', PATH_INVALID.cfgInReach). Execution order is not
 *     dependence.
 * R1. layers default PATH_REACH_DEFAULT_LAYERS; direction default 'backward' (who depends on
 *     `from`); max_depth and the budget as above.
 * R2. rows: every visited node but `from`, in visit order (so by distance, then step 3's order),
 *     each { id, label, name, file, range, method (step 4's node), distance (its depth), via (step
 *     4's step by which the node was first visited), certain }. certain is true when a second search
 *     from `from` with the same layers, direction, max_depth and budget, taking no step whose edge's
 *     data.status is 'ambiguous', also visits the node; else false. So a node reached only through
 *     an ambiguous CALLS edge is never certain.
 * R3. frontier as step 5, and, backward only (decision 299), two kinds read over the whole payload
 *     on nodes the search did not visit (counted and sampled, never rows; samples in payload order):
 *     - unattributed-call (calls chosen): a CALL with no CALLS edge to a SYMBOL node whose
 *       data.callee_name, or the last '.'-separated part of it, equals the data.name of a visited
 *       METHOD, TYPE_DECL or MEMBER (never a MODULE): a call the resolver has not linked that may
 *       call into the answer (A6, method-call resolution, will link many).
 *     - unattributed-import (imports chosen): each site k of an IMPORT (k over data.bound_names when
 *       a string list, else over data.target_module), once, sampled `<IMPORT id>#<k>`, then k order:
 *       when the site is edgeless (data.target_symbol is a list whose entry k is '', or the IMPORT
 *       has no IMPORTS edge and data.resolution_status is a list) and data.target_module[k] is the
 *       data.file of a visited node; or when it is a whole-module site (data.bound_imports[k] is '')
 *       and data.target_module[k] is the data.file of a visited MODULE.
 *     complete is true exactly when the frontier's total is 0, the state is 'ready', no not-ready
 *     code FILE holds a language of the answer's families (LANGUAGE_FAMILY of its visited nodes'
 *     FILEs), no visited node, `from` included, is stale by step 8's rule (decision 298), and at's
 *     file is fresh and ready (I2, decision 359a). verdict, the first cause that applies:
 *     reachLowerBound (a non-empty frontier), reachIndexing (not ready), reachUnreadable(n), reachStale,
 *     else reachEmpty when nothing is listed, else reachComplete (never "unreachable"). With `from`
 *     naming nothing: verdict noFrom, complete false, total 0, rows [], offset 0, frontier
 *     { total: 0, kinds: [] }, searched { visited: 0, depth: 0, cut: 'none' }.
 * R4. notes: step 7's, then PATH_NOTES.packageInit when the direction is backward, imports is chosen
 *     and a visited node (`from` included) is the MODULE of a file named __init__.py (I2, decision 362:
 *     INV-30 writes no edge from a module to a package containing it), then PATH_NOTES.reach.
 * R5. The page: pageOf(rows, { tool: 'path_between', args: { from, layers (the chosen ones in
 *     PATH_LAYERS order, joined by ','), direction, max_depth } (direction and max_depth with their
 *     defaults applied), limit: args.limit ?? PATH_REACH_DEFAULT_LIMIT, cursor: args.cursor }); a
 *     refused cursor is errorEnvelope(state, code, message).
 * R6. result { mode: 'reach', from, layers, direction, max_depth, complete, verdict, total (every
 *     row's count), offset (the page's), rows (the page's), frontier, searched, notes } in
 *     pagedEnvelope(state, result, stale, { truncated, cursor } (the page's),
 *     indexOf(payload).notReadyFiles): `stale` is each page row stale by step 8's rule, in row order.
 *
 * The locator, `at` (sprint 93c, controller decision 304, Q1 and Q7; C-MCP I-33): a line of a file
 * stands for `from`, so an agent asks a flow question where it reads the code.
 * A0. Arguments, after status() and before the read, before step 0's: `from` and `at` both given, or
 *     neither, is invalid-arguments PATH_INVALID.fromOrAt; `at` with `to` is PATH_INVALID.atWithTo.
 *     Then step 0's and R0's checks. The file is workspacePathOf(status.root, at.file) (paths.ts):
 *     null is errorEnvelope(state, 'invalid-path', 'not a path inside the workspace: <at.file>').
 * A1. Ranges. A node's range is its data.range string "<startRow>:<startCol>-<endRow>:<endCol>" (rows
 *     1-based, columns 0-based, the end exclusive; 04-schema range); a node whose data.range does not
 *     parse so is never located. A node spans line L when startRow <= L <= endRow.
 * A2. Scope. The declarations of the file are the METHOD, TYPE_DECL and MODULE nodes whose data.file
 *     is the file and that span at.line, innermost first: by start (row, then column) latest first,
 *     then end (row, then column) earliest first, then id in code-unit order. The scope is the first
 *     of them, except that one whose header holds at.line is skipped while another follows it: its
 *     header is the rows from its startRow to the start row of its data.name_range (A1's form), or its
 *     startRow alone when that does not parse. A def or class line, and a decorator line (a decorated
 *     definition's range starts at its decorator), belongs to the code around the definition, which
 *     runs it (sprint 93c round two; C-MCP I-33). None at all: invalid-arguments
 *     noCodeAt(file, at.line).
 * A3. No tier. A scope that is a TYPE_DECL, a MODULE, or a METHOD with no CONTAINS edge from it holds
 *     no statement tier: no search. complete false, verdict PATH_VERDICTS.noTier, from null, rows [],
 *     total 0, offset 0, frontier { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample:
 *     [the scope's id] }] }, searched { visited: 0, depth: 0, cut: 'none' }.
 * A4. Candidates, in a scope with a tier: its tier nodes (the STATEMENT, CONTROL_STRUCTURE, RETURN and
 *     IMPORT nodes a CONTAINS edge from the scope reaches) whose startRow is at.line; when there are
 *     none, its STATEMENT, RETURN and IMPORT tier nodes with startRow < at.line <= endRow (a statement
 *     written over several lines; never a CONTROL_STRUCTURE, whose range covers its block while it
 *     stands for its header). With at.column, both sets keep only the nodes whose range holds the
 *     position (at.line, at.column - 1): at or after the start, before the end; so "none" is read
 *     after that filter, and a column inside a statement spanning the line picks it though another
 *     starts there. Ordered by start (row, column), then id.
 *     Closures (L6.2b, decisions 312 Q0b, 326e and 326f): a node's closures are its data.closures entries that
 *     parse by A1 (a non-array, or an entry that does not parse, is ignored). Without at.column, a
 *     spanning node (startRow < at.line) is skipped when at.line lies inside one of its closures
 *     (closure.startRow <= at.line <= closure.endRow); the first set is never skipped by line. With
 *     at.column, either set skips a node when the position lies inside one of its closures. Skips come
 *     after the column filter, and the fall back to the spanning set reads the first set after its skips.
 *     When no candidate remains and a node was skipped, or the line (the position with a column) lies
 *     inside a closure of any tier node, a CONTROL_STRUCTURE included, the answer is A3's no-tier answer
 *     with located.closure: the range string of the first such closure (first such node in start row,
 *     column, id order; first such closure in list order). Otherwise:
 *     None: invalid-arguments noStatementAt(file, at.line, at.column).
 * A5. Several candidates: no search. complete false, verdict PATH_VERDICTS.severalAtLine, from null,
 *     the rest as A3's but frontier { total: 0, kinds: [] }. One: it is `from`, and the reach mode
 *     runs from it as R0 to R6 say.
 * A6. The answer is the reach mode's result (R6's keys) with `located` after `from`: { file (the
 *     workspace path), line, column (at.column, or null), scope (A2's id), freshness, candidates (A5's
 *     nodes as step 4's node view, in A4's order, or [] otherwise), and closure only when a closure
 *     answered (A4) }. freshness is freshnessOf(await
 *     readDisk(status.root, file), indexOf(payload).files.get(file)) (I-19), read after the payload.
 *     Q7: when it is not 'fresh', or the file's FILE is not ready (fileNotReady), the graph's lines may
 *     not be the disk's, so the answer is partial: the located node (one candidate), each candidate
 *     (several), or the scope (no tier) is a stale node, first in stale_nodes, before R6's; and a
 *     search's complete is false, its verdict reachStale unless an earlier cause (R3) applies. The page's
 *     args are R5's with `from` replaced by at: `<file>:<line>:<column, or ''>`. A3 and A5 answers are
 *     pagedEnvelope with truncated false and cursor null, and carry the not_ready of R6.
 */
// REAL
export async function pathBetween(source: GraphSource, args: PathArgs): Promise<Envelope> {
  if (args.at !== undefined || args.from === undefined) {
    return reachFrom(source, args);
  }
  if (
    args.to === undefined ||
    args.limit !== undefined ||
    args.cursor !== undefined ||
    args.view !== undefined ||
    args.max_hops !== undefined ||
    args.path !== undefined
  ) {
    return reachFrom(source, args);
  }
  const to = args.to;
  const { state, error, root } = source.status();
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (caught: unknown) {
    return errorEnvelope(
      state,
      'read-failed',
      caught instanceof Error ? caught.message : String(caught),
    );
  }
  if (payload === null) return graphUnavailable(state, error);
  const index = pathIndexOf(payload);
  const calls = callIndexOf(payload);
  const known = indexOf(payload).files;
  const chosen = new Set<PathLayer>(args.layers ?? PATH_DEFAULT_LAYERS);
  const layers = PATH_LAYERS.filter((l) => chosen.has(l));
  const direction = args.direction ?? 'forward';
  const maxDepth = Math.max(0, Math.min(args.max_depth ?? PATH_DEFAULT_DEPTH, PATH_MAX_DEPTH));
  const wanted = Math.max(1, Math.min(args.paths ?? 1, PATH_MAX_PATHS));
  const notes = notesOf(chosen);

  const fromId = endpointOf(index, calls, known, root, args.from ?? '');
  const toId = endpointOf(index, calls, known, root, to);
  const view = (id: string | null): PathNode | null => {
    const node = id === null ? undefined : index.nodes.get(id);
    return node === undefined ? null : nodeView(index, node);
  };
  if (wanted > 1) notes.push(PATH_NOTES.shortest);
  const base = { from: view(fromId), to: view(toId), layers, direction, max_depth: maxDepth };
  const notReady = indexOf(payload).notReadyFiles;
  if (fromId === null || toId === null) {
    const result = {
      ...base,
      found: false,
      verdict: fromId === null ? PATH_VERDICTS.noFrom : PATH_VERDICTS.noTo,
      length: null,
      paths: [],
      frontier: { total: 0, kinds: [] },
      searched: { visited: 0, depth: 0, cut: 'none' },
      notes,
    };
    return pagedEnvelope(state, result, [], { truncated: false, cursor: null }, notReady);
  }

  const rows = admittedRows(chosen, false);
  const stepsFrom = (id: string): Step[] =>
    stepsOf(index, calls, rows, direction === 'forward', false, id);
  const { depth, order, levels, dag, toDepth, budget, expanded } = search(
    stepsFrom,
    [fromId],
    maxDepth,
    toId,
  );
  const budgetLeft = budget ? order.slice(expanded) : [];
  const deepest = levels.reduce((n, l, i) => (l.length > 0 ? i : n), 0);
  const atLimit =
    !budget && toDepth === undefined ? depthLimited(levels, depth, maxDepth, stepsFrom) : [];

  const found = toDepth !== undefined;
  const paths =
    toDepth !== undefined
      ? enumeratePaths(index, levels, dag, depth, fromId, toId, toDepth, wanted)
      : [];
  const frontier = frontierOf(index, calls, chosen, order, budgetLeft, atLimit, [], [], toId);
  const verdict = found
    ? PATH_VERDICTS.found
    : frontier.total > 0
      ? PATH_VERDICTS.frontier
      : PATH_VERDICTS.complete;
  const result = {
    ...base,
    found,
    verdict,
    length: paths[0]?.length ?? null,
    paths,
    frontier,
    searched: {
      visited: order.length,
      depth: deepest,
      cut: budget ? 'budget' : atLimit.length > 0 ? 'depth' : 'none',
    },
    notes,
  };
  const files = indexOf(payload).files;
  const stale = new Set<string>();
  for (const path of paths) {
    for (const n of path.nodes) {
      const node = index.nodes.get(n.id);
      if (node !== undefined && isStale(node, files)) stale.add(n.id);
    }
  }
  return pagedEnvelope(state, result, [...stale], { truncated: false, cursor: null }, notReady);
}

/** The notes both modes start with (step 7, up to noReturn). */
function notesOf(chosen: ReadonlySet<PathLayer>): string[] {
  const notes: string[] = [];
  if (chosen.has('dfg')) notes.push(PATH_NOTES.dfg);
  if (chosen.has('cfg') || chosen.has('cdg')) notes.push(PATH_NOTES.statements);
  if (chosen.has('calls') && (chosen.has('cfg') || chosen.has('cdg') || chosen.has('dfg'))) {
    notes.push(PATH_NOTES.noReturn);
  }
  return notes;
}

/** What one breadth-first search left behind. */
interface Searched {
  readonly depth: Map<string, number>;
  readonly order: string[];
  readonly levels: string[][];
  readonly dag: Map<string, Step[]>;
  readonly via: Map<string, Step>;
  readonly toDepth: number | undefined;
  readonly budget: boolean;
  readonly expanded: number;
}

/** Step 3's search, for both modes; `toId` null stops nothing early, `skip` steps are never taken. */
function search(
  stepsFrom: (id: string) => Step[],
  seeds: readonly string[],
  maxDepth: number,
  toId: string | null,
  skip?: (step: Step) => boolean,
): Searched {
  const depth = new Map<string, number>(seeds.map((id) => [id, 0]));
  const order: string[] = [...seeds];
  const levels: string[][] = [[...seeds]];
  const dag = new Map<string, Step[]>();
  const via = new Map<string, Step>();
  let toDepth: number | undefined = toId !== null && seeds.includes(toId) ? 0 : undefined;
  let budget = false;
  let expanded = 0;
  walk: for (let d = 0; d < maxDepth; d++) {
    const level = levels[d];
    if (level === undefined || level.length === 0 || (toDepth !== undefined && d >= toDepth)) break;
    const nextLevel: string[] = [];
    levels[d + 1] = nextLevel;
    for (const id of level) {
      expanded++;
      const kept: Step[] = [];
      dag.set(id, kept);
      for (const step of stepsFrom(id)) {
        if (skip?.(step) === true) continue;
        let at = depth.get(step.next);
        if (at === undefined) {
          if (order.length >= PATH_MAX_VISITED) {
            budget = true;
            break walk;
          }
          at = d + 1;
          depth.set(step.next, at);
          via.set(step.next, step);
          order.push(step.next);
          nextLevel.push(step.next);
          if (step.next === toId) toDepth = at;
        }
        if (at === d + 1) kept.push(step);
      }
    }
  }
  return { depth, order, levels, dag, via, toDepth, budget, expanded };
}

/** R1: the nodes at max_depth with a step to a node the search did not visit. */
function depthLimited(
  levels: readonly (readonly string[])[],
  depth: ReadonlyMap<string, number>,
  maxDepth: number,
  stepsFrom: (id: string) => Step[],
): string[] {
  return (levels[maxDepth] ?? []).filter((id) => stepsFrom(id).some((s) => !depth.has(s.next)));
}

function isAmbiguous(step: Step): boolean {
  return str(step.ed.data?.['status']) === 'ambiguous';
}

/** The reach mode and step 0's argument checks (pathBetween's doc, step 0 and R1 to R6; V1 to V9). */
// REAL
async function reachFrom(source: GraphSource, args: PathArgs): Promise<Envelope> {
  const status = source.status();
  const { state, error } = status;
  const refuse = (message: string): Envelope => errorEnvelope(state, 'invalid-arguments', message);
  if ((args.from === undefined) === (args.at === undefined)) return refuse(PATH_INVALID.fromOrAt);
  if (args.at !== undefined && args.to !== undefined) return refuse(PATH_INVALID.atWithTo);
  if (args.paths !== undefined && args.to === undefined) return refuse(PATH_INVALID.pathsInReach);
  if (args.to !== undefined && (args.limit !== undefined || args.cursor !== undefined)) {
    return refuse(PATH_INVALID.pagingInPath);
  }
  if (args.to !== undefined && args.view !== undefined) return refuse(PATH_INVALID.viewInPath);
  if (args.to === undefined && args.layers?.includes('cfg') === true) {
    return refuse(PATH_INVALID.cfgInReach);
  }
  const impact = args.to === undefined && reachView(args) === 'impact';
  if ((args.max_hops !== undefined || args.path !== undefined) && !impact) {
    return refuse(PATH_INVALID.impactOnly);
  }
  const statementLayer = args.layers?.some((l) => l === 'cdg' || l === 'dfg') === true;
  if (impact && statementLayer) return refuse(PATH_INVALID.impactLayers);
  const file = args.at === undefined ? null : workspacePathOf(status.root, args.at.file);
  if (args.at !== undefined && file === null) {
    return errorEnvelope(state, 'invalid-path', `not a path inside the workspace: ${args.at.file}`);
  }
  const under = args.path === undefined ? null : workspacePathOf(status.root, args.path);
  if (args.path !== undefined && under === null) {
    return errorEnvelope(state, 'invalid-path', `not a path inside the workspace: ${args.path}`);
  }
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (caught: unknown) {
    return errorEnvelope(
      state,
      'read-failed',
      caught instanceof Error ? caught.message : String(caught),
    );
  }
  if (payload === null) return graphUnavailable(state, error);
  const index = pathIndexOf(payload);
  const calls = callIndexOf(payload);
  const { files } = indexOf(payload);
  const chosen = new Set<PathLayer>(args.layers ?? PATH_REACH_DEFAULT_LAYERS);
  const layers = PATH_LAYERS.filter((l) => chosen.has(l));
  const direction = args.direction ?? 'backward';
  const maxDepth = Math.max(0, Math.min(args.max_depth ?? PATH_DEFAULT_DEPTH, PATH_MAX_DEPTH));
  const notes = [...notesOf(chosen), PATH_NOTES.reach];
  const unreadableOf = (ids: Iterable<string>): number =>
    unreadableIn(files, familiesOf(index, files, ids));
  let fromId: string | null = null;
  let located: LocatedView | null = null;
  let suspect = false;
  if (args.at !== undefined && file !== null) {
    const declarationLevel = !chosen.has('cdg') && !chosen.has('dfg');
    const found = declarationLevel
      ? atScope(index, file, args.at.line)
      : locate(index, file, args.at.line, args.at.column);
    if (found.kind === 'invalid') {
      return errorEnvelope(state, 'invalid-arguments', found.message);
    }
    const entry = files.get(file);
    const freshness = freshnessOf(await readDisk(status.root, file), entry);
    suspect =
      freshness !== 'fresh' ||
      (entry !== undefined &&
        fileNotReady(entry.status, entry.language, entry.syntax_error !== null));
    const candidates =
      found.kind === 'several'
        ? found.ids.flatMap((id) => {
            const node = index.nodes.get(id);
            return node === undefined ? [] : [nodeView(index, node)];
          })
        : [];
    const scopeNode = index.nodes.get(found.scope);
    located = {
      file,
      line: args.at.line,
      column: args.at.column ?? null,
      scope: found.scope,
      freshness,
      candidates,
      ...(found.kind === 'no-tier' && found.closure !== undefined
        ? { closure: found.closure }
        : {}),
      ...(declarationLevel && scopeNode !== undefined
        ? {
            used: {
              id: scopeNode.id,
              label: scopeNode.type,
              name: qualifiedName(index, scopeNode),
              line: parseRange(scopeNode.data?.['range'])?.sr ?? 0,
            },
          }
        : {}),
    };
    if (found.kind !== 'node') {
      const several = found.kind === 'several';
      const result = {
        mode: 'reach',
        from: null,
        located,
        layers,
        direction,
        max_depth: maxDepth,
        complete: false,
        verdict: several ? PATH_VERDICTS.severalAtLine : PATH_VERDICTS.noTier,
        total: 0,
        offset: 0,
        rows: [],
        frontier: several
          ? { total: 0, kinds: [] }
          : { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample: [found.scope] }] },
        searched: { visited: 0, depth: 0, cut: 'none' },
        notes,
      };
      const ids = found.kind === 'several' ? found.ids : [found.scope];
      return pagedEnvelope(
        state,
        result,
        suspect ? ids : [],
        { truncated: false, cursor: null },
        unreadableOf([found.scope]),
      );
    }
    fromId = found.id;
  } else {
    fromId = endpointOf(index, calls, files, status.root, args.from ?? '');
  }
  const fromNode = fromId === null ? undefined : index.nodes.get(fromId);
  if (fromId === null || fromNode === undefined) {
    const empty = { visited: 0, depth: 0, cut: 'none' };
    const frontier = { total: 0, kinds: [] };
    const result = impact
      ? {
          mode: 'impact',
          from: null,
          seeds: { total: 0, kinds: [] },
          layers,
          direction,
          max_depth: maxDepth,
          complete: false,
          verdict: PATH_VERDICTS.noFrom,
          declarations: 0,
          files: 0,
          by_distance: [],
          frontier,
          columns: [...IMPACT_COLUMNS],
          groups: [],
          shown: { declarations: 0, files: 0, offset: 0 },
          cut: null,
          searched: empty,
          notes,
        }
      : {
          mode: 'reach',
          from: null,
          layers,
          direction,
          max_depth: maxDepth,
          complete: false,
          verdict: PATH_VERDICTS.noFrom,
          total: 0,
          offset: 0,
          rows: [],
          frontier,
          searched: empty,
          notes,
        };
    return pagedEnvelope(state, result, [], { truncated: false, cursor: null }, 0);
  }

  const seeds =
    impact && args.at === undefined && fromNode.type === 'MODULE'
      ? [fromId, ...moduleDeclarations(index, fromId)]
      : [fromId];
  const rows = admittedRows(chosen, true);
  const stepsFrom = (id: string): Step[] =>
    stepsOf(index, calls, rows, direction === 'forward', true, id);
  const found = search(stepsFrom, seeds, maxDepth, null);
  const certain = search(stepsFrom, seeds, maxDepth, null, isAmbiguous);
  const budgetLeft = found.budget ? found.order.slice(found.expanded) : [];
  const atLimit = found.budget ? [] : depthLimited(found.levels, found.depth, maxDepth, stepsFrom);
  const backward = direction === 'backward';
  const frontier = frontierOf(
    index,
    calls,
    chosen,
    found.order,
    budgetLeft,
    atLimit,
    backward && chosen.has('calls') ? unattributedCalls(index, payload, found.order) : [],
    backward && chosen.has('imports') ? unattributedImports(index, payload, found.order) : [],
    null,
  );
  const staleOnWay = found.order.some((id) => {
    const node = index.nodes.get(id);
    return node !== undefined && isStale(node, files);
  });
  const unreadable = unreadableOf(found.order);
  const packageGap =
    backward &&
    chosen.has('imports') &&
    found.order.some((id) => isPackageInit(index.nodes.get(id)));
  const answerNotes = packageGap
    ? [...notesOf(chosen), PATH_NOTES.packageInit, PATH_NOTES.reach]
    : notes;
  const deepest = found.levels.reduce((n, l, i) => (l.length > 0 ? i : n), 0);
  const searched = {
    visited: found.order.length,
    depth: deepest,
    cut: found.budget ? 'budget' : atLimit.length > 0 ? 'depth' : 'none',
  };
  const attempt = {
    found,
    frontier,
    unreadable,
    suspect,
    staleOnWay,
    ready: state === 'ready',
    searched,
  };
  const context = {
    args,
    state,
    index,
    files,
    layers,
    direction,
    maxDepth,
    notes: answerNotes,
    fromNode,
  };
  if (impact) {
    const items = impactRowsOf(index, stepsFrom, found, certain.depth, seeds);
    return impactAnswer(context, attempt, items, seeds, located, under);
  }
  const all: ReachRow[] = [];
  for (const id of found.order) {
    const node = index.nodes.get(id);
    const via = found.via.get(id);
    if (id === fromId || node === undefined || via === undefined) continue;
    all.push({
      ...nodeView(index, node),
      distance: found.depth.get(id) ?? 0,
      via: stepView(index, via),
      certain: certain.depth.has(id),
    });
  }
  const page = pageOf(all, {
    tool: 'path_between',
    args: {
      ...(located === null
        ? { from: args.from ?? '' }
        : { at: `${located.file}:${located.line}:${located.column ?? ''}` }),
      layers: layers.join(','),
      direction,
      max_depth: maxDepth,
    },
    limit: args.limit ?? PATH_REACH_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const complete = reachComplete(attempt);
  const result = {
    mode: 'reach',
    from: nodeView(index, fromNode),
    ...(located === null ? {} : { located }),
    layers,
    direction,
    max_depth: maxDepth,
    complete,
    verdict: reachVerdictOf(attempt, all.length === 0),
    total: page.total,
    offset: page.offset,
    rows: page.rows,
    frontier,
    searched,
    notes: answerNotes,
  };
  const stale: string[] = suspect ? [fromId] : [];
  for (const row of page.rows) {
    const node = index.nodes.get(row.id);
    if (node !== undefined && isStale(node, files) && !stale.includes(row.id)) stale.push(row.id);
  }
  return pagedEnvelope(
    state,
    result,
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    unreadable,
  );
}

type FrontierView = ReturnType<typeof frontierOf>;

/** What one reach search found, for the verdict and complete rules both views share. */
interface ReachAttempt {
  readonly found: Searched;
  readonly frontier: FrontierView;
  /** Not-ready code FILEs of the answer's language families. */
  readonly unreadable: number;
  /** At's file is not fresh or not ready. */
  readonly suspect: boolean;
  readonly staleOnWay: boolean;
  readonly ready: boolean;
  readonly searched: { readonly visited: number; readonly depth: number; readonly cut: string };
}

/** `complete` (R3, as I2 reads it): the frontier is empty, ready, readable, and nothing stale. */
function reachComplete(a: ReachAttempt): boolean {
  return a.frontier.total === 0 && a.ready && a.unreadable === 0 && !a.staleOnWay && !a.suspect;
}

/** The verdict: the first cause that applies (I2, decision 359a); `empty` is nothing listed. */
function reachVerdictOf(a: ReachAttempt, empty: boolean): string {
  if (a.frontier.total > 0) return PATH_VERDICTS.reachLowerBound;
  if (!a.ready) return PATH_VERDICTS.reachIndexing;
  if (a.unreadable > 0) return reachUnreadable(a.unreadable);
  if (a.staleOnWay || a.suspect) return PATH_VERDICTS.reachStale;
  return empty ? PATH_VERDICTS.reachEmpty : PATH_VERDICTS.reachComplete;
}

/** The families of the FILEs of `ids`' nodes (LANGUAGE_FAMILY; an unknown language is its own). */
function familiesOf(
  index: PathIndex,
  files: GraphIndex['files'],
  ids: Iterable<string>,
): Set<string> {
  const families = new Set<string>();
  for (const id of ids) {
    const path = str(index.nodes.get(id)?.data?.['file']);
    const language = path === null ? undefined : files.get(path)?.language;
    if (typeof language === 'string') families.add(LANGUAGE_FAMILY[language] ?? language);
  }
  return families;
}

/** How many not-ready code FILEs hold a language of one of `families`. */
function unreadableIn(files: GraphIndex['files'], families: ReadonlySet<string>): number {
  let count = 0;
  for (const entry of files.values()) {
    const { language } = entry;
    if (language === null || !fileNotReady(entry.status, language, entry.syntax_error !== null)) {
      continue;
    }
    if (families.has(LANGUAGE_FAMILY[language] ?? language)) count += 1;
  }
  return count;
}

/** R4: the MODULE of a Python package's __init__.py (decision 362). */
function isPackageInit(node: PayloadNode | undefined): boolean {
  const file = str(node?.data?.['file']);
  return (
    node?.type === 'MODULE' &&
    file !== null &&
    (file === '__init__.py' || file.endsWith('/__init__.py'))
  );
}

/** A2 alone (declaration-level layers): the scope stands for the line; no statement is located. */
function atScope(index: PathIndex, file: string, line: number): Locate {
  const scope = scopeAt(index, file, line);
  return scope === null
    ? { kind: 'invalid', message: noCodeAt(file, line) }
    : { kind: 'node', id: scope, scope };
}

const SEED_LABELS: ReadonlySet<string> = new Set(['TYPE_DECL', 'METHOD', 'MEMBER']);

/** V1: the TYPE_DECL, METHOD and MEMBER nodes of `moduleId`'s file reached down DECLARES, by id. */
function moduleDeclarations(index: PathIndex, moduleId: string): string[] {
  const file = str(index.nodes.get(moduleId)?.data?.['file']);
  const seen = new Set<string>([moduleId]);
  const queue = [moduleId];
  for (const id of queue) {
    for (const ed of index.out.get(id) ?? []) {
      const node = index.nodes.get(ed.target);
      if (ed.type !== 'DECLARES' || node === undefined || seen.has(node.id)) continue;
      if (!SEED_LABELS.has(node.type) || str(node.data?.['file']) !== file) continue;
      seen.add(node.id);
      queue.push(node.id);
    }
  }
  return queue.slice(1).toSorted(cmp);
}

/** V5's name: the declaration's name qualified by its DECLARES parents below the MODULE; a MODULE's is null. */
function qualifiedName(index: PathIndex, node: PayloadNode): string | null {
  const own = str(node.data?.['name']);
  if (own === null || node.type === 'MODULE') return null;
  const file = str(node.data?.['file']);
  const parts = [own];
  const seen = new Set<string>([node.id]);
  let parent = index.declares.get(node.id);
  while (parent !== undefined && !seen.has(parent)) {
    seen.add(parent);
    const up = index.nodes.get(parent);
    if (up === undefined || up.type === 'MODULE' || str(up.data?.['file']) !== file) break;
    const name = str(up.data?.['name']);
    if (name !== null) parts.unshift(name);
    parent = index.declares.get(parent);
  }
  return parts.join('.');
}

/** One row of the impact view's tuple (V5): hops, kind, name, line, via, certain. */
type ImpactTuple = readonly [number, string, string | null, number, string, boolean];

/** A declaration of the impact answer, with the file it is grouped under. */
interface ImpactRow {
  readonly id: string;
  readonly file: string;
  readonly tuple: ImpactTuple;
}

const DECLARATION_LABELS: ReadonlySet<string> = new Set(DECLARATION);
const VIA_KINDS = ['contains', 'inherits', 'import', 'call'] as const;

/** V4's priority of a step: call, import (IMPORTS, LOADS, IMPORTS_PACKAGE), inherits, anything else (contains). */
function viaPriority(type: string): number {
  if (type === 'CALLS') return 3;
  if (type === 'IMPORTS' || type === 'LOADS' || type === 'IMPORTS_PACKAGE') return 2;
  return type === 'INHERITS_FROM' ? 1 : 0;
}

/**
 * V3 and V4: for each visited node, the fewest declarations on a walk of the step rule from a seed
 * (a step onto a declaration costs 1, onto any other node 0) and, at that cost, the highest via
 * priority of the segment since the last declaration. A declaration's priority is its arriving
 * segment's; leaving a declaration starts a new segment.
 */
function hopsOf(
  index: PathIndex,
  stepsFrom: (id: string) => Step[],
  visited: ReadonlyMap<string, number>,
  seeds: readonly string[],
): Map<string, { hops: number; prio: number }> {
  const isDeclaration = (id: string): boolean =>
    DECLARATION_LABELS.has(index.nodes.get(id)?.type ?? '');
  const labels = new Map<string, { hops: number; prio: number }>(
    seeds.map((id) => [id, { hops: 0, prio: 0 }]),
  );
  let level = [...seeds];
  for (let h = 0; level.length > 0; h++) {
    const next = new Set<string>();
    const work = [...level];
    for (let i = 0; i < work.length; i++) {
      const id = work[i] ?? '';
      const base = isDeclaration(id) ? 0 : (labels.get(id)?.prio ?? 0);
      for (const step of stepsFrom(id)) {
        if (!visited.has(step.next)) continue;
        const prio = Math.max(base, viaPriority(step.ed.type));
        const known = labels.get(step.next);
        if (isDeclaration(step.next)) {
          if (known !== undefined && (known.hops <= h || prio <= known.prio)) continue;
          labels.set(step.next, { hops: h + 1, prio });
          next.add(step.next);
        } else {
          if (known !== undefined && (known.hops < h || prio <= known.prio)) continue;
          labels.set(step.next, { hops: h, prio });
          work.push(step.next);
        }
      }
    }
    level = [...next];
  }
  return labels;
}

/** V2: every visited declaration that is not a seed, with its tuple. */
function impactRowsOf(
  index: PathIndex,
  stepsFrom: (id: string) => Step[],
  found: Searched,
  certain: ReadonlyMap<string, number>,
  seeds: readonly string[],
): ImpactRow[] {
  const labels = hopsOf(index, stepsFrom, found.depth, seeds);
  const isSeed = new Set(seeds);
  const items: ImpactRow[] = [];
  for (const id of found.order) {
    const node = index.nodes.get(id);
    const label = labels.get(id);
    if (node === undefined || label === undefined || isSeed.has(id)) continue;
    if (!DECLARATION_LABELS.has(node.type)) continue;
    items.push({
      id,
      file: str(node.data?.['file']) ?? '',
      tuple: [
        label.hops,
        node.type,
        qualifiedName(index, node),
        parseRange(node.data?.['range'])?.sr ?? 0,
        VIA_KINDS[label.prio] ?? 'contains',
        certain.has(id),
      ],
    });
  }
  return items;
}

/** V6's row order: hops, line, name (null first), id. */
function compareImpactRows(a: ImpactRow, b: ImpactRow): number {
  const [, , an, al] = a.tuple;
  const [, , bn, bl] = b.tuple;
  return (
    a.tuple[0] - b.tuple[0] ||
    al - bl ||
    (an === null ? 0 : 1) - (bn === null ? 0 : 1) ||
    cmp(an ?? '', bn ?? '') ||
    cmp(a.id, b.id)
  );
}

/** One file's declarations in the impact view: the header values count these rows. */
interface ImpactGroup {
  readonly file: string;
  readonly declarations: number;
  readonly nearest: number;
  readonly rows: readonly ImpactRow[];
}

/** V6: the rows grouped by file; groups by nearest, then declarations descending, then file. */
function groupImpact(items: readonly ImpactRow[]): ImpactGroup[] {
  const byFile = new Map<string, ImpactRow[]>();
  for (const item of items) push(byFile, item.file, item);
  return [...byFile]
    .map(([file, list]): ImpactGroup => {
      const rows = list.toSorted(compareImpactRows);
      return { file, declarations: rows.length, nearest: rows[0]?.tuple[0] ?? 0, rows };
    })
    .toSorted(
      (a, b) => a.nearest - b.nearest || b.declarations - a.declarations || cmp(a.file, b.file),
    );
}

/** V7: a frontier sample as '<file>:<line> <name>', or the id of a node with no file (or no node). */
function sampleText(index: PathIndex, id: string): string {
  const node = index.nodes.get(id);
  const file = str(node?.data?.['file']);
  if (node === undefined || file === null) return id;
  const name = str(node.data?.['callee_name']) ?? str(node.data?.['name']) ?? node.type;
  return `${file}:${parseRange(node.data?.['range'])?.sr ?? 0} ${name}`;
}

const IMPACT_PAGE_NEXT = 'pass cursor for the next page, or narrow with max_hops or path';
const IMPACT_WIDEN_NEXT = 'raise max_hops or widen path to list what they left out';

/** What the impact view reads from reachFrom: its checked arguments and what it resolved. */
interface ImpactContext {
  readonly args: PathArgs;
  readonly state: SourceStatus['state'];
  readonly index: PathIndex;
  readonly files: GraphIndex['files'];
  readonly layers: readonly PathLayer[];
  readonly direction: string;
  readonly maxDepth: number;
  readonly notes: readonly string[];
  readonly fromNode: PayloadNode;
}

/**
 * The impact view's answer (I2, BMO-218, controller decisions 359 and 359a; C-MCP path_between "Impact
 * view", V1 to V9, and I-36). reachFrom runs the argument checks, payload read, endpoint (a FILE stands
 * for its MODULE) and `at` (with declaration-level layers, its scope, named in located.used), the
 * search and the frontier, shared with the rows view; this builds the result:
 * - V1 seeds: a MODULE target (named, or through its FILE) seeds the MODULE and every TYPE_DECL,
 *   METHOD and MEMBER of its file down DECLARES; any other target, and an `at` that stands for a
 *   MODULE, seeds itself alone. One search from every seed at depth 0 (the rows view's step rule,
 *   max_depth and budget), and the no-ambiguous-step search from the same seeds for `certain`.
 * - V2 rows: each visited MODULE, TYPE_DECL, METHOD or MEMBER that is not a seed, once.
 * - V3 hops: the fewest declarations on any walk by the step rule from a seed, the row included.
 * - V4 via: the last segment's kind, call > import > inherits > contains over the walks giving hops
 *   (an IMPORTS_PACKAGE step is an import, as IMPORTS and LOADS).
 * - V5 the tuple IMPACT_COLUMNS: hops, label, qualified name (null for a MODULE), first line, via,
 *   certain.
 * - V6 groups by file (nearest, then declarations descending, then file); rows by hops, line, name,
 *   id; declarations, files and by_distance are the whole answer's before narrowing.
 * - V7 the reach frontier, IMPACT_FRONTIER_SAMPLE samples a kind as '<file>:<line> <name>'.
 * - V8 max_hops and path narrow; pageOf pages the flattened rows (limit PATH_IMPACT_DEFAULT_LIMIT,
 *   budget PATH_IMPACT_BUDGET_TOKENS, a group's header costed on its first row); regrouped per page.
 * - V9 cut: null exactly when nothing is left on no page up to this one; else remaining, by, next.
 * complete and verdict follow the reach rule as I2 reads it (the answer's language families only).
 */
// REAL
function impactAnswer(
  ctx: ImpactContext,
  attempt: ReachAttempt,
  items: readonly ImpactRow[],
  seeds: readonly string[],
  located: LocatedView | null,
  under: string | null,
): Envelope {
  const { args, index, files } = ctx;
  const { frontier } = attempt;
  const inPath = (file: string): boolean =>
    under === null || file === under || file.startsWith(`${under}/`);
  const maxHops = args.max_hops;
  const kept = groupImpact(
    items.filter((i) => (maxHops === undefined || i.tuple[0] <= maxHops) && inPath(i.file)),
  );
  const flat = kept.flatMap((g) => g.rows);
  const keptIds = new Set(flat.map((i) => i.id));
  const costs = kept.flatMap((g) =>
    g.rows.map(
      (row, i) =>
        tokensOf(row.tuple) +
        (i === 0
          ? tokensOf({ file: g.file, declarations: g.declarations, nearest: g.nearest })
          : 0),
    ),
  );
  const limit = args.limit ?? PATH_IMPACT_DEFAULT_LIMIT;
  const page = pageOf(flat, {
    tool: 'path_between',
    args: {
      ...(located === null
        ? { from: args.from ?? '' }
        : { at: `${located.file}:${located.line}:${located.column ?? ''}` }),
      layers: ctx.layers.join(','),
      direction: ctx.direction,
      max_depth: ctx.maxDepth,
      view: 'impact',
      max_hops: maxHops,
      path: args.path,
    },
    limit,
    budget: PATH_IMPACT_BUDGET_TOKENS,
    cost: (_row, i) => costs[i] ?? 0,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(ctx.state, page.code, page.message);

  const whole = new Map(kept.map((g) => [g.file, g]));
  const groups: { file: string; declarations: number; nearest: number; rows: ImpactTuple[] }[] = [];
  for (const row of page.rows) {
    const last = groups.at(-1);
    if (last?.file === row.file) last.rows.push(row.tuple);
    else {
      const g = whole.get(row.file);
      groups.push({
        file: row.file,
        declarations: g?.declarations ?? 0,
        nearest: g?.nearest ?? 0,
        rows: [row.tuple],
      });
    }
  }
  const byDistance = new Map<number, { declarations: number; files: Set<string> }>();
  for (const item of items) {
    const entry = byDistance.get(item.tuple[0]) ?? { declarations: 0, files: new Set<string>() };
    entry.declarations += 1;
    entry.files.add(item.file);
    byDistance.set(item.tuple[0], entry);
  }

  const taken = page.offset + page.rows.length;
  const later = flat.slice(taken);
  const narrowedOut = items.filter((i) => !keptIds.has(i.id));
  const by: string[] = [];
  if (page.truncated) by.push(page.rows.length === limit ? 'limit' : 'budget');
  if (maxHops !== undefined && items.some((i) => i.tuple[0] > maxHops)) by.push('max_hops');
  if (items.some((i) => !inPath(i.file))) by.push('path');
  const narrowed = narrowedOut.length > 0;
  const remaining = [...later, ...narrowedOut];
  const next = [page.cursor === null ? null : IMPACT_PAGE_NEXT, narrowed ? IMPACT_WIDEN_NEXT : null]
    .filter((text) => text !== null)
    .join('; ');
  const cut =
    remaining.length === 0
      ? null
      : {
          remaining: {
            declarations: remaining.length,
            files: new Set(remaining.map((i) => i.file)).size,
          },
          by,
          next,
        };

  const kinds = ['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER']
    .map((kind) => ({
      kind,
      count: seeds.filter((id) => index.nodes.get(id)?.type === kind).length,
    }))
    .filter((k) => k.count > 0);
  const result = {
    mode: 'impact',
    from: nodeView(index, ctx.fromNode),
    seeds: { total: seeds.length, kinds },
    ...(located === null ? {} : { located }),
    layers: ctx.layers,
    direction: ctx.direction,
    max_depth: ctx.maxDepth,
    complete: reachComplete(attempt),
    verdict: reachVerdictOf(attempt, items.length === 0),
    declarations: items.length,
    files: new Set(items.map((i) => i.file)).size,
    by_distance: [...byDistance]
      .toSorted(([a], [b]) => a - b)
      .map(([hops, v]) => ({ hops, declarations: v.declarations, files: v.files.size })),
    frontier: {
      total: frontier.total,
      kinds: frontier.kinds.map((k) => ({
        ...k,
        sample: k.sample.slice(0, IMPACT_FRONTIER_SAMPLE).map((id) => sampleText(index, id)),
      })),
    },
    columns: [...IMPACT_COLUMNS],
    groups,
    shown: { declarations: page.rows.length, files: groups.length, offset: page.offset },
    cut,
    searched: attempt.searched,
    notes: ctx.notes,
  };
  const stale: string[] = attempt.suspect ? [ctx.fromNode.id] : [];
  for (const row of page.rows) {
    const node = index.nodes.get(row.id);
    if (node !== undefined && isStale(node, files) && !stale.includes(row.id)) stale.push(row.id);
  }
  return pagedEnvelope(
    ctx.state,
    result,
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    attempt.unreadable,
  );
}

/** A6's `located`. */
interface LocatedView {
  readonly file: string;
  readonly line: number;
  readonly column: number | null;
  readonly scope: string;
  readonly freshness: string;
  readonly candidates: readonly PathNode[];
  /** Only on A4's closure answer: the range of the inline function that held the line. */
  readonly closure?: string;
  /** Declaration-level layers only: the declaration the answer is for (I2, Q2). */
  readonly used?: {
    readonly id: string;
    readonly label: string;
    readonly name: string | null;
    readonly line: number;
  };
}

/** One parsed `data.range` (A1): rows 1-based, columns 0-based, the end exclusive. */
interface Rng {
  readonly sr: number;
  readonly sc: number;
  readonly er: number;
  readonly ec: number;
}

const RANGE_PATTERN = /^(\d+):(\d+)-(\d+):(\d+)$/;

function parseRange(value: unknown): Rng | null {
  if (typeof value !== 'string') return null;
  const m = RANGE_PATTERN.exec(value);
  if (m === null) return null;
  return { sr: Number(m[1]), sc: Number(m[2]), er: Number(m[3]), ec: Number(m[4]) };
}

function cmpPos(ar: number, ac: number, br: number, bc: number): number {
  return ar - br || ac - bc;
}

/** The outcome of A2 to A5. */
type Locate =
  | { readonly kind: 'node'; readonly id: string; readonly scope: string }
  | { readonly kind: 'several'; readonly ids: readonly string[]; readonly scope: string }
  | { readonly kind: 'no-tier'; readonly scope: string; readonly closure?: string }
  | { readonly kind: 'invalid'; readonly message: string };

const SCOPE_LABELS: ReadonlySet<string> = new Set(['METHOD', 'TYPE_DECL', 'MODULE']);
const TIER_LABELS: ReadonlySet<string> = new Set(STATEMENT);
const MULTILINE_LABELS: ReadonlySet<string> = new Set(['STATEMENT', 'RETURN', 'IMPORT']);

/** A2: the innermost declaration of `file` spanning `line`, skipping one whose header holds it while another follows. */
function scopeAt(index: PathIndex, file: string, line: number): string | null {
  const spans: { id: string; r: Rng; header: number }[] = [];
  for (const node of index.nodes.values()) {
    if (!SCOPE_LABELS.has(node.type) || str(node.data?.['file']) !== file) continue;
    const r = parseRange(node.data?.['range']);
    if (r === null || r.sr > line || line > r.er) continue;
    const name = parseRange(node.data?.['name_range']);
    spans.push({ id: node.id, r, header: name === null ? r.sr : name.sr });
  }
  const sorted = spans.toSorted(
    (a, b) =>
      cmpPos(b.r.sr, b.r.sc, a.r.sr, a.r.sc) ||
      cmpPos(a.r.er, a.r.ec, b.r.er, b.r.ec) ||
      cmp(a.id, b.id),
  );
  for (const [i, span] of sorted.entries()) {
    const inHeader = span.r.sr <= line && line <= span.header;
    if (inHeader && i < sorted.length - 1) continue;
    return span.id;
  }
  return null;
}

/** A2 to A5: what the line `line` (and `column`, 1-based) of `file` stands for. */
function locate(index: PathIndex, file: string, line: number, column: number | undefined): Locate {
  const scope = scopeAt(index, file, line);
  if (scope === null) return { kind: 'invalid', message: noCodeAt(file, line) };
  const scopeNode = index.nodes.get(scope);
  const outs = index.out.get(scope) ?? [];
  const tier = outs.filter((ed) => ed.type === 'CONTAINS');
  if (scopeNode?.type !== 'METHOD' || tier.length === 0) return { kind: 'no-tier', scope };
  const members: Member[] = [];
  const holders: Member[] = [];
  for (const ed of tier) {
    const node = index.nodes.get(ed.target);
    const r = parseRange(node?.data?.['range']);
    if (node === undefined || r === null || !TIER_LABELS.has(node.type)) continue;
    const closures = closuresOf(node.data?.['closures']);
    const member: Member = { id: node.id, label: node.type, r, closures };
    if (heldBy(member, line, column) !== undefined) holders.push(member);
    if (column !== undefined) {
      const col = column - 1;
      if (cmpPos(r.sr, r.sc, line, col) > 0 || cmpPos(line, col, r.er, r.ec) >= 0) continue;
    }
    members.push(member);
  }
  const byStart = (a: Member, b: Member): number =>
    cmpPos(a.r.sr, a.r.sc, b.r.sr, b.r.sc) || cmp(a.id, b.id);
  const skipped: Member[] = [];
  const kept = (m: Member): boolean => {
    if (heldBy(m, line, column) === undefined) return true;
    skipped.push(m);
    return false;
  };
  let candidates = members.filter((m) => m.r.sr === line && (column === undefined || kept(m)));
  if (candidates.length === 0) {
    candidates = members.filter(
      (m) => MULTILINE_LABELS.has(m.label) && m.r.sr < line && line <= m.r.er && kept(m),
    );
  }
  const ordered = candidates.toSorted(byStart);
  const first = ordered[0];
  if (first === undefined) {
    const holder = [...skipped, ...holders].toSorted(byStart)[0];
    const closure = holder === undefined ? undefined : heldBy(holder, line, column);
    if (closure !== undefined) return { kind: 'no-tier', scope, closure };
    return { kind: 'invalid', message: noStatementAt(file, line, column) };
  }
  if (ordered.length === 1) return { kind: 'node', id: first.id, scope };
  return { kind: 'several', ids: ordered.map((m) => m.id), scope };
}

/** A tier node of a METHOD with its range and its parsed closures (A4). */
interface Member {
  readonly id: string;
  readonly label: string;
  readonly r: Rng;
  readonly closures: readonly { readonly text: string; readonly r: Rng }[];
}

/** A4: the entries of a node's data.closures that parse by A1 (anything else is ignored). */
function closuresOf(value: unknown): Member['closures'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((text: unknown) => {
    const r = parseRange(text);
    return typeof text === 'string' && r !== null ? [{ text, r }] : [];
  });
}

/**
 * A4: the range string of the member's first closure holding the line (by rows, `startRow <= line <=
 * endRow`) or, with a column, the position (line, column - 1) (at or after the start, before the end).
 */
function heldBy(m: Member, line: number, column: number | undefined): string | undefined {
  const col = (column ?? 1) - 1;
  return m.closures.find((c) =>
    column === undefined
      ? c.r.sr <= line && line <= c.r.er
      : cmpPos(c.r.sr, c.r.sc, line, col) <= 0 && cmpPos(line, col, c.r.er, c.r.ec) < 0,
  )?.text;
}

interface ReachRow extends PathNode {
  readonly distance: number;
  readonly via: PathStep;
  readonly certain: boolean;
}

type PayloadNode = GraphPayload['nodes'][number];

/** One payload edge with its payload index (an edge repeating an earlier type/source/target is dropped). */
interface Ed {
  readonly index: number;
  readonly type: string;
  readonly source: string;
  readonly target: string;
  readonly data: Readonly<Record<string, unknown>> | undefined;
}

/** The per-payload search index: nodes by id, deduplicated edges by end, and the first-edge lookups. */
interface PathIndex {
  readonly nodes: ReadonlyMap<string, PayloadNode>;
  readonly out: ReadonlyMap<string, readonly Ed[]>;
  readonly inn: ReadonlyMap<string, readonly Ed[]>;
  /** Target to the source of its first CONTAINS / HAS_PARAM / DECLARES edge; source to first IN_SCOPE target. */
  readonly contains: ReadonlyMap<string, string>;
  readonly hasParam: ReadonlyMap<string, string>;
  readonly declares: ReadonlyMap<string, string>;
  readonly scope: ReadonlyMap<string, string>;
  /** Every id some CALLS edge targets. */
  readonly callTargets: ReadonlySet<string>;
  /** `${source}\0${target}` to the distinct string data.variable of every payload REACHING_DEF edge there. */
  readonly variables: ReadonlyMap<string, readonly string[]>;
}

const PATH_INDEXES = new WeakMap<GraphPayload, PathIndex>();

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The search index of `payload`, built once per payload object. */
function pathIndexOf(payload: GraphPayload): PathIndex {
  const cached = PATH_INDEXES.get(payload);
  if (cached !== undefined) return cached;
  const nodes = new Map<string, PayloadNode>();
  for (const n of payload.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
  const out = new Map<string, Ed[]>();
  const inn = new Map<string, Ed[]>();
  const contains = new Map<string, string>();
  const hasParam = new Map<string, string>();
  const declares = new Map<string, string>();
  const scope = new Map<string, string>();
  const callTargets = new Set<string>();
  const variables = new Map<string, string[]>();
  const seen = new Set<string>();
  payload.edges.forEach((e, index) => {
    if (e.type === undefined) return;
    if (e.type === 'REACHING_DEF') {
      const variable = e.data?.['variable'];
      if (typeof variable === 'string') {
        const key = `${e.source}\u0000${e.target}`;
        const names = variables.get(key);
        if (names === undefined) variables.set(key, [variable]);
        else if (!names.includes(variable)) names.push(variable);
      }
    }
    const key = `${e.type}\u0000${e.source}\u0000${e.target}`;
    if (seen.has(key)) return;
    seen.add(key);
    const ed: Ed = { index, type: e.type, source: e.source, target: e.target, data: e.data };
    push(out, e.source, ed);
    push(inn, e.target, ed);
    if (e.type === 'CONTAINS' && !contains.has(e.target)) contains.set(e.target, e.source);
    else if (e.type === 'HAS_PARAM' && !hasParam.has(e.target)) hasParam.set(e.target, e.source);
    else if (e.type === 'DECLARES' && !declares.has(e.target)) declares.set(e.target, e.source);
    else if (e.type === 'IN_SCOPE' && !scope.has(e.source)) scope.set(e.source, e.target);
    else if (e.type === 'CALLS') callTargets.add(e.target);
  });
  const built: PathIndex = {
    nodes,
    out,
    inn,
    contains,
    hasParam,
    declares,
    scope,
    callTargets,
    variables,
  };
  PATH_INDEXES.set(payload, built);
  return built;
}

/** The id of the MODULE whose file is `path`, or null. */
function moduleOfFile(index: PathIndex, path: string | null): string | null {
  for (const node of index.nodes.values()) {
    if (node.type === 'MODULE' && path !== null && str(node.data?.['file']) === path)
      return node.id;
  }
  return null;
}

/**
 * The node an endpoint names (step 1; I2): an exact node id (a FILE stands for the MODULE of its
 * path), else an exact SYMBOL fqn, else a workspace path of a FILE the graph holds (its MODULE), or null.
 */
function endpointOf(
  index: PathIndex,
  calls: CallIndex,
  files: GraphIndex['files'],
  root: string,
  name: string,
): string | null {
  const node = index.nodes.get(name);
  if (node?.type === 'FILE') return moduleOfFile(index, str(node.data?.['path']));
  if (node !== undefined && node.type !== 'SYMBOL') return name;
  const named = node === undefined ? calls.symbolByFqn.get(name) : name;
  if (named === undefined) {
    const path = workspacePathOf(root, name);
    return path !== null && files.has(path) ? moduleOfFile(index, path) : null;
  }
  const symbol = followAliases(calls, named);
  const declaration = calls.declarationOf.get(symbol);
  const id = declaration !== undefined && index.nodes.has(declaration) ? declaration : symbol;
  return index.nodes.has(id) ? id : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** A node as a path lists it (step 4). */
interface PathNode {
  readonly id: string;
  readonly label: string;
  readonly name: string | null;
  readonly file: string | null;
  readonly range: string | null;
  readonly method: string | null;
}

/** The METHOD `node` sits in (step 4), or null. */
function methodOf(index: PathIndex, node: PayloadNode): string | null {
  switch (node.type) {
    case 'METHOD':
      return node.id;
    case 'STATEMENT':
    case 'CONTROL_STRUCTURE':
    case 'RETURN':
    case 'METHOD_RETURN':
      return index.contains.get(node.id) ?? null;
    case 'IMPORT': {
      const contained = index.contains.get(node.id);
      if (contained !== undefined) return contained;
      const declarer = index.declares.get(node.id);
      return declarer !== undefined && index.nodes.get(declarer)?.type === 'METHOD'
        ? declarer
        : null;
    }
    case 'PARAM':
      return index.hasParam.get(node.id) ?? null;
    case 'CALL': {
      const target = index.scope.get(node.id);
      return target !== undefined && index.nodes.get(target)?.type === 'METHOD' ? target : null;
    }
    default:
      return null;
  }
}

function nodeView(index: PathIndex, node: PayloadNode): PathNode {
  const data = node.data ?? {};
  return {
    id: node.id,
    label: node.type,
    name: str(data['name']),
    file: str(data['file']),
    range: str(data['range']),
    method: methodOf(index, node),
  };
}

/** Declaration.stale's rule, for a node of a returned path (step 8). */
function isStale(node: PayloadNode, files: GraphIndex['files']): boolean {
  const data = node.data ?? {};
  const status = str(data['status']);
  if (status !== null && status !== 'ready') return true;
  const file = str(data['file']);
  if (file === null) return false;
  const entry = files.get(file);
  const revision = str(data['revision_id']);
  return (
    entry === undefined ||
    revision === null ||
    entry.revision_id === null ||
    revision !== entry.revision_id
  );
}

/** The step-table rows the chosen layers admit, by edge type, in STEP_TABLE order. */
function admittedRows(
  chosen: ReadonlySet<PathLayer>,
  reach: boolean,
): ReadonlyMap<string, readonly StepRule[]> {
  const calls = chosen.has('calls');
  const hasCall = calls && (chosen.has('cfg') || chosen.has('cdg'));
  const hasParam = calls && chosen.has('dfg');
  const byType = new Map<string, StepRule[]>();
  for (const row of STEP_TABLE) {
    const admitted =
      row.layer === 'bridge'
        ? row.type === 'HAS_CALL'
          ? hasCall
          : hasParam
        : chosen.has(row.layer);
    if (admitted && !(reach && row.reach === 'none')) push(byType, row.type, row);
  }
  return byType;
}

/** One step of the search: the edge, the node it reaches, whether it went source to target. */
interface Step {
  readonly ed: Ed;
  readonly next: string;
  readonly along: boolean;
  readonly layer: PathLayer | 'bridge';
}

/** The steps from node `id` (step 2), in order of (edge type, next id, payload index). */
function stepsOf(
  index: PathIndex,
  calls: CallIndex,
  rows: ReadonlyMap<string, readonly StepRule[]>,
  forward: boolean,
  reach: boolean,
  id: string,
): Step[] {
  const here = index.nodes.get(id)?.type;
  if (here === undefined) return [];
  const steps: Step[] = [];
  const taken = new Set<Ed>();
  const aliasOk = (ed: Ed): boolean =>
    ed.type !== 'ALIAS_OF' ||
    ((calls.aliasOf.get(ed.source)?.length ?? 0) === 1 && !calls.declarationOf.has(ed.source));
  const consider = (ed: Ed, isOut: boolean): void => {
    const list = rows.get(ed.type);
    if (list === undefined || taken.has(ed)) return;
    const next = isOut ? ed.target : ed.source;
    const other = index.nodes.get(next)?.type;
    if (other === undefined || !aliasOk(ed)) return;
    for (const row of list) {
      // Going forward with row.along (or backward against it) the step leaves E.source.
      const rowForward = reach && row.reach === 'flip' ? !forward : forward;
      if ((rowForward ? row.along : !row.along) !== isOut) continue;
      const mine = isOut ? row.source : row.target;
      const theirs = isOut ? row.target : row.source;
      if (!mine.includes(here) || !theirs.includes(other)) continue;
      taken.add(ed);
      steps.push({ ed, next, along: isOut, layer: row.layer });
      return;
    }
  };
  for (const ed of index.out.get(id) ?? []) consider(ed, true);
  for (const ed of index.inn.get(id) ?? []) consider(ed, false);
  return steps.toSorted(
    (a, b) => cmp(a.ed.type, b.ed.type) || cmp(a.next, b.next) || cmp(a.ed.index, b.ed.index),
  );
}

function cmp(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A returned step (step 4). */
interface PathStep {
  readonly type: string;
  readonly source: string;
  readonly target: string;
  readonly along: boolean;
  readonly layer: string;
  readonly status: string | null;
  readonly alternatives: number | null;
  readonly crossing: string | null;
  readonly variables: readonly string[] | null;
}

interface FoundPath {
  readonly length: number;
  readonly certain: boolean;
  readonly nodes: readonly PathNode[];
  readonly steps: readonly PathStep[];
}

function stepView(index: PathIndex, step: Step): PathStep {
  const { ed } = step;
  let alternatives: number | null = null;
  let crossing: string | null = null;
  let variables: readonly string[] | null = null;
  if (ed.type === 'CALLS') {
    const symbols = new Set<string>();
    for (const o of index.out.get(ed.source) ?? []) {
      if (o.type === 'CALLS' && index.nodes.get(o.target)?.type === 'SYMBOL') symbols.add(o.target);
    }
    alternatives = symbols.size;
    crossing = 'call';
  } else if (ed.type === 'REACHING_DEF') {
    variables = index.variables.get(`${ed.source}\u0000${ed.target}`) ?? [];
    const s = index.nodes.get(ed.source);
    const t = index.nodes.get(ed.target);
    if (s !== undefined && t !== undefined) {
      if (methodOf(index, s) === null && methodOf(index, t) !== null) crossing = 'module-data-flow';
    }
  }
  return {
    type: ed.type,
    source: ed.source,
    target: ed.target,
    along: step.along,
    layer: step.layer,
    status: str(ed.data?.['status']),
    alternatives,
    crossing,
    variables,
  };
}

/** The first `wanted` shortest paths (step 4), depth-first over the shortest-path DAG in step order. */
function enumeratePaths(
  index: PathIndex,
  levels: readonly (readonly string[])[],
  dag: ReadonlyMap<string, readonly Step[]>,
  depth: ReadonlyMap<string, number>,
  fromId: string,
  toId: string,
  toDepth: number,
  wanted: number,
): FoundPath[] {
  const reaches = new Set<string>([toId]);
  for (let d = toDepth - 1; d >= 0; d--) {
    for (const id of levels[d] ?? []) {
      if ((dag.get(id) ?? []).some((s) => depth.get(s.next) === d + 1 && reaches.has(s.next))) {
        reaches.add(id);
      }
    }
  }
  const found: FoundPath[] = [];
  const chain: Step[] = [];
  const walk = (id: string): void => {
    if (found.length >= wanted) return;
    if (id === toId && chain.length === toDepth) {
      found.push(pathOf(index, fromId, chain));
      return;
    }
    for (const step of dag.get(id) ?? []) {
      if (!reaches.has(step.next)) continue;
      chain.push(step);
      walk(step.next);
      chain.pop();
      if (found.length >= wanted) return;
    }
  };
  walk(fromId);
  return found;
}

function pathOf(index: PathIndex, fromId: string, chain: readonly Step[]): FoundPath {
  const ids = [fromId, ...chain.map((s) => s.next)];
  const nodes = ids.map((id) => {
    const node = index.nodes.get(id);
    if (node === undefined) throw new Error(`path node ${id} is not in the payload`);
    return nodeView(index, node);
  });
  const steps = chain.map((s) => stepView(index, s));
  return {
    length: steps.length,
    certain: steps.every((s) => s.status !== 'ambiguous'),
    nodes,
    steps,
  };
}

/** R3's unattributed-call: unvisited CALLs with no CALLS edge to a SYMBOL, named like a visited declaration. */
function unattributedCalls(
  index: PathIndex,
  payload: GraphPayload,
  order: readonly string[],
): string[] {
  const names = new Set<string>();
  for (const id of order) {
    const node = index.nodes.get(id);
    if (node?.type !== 'METHOD' && node?.type !== 'TYPE_DECL' && node?.type !== 'MEMBER') continue;
    const name = str(node.data?.['name']);
    if (name !== null) names.add(name);
  }
  const visited = new Set(order);
  const hits: string[] = [];
  for (const node of payload.nodes) {
    if (node.type !== 'CALL' || visited.has(node.id) || hits.includes(node.id)) continue;
    const callee = str(node.data?.['callee_name']);
    if (callee === null) continue;
    const linked = (index.out.get(node.id) ?? []).some(
      (e) => e.type === 'CALLS' && index.nodes.get(e.target)?.type === 'SYMBOL',
    );
    if (linked) continue;
    if (names.has(callee) || names.has(callee.slice(callee.lastIndexOf('.') + 1))) {
      hits.push(node.id);
    }
  }
  return hits;
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
    ? value.filter((v) => typeof v === 'string')
    : null;
}

/** R3's unattributed-import: the sites (`<IMPORT id>#<k>`) of unvisited IMPORTs that land in visited files. */
function unattributedImports(
  index: PathIndex,
  payload: GraphPayload,
  order: readonly string[],
): string[] {
  const visited = new Set(order);
  const files = new Set<string>();
  const moduleFiles = new Set<string>();
  for (const id of order) {
    const node = index.nodes.get(id);
    const file = str(node?.data?.['file']);
    if (node === undefined || file === null) continue;
    files.add(file);
    if (node.type === 'MODULE') moduleFiles.add(file);
  }
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const node of payload.nodes) {
    if (node.type !== 'IMPORT' || visited.has(node.id) || seen.has(node.id)) continue;
    seen.add(node.id);
    const data = node.data ?? {};
    const modules = stringList(data['target_module']);
    if (modules === null) continue;
    const bound = stringList(data['bound_names']);
    const sites = bound !== null ? bound.length : modules.length;
    const symbols = stringList(data['target_symbol']);
    const bareImports = stringList(data['bound_imports']);
    const noEdge =
      !(index.out.get(node.id) ?? []).some((e) => e.type === 'IMPORTS') &&
      Array.isArray(data['resolution_status']);
    for (let k = 0; k < sites; k++) {
      const module = modules[k];
      if (module === undefined) continue;
      const edgeless = symbols !== null ? symbols[k] === '' || noEdge : noEdge;
      if ((edgeless && files.has(module)) || (bareImports?.[k] === '' && moduleFiles.has(module))) {
        hits.push(`${node.id}#${k}`);
      }
    }
  }
  return hits;
}

/** The frontier (step 5). */
function frontierOf(
  index: PathIndex,
  calls: CallIndex,
  chosen: ReadonlySet<PathLayer>,
  order: readonly string[],
  budgetLeft: readonly string[],
  atLimit: readonly string[],
  unattributedCall: readonly string[],
  unattributedImport: readonly string[],
  toId: string | null,
): { total: number; kinds: { kind: string; count: number; sample: string[] }[] } {
  const hits = new Map<string, string[]>();
  const hit = (kind: string, id: string): void => push(hits, kind, id);
  const left = new Set(budgetLeft);
  const statements = chosen.has('cfg') || chosen.has('cdg') || chosen.has('dfg');
  const tierless = new Set<string>();
  for (const id of order) {
    if (id === toId || left.has(id)) continue;
    const node = index.nodes.get(id);
    if (node === undefined) continue;
    const data = node.data ?? {};
    const outs = index.out.get(id) ?? [];
    switch (node.type) {
      case 'CALL':
        if (
          chosen.has('calls') &&
          !outs.some((e) => e.type === 'CALLS' && index.nodes.get(e.target)?.type === 'SYMBOL')
        ) {
          hit('call-no-edge', id);
        }
        break;
      case 'TYPE_DECL':
      case 'MEMBER':
        if (
          chosen.has('calls') &&
          outs.some((e) => e.type === 'DEFINES' && index.callTargets.has(e.target))
        ) {
          hit('callee-not-method', id);
        }
        if (node.type === 'TYPE_DECL' && chosen.has('inherits')) {
          const bases = data['base_target_symbol'];
          if (Array.isArray(bases) && bases.includes('')) hit('base-no-edge', id);
        }
        break;
      case 'IMPORT':
        if (chosen.has('imports')) {
          const targets: unknown = data['target_symbol'];
          if (
            (Array.isArray(targets) && targets.includes('')) ||
            (!outs.some((e) => e.type === 'IMPORTS') && Array.isArray(data['resolution_status']))
          ) {
            hit('import-no-edge', id);
          }
        }
        break;
      case 'SYMBOL': {
        const aliases = calls.aliasOf.get(id)?.length ?? 0;
        if (!calls.declarationOf.has(id) && aliases === 0) hit('symbol-no-declaration', id);
        if (aliases >= 2) hit('alias-ambiguous', id);
        break;
      }
      default:
        break;
    }
    if (statements) {
      const method = methodOf(index, node);
      let counted: string | null = null;
      if (method === null) {
        if (['MODULE', 'TYPE_DECL', 'MEMBER', 'CALL', 'IMPORT'].includes(node.type)) counted = id;
      } else if (
        index.nodes.get(method)?.type === 'METHOD' &&
        !(index.out.get(method) ?? []).some((e) => e.type === 'CONTAINS')
      ) {
        counted = method;
      }
      if (counted !== null && !tierless.has(counted)) {
        tierless.add(counted);
        hit('no-statement-tier', counted);
      }
    }
  }
  for (const id of unattributedCall) hit('unattributed-call', id);
  for (const id of unattributedImport) hit('unattributed-import', id);
  for (const id of atLimit) hit('depth-limit', id);
  for (const id of budgetLeft) hit('budget', id);
  const kinds = FRONTIER_KINDS.flatMap((kind) => {
    const ids = hits.get(kind);
    return ids === undefined
      ? []
      : [{ kind, count: ids.length, sample: ids.slice(0, PATH_FRONTIER_SAMPLE) }];
  });
  return { total: kinds.reduce((n, k) => n + k.count, 0), kinds };
}

/**
 * The tool's description: the layers and what each walks, the endpoints, the answer's shape, the
 * accuracy rules (ambiguous edges, the frontier, the verdicts), and what the graph does not write yet.
 */
// REAL
export function pathBetweenDescription(): string {
  return [
    'The shortest paths between two nodes over the layers you choose, made only of edges the graph holds. from and to are a node id (a declaration from find_symbol or file_outline, a call, an import, a parameter, a statement) or an exact SYMBOL fqn.',
    'layers (default calls): calls (a body to its call sites IN_SCOPE, CALLS to the SYMBOL, DEFINES back to the declaration), imports (a declaration DECLARES an IMPORT, IMPORTS to the SYMBOL or LOADS to each module file it loads, DEFINES back, and DECLARES up to the enclosing declaration or down to a nested one), inherits (INHERITS_FROM to the SYMBOL, DEFINES back to the base), cfg (CFG), cdg (CDG) and dfg (REACHING_DEF). With calls and a statement layer, a statement reaches its calls (HAS_CALL) and a method its parameters (HAS_PARAM), so a path enters a callee through a calls step: crossing call. A dfg step from a module-level binding into a method is crossing module-data-flow. ALIAS_OF is followed as a re-export, though the graph does not write ALIAS_OF yet (the resolver follows re-exports itself).',
    'direction backward walks every step the other way (who reaches to). max_depth counts edges (default 40, at most 200); paths asks for up to 10 shortest paths, in a fixed order.',
    "An ambiguous call is several possible targets, never one chosen: each is followed, its step says status ambiguous and alternatives, and its path certain false. frontier counts and samples what the search could not follow: calls with no edge, import sites and bases with no edge, symbols no declaration defines, ambiguous aliases, calls to a class or a value (no edge to the code that runs), methods with no statement tier, the depth limit (a node at max_depth with a step to a node not visited) and the search budget. With no path the verdict is 'no path among the edges the graph holds' while the frontier is non-empty, else 'no path in these layers': never unreachable.",
    'Each path lists its nodes (id, label, name, file, range, the method it sits in) and its steps (edge type, source, target, whether walked along the edge, layer, status). notes in the answer say what a layer cannot show: dfg is statement-level in Python functions with a statement tier, nested ones included, and sparse elsewhere (TypeScript, module and class bodies), and cfg and cdg exist in Python and TypeScript functions with a statement tier, nested ones included (not in inline functions or JavaScript).',
    "Without to, the reach mode answers impact: what the walk reaches from from, by default backward over calls and imports. By default (calls, imports and inherits only) it is the impact view: the declarations (modules, classes, functions, members) that depend on from, grouped by file and ranked by hops (the declarations on the way, a direct caller or importer is 1), each a row [hops, kind, name, line, via, certain] under columns, with declarations, files and by_distance for the whole answer, the frontier, and a cut that says what the page left out. A file target (a path or a FILE id) stands for its module and seeds every declaration in the file. max_hops and path narrow the view to nearer declarations or one file or directory; limit (default 100) and cursor page it. view 'rows' returns the full answer instead, every node reached with its distance, via and certain, paged by limit (default 50, at most 200) and cursor; it is the default when cdg or dfg is chosen. It follows dependencies only: backward is what depends on from (callers, importers, the module or method that declares or contains it, subclasses, the statements a definition reaches or a condition controls), forward is what from depends on; it never walks from a member to its siblings. cfg is refused there (execution order is not dependence; use cdg and dfg), and works with to. complete is true only when the frontier is empty and the graph is ready, readable in the languages the answer holds, with no stale code on the way: the verdict names the first cause otherwise ('a lower bound: the frontier counts what the search could not follow', still indexing, partly unreadable, or code changed on disk), else 'every node these layers reach within max_depth' or 'complete and empty'. Backward, the frontier also counts calls and import sites the resolver has not linked that could depend on what was reached (unattributed-call, unattributed-import). paths, and view, max_hops and path, apply only without to (view only in the reach mode; max_hops and path only in the impact view; else invalid-arguments).",
    'Flow questions at a line: instead of from, pass at { file, line, column? } (without to) and the reach mode starts from the statement that line starts. With max_depth 1: what reaches this use is layers [dfg] direction forward; what this definition reaches is [dfg] backward; what controls this statement is [cdg] forward; what this statement controls is [cdg] backward (reach follows dependencies, so forward is what the statement depends on). Each dfg step names its variables. The answer adds located (file, line, column, scope: the function, class or module holding the line, freshness of the file on disk, candidates). Several statements on the line: no search, located.candidates lists them; ask again with from or a column. A line in code with no statement tier (a line inside a function written inline in a statement, a module or class body, a JavaScript function): no search, complete false and frontier no-statement-tier, never an empty complete answer. A line where no statement starts (blank, comment, decorator, inside a block) is invalid-arguments. A def or decorator line belongs to the code around the definition. A file changed on disk since it was indexed makes the answer partial and never complete. Under dfg, cfg or cdg, any code with no statement tier the walk touches is counted as no-statement-tier. With calls, imports or inherits only, at stands for the declaration around the line (a function, class or module) and located.used names it: there is no statement to locate, so no no-tier or several answer.',
  ].join(' ');
}
