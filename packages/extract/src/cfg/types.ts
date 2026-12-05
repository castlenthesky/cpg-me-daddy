// The statement tier's reading of a METHOD body (CPG layers phase 2, BMO-159; ND-14, controller decisions
// 220 and 231). Language-neutral: an adapter's StatementHook (Python's in python.ts) reads its
// grammar's statements into StatementShapes, which the CFG builder (build.ts) turns into nodes and edges.
// Nothing here writes to the graph.

import type { CFG_KIND, CONTROL_STRUCTURE_TYPE, STATEMENT_TYPE } from '@cpg/model';
import type { SyntaxNode } from '../contract';

export type StatementType = (typeof STATEMENT_TYPE)[number];
export type ControlStructureType = (typeof CONTROL_STRUCTURE_TYPE)[number];
export type CfgKind = (typeof CFG_KIND)[number];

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
}

/** A branch of an `if` (the `if` itself, or one `elif`): an IF node. */
export interface Branch {
  readonly header: Header;
  /** The condition's truth when it is a literal (`while True`, `if 0`), else `undefined`. */
  readonly truth: boolean | undefined;
  readonly body: readonly SyntaxNode[];
}

/** One `except` clause: a CATCH node. `catchAll` (a bare `except:`) has no no-match outcome. */
export interface Handler {
  readonly header: Header;
  readonly catchAll: boolean;
  readonly body: readonly SyntaxNode[];
}

/** One `case` clause: a CASE node. `irrefutable` when it always matches (no no-match outcome). */
export interface Case {
  readonly header: Header;
  readonly irrefutable: boolean;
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
 */
export type StatementShape =
  | { readonly kind: 'statement'; readonly type: StatementType; readonly header: Header }
  | { readonly kind: 'import' | 'return' | 'throw' | 'break' | 'continue'; readonly header: Header }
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
    }
  | {
      readonly kind: 'for';
      readonly header: Header;
      readonly body: readonly SyntaxNode[];
      readonly orelse: readonly SyntaxNode[];
    }
  | { readonly kind: 'with'; readonly header: Header; readonly body: readonly SyntaxNode[] }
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
}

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
}
