// Statement-level reaching definitions of one METHOD (CPG layers phase 2 part L4b.1, U11.4.1; ND-14; L4
// design Q1-Q5 and controller decisions 271, 274, 275, 277, 281 and 282): computed on the CFG with each
// finally copied per way in (build.ts `expandFinally`), projected onto the stored nodes, over an
// adapter's FlowHook events. Pure: no I/O, no graph write. L4b.2 writes the result as REACHING_DEF.

import type { SyntaxNode } from '../contract';
import type { FlowHook, MethodCfg, StatementHook } from './types';

/** Where a definition is: a parameter (bound at METHOD entry), or a node of `MethodCfg.nodes`. */
export type FlowSource =
  | { readonly kind: 'param'; readonly name: string }
  | { readonly kind: 'node'; readonly index: number };

/**
 * What reads a definition:
 * - `node`: the node of `MethodCfg.nodes` at `index`, by a `use` event;
 * - `call`: the call `call` that the node at `index` evaluates (a `call` event), by a bare argument;
 * - `deferred`: a deferred call (NodeFlow.deferred: a lambda body's, a generator's lazy part's), by a
 *   bare argument.
 */
export type FlowReader =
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

/**
 * SEAT (L4b.1): the reaching definitions of one METHOD, or `undefined` when `flow.locals(definition)`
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
 * - the implicit `del` of `except ... as e` (`flow.handlerName` of a CATCH's header node gives e, when e
 *   is in `locals`): an edge from an expanded node in that handler's body to one outside it also
 *   removes every definition of e and adds (unbound, e). The handler's body is the nodes whose header node lies within the
 *   CATCH's header node (its start and end), the CATCH itself excluded, judged by each copy's original;
 *   METHOD_RETURN is outside every handler.
 *
 * IN of an expanded node is the union of its predecessors' out on the edges into it, except for a FOR:
 * - ENTRY of a FOR copy is the union over its predecessors that are NOT back edges; a back edge is
 *   one from a copy whose original's header node lies within the FOR's header node (the for statement:
 *   its body, a `continue` in it, a finally copy inside it), the FOR itself excluded;
 * - its IN is `transfer(entry, ENTRY)` (its `NodeFlow.entry`: the iterable, then `iter()`) united with
 *   the back edges' out;
 * - its `exception` out also unites the exception cuts of `entry` over ENTRY (`iter()` raised), each
 *   with `entry`'s own `raise` positions and the same rule for a `raise` with `unbound`.
 * The least fixpoint of these equations.
 *
 * Reads, for each expanded node (copies give their original's reads), over `entry` with ENTRY (a FOR
 * only) and over `steps` with IN, each part on its own:
 * - a `use` of x reads every definition of x in the part's input (an unbound fact is no source), unless a `def` with `definite` or a
 *   `kill` of x comes earlier in the same part (then it is satisfied inside the node: no reader); after
 *   a `def` that is not definite it still reads the input (the node's own definition is no reader);
 * - a `call` reads, for each of its `args` in `locals` (each once), the same way: reader `call` with
 *   the node's index and the call;
 * - self reads are real (a loop's `x = x + 1` reads its own definition).
 *
 * Deferred calls (L4 Q2 Option B): each node's `NodeFlow.deferred` (each original node once). For each
 * argument x of a deferred call (each once): when x has exactly ONE definition in the METHOD (the
 * `def` events of every node's `entry` and `steps`, plus x as a parameter in `locals`, counted
 * together), no node has a `kill` of x, and x is no CATCH's `handlerName`, one reaching definition
 * from that definition to reader `deferred` (any later read sees that definition or nothing).
 *
 * Result: each (from, to, variable) once, calls told apart by their start and end. Order: by reader
 * (`node` readers by index, then `call` readers by index, then the call's start, then its end, then
 * `deferred` readers by the call's start, then its end), then by source (params in `params` order,
 * then nodes by index), then by variable (code-unit order).
 */
export function reachingDefinitions(input: FlowInput): readonly ReachingDefinition[] | undefined {
  void input;
  throw new Error('SEAT: reachingDefinitions (L4b.1)');
}
