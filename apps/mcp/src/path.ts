// path_between (U10.1 part 2d, sprint 90k, C-MCP I-33; owner decision 279, controller decisions 280 and
// 283): the shortest paths between two nodes over chosen layers of the graph (calls, imports,
// inherits, cfg, cdg, dfg), read from the payload as every other tool reads it, so it answers on
// both stores. A path is only ever made of edges the graph holds, each walked along or against its
// direction by a fixed table; what the search could not follow is counted in a frontier, so "no
// path" is never read as "unreachable".

import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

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

export interface PathArgs {
  readonly from: string;
  readonly to: string;
  readonly layers?: readonly PathLayer[] | undefined;
  readonly direction?: 'forward' | 'backward' | undefined;
  readonly max_depth?: number | undefined;
  readonly paths?: number | undefined;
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
}

/**
 * The step table (controller decision 283). Bridge rows apply only when `calls` and a statement
 * layer are both chosen: HAS_CALL with cfg or cdg, HAS_PARAM with dfg (bridgeApplies).
 */
// REAL
const STEP_TABLE: readonly StepRule[] = [
  {
    layer: 'calls',
    type: 'IN_SCOPE',
    source: ['CALL'],
    target: ['METHOD', 'MODULE'],
    along: false,
  },
  { layer: 'calls', type: 'CALLS', source: ['CALL'], target: ['SYMBOL'], along: true },
  { layer: 'calls', type: 'ALIAS_OF', source: ['SYMBOL'], target: ['SYMBOL'], along: true },
  { layer: 'calls', type: 'DEFINES', source: DECLARATION, target: ['SYMBOL'], along: false },
  {
    layer: 'imports',
    type: 'DECLARES',
    source: DECLARATION,
    target: [...DECLARATION, 'IMPORT'],
    along: true,
  },
  { layer: 'imports', type: 'IMPORTS', source: ['IMPORT'], target: ['SYMBOL'], along: true },
  { layer: 'imports', type: 'ALIAS_OF', source: ['SYMBOL'], target: ['SYMBOL'], along: true },
  { layer: 'imports', type: 'DEFINES', source: DECLARATION, target: ['SYMBOL'], along: false },
  { layer: 'imports', type: 'DECLARES', source: DECLARATION, target: DECLARATION, along: false },
  {
    layer: 'inherits',
    type: 'INHERITS_FROM',
    source: ['TYPE_DECL'],
    target: ['SYMBOL'],
    along: true,
  },
  { layer: 'inherits', type: 'ALIAS_OF', source: ['SYMBOL'], target: ['SYMBOL'], along: true },
  { layer: 'inherits', type: 'DEFINES', source: ['TYPE_DECL'], target: ['SYMBOL'], along: false },
  {
    layer: 'cfg',
    type: 'CFG',
    source: ['METHOD', ...STATEMENT],
    target: [...STATEMENT, 'METHOD_RETURN'],
    along: true,
  },
  { layer: 'cdg', type: 'CDG', source: STATEMENT, target: STATEMENT, along: true },
  {
    layer: 'dfg',
    type: 'REACHING_DEF',
    source: ['MEMBER', 'PARAM', ...STATEMENT],
    target: ['CALL', 'STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    along: true,
  },
  {
    layer: 'bridge',
    type: 'HAS_CALL',
    source: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    target: ['CALL'],
    along: true,
  },
  { layer: 'bridge', type: 'HAS_PARAM', source: ['METHOD'], target: ['PARAM'], along: true },
];

/** The answer's notes, each added by the rule beside it (pathBetween's doc, step 7). */
// REAL
export const PATH_NOTES = {
  dfg: "dfg is REACHING_DEF, which is sparse in Python and TypeScript alike: today it runs only from a METHOD parameter, or the last module-level MEMBER of a name, to a call argument that names it, never statement to statement, until lane B's L4b.2 makes it statement-level for Python (and L4b.2 also narrows the module-level edges: none for a global the METHOD writes or a name bound by a scope in between); TypeScript has no statement layers yet. A step marked crossing module-data-flow comes from that sparse module-level rule. With calls, a method reaches each of its parameters (HAS_PARAM), not the one a given argument binds: a path through a callee's parameter does not say the argument flows into it.",
  statements:
    'cfg and cdg exist for Python only: TypeScript has no statement layers yet, so a TypeScript method has no control flow to follow (frontier kind no-statement-tier).',
  noReturn:
    'A path never comes back from a callee to its call site: the graph holds no return edge, so calls steps only go down a call chain (forward) or up it (backward).',
  shortest:
    'Only shortest paths are returned: a longer path between the same nodes is never listed.',
} as const;

/** The answer's verdicts (pathBetween's doc, step 6). */
// REAL
export const PATH_VERDICTS = {
  found: 'found',
  frontier: 'no path among the edges the graph holds',
  complete: 'no path in these layers',
  noFrom: 'from is not a node id or SYMBOL fqn the graph holds',
  noTo: 'to is not a node id or SYMBOL fqn the graph holds',
} as const;

/** The frontier kinds, in the order the answer lists them. */
const FRONTIER_KINDS = [
  'call-no-edge',
  'callee-not-method',
  'import-no-edge',
  'base-no-edge',
  'symbol-no-declaration',
  'alias-ambiguous',
  'no-statement-tier',
  'depth-limit',
  'budget',
] as const;

/**
 * path_between's answer (C-MCP I-33), under source.status() read first; one source.read(). A
 * rejected read is `read-failed` with the error's message (String() of a non-Error); a null read is
 * graphUnavailable(state, error), as callers_of's prologue.
 *
 * 1. Endpoints. `from` and `to` each name a node: the payload node with exactly that id (the first
 *    in payload order), else the declaration an exact SYMBOL fqn stands for (calls.ts
 *    resolveTarget's rule: callIndexOf's symbolByFqn, then followAliases, then declarationOf), else
 *    the SYMBOL followAliases ends on (resolveTarget's `symbol`), else nothing. Each endpoint is
 *    resolved on its own, so one is shown when the other is missing. With either missing, nothing is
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
 *    visited), cut: 'budget' when the budget stopped it, else 'depth' when `to` was not reached and
 *    a node at max_depth had a step it could have taken, else 'none' }. `from` equal to `to` is a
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
 *    CALL's CALLS edges reach; else null), crossing }. crossing: 'call' for a CALLS step; 'module-data-flow' for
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
 *    - no-statement-tier (cfg or cdg chosen): a METHOD with no CONTAINS edge from it.
 *    - depth-limit: a node at max_depth with a step it could have taken, `to` not reached.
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
 */
// SEAT
export function pathBetween(_source: GraphSource, _args: PathArgs): Promise<Envelope> {
  return Promise.reject(
    new Error(
      `SEAT: pathBetween is not implemented (${String(PATH_MAX_VISITED)}, ${String(PATH_FRONTIER_SAMPLE)}, ${FRONTIER_KINDS.join()}, ${PATH_DEFAULT_LAYERS.join()}, ${String(PATH_DEFAULT_DEPTH)}, ${String(STEP_TABLE.length)} steps)`,
    ),
  );
}

/**
 * The tool's description: the layers and what each walks, the endpoints, the answer's shape, the
 * accuracy rules (ambiguous edges, the frontier, the verdicts), and what the graph does not write yet.
 */
// REAL
export function pathBetweenDescription(): string {
  return [
    'The shortest paths between two nodes over the layers you choose, made only of edges the graph holds. from and to are a node id (a declaration from find_symbol or file_outline, a call, an import, a parameter, a statement) or an exact SYMBOL fqn.',
    'layers (default calls): calls (a body to its call sites IN_SCOPE, CALLS to the SYMBOL, DEFINES back to the declaration), imports (a declaration DECLARES an IMPORT, IMPORTS to the SYMBOL, DEFINES back, and DECLARES up to the enclosing declaration or down to a nested one), inherits (INHERITS_FROM to the SYMBOL, DEFINES back to the base), cfg (CFG), cdg (CDG) and dfg (REACHING_DEF). With calls and a statement layer, a statement reaches its calls (HAS_CALL) and a method its parameters (HAS_PARAM), so a path enters a callee through a calls step: crossing call. A dfg step from a module-level binding into a method is crossing module-data-flow. ALIAS_OF is followed as a re-export, though the graph does not write ALIAS_OF yet (the resolver follows re-exports itself).',
    'direction backward walks every step the other way (who reaches to). max_depth counts edges (default 40, at most 200); paths asks for up to 10 shortest paths, in a fixed order.',
    "An ambiguous call is several possible targets, never one chosen: each is followed, its step says status ambiguous and alternatives, and its path certain false. frontier counts and samples what the search could not follow: calls with no edge, import sites and bases with no edge, symbols no declaration defines, ambiguous aliases, calls to a class or a value (no edge to the code that runs), methods with no statement layers, the depth limit and the search budget. With no path the verdict is 'no path among the edges the graph holds' while the frontier is non-empty, else 'no path in these layers': never unreachable.",
    'Each path lists its nodes (id, label, name, file, range, the method it sits in) and its steps (edge type, source, target, whether walked along the edge, layer, status). notes in the answer say what a layer cannot show: dfg is sparse until statement-level REACHING_DEF lands, and TypeScript has no statement layers yet (no cfg or cdg).',
  ].join(' ');
}
