// METHOD.cyclomatic_complexity (owner request 2026-12-23; the schema's R6 property, written for the first
// time): McCabe's cyclomatic complexity of one METHOD with a statement tier, from its CFG and its body.

import type { SyntaxNode } from '../contract';
import type { MethodCfg } from './types';

/**
 * SEAT (owner request 2026-12-23): 1 plus the METHOD's decisions, the places where its code takes one
 * of two ways (McCabe 1976, counted as decision points). Every one counts, reachable or not: it is a
 * measure of the code, not of what runs.
 *
 * From `cfg`, each CONTROL_STRUCTURE node of type
 * - IF: an `if`, and each `elif` or `else if` (each is an IF of its own);
 * - WHILE, DO, FOR: a loop, `while True` and `for (;;)` too;
 * - CATCH: an `except` or `catch` clause, a bare `except:` too;
 * - CASE that has a `false` edge: a case that may not match. A `default:` has no CASE node, and an
 *   irrefutable `case _:` has no `false` edge: neither decides anything.
 * Not counted: SWITCH, MATCH, TRY, FINALLY, WITH (their cases, catches and bodies are), and every jump.
 *
 * From `body`, outside every function and class nested in it (each is a METHOD or TYPE_DECL of its own,
 * with its own count), each
 * - `&&`, `||`, `??`, `&&=`, `||=` and `??=` (TypeScript and JavaScript);
 * - `c ? a : b` (TypeScript and JavaScript) and `a if c else b` (Python);
 * - `and`, `or` (Python): `a and b and c` is two;
 * - `for` and `if` clause of a Python comprehension: `[x for x in xs if x]` is two.
 */
export function cyclomaticComplexity(_cfg: MethodCfg, _body: SyntaxNode): number {
  throw new Error('SEAT: cyclomaticComplexity');
}
