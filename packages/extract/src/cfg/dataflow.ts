// Statement-level reaching definitions of one METHOD (CPG layers phase 2 part L4b.1, U11.4.1; ND-14; L4
// design Q1-Q5 and controller decisions 271, 274, 275, 277, 281 and 282): computed on the CFG with each
// finally copied per way in (build.ts `expandFinally`), projected onto the stored nodes, over an
// adapter's FlowHook events. Pure: no I/O, no graph write. L4b.2 writes the result as REACHING_DEF.

import type { SyntaxNode } from '../contract';
import { expandFinally } from './build';
import type { CfgEdge, FlowEvent, FlowHook, MethodCfg, NodeFlow, StatementHook } from './types';

/** Where a definition is: a parameter (bound at METHOD entry), or a node of `MethodCfg.nodes`. */
type FlowSource =
  | { readonly kind: 'param'; readonly name: string }
  | { readonly kind: 'node'; readonly index: number };

/**
 * What reads a definition:
 * - `node`: the node of `MethodCfg.nodes` at `index`, by a `use` event;
 * - `call`: the call `call` that the node at `index` evaluates (a `call` event), by a bare argument;
 * - `deferred`: a deferred call (NodeFlow.deferred: a lambda body's, a generator's lazy part's), by a
 *   bare argument.
 */
type FlowReader =
  | { readonly kind: 'node'; readonly index: number }
  | { readonly kind: 'call'; readonly index: number; readonly call: SyntaxNode }
  | { readonly kind: 'deferred'; readonly call: SyntaxNode };

/** One reaching definition: `from`'s binding of `variable` reaches `to` (one REACHING_DEF edge). */
export interface ReachingDefinition {
  readonly from: FlowSource;
  readonly to: FlowReader;
  readonly variable: string;
}

/** One METHOD's inputs. */
export interface FlowInput {
  /** The function definition `flow.locals` reads (a `decorated_definition` or its definition). */
  readonly definition: SyntaxNode;
  /** The METHOD's body, as given to `buildMethodCfg` and `expandFinally`. */
  readonly body: SyntaxNode;
  readonly statements: StatementHook;
  readonly flow: FlowHook;
  /** `buildMethodCfg(body, statements)`. */
  readonly cfg: MethodCfg;
  /** The METHOD's parameter names, in order. */
  readonly params: readonly string[];
}

const NO_FLOW: NodeFlow = { entry: [], steps: [], deferred: [] };

// A fact is a string: `p\0name` (a parameter's definition), `n\0index\0name` (a node's, by original
// index) or `u\0name` (the local may be unbound there, decision 282).
const paramKey = (name: string): string => `p\0${name}`;
const nodeKey = (index: number, name: string): string => `n\0${String(index)}\0${name}`;
const unboundKey = (name: string): string => `u\0${name}`;
const factName = (fact: string): string => fact.slice(fact.lastIndexOf('\0') + 1);

/** `facts` after the first `position` events of node `orig`: the contract's `transfer`. */
function apply(
  orig: number,
  events: readonly FlowEvent[],
  position: number,
  facts: ReadonlySet<string>,
): Set<string> {
  const state = new Set(facts);
  const drop = (name: string): void => {
    for (const fact of state) if (factName(fact) === name) state.delete(fact);
  };
  for (const [index, event] of events.entries()) {
    if (index >= position) break;
    if (event.kind === 'def') {
      if (event.definite) drop(event.name);
      state.add(nodeKey(orig, event.name));
    } else if (event.kind === 'kill') {
      drop(event.name);
      state.add(unboundKey(event.name));
    }
  }
  return state;
}

const edgeKey = (edge: CfgEdge): string => `${String(edge.from)}\0${String(edge.to)}\0${edge.kind}`;

