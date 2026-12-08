// The statement tier's reading of a METHOD body (CPG layers phase 2, BMO-159; ND-14, controller decisions
// 220 and 231). Language-neutral: an adapter's StatementHook (Python's in python.ts) reads its
// grammar's statements into StatementShapes, which the CFG builder (build.ts) turns into nodes and edges.
// Nothing here writes to the graph.

import type { CFG_KIND, CONTROL_STRUCTURE_TYPE, FOR_KIND, STATEMENT_TYPE } from '@cpg/model';
import type { SyntaxNode } from '../contract';

export type StatementType = (typeof STATEMENT_TYPE)[number];
export type ControlStructureType = (typeof CONTROL_STRUCTURE_TYPE)[number];
export type CfgKind = (typeof CFG_KIND)[number];
export type ForKind = (typeof FOR_KIND)[number];

/**
 * What one statement-tier node stands for and evaluates when it runs.
 * - `node`: its source, whose range the node takes: the whole statement, or the whole clause for an
 *   elif, an except, a finally and a case.
 * - `raises`: whether running it may raise (L1 design §2's "can raise"). The CFG gives a may-raise
 *   node an exception edge only where the function observes the raise.
 * - `calls`: HAS_CALL (controller decisions 220, 231): `s -> c` means running s MAY evaluate c, the
 *   same may-semantics as a CFG edge. So a call in an `and`/`or` operand, a ternary arm or a
 *   comprehension counts, though it may not run. A call s never runs has none: one in a lambda body,
 *   in a generator expression's lazy parts, in a local variable annotation (never evaluated in a
 *   function) or in a type alias value (evaluated lazily). Each is a node the adapter's
 *   `classifyExpression` emits a CALL for, in source pre-order, from the node's own source only (a
 *   compound statement's header, never its body).
 */
export interface Header {
  readonly node: SyntaxNode;
  readonly raises: boolean;
  readonly calls: readonly SyntaxNode[];
  /**
   * U11.5 (decisions 312 Q0b and 314): the function-like expressions (arrows, function expressions,
   * class expressions' methods) inside `node`, outermost only, in source order. Their bodies are no
   * part of this node: the MCP locator answers no-statement-tier inside them (C-MCP A4). Absent or
   * empty: none. Python's hook never sets it.
   */
  readonly closures?: readonly SyntaxNode[];
}

/** A STATEMENT a shape carries besides its own node (a classic for's init and update). */
interface Part {
  readonly type: StatementType;
  readonly header: Header;
}

/** One clause of a switch: a CASE node, except a `default` clause, which has none (decision 314). */
export interface Clause {
  /** The clause (`case x: ...` or `default: ...`): a CASE's range and header. */
  readonly header: Header;
  readonly isDefault: boolean;
  readonly body: readonly SyntaxNode[];
}

/** A branch of an `if` (the `if` itself, or one `elif`): an IF node. */
export interface Branch {
  readonly header: Header;
  /** The condition's truth when the compiler folds its jump (`while True`, `if not 0`, L5d), else `undefined`. */
  readonly truth: boolean | undefined;
  readonly body: readonly SyntaxNode[];
}

/** One `except` clause: a CATCH node. `catchAll` (a bare `except:`) has no no-match outcome. */
export interface Handler {
  readonly header: Header;
  readonly catchAll: boolean;
  readonly body: readonly SyntaxNode[];
}

/**
 * One `case` clause: a CASE node. `irrefutable` when it always matches (no no-match outcome). `truth`:
 * its guard's, when the compiler folds the guard's jump (L5d), else `undefined` (no guard too).
 */
export interface Case {
  readonly header: Header;
  readonly irrefutable: boolean;
  readonly truth: boolean | undefined;
  readonly body: readonly SyntaxNode[];
}

/**
 * One body statement as the adapter reads it. Its statement lists (`body`, `orelse`, ...) hold
 * statement nodes only, in source order: no comment. An absent else part is `[]`.
 * - `statement`: a STATEMENT of `type`; `import`: the IMPORT Pass B emits; `return`: a RETURN;
 * - `throw`, `break`, `continue`: a CONTROL_STRUCTURE THROW, BREAK, CONTINUE;
 * - `if`: an IF per branch; `while`, `for`: a WHILE, a FOR (with its else part); `with`: a WITH;
 * - `try`: a TRY (`header`), a CATCH per handler, a FINALLY for `final`; `star` for `except*`;
 * - `match`: a MATCH (`header`) and a CASE per case.
 * - U11.5: `do` a DO; `switch` a SWITCH and a CASE per non-default clause; `labeled` and `block` no node.
 */
