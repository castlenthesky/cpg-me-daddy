/**
 * The two graphs the analytics rules rank over (G1a, BMO-215; controller decisions 355c b, 355d Q1-Q4),
 * projected from a GraphIndex on read and stored nowhere: COMMUNITY, MEMBER_OF and DEPENDS_ON stay
 * reserved. community (G1b, BMO-216) reuses them.
 *
 * One projection per GraphIndex (G1b, controller decision 355f): a second call of `moduleGraph` (or of
 * `functionGraph`) with the same index returns the same Projection object, so centrality and community
 * project an index once; another index, even of an equal payload, gets its own. A GraphIndex is never
 * changed (indexGraph keeps one per payload object), so a kept projection never goes stale. Each is kept
 * only while its index lives (a WeakMap per function). Reads only @cpg/model, through graph.ts.
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode } from '@cpg/model';
import { edgelessKey, importsModuleEdges, present, uniqueOfType, countCallOnce } from './graph';
import type { GraphIndex } from './graph';
import type { SkippedTally } from './types';
import { candidateDefiners, functionDefiners, functionUses, referencesTally } from './uses';

/**
 * A directed graph over the nodes `0 .. nodes.length - 1`, unweighted, with no self-edge and no
 * repeated edge. Its order depends on ids alone, never on a payload's order, so the memory and falkor
 * stores give the same projection (and every sum over it runs in one order).
 */
export interface Projection {
  /** Node `i` is `nodes[i]`: each distinct id once (its first node), in code-unit order of id. */
  readonly nodes: readonly GraphNode[];
  /** `out[i]`: the distinct `j` other than `i` with an edge from node `i` to node `j`, ascending. */
  readonly out: readonly (readonly number[])[];
  /** What the projection left out, under each edge type it reads (SkippedTally's keys). */
  readonly skipped: SkippedTally;
  /**
   * The function graph only (loop 14 decision 657): for each node, how many of the edges to it (`in`) and from
   * it (`out`) rest only on `ambiguous` graph edges, each candidate of which gave an edge here though the
   * code reaches one of them. An edge that any other rule or a `resolved` graph edge gives too is not counted.
   */
  readonly possible?: { readonly in: readonly number[]; readonly out: readonly number[] };
}

/**
 * The module graph (decision 355c b; 355d Q3). Nodes: every distinct MODULE id (`uniqueOfType`).
 * Edges: the distinct `(from, to)` pairs of `importsModuleEdges(index, 'any', { wholeModule: true })`.
 * That is an IMPORT at any depth (module level, function level or a class body; `is_type_only` and
 * `is_main_only` ones included) to the module whose file defines what its resolved IMPORTS edge reaches
 * (the definer view, R4), and a whole-module bound name to the module its carrier's `target_module`
 * names. A self-import gives no edge (importsModuleEdges gives none).
 *
 * skipped: `{ IMPORTS: <importsModuleEdges' tally> }`: each IMPORTS edge or carrier name that gave no
 * edge, by status, `no-definer`, carrier reason or `no-module`, and `no-edge`.
 *
 * Kept per index: the same index gives the same object (the module comment).
 */
// REAL
export function moduleGraph(index: GraphIndex): Projection {
  const kept = moduleKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildModuleGraph(index);
  moduleKept.set(index, built);
  return built;
}

const moduleKept = new WeakMap<GraphIndex, Projection>();
const functionKept = new WeakMap<GraphIndex, Projection>();

function buildModuleGraph(index: GraphIndex): Projection {
  const nodes = uniqueOfType(index, 'MODULE').toSorted((a, b) => compareCodeUnits(a.id, b.id));
  const position = new Map<string, number>();
  for (const [i, node] of nodes.entries()) position.set(node.id, i);
  const sets = nodes.map(() => new Set<number>());
  const { edges, skipped } = importsModuleEdges(index, 'any', { wholeModule: true });
  for (const edge of edges) {
    present(sets[present(position.get(edge.from))]).add(present(position.get(edge.to)));
  }
  return { nodes, out: sortedOut(sets), skipped: { IMPORTS: skipped } };
}

function sortedOut(sets: readonly ReadonlySet<number>[]): number[][] {
  return sets.map((set) => [...set].toSorted((a, b) => a - b));
}

function countKey(tally: Record<string, number>, key: string): void {
  tally[key] = (Object.hasOwn(tally, key) ? present(tally[key]) : 0) + 1;
}