/** The states the exception edge carries, one per `raise` of `events` (decisions 274 and 282). */
function exceptionCuts(
  orig: number,
  events: readonly FlowEvent[],
  facts: ReadonlySet<string>,
  start = 0,
): Set<string>[] {
  const cuts: Set<string>[] = [];
  events.forEach((event, position) => {
    if (event.kind !== 'raise' || position < start) return;
    const state = apply(orig, events, position, facts);
    if (event.unbound === undefined) {
      cuts.push(state);
    } else if (state.has(unboundKey(event.unbound))) {
      // It can only be loading or deleting that local while it is unbound: no definition of it.
      for (const fact of state) {
        if (factName(fact) === event.unbound && fact !== unboundKey(event.unbound)) {
          state.delete(fact);
        }
      }
      cuts.push(state);
    }
  });
  return cuts;
}

/** The positions in `steps` that a `next`, `true` or `false` edge of a node of this type cuts at. */
function normalCuts(
  type: string | undefined,
  kind: string,
  steps: readonly FlowEvent[],
  testRunsWhole: boolean,
): number[] {
  if (kind !== 'false' || testRunsWhole) return [steps.length];
  if (type === 'FOR')
    return [
      Math.max(
        steps.findIndex((event) => event.kind === 'raise'),
        0,
      ),
    ];
  if (type === 'CATCH')
    return [
      Math.max(
        steps.findLastIndex((event) => event.kind === 'raise'),
        0,
      ),
    ];
  if (type === 'CASE') {
    const firstDef = steps.findIndex((event) => event.kind === 'def');
    const lastDef = steps.findLastIndex((event) => event.kind === 'def');
    const cuts = [firstDef < 0 ? steps.length : firstDef];
    if (lastDef >= 0 && steps.slice(lastDef).some((event) => event.kind === 'raise')) {
      cuts.push(steps.length);
    }
    return cuts;
  }
  return [steps.length];
}