export type StatementShape =
  | { readonly kind: 'statement'; readonly type: StatementType; readonly header: Header }
  | { readonly kind: 'import' | 'return' | 'throw'; readonly header: Header }
  | {
      readonly kind: 'break' | 'continue';
      readonly header: Header;
      /** U11.5: `break L` / `continue L`'s label. Absent: the innermost target. */
      readonly label?: string;
    }
  | {
      readonly kind: 'if';
      readonly branches: readonly [Branch, ...Branch[]];
      readonly orelse: readonly SyntaxNode[];
    }
  | {
      readonly kind: 'while';
      readonly header: Header;
      readonly truth: boolean | undefined;
      readonly body: readonly SyntaxNode[];
      readonly orelse: readonly SyntaxNode[];
      /**
       * U11.5 (decision 314): `false` for a language with no asynchronous exception at a loop's back
       * jump (TypeScript): the WHILE gets no L5b back-jump `exception` edge. Absent: CPython's rule.
       */
      readonly backJumpRaises?: false;
    }
  | {
      readonly kind: 'for';
      readonly header: Header;
      readonly body: readonly SyntaxNode[];
      readonly orelse: readonly SyntaxNode[];
      /** U11.5: which TypeScript loop (the FOR node's `for_kind`). Absent: Python's for. */
      readonly forKind?: ForKind;
      /** `classic` only: the init, a STATEMENT run once before the FOR. */
      readonly init?: Part;
      /** `classic` only: the update, a STATEMENT run after the body and every `continue`. */
      readonly update?: Part;
      /** `classic` only: the test's truth when it is a literal, `true` when it is absent. */
      readonly truth?: boolean;
    }
  | {
      /** U11.5: `do body while (cond)`: a DO node, the condition, run after the body. */
      readonly kind: 'do';
      readonly header: Header;
      readonly truth: boolean | undefined;
      readonly body: readonly SyntaxNode[];
    }
  | {
      /** U11.5: a SWITCH (the discriminant) and a CASE per non-default clause. */
      readonly kind: 'switch';
      readonly header: Header;
      readonly clauses: readonly Clause[];
    }
  | {
      /** U11.5: `label: body`. No node: `break label` (and `continue label` on a loop) targets `body`. */
      readonly kind: 'labeled';
      /** The labelled statement itself, `raises` false and no calls: the builder makes no node of it. */
      readonly header: Header;
      readonly label: string;
      readonly body: SyntaxNode;
    }
  | {
      /** U11.5: a block statement `{ ... }`. No node: its statements run in turn. */
      readonly kind: 'block';
      /** The block itself, `raises` false and no calls: the builder makes no node of it. */
      readonly header: Header;
      readonly body: readonly SyntaxNode[];
    }
  | {
      readonly kind: 'with';
      readonly header: Header;
      /** Its context managers, as CPython's `ast.With.items` counts them (`with a, b` 2, `with (a, b) as c` 1). */
      readonly items: number;
      /**
       * Whether an item's `as` target, parentheses removed, is not a bare name (an attribute, a
       * subscript, a tuple or list): its store can raise after that item's `__enter__` (L5b).
       */
      readonly storeRaises: boolean;
      readonly body: readonly SyntaxNode[];
    }
  | {
      readonly kind: 'try';
      readonly header: Header;
      readonly star: boolean;
      readonly body: readonly SyntaxNode[];
      readonly handlers: readonly Handler[];
      readonly orelse: readonly SyntaxNode[];
      readonly final?: { readonly header: Header; readonly body: readonly SyntaxNode[] };
    }
  | { readonly kind: 'match'; readonly header: Header; readonly cases: readonly Case[] };

/** An adapter's reading of statements (phase 2: Python's, python.ts `pythonStatements`). */
export interface StatementHook {
  /**
   * A METHOD body's statements, or `undefined` when the body holds a syntax error anywhere (decision
   * 220: such a METHOD gets no statement tier, so no flow is invented over damaged code).
   */
  methodBody(body: SyntaxNode): readonly SyntaxNode[] | undefined;
  /**
   * One statement of a list `methodBody` or a shape gave; `undefined` for one the adapter cannot
   * read, which drops its METHOD's whole tier (never a guessed one).
   */
  statement(node: SyntaxNode): StatementShape | undefined;
  /**
   * The grammar's reaching-definition reader (L4b.2): when present, every METHOD whose tier is written
   * also gets its statement-level REACHING_DEF (cfg/dataflow.ts over this hook).
   */
  readonly flow?: FlowHook;
}