/**
 * The function graph (decision 355c b; 355d Q1, Q2; owner request 2026-12-22, which added the module
 * nodes, the definition and constructor edges and the TYPE_DECL kinds left out). An edge says that its
 * source depends on its target: it calls it, uses it as a value (uses.ts says why the two weigh the
 * same), defines it inline, or, for a class, is constructed through it.
 *
 * Nodes, each distinct id once, in code-unit order of id:
 * - every METHOD (its first METHOD node);
 * - every TYPE_DECL whose id is no METHOD's and whose `kind` is not one of `NOT_CALLABLE` (interface,
 *   type_alias, enum: nothing calls or constructs one); a call to a class is a call to its constructor,
 *   so a class is a callee;
 * - every MODULE that is the source of at least one edge below. It stands for the module's top-level
 *   code, which runs when the module loads. A MODULE with no edge is left out: it is no function.
 *
 * Edges from calls: each distinct CALL is read once, in payload order (`uniqueOfType(index, 'CALL')`):
 * 1. A CALL with no CALLS edge adds one to `edgelessKey(call)` and gives nothing else.
 * 2. Each of its CALLS edges goes through `functionDefiners` once. An unresolved, external, ambiguous or
 *    other status, `unknown` and `no-definer` add one each to the tally per CALL, not per edge (an
 *    ambiguous call has an edge per candidate, BMO-266). Its usable definers are those of all its edges,
 *    in edge order; since 2026-12-22 an `ambiguous` edge's definers (read as a resolved edge's) are
 *    usable too, while the CALL still counts as `ambiguous`: the call may reach each candidate, and a
 *    function only a candidate of calls is not one nothing reaches.
 * 3. A CALL with no usable definer gives nothing else.
 * 4. Its caller is the target of its first IN_SCOPE edge. When that is absent, or neither a METHOD nor a
 *    MODULE, the CALL adds one to `outside-function` and gives nothing else.
 * 5. Otherwise each usable definer that is a node (a METHOD, or a TYPE_DECL of a kept kind) gives the
 *    edge caller -> definer, except the caller itself (recursion: no edge, nothing counted); each other
 *    definer (a MEMBER that holds no function written there, a call through a variable; a TYPE_DECL of a
 *    kind left out) adds one to `callee-not-function`.
 *
 * Edges from uses (loop 13 decision 603): each use of `functionUses` (its user a METHOD or a MODULE) gives
 * the edge user -> function for each of its functions, except the user itself.
 *
 * Edges from classes used without a call (2026-12-22, owner request): each REFERENCES edge (a class read
 * as a value: `isinstance(x, C)`, `f(C)`) and each USES_TYPE edge (a class named as a type) from a
 * METHOD, a TYPE_DECL of a kept kind or a MODULE gives the edge user -> class for each of its definers
 * (its `functionDefiners`, or for an `ambiguous` edge its candidate's, read as a resolved edge's) that
 * is a TYPE_DECL of a kept kind, except the user itself; for an `ambiguous` REFERENCES edge, a METHOD
 * candidate too (functionUses counts an ambiguous read once and gives it no edge). Nothing is tallied:
 * a REFERENCES edge to a class is already counted `callee-not-function` in functionUses' tally.
 *
 * Edges from definitions: each METHOD with `inline: true` (a callback, an IIFE, an object-literal member,
 * a returned or assigned function, a class field's function; extract's decisions 415 to 417) gets the
 * edge definer -> it, the definer being the source of its first DECLARES edge, when that source is a
 * METHOD, a TYPE_DECL of a kept kind or a MODULE. An inline function has no name to call it by: whoever
 * runs it, it exists because its definer made it and handed it on. A function declared with a name is
 * reached by its calls and uses, never by this rule, with two Python exceptions (2026-12-22): a METHOD
 * of a `.py` or `.pyi` file that is decorated (its `range` starts on an earlier row than its
 * `name_range`: a decorated definition's range starts at its first decorator) or named `__x__` gets
 * the same edge. The definer hands a decorated function to each decorator, which keeps, wraps or
 * registers it (`@app.get`, `@agent.tool`, `@property`); the runtime calls a `__x__` method on the
 * instance or the module (`__str__`, `__call__`, `__enter__`, a module's `__getattr__`).
 *
 * Edges from constructors: each TYPE_DECL of a kept kind gets the edge class -> m for each METHOD m it
 * DECLARES whose name is `constructor` (TypeScript, JavaScript) or `__init__` (Python): constructing
 * the class runs it.
 *
 * Edges from overrides (2026-12-22, owner request: a call that reaches a method may run its override):
 * for each TYPE_DECL C, of any kind, and each METHOD m it DECLARES, each class B reached from C by
 * INHERITS_FROM edges (any relation; a target SYMBOL's TYPE_DECL definers; transitively; C itself and
 * each class once, so a cycle ends) gives the edge b -> m for each METHOD b that B DECLARES with m's
 * name. A base no TYPE_DECL defines (an external one) gives nothing.
 *
 * skipped: `{ CALLS: <the calls' tally>, REFERENCES: <functionUses' tally> }`, REFERENCES only when it
 * counts something.
 *
 * Kept per index: the same index gives the same object (the module comment).
 */