/**
 * REAL (L4b.1): the reaching definitions of one METHOD, or `undefined` when `flow.locals(definition)`
 * is `undefined` or `expandFinally(body, statements, cfg)` is `undefined` (no analysis rather than a
 * guessed one).
 *
 * Which names: only `locals = flow.locals(definition)` (L4a; decisions 271 and 277). A parameter
 * outside `locals` defines nothing.
 *
 * Events: each node of `cfg.nodes` but METHOD and METHOD_RETURN has `flow.flow(header.node, locals)`;
 * METHOD and METHOD_RETURN have none. A copy of a node (`expandFinally`'s `origin`) has its original's
 * events, and its definitions and reads are its original's (L4 Q3: the union over copies is exact for
 * a path-existence relation, and a path through a finally keeps its way in).
 *
 * Facts: a definition is (source, name); besides them, (unbound, name) says the local `name` may be
 * unbound there (decision 282). Facts of a name are its definitions and its unbound fact. The METHOD's
 * out edges carry one (param, name) for each parameter in `locals` and one (unbound, name) for every
 * other name in `locals`. Every other node carries, on each out edge of an expanded node, the union
 * over the edge's cuts of `transfer(steps[0..c), IN)`:
 * - `transfer`, the events in order: a `def` with `definite` removes every fact of its name and adds
 *   (node, name); a `def` that is not definite only adds (node, name); a `kill` removes every fact of
 *   its name and adds (unbound, name); `use`, `call` and `raise` change nothing.
 * - cuts (decisions 274, 281 Q-A and 282), as positions c in `steps`:
 *   - `exception`: c before each `raise` step (none when the node has no `raise`: the edge then
 *     carries nothing). Before a `raise` with `unbound` n (decision 282, amending 274 and 275: it can
 *     only be loading or deleting n while n is unbound), the cut adds nothing unless
 *     `transfer(steps[0..c), IN)` holds (unbound, n), and then it adds that state without n's
 *     definitions;
 *   - `next`, `true`, and `false` out of IF and WHILE: c = steps.length;
 *   - FOR `false` (no item left): c before its first `raise` (`next()`), so its target is not bound
 *     (c = 0 when it has none); here and below, any `raise`, `unbound` or not;
 *   - CATCH `false` (no match): c before its last `raise` (the match), so its `as` store is not done
 *     and a walrus in its type is (c = 0 when it has none);
 *   - CASE `false`: c before its first `def` (steps.length when it has none: a failed pattern binds
 *     no capture), and also c = steps.length when a `raise` comes after its last `def` (a guard ran
 *     and failed: the captures stay bound).
 *   - U11.5 (decision 314), before the two rules above: the `false` of a FOR whose node has `forKind`
 *     `classic` (its test, run whole, came out false) and of a CASE whose node has `inSwitch` (its test
 *     ran whole and did not match): c = steps.length. A FOR with another `forKind` keeps the FOR rule.
 * - the implicit `del` of `except ... as e` (`flow.handlerName` of a CATCH's header node gives e, when e
 *   is in `locals`): an edge from an expanded node in that handler's body to one outside it, when it
 *   carries any fact, also removes every definition of e and adds (unbound, e); an edge that carries
 *   nothing (no execution takes it: every state holds a fact of each local) stays empty. The handler's
 *   body is the nodes whose header node lies within the CATCH's header node (its start and end), the
 *   CATCH itself excluded, judged by each copy's original; METHOD_RETURN is outside every handler.
 *
 * IN of an expanded node is the union of its predecessors' out on the edges into it, except for a FOR
 * (a `classic` FOR's `entry` is `[]`, so for it IN is that union whichever edges count as back edges;
 * its init STATEMENT lies within the for statement):
 * - ENTRY of a FOR copy is the union over its predecessors that are NOT back edges; a back edge is
 *   one from a copy whose original's header node lies within the FOR's header node (the for statement:
 *   its body, a `continue` in it, a finally copy inside it), the FOR itself excluded;
 * - its IN is `transfer(entry, ENTRY)` (its `NodeFlow.entry`: the iterable, then `iter()`) united with
 *   the back edges' out;
 * - its `exception` out also unites the exception cuts of `entry` over ENTRY (`iter()` raised), each
 *   with `entry`'s own `raise` positions and the same rule for a `raise` with `unbound`.
 * A WHILE whose header does not raise (`while True`, L5b, decision 300): its `exception` out takes its
 * cuts over BACK, not IN. BACK is the union of the out of its back edges (as for a FOR: an edge from a
 * copy whose original's header node lies within the WHILE's header node, the WHILE excluded) whose
 * source copy the METHOD reaches (an unreachable one is no back jump: buildMethodCfg). Its only
 * exception is an asynchronous one at CPython's back jump, which runs after an iteration, never on
 * entering the loop; so a definition the body always replaces does not reach the handler.
 *
 * A WITH's way on (L5b, decision 300; an edge in `ExpandedCfg.onward`) carries only the exception cuts
 * at its `raise` steps from its flow's `onward` position on: an `__exit__` suppresses only what raises
 * after the first item's `__enter__` (its `as` store, a later item). Its other `exception` edges, and
 * a way-on edge that is also an `exc` edge (not in `onward`), carry every cut as before.
 * Unreachable code (L5c, decision 302): a copy the METHOD does not reach (no path of `expanded.edges`
 * from the METHOD's copy leads to it) never runs, so it neither defines nor reads:
 * - each of its out edges carries nothing, whatever its kind;
 * - it has no reads (a FOR's IN would otherwise hold its own entry's definitions).
 * Reachability is buildMethodCfg's (L5b measured it against CPython 3.12's dis on two corpora; a
 * condition CPython folds but buildMethodCfg does not read as a literal, `while not True:`, stays
 * reachable here, a residual of the CFG).
 * The least fixpoint of these equations.
 *
 * Reads, for each expanded node (copies give their original's reads), over `entry` with ENTRY (a FOR
 * only) and over `steps` with IN, each part on its own:
 * - a `use` of x reads every definition of x in the part's input (an unbound fact is no source),
 *   unless a `def` with `definite` or a `kill` of x comes earlier in the same part (then it is
 *   satisfied inside the node: no reader); after a `def` that is not definite it still reads the input
 *   (the node's own definition is no reader);
 * - a `call` reads, for each of its `args` in `locals` (each once), the same way: reader `call` with
 *   the node's index and the call;
 * - self reads are real (a loop's `x = x + 1` reads its own definition).
 *
 * Deferred calls (L4 Q2 Option B): each node's `NodeFlow.deferred` (each original node once). For each
 * argument x of a deferred call (each once): when x has exactly ONE definition in the METHOD (the
 * `def` events of every node's `entry` and `steps`, plus x as a parameter in `locals`, counted
 * together), no node has a `kill` of x, and x is no CATCH's `handlerName`, one reaching definition
 * from that definition to reader `deferred` (any later read sees that definition or nothing), unless
 * that definition is in a node no copy the METHOD reaches is a copy of (L5c: it never runs, so the
 * call sees no definition), or the deferred call is written in such a node (L5c: its lambda or
 * generator is never made). Such a definition, and a `kill` in such a node, still count as before.
 *
 * Result: each (from, to, variable) once, calls told apart by their start and end. Order: by reader
 * (`node` readers by index, then `call` readers by index, then the call's start, then its end, then
 * `deferred` readers by the call's start, then its end), then by source (params in `params` order,
 * then nodes by index), then by variable (code-unit order).
 */