/**
 * What Pass B's sparse REACHING_DEF rule must know about one walked METHOD (L4b.2, controller
 * decision 281 Q-B (b) and Q-C), by the language's scoping rules (Python: CPython's symtable).
 */
export interface FunctionNames {
  /** Its local names: its parameters and every name its body binds, less those it declares global. */
  readonly locals: ReadonlySet<string>;
  /** The parameters its body binds again, or a nested scope writes as nonlocal. */
  readonly rebound: ReadonlySet<string>;
  /** The names it declares global and binds. */
  readonly writtenGlobals: ReadonlySet<string>;
}

/** A grammar's reading of FunctionNames from a METHOD's definition node; `undefined`: not a function. */
export type FunctionNamesHook = (definition: SyntaxNode) => FunctionNames | undefined;

/**
 * What Pass B must know about a def or class statement besides its `FunctionScope` or `ClassScope`
 * (controller decision 350d), by the language's scoping rules.
 */
export interface DefinitionNames {
  /** Its type parameter names (PEP 695), bound in an annotation scope around the definition. */
  readonly typeParams: readonly string[];
  /** Parts of its `definitionParts` evaluated outside that scope: a def's parameter defaults. */
  readonly outside: readonly SyntaxNode[];
  /** A class body's own `global` names, each with the nodes of that body that bind it. */
  readonly classGlobals: ReadonlyMap<string, readonly SyntaxNode[]>;
}

/** A grammar's reading of DefinitionNames; `undefined`: not a def or class statement. */
export type DefinitionNamesHook = (node: SyntaxNode) => DefinitionNames | undefined;

/**
 * A node of one METHOD's statement tier. METHOD and METHOD_RETURN have no header: their range is the
 * METHOD's. Every other node takes its header's: TRY the try statement, CATCH an except clause,
 * FINALLY the finally clause, IF an if statement or an elif clause, CASE a case clause.
 */
export type CfgNode =
  | { readonly label: 'METHOD' | 'METHOD_RETURN' }
  | { readonly label: 'STATEMENT'; readonly type: StatementType; readonly header: Header }
  | {
      readonly label: 'CONTROL_STRUCTURE';
      readonly type: ControlStructureType;
      readonly header: Header;
      /** U11.5: a FOR's `forKind`, when its shape has one. */
      readonly forKind?: ForKind;
      /** U11.5: a BREAK's or CONTINUE's shape `label` (the node's `label` property), when it has one. */
      readonly jumpLabel?: string;
      /** U11.5: set on a CASE of a `switch` (never on a `match`'s). */
      readonly inSwitch?: true;
    }
  | { readonly label: 'RETURN' | 'IMPORT'; readonly header: Header };

/** A CFG edge between two indices of `MethodCfg.nodes`. */
export interface CfgEdge {
  readonly from: number;
  readonly to: number;
  readonly kind: CfgKind;
}

/**
 * One METHOD's statement-level CFG (build.ts `buildMethodCfg`).
 * - `nodes`: `[0]` METHOD, `[1]` METHOD_RETURN, then one per statement-tier node in source order of
 *   their headers' starts (L2c mints per-label pre-order ids from it).
 * - `edges`: one per (from, to, kind), sorted by `from`, then `to`, then kind in CFG_KIND order.
 * - `unreachable`: the indices, ascending, of nodes no CFG path from METHOD reaches: a statement after
 *   a jump, a body under a literal condition that never holds, METHOD_RETURN after an endless loop.
 */
export interface MethodCfg {
  readonly nodes: readonly CfgNode[];
  readonly edges: readonly CfgEdge[];
  readonly unreachable: readonly number[];
}

/**
 * One METHOD's CFG with each finally body copied once per way in (L1 design §2; build.ts
 * `expandFinally`), the graph CDG is computed on (cdg.ts). `origin[i]` is the index in
 * `MethodCfg.nodes` of the node expanded node i is a copy of: `[0]` is the METHOD and `[1]` the
 * METHOD_RETURN, each its own only copy. `edges` join expanded indices, kinds kept.
 */
