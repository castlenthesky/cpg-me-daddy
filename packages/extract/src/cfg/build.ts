// The statement-level CFG of one METHOD body (CPG layers phase 2, BMO-159; ND-14, controller decisions
// 220, 231 and 235). Pure: no I/O, no graph write. Nothing in the extractor calls it yet (L2c does).

import type { SyntaxNode } from '../contract';
import type { MethodCfg, StatementHook } from './types';

/**
 * SEAT (CPG layers phase 2): `body`'s CFG through `hook`; `undefined` when `hook.methodBody(body)` is
 * undefined (a damaged body) or `hook.statement` cannot read a statement at any depth: no statement
 * tier rather than a guessed one (reading 3.5).
 *
 * Nodes (MethodCfg): one per shape part. `statement` a STATEMENT of its type; `import` an IMPORT;
 * `return` a RETURN; `throw`, `break`, `continue` a CONTROL_STRUCTURE THROW, BREAK, CONTINUE; an IF per
 * if branch; WHILE; FOR; WITH; a TRY, a CATCH per handler and a FINALLY for `final`; a MATCH and a
 * CASE per case. Every statement list is built, even one no pair enters (after a jump, under a
 * literal condition that never holds): its nodes are unreachable, and their edges and out are kept.
 *
 * Edges are built with a frontier, the (node, kind) pairs control leaves a statement list by: linking
 * a frontier to a node gives each pair an edge of its own kind. A list runs its statements in turn,
 * each taking the previous one's out. The context holds the targets: `exc` (where an observed raise
 * of a may-raise header goes), `raise` (where an explicit raise goes; always a superset of `exc`),
 * `ret`, and inside a loop `brk` and `cont`. At the METHOD: `exc` none (a raise outside any try or
 * with is not modelled), `raise` and `ret` METHOD_RETURN, no loop. The body starts from
 * `(METHOD, next)` and its out links to METHOD_RETURN.
 * - A statement is linked from its list's frontier; a CATCH, a FINALLY, a later IF branch and a CASE
 *   from the pairs named below. Any node whose `header.raises` has an `exception` edge to each `exc`
 *   target of the context it runs in (a rule below may send it to `raise` instead).
 * - STATEMENT, IMPORT: out `(it, next)`. An `assert` STATEMENT goes to the `raise` targets instead.
 * - RETURN: `next` to each `ret` target; out none. THROW: `exception` to each `raise` target; out
 *   none. BREAK, CONTINUE: `next` to each `brk` / `cont` target (none outside a loop); out none.
 * - IF, each branch in turn: the first takes the frontier, a later one the previous `(IF, false)`.
 *   Its body takes `(IF, true)` unless `truth === false`; `(IF, false)` exists unless
 *   `truth === true`, and the last one's goes to `orelse` (or is out). Out: every body's out and the
 *   else part's.
 * - WHILE: its body takes `(WHILE, true)` unless `truth === false`, with `brk` collecting into the
 *   loop's out and `cont` the WHILE; the body's out links back to the WHILE. `(WHILE, false)`, unless
 *   `truth === true`, goes to `orelse` (or is out). Out: that, plus the breaks.
 * - FOR: as WHILE with no truth (`true` an item, `false` none left).
 * - WITH: its body runs with a collector put before `exc` and `raise`: what the body raises also
 *   leaves the WITH (`__exit__` may suppress it). Out: the body's out plus the collected pairs.
 * - TRY: the body starts from `(TRY, next)`; with handlers, its `exc` and `raise` are the first
 *   CATCH. The handlers and `orelse` run in the try's own context (the finally context below, else
 *   the enclosing one): `orelse` takes the body's out; each handler body takes `(CATCH, true)`;
 *   unless `catchAll`, `(CATCH, false)` goes to the next CATCH, or from the last to each `raise`
 *   target. Normal out: the body's (or orelse's) and every handler body's. With `star` (except*,
 *   PEP 654: each clause tests what earlier ones left), a handler body's out also goes to the next
 *   CATCH, and the last's also to each `raise` target (reading 3.2).
 * - With `final`, the body and the handlers run in a context whose `exc`, `raise`, `ret`, `brk` and
 *   `cont` (each only where the outer context has it) all lead to the FINALLY, recording the way in:
 *   exception, return, break, continue. The normal out (the way normal, when not empty) links to the
 *   FINALLY. The finally body runs in the outer context from `(FINALLY, next)`; its out, each pair
 *   keeping its own kind (reading 3.1), goes to the outer `raise` targets for the way exception,
 *   `ret` for return, `brk` for break, `cont` for continue, and is the try's out for the way normal.
 * - MATCH: the first CASE takes `(MATCH, next)`, each later one the previous `(CASE, false)` unless
 *   that case is irrefutable. Each case body takes `(CASE, true)`. Out: every case body's out, plus
 *   the last case's `(CASE, false)` unless it is irrefutable.
 */
export function buildMethodCfg(body: SyntaxNode, hook: StatementHook): MethodCfg | undefined {
  void body;
  void hook;
  throw new Error('SEAT: buildMethodCfg (CPG layers phase 2, BMO-159)');
}