export function reachingDefinitions(input: FlowInput): readonly ReachingDefinition[] | undefined {
  // REAL
  const { cfg, flow: hook } = input;
  const locals = hook.locals(input.definition);
  if (locals === undefined) return undefined;
  const expanded = expandFinally(input.body, input.statements, cfg);
  if (expanded === undefined) return undefined;

  // Events per original node index.
  const flows: NodeFlow[] = cfg.nodes.map((node, index) =>
    index < 2 || !('header' in node) ? NO_FLOW : hook.flow(node.header.node, locals),
  );
  const flowOf = (orig: number): NodeFlow => flows[orig] ?? NO_FLOW;
  const count = expanded.origin.length;
  const origin = (x: number): number => expanded.origin[x] ?? 0;

  const within = (inner: number, outer: number): boolean => {
    const a = cfg.nodes[inner];
    const b = cfg.nodes[outer];
    if (a === undefined || b === undefined || !('header' in a) || !('header' in b)) return false;
    return (
      a.header.node.startIndex >= b.header.node.startIndex &&
      a.header.node.endIndex <= b.header.node.endIndex
    );
  };
  const typeOf = (orig: number): string | undefined => {
    const node = cfg.nodes[orig];
    return node?.label === 'CONTROL_STRUCTURE' ? node.type : undefined;
  };

  // Handlers: the name a CATCH unbinds on the way out of its body, and which nodes are its body.
  const handlerNames = new Set<string>();
  const handlers: { readonly name: string; readonly body: readonly boolean[] }[] = [];
  cfg.nodes.forEach((node, catchIndex) => {
    if (node.label !== 'CONTROL_STRUCTURE' || node.type !== 'CATCH') return;
    const name = hook.handlerName(node.header.node);
    if (name === undefined) return;
    handlerNames.add(name);
    if (!locals.has(name)) return;
    handlers.push({
      name,
      body: cfg.nodes.map((_, index) => index !== catchIndex && within(index, catchIndex)),
    });
  });

  // The METHOD's out: its parameters, and every other local unbound.
  const methodOut = new Set<string>();
  for (const name of locals)
    methodOut.add(input.params.includes(name) ? paramKey(name) : unboundKey(name));

  const outEdges: CfgEdge[][] = Array.from({ length: count }, () => []);
  for (const edge of expanded.edges) outEdges[edge.from]?.push(edge);
  const isBackEdge = (edge: CfgEdge): boolean => {
    const target = origin(edge.to);
    const source = origin(edge.from);
    return typeOf(target) === 'FOR' && source !== target && within(source, target);
  };

  // A WHILE whose header does not raise: its exception out takes BACK, not IN (L5b).
  const isQuietWhile = (orig: number): boolean => {
    const node = cfg.nodes[orig];
    return node?.label === 'CONTROL_STRUCTURE' && node.type === 'WHILE' && !node.header.raises;
  };
  const onwardKeys = new Set((expanded.onward ?? []).map(edgeKey));
  const reached = new Set<number>([0]);
  for (const stack = [0]; stack.length > 0;) {
    const at = stack.pop() ?? 0;
    for (const edge of outEdges[at] ?? []) {
      if (reached.has(edge.to)) continue;
      reached.add(edge.to);
      stack.push(edge.to);
    }
  }
  const isBackJump = (edge: CfgEdge): boolean => {
    const target = origin(edge.to);
    const source = origin(edge.from);
    return (
      isQuietWhile(target) && source !== target && within(source, target) && reached.has(edge.from)
    );
  };

  const edgeOut = (
    edge: CfgEdge,
    inSets: Set<string>[],
    entrySets: Set<string>[],
    backSets: Set<string>[],
  ): Set<string> => {
    const orig = origin(edge.from);
    const result = new Set<string>();
    if (!reached.has(edge.from)) return result;
    const add = (facts: Set<string>): void => {
      for (const fact of facts) result.add(fact);
    };
    if (edge.from === 0) {
      add(methodOut);
    } else {
      const { entry, steps } = flowOf(orig);
      const incoming = inSets[edge.from] ?? new Set<string>();
      const type = typeOf(orig);
      if (edge.kind === 'exception') {
        const quiet = isQuietWhile(orig);
        const start = onwardKeys.has(edgeKey(edge)) ? (flowOf(orig).onward ?? 0) : 0;
        const base = quiet ? (backSets[edge.from] ?? new Set<string>()) : incoming;
        for (const set of exceptionCuts(orig, steps, base, start)) add(set);
        if (type === 'FOR') {
          for (const set of exceptionCuts(orig, entry, entrySets[edge.from] ?? new Set<string>()))
            add(set);
        }
      } else {
        const node = cfg.nodes[orig];
        // U11.5: a classic FOR's and a switch CASE's test ran whole before its false edge.
        const testRunsWhole =
          node?.label === 'CONTROL_STRUCTURE' &&
          ((node.type === 'FOR' && node.forKind === 'classic') || node.inSwitch === true);
        for (const position of normalCuts(type, edge.kind, steps, testRunsWhole))
          add(apply(orig, steps, position, incoming));
      }
    }
    const to = origin(edge.to);
    for (const handler of handlers) {
      // Only an edge that carries a state: an empty one is a way no execution takes.
      if (result.size > 0 && handler.body[orig] === true && handler.body[to] !== true) {
        for (const fact of result) if (factName(fact) === handler.name) result.delete(fact);
        result.add(unboundKey(handler.name));
      }
    }
    return result;
  };

  // The least fixpoint of IN (and ENTRY of a FOR).
  let inSets: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  let entrySets: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  let backSets: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
  for (let changed = true; changed;) {
    changed = false;
    const nextIn: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
    const nextEntry: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
    const nextBack: Set<string>[] = Array.from({ length: count }, () => new Set<string>());
    for (let x = 0; x < count; x += 1) {
      for (const edge of outEdges[x] ?? []) {
        const out = edgeOut(edge, inSets, entrySets, backSets);
        if (isBackJump(edge)) for (const fact of out) nextBack[edge.to]?.add(fact);
        const isFor = typeOf(origin(edge.to)) === 'FOR';
        const target = isFor && !isBackEdge(edge) ? nextEntry[edge.to] : nextIn[edge.to];
        for (const fact of out) target?.add(fact);
      }
    }
    for (let x = 0; x < count; x += 1) {
      if (typeOf(origin(x)) !== 'FOR') continue;
      const { entry } = flowOf(origin(x));
      const entered = apply(origin(x), entry, entry.length, nextEntry[x] ?? new Set<string>());
      for (const fact of entered) nextIn[x]?.add(fact);
    }
    for (let x = 0; x < count; x += 1) {
      if (
        nextIn[x]?.size !== inSets[x]?.size ||
        nextEntry[x]?.size !== entrySets[x]?.size ||
        nextBack[x]?.size !== backSets[x]?.size
      ) {
        changed = true;
      }
    }
    inSets = nextIn;
    entrySets = nextEntry;
    backSets = nextBack;
  }

  // Reads.
  const found = new Map<
    string,
    ReachingDefinition & { readonly order: readonly (number | string)[] }
  >();
  const record = (fact: string, to: FlowReader, variable: string, readerOrder: number[]): void => {
    const from: FlowSource = fact.startsWith('p\0')
      ? { kind: 'param', name: variable }
      : { kind: 'node', index: Number(fact.split('\0')[1]) };
    const key = `${fact}\0${readerOrder.join(',')}\0${variable}`;
    if (found.has(key)) return;
    const sourceOrder = from.kind === 'param' ? input.params.indexOf(from.name) : from.index;
    found.set(key, {
      from,
      to,
      variable,
      order: [...readerOrder, from.kind === 'param' ? 0 : 1, sourceOrder, variable],
    });
  };
  const readPart = (
    orig: number,
    events: readonly FlowEvent[],
    facts: ReadonlySet<string>,
  ): void => {
    const satisfied = new Set<string>();
    const read = (name: string, to: FlowReader, readerOrder: number[]): void => {
      if (satisfied.has(name)) return;
      for (const fact of facts) {
        if (!fact.startsWith('u\0') && factName(fact) === name) record(fact, to, name, readerOrder);
      }
    };
    for (const event of events) {
      if (event.kind === 'use') {
        read(event.name, { kind: 'node', index: orig }, [0, orig]);
      } else if (event.kind === 'call') {
        for (const name of new Set(event.args)) {
          if (!locals.has(name)) continue;
          read(name, { kind: 'call', index: orig, call: event.call }, [
            1,
            orig,
            event.call.startIndex,
            event.call.endIndex,
          ]);
        }
      } else if ((event.kind === 'def' && event.definite) || event.kind === 'kill') {
        satisfied.add(event.name);
      }
    }
  };
  for (let x = 0; x < count; x += 1) {
    const orig = origin(x);
    if (orig < 2 || !reached.has(x)) continue;
    const { entry, steps } = flowOf(orig);
    if (typeOf(orig) === 'FOR') readPart(orig, entry, entrySets[x] ?? new Set<string>());
    readPart(orig, steps, inSets[x] ?? new Set<string>());
  }

  // Deferred calls (Option B).
  const defCount = new Map<string, number>();
  const defSite = new Map<string, string>();
  // The original index of a name's last definition node; -1 for a parameter.
  const defOrig = new Map<string, number>();
  const reachedOrig = new Set<number>();
  for (const x of reached) reachedOrig.add(origin(x));
  const killed = new Set<string>();
  for (const name of input.params) {
    if (!locals.has(name)) continue;
    defCount.set(name, (defCount.get(name) ?? 0) + 1);
    defSite.set(name, paramKey(name));
    defOrig.set(name, -1);
  }
  flows.forEach((nodeFlow, orig) => {
    for (const event of [...nodeFlow.entry, ...nodeFlow.steps]) {
      if (event.kind === 'def') {
        defCount.set(event.name, (defCount.get(event.name) ?? 0) + 1);
        defSite.set(event.name, nodeKey(orig, event.name));
        defOrig.set(event.name, orig);
      } else if (event.kind === 'kill') {
        killed.add(event.name);
      }
    }
  });
  for (const [nodeOrig, nodeFlow] of flows.entries()) {
    if (!reachedOrig.has(nodeOrig)) continue;
    for (const deferred of nodeFlow.deferred) {
      for (const name of new Set(deferred.args)) {
        const site = defSite.get(name);
        if (site === undefined || defCount.get(name) !== 1) continue;
        const defAt = defOrig.get(name) ?? -1;
        if (defAt >= 0 && !reachedOrig.has(defAt)) continue;
        if (killed.has(name) || handlerNames.has(name)) continue;
        record(site, { kind: 'deferred', call: deferred.call }, name, [
          2,
          deferred.call.startIndex,
          deferred.call.endIndex,
        ]);
      }
    }
  }

  return [...found.values()]
    .toSorted((a, b) => {
      for (let i = 0; i < a.order.length; i += 1) {
        const left = a.order[i] ?? '';
        const right = b.order[i] ?? '';
        if (left !== right) return left < right ? -1 : 1;
      }
      return 0;
    })
    .map(({ from, to, variable }) => ({ from, to, variable }));
}