export interface ExpandedCfg {
  readonly origin: readonly number[];
  readonly edges: readonly CfgEdge[];
  /**
   * The `exception` edges, among `edges`, from a WITH copy that only its way on makes (build.ts
   * `buildMethodCfg`, WITH): not also an edge to one of its `exc` targets. Present only when there
   * is one (L5b).
   */
  readonly onward?: readonly CfgEdge[];
}

/**
 * One step of a statement-tier node's evaluation, in CPython's order (L4 design Q1; controller
 * decision 271). Only the function's locals appear in `use`, `def` and `kill`.
 * - `use`: the node reads the local `name` (a load, outside any scope nested in the node).
 * - `def`: the node binds the local `name`. `definite` is false when the binding may not happen each
 *   time the node takes an edge it binds on: under an `and`/`or` operand after the first, a ternary
 *   arm, a chained comparison's comparands after the second, or inside a comprehension. Which edges a
 *   node binds on is L4b's edge rule (a FOR's target and a CASE's captures on its true edge only).
 * - `kill`: the node unbinds the local `name` (`del name`).
 * - `call`: the node evaluates `call`, a node the adapter's classifyExpression emits a CALL for, here,
 *   after its callee and arguments. `args`: its bare-name arguments, in order (a positional argument,
 *   then a keyword argument's value, that is an identifier), local or not, except a name a
 *   comprehension enclosing the call binds (unless the call is in that comprehension's first
 *   iterable, which runs in the enclosing scope).
 * - `raise`: a step that can raise; every step not on the adapter's closed list of steps that cannot
 *   (decisions 274 and 275), any name load included. A def before a later `raise` of the same node can
 *   be the state the node's exception edge carries; a definite def or kill before the node's first
 *   `raise` replaces the incoming state there. Never two in a row: two adjacent raises are one.
 *   `unbound` (decision 282, amending 274 and 275): set when the raise can come only from loading or
 *   deleting the local `unbound` (a `use` or `kill` name: a function local outside any comprehension
 *   mask), which raises only while that local is unbound. A raise merged from two adjacent raises keeps
 *   `unbound` only when both have the same one; any other merge has none.
 */
export type FlowEvent =
  | { readonly kind: 'use'; readonly name: string }
  | { readonly kind: 'def'; readonly name: string; readonly definite: boolean }
  | { readonly kind: 'kill'; readonly name: string }
  | { readonly kind: 'call'; readonly call: SyntaxNode; readonly args: readonly string[] }
  | { readonly kind: 'raise'; readonly unbound?: string };

/** A call that runs later than its node (a lambda body, a generator's lazy part): Q2's deferred CALL. */
interface DeferredCall {
  readonly call: SyntaxNode;
  /** Its bare-name arguments that are the function's locals (no scope between binds them), in order. */
  readonly args: readonly string[];
}

/**
 * One statement-tier node's evaluation (FlowHook.flow).
 * - `entry`: a FOR header's loop-entry steps (its iterable, then `iter()`); `[]` for any other node.
 * - `steps`: what runs each time the node runs (a FOR's: `next()`, then its target).
 * - `deferred`: its deferred calls that have bare-name local arguments, in source pre-order.
 */
export interface NodeFlow {
  /**
   * A `with_statement`'s: the position in `steps` of the first `raise` an `__exit__` protects (L5b):
   * just after its first item's `__enter__` `raise`, or that `raise` itself when the next `raise`
   * merged into it (no event between them, so the same state). Absent for any other node.
   */
  readonly onward?: number;
  readonly entry: readonly FlowEvent[];
  readonly steps: readonly FlowEvent[];
  readonly deferred: readonly DeferredCall[];
}

/** An adapter's reading of reaching-definition events (phase 2: python-flow.ts `pythonFlow`). */
export interface FlowHook {
  /** The names a function definition's REACHING_DEF analysis tracks, or `undefined` for another node. */
  locals(definition: SyntaxNode): ReadonlySet<string> | undefined;
  /** The flow of the statement-tier node whose Header.node is `header`, over the given locals. */
  flow(header: SyntaxNode, locals: ReadonlySet<string>): NodeFlow;
  /**
   * The name a CATCH's header node (an exception clause) binds and unbinds again on every way out of
   * its body (Python's implicit `del e` of `except ... as e`), or `undefined` when it binds none or
   * `clause` is not one (L4b.1, controller decision 281).
   */
  handlerName(clause: SyntaxNode): string | undefined;
}