// REAL
export function functionGraph(index: GraphIndex): Projection {
  const kept = functionKept.get(index);
  if (kept !== undefined) return kept;
  const built = buildFunctionGraph(index);
  functionKept.set(index, built);
  return built;
}

/** The TYPE_DECL kinds nothing calls or constructs: no node of the function graph. */
const NOT_CALLABLE: ReadonlySet<unknown> = new Set(['interface', 'type_alias', 'enum']);

/** The names of a constructor METHOD a class DECLARES. */
const CONSTRUCTOR_NAMES: ReadonlySet<unknown> = new Set(['constructor', '__init__']);

const DUNDER = /^__\w+__$/;
/** What may use a class without calling it, and the edges that say so (2026-12-22). */
const CLASS_USERS = ['METHOD', 'TYPE_DECL', 'MODULE'] as const;
const CLASS_USE_EDGES = ['REFERENCES', 'USES_TYPE'] as const;

/** The row of a `<row>:<column>-...` range. */
const rowOf = (range: unknown): number | undefined =>
  typeof range === 'string' ? Number(range.split(':')[0]) : undefined;

/**
 * A Python METHOD (`.py` or `.pyi`) that its definer hands to the runtime: decorated (its `range`, a
 * decorated definition's, starts on an earlier row than its `name_range`: the decorators' lines) or
 * named `__x__` (the runtime calls it on the instance or the module).
 */
function runByDefiner(node: GraphNode): boolean {
  const file = node.data?.['file'];
  if (typeof file !== 'string' || !/\.pyi?$/.test(file)) return false;
  if (typeof node.name === 'string' && DUNDER.test(node.name)) return true;
  const start = rowOf(node.data?.['range']);
  const name = rowOf(node.data?.['name_range']);
  return start !== undefined && name !== undefined && start < name;
}

/** The METHODs a TYPE_DECL DECLARES, by name. */
function declaredMethods(index: GraphIndex, type: GraphNode): Map<unknown, GraphNode[]> {
  const byName = new Map<unknown, GraphNode[]>();
  for (const declares of index.out('DECLARES', type.id)) {
    const member = index.node(declares.target);
    if (member?.type !== 'METHOD') continue;
    byName.set(member.name, [...(byName.get(member.name) ?? []), member]);
  }
  return byName;
}

/** Each pair (ancestor method b, method m of `type`) of one name: functionGraph's override edges. */
function overrides(index: GraphIndex, type: GraphNode): [GraphNode, GraphNode][] {
  const own = declaredMethods(index, type);
  if (own.size === 0) return [];
  const pairs: [GraphNode, GraphNode][] = [];
  const seen = new Set<string>([type.id]);
  const queue = [type];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const inherits of index.out('INHERITS_FROM', next.id)) {
      for (const base of index.definers(inherits.target)) {
        if (base.type !== 'TYPE_DECL' || seen.has(base.id)) continue;
        seen.add(base.id);
        queue.push(base);
        for (const [name, bases] of declaredMethods(index, base)) {
          for (const m of own.get(name) ?? []) for (const b of bases) pairs.push([b, m]);
        }
      }
    }
  }
  return pairs;
}

function buildFunctionGraph(index: GraphIndex): Projection {
  const first = new Map<string, GraphNode>();
  for (const node of uniqueOfType(index, 'METHOD')) first.set(node.id, node);
  for (const node of uniqueOfType(index, 'TYPE_DECL')) {
    if (!first.has(node.id) && !NOT_CALLABLE.has(node.data?.['kind'])) first.set(node.id, node);
  }
  /** Whether `node` may be an edge's source: a node above, or a MODULE (its top-level code). */
  const source = (node: GraphNode | undefined): node is GraphNode =>
    node !== undefined && (first.has(node.id) || node.type === 'MODULE');
  /** By source id, then target id: whether anything but an `ambiguous` graph edge gives the edge. */
  const edges = new Map<string, Map<string, boolean>>();
  const add = (from: GraphNode, to: GraphNode, sure = true): void => {
    if (from.id === to.id) return;
    const targets = edges.get(from.id) ?? new Map<string, boolean>();
    targets.set(to.id, sure || targets.get(to.id) === true);
    edges.set(from.id, targets);
  };
  const tally: Record<string, number> = {};

  for (const call of uniqueOfType(index, 'CALL')) {
    const callsEdges = index.out('CALLS', call.id);
    if (callsEdges.length === 0) {
      countKey(tally, edgelessKey(call));
      continue;
    }
    const refused: Record<string, number> = {};
    const definers = callsEdges.flatMap((edge) => {
      const sure = edge.data?.['status'] !== 'ambiguous';
      const usable = functionDefiners(index, edge, refused);
      return (sure ? usable : candidateDefiners(index, edge)).map((definer) => ({ definer, sure }));
    });
    countCallOnce(tally, refused);
    if (definers.length === 0) continue;
    const scope = index.out('IN_SCOPE', call.id)[0];
    const caller = scope === undefined ? undefined : index.node(scope.target);
    if (caller === undefined || (caller.type !== 'METHOD' && caller.type !== 'MODULE')) {
      countKey(tally, 'outside-function');
      continue;
    }
    for (const { definer, sure } of definers) {
      const callee = first.get(definer.id);
      if (callee !== undefined && (definer.type === 'METHOD' || definer.type === 'TYPE_DECL')) {
        add(caller, callee, sure);
      } else countKey(tally, 'callee-not-function');
    }
  }

  const { uses, skipped: usesSkipped } = functionUses(index);
  for (const { user, functions } of uses) {
    for (const used of functions) add(user, present(first.get(used.id)));
  }

  for (const user of CLASS_USERS.flatMap((type) => uniqueOfType(index, type))) {
    const from = user.type === 'MODULE' ? user : first.get(user.id);
    if (from === undefined) continue;
    for (const type of CLASS_USE_EDGES) {
      for (const edge of index.out(type, user.id)) {
        const ambiguous = edge.data?.['status'] === 'ambiguous';
        const definers = ambiguous
          ? candidateDefiners(index, edge)
          : functionDefiners(index, edge, {});
        // An ambiguous value read may be a function too: functionUses leaves it out (decision 603's
        // `ambiguous`), so its candidates come here, as an ambiguous CALLS edge's do.
        const functionsToo = type === 'REFERENCES' && ambiguous;
        for (const definer of definers) {
          const used = first.get(definer.id);
          const kept = definer.type === 'TYPE_DECL' || (functionsToo && definer.type === 'METHOD');
          if (kept && used !== undefined) add(from, used, !ambiguous);
        }
      }
    }
  }

  for (const node of first.values()) {
    if (node.type === 'METHOD' && (node.data?.['inline'] === true || runByDefiner(node))) {
      const definer = index.declaredBy(node.id);
      if (source(definer)) add(definer, node);
    } else if (node.type === 'TYPE_DECL') {
      for (const declares of index.out('DECLARES', node.id)) {
        const member = first.get(declares.target);
        if (member?.type === 'METHOD' && CONSTRUCTOR_NAMES.has(member.name)) add(node, member);
      }
    }
  }

  for (const type of uniqueOfType(index, 'TYPE_DECL')) {
    for (const [b, m] of overrides(index, type)) add(b, m);
  }

  for (const id of edges.keys()) {
    const from = index.node(id);
    if (from !== undefined && !first.has(id)) first.set(id, from);
  }
  const nodes = [...first.values()].toSorted((a, b) => compareCodeUnits(a.id, b.id));
  const position = new Map<string, number>();
  for (const [i, node] of nodes.entries()) position.set(node.id, i);
  const sets = nodes.map(() => new Set<number>());
  const possible = { in: nodes.map(() => 0), out: nodes.map(() => 0) };
  for (const [from, targets] of edges) {
    const i = present(position.get(from));
    for (const [to, sure] of targets) {
      const j = present(position.get(to));
      present(sets[i]).add(j);
      if (sure) continue;
      possible.out[i] = present(possible.out[i]) + 1;
      possible.in[j] = present(possible.in[j]) + 1;
    }
  }
  return {
    nodes,
    out: sortedOut(sets),
    skipped: { CALLS: tally, ...referencesTally(usesSkipped) },
    possible,
  };
}
