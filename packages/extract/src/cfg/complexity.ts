// METHOD.cyclomatic_complexity (owner request 2026-12-23; the schema's R6 property), and since loop 14
// (sprint 14A, loop 14 decision 647) METHOD.cognitive_complexity and METHOD.max_nesting_depth: three numbers
// of one METHOD with a statement tier, from its CFG and one walk of its code.

import type { SyntaxNode } from '../contract';
import type { MethodCfg } from './types';

/** The three numbers of one METHOD. */
export interface Complexity {
  readonly cyclomatic: number;
  readonly cognitive: number;
  readonly nesting: number;
}

/** What a METHOD's numbers are counted over. */
export interface MethodCode {
  readonly body: SyntaxNode;
  /**
   * Its parameter list, where a call of it evaluates the list's defaults: TypeScript's and JavaScript's
   * (loop 13 decision 622). Absent for Python: a default runs where the `def` stands, and counts there.
   */
  readonly parameters?: SyntaxNode;
  /** `bodyKey` of each nested function's body that is a METHOD of its own. */
  readonly methodBodies: ReadonlySet<string>;
}

/** How `MethodCode.methodBodies` names a body: its start and end. */
export const bodyKey = (body: SyntaxNode): string =>
  `${String(body.startIndex)}-${String(body.endIndex)}`;

/**
 * SEAT (sprint 14A, red). All three count the METHOD's own code: its body and `parameters`, less each nested function that
 * is a METHOD (it has its own numbers, from nesting 0; but a Python def's defaults run where the def stands,
 * and count there) and each nested class (its methods are METHODs; its field values, static blocks and class
 * body statements are no function's, and are in no number). A nested
 * function that is no METHOD (a Python lambda, a few TypeScript and JavaScript arrows and function
 * expressions) has no numbers of its own, so its code counts here. Everything counts, reachable or not.
 *
 * **cyclomatic** (McCabe 1976, counted as decision points): 1, plus one for each place where the code takes
 * one of two ways. From `cfg`, each CONTROL_STRUCTURE node of type
 * - IF: an `if`, and each `elif` or `else if` (each is an IF of its own);
 * - WHILE, DO, FOR: a loop, `while True` and `for (;;)` too;
 * - CATCH: an `except` or `catch` clause, a bare `except:` too;
 * - CASE that has a `false` edge: a case that may not match. A `default:` has no CASE node, and an
 *   irrefutable `case _:` has no `false` edge: neither decides anything.
 * Not counted: SWITCH, MATCH, TRY, FINALLY, WITH (their cases, catches and bodies are), and every jump.
 * A nested function that is no METHOD has no CFG: its `if`s, loops, catches and `case`s count the same.
 * From the code, each
 * - `&&`, `||`, `??`, `&&=`, `||=` and `??=` (TypeScript and JavaScript);
 * - `c ? a : b` (TypeScript and JavaScript) and `a if c else b` (Python);
 * - `and`, `or` (Python): `a and b and c` is two;
 * - `for` and `if` clause of a Python comprehension: `[x for x in xs if x]` is two. A `case` guard's
 *   `if` is no such clause: its CASE counts it.
 *
 * **cognitive** (G. Ann Campbell, SonarSource, "Cognitive Complexity", version 1.7, 2023): 0, plus
 * - 1, and 1 more for each level it is nested in: an `if`, a conditional expression, a `switch` or `match`
 *   (its cases nothing), a loop, a `catch` or `except` clause;
 * - 1, whatever its nesting: an `else if` or `elif`; an `else`, a Python loop's and `try`'s too; a `break`
 *   or `continue` to a label; each run of like logical operators (`&&`, `||`, `and`, `or`), read left to
 *   right through parentheses and type assertions: `a && b && c` is 1, `a && b || c` is 2. A `!` or `not`
 *   starts a new run.
 * One level deeper are the branches of an `if`, `else if`, `else` and conditional expression, the body of a
 * loop or a catch, the cases of a `switch` or `match`, and a nested function that is no METHOD. A condition,
 * a loop's header and a `switch`'s subject are not.
 * Nothing for: `try`, `finally`, `with`, an early exit, `??`, `?.`, the logical assignments, and a
 * comprehension's clauses (shorthand).
 * Two departures from the paper. It adds a nested function's score, one level deeper, to the function around
 * it; here only one that is no METHOD. And it adds 1 for each method in a recursion cycle, which one file
 * cannot show: this number leaves it out, and cpg analyze's `complexity` rule adds it from the CALLS edges.
 *
 * **nesting**: the deepest level at which an `if`, conditional expression, `switch`, `match`, loop or catch
 * stands, counting itself: 0 without one, 1 for one `if`, 2 for an `if` in a loop. An `else if` stands where
 * its `if` does.
 */
export function complexityOf(_cfg: MethodCfg, _code: MethodCode): Complexity {
  throw new Error('SEAT: sprint 14A, red');
}

/**
 * REAL (owner request 2026-12-23): 1 plus the METHOD's decisions, the places where its code takes one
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
 * - `for` and `if` clause of a Python comprehension: `[x for x in xs if x]` is two. A `case` guard's
 *   `if` is no such clause: its CASE counts it.
 */
export function cyclomaticComplexity(cfg: MethodCfg, body: SyntaxNode): number {
  const falseFrom = new Set(cfg.edges.flatMap((e) => (e.kind === 'false' ? [e.from] : [])));
  let decisions = 0;
  cfg.nodes.forEach((node, index) => {
    if (node.label !== 'CONTROL_STRUCTURE') return;
    if (node.type === 'CASE') {
      if (falseFrom.has(index)) decisions += 1;
    } else if (BRANCHING.has(node.type)) {
      decisions += 1;
    }
  });
  return 1 + decisions + expressionDecisions(body);
}

/** The CONTROL_STRUCTURE types that always choose between two ways (CASE is read by its edges). */
const BRANCHING: ReadonlySet<string> = new Set(['IF', 'WHILE', 'DO', 'FOR', 'CATCH']);

/** A function or class nested in a body: its code is counted where it is a METHOD of its own. */
const NESTED: ReadonlySet<string> = new Set([
  // TypeScript, TSX and JavaScript
  'function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'generator_function_declaration',
  'arrow_function',
  'method_definition',
  'class',
  'class_declaration',
  'abstract_class_declaration',
  // Python
  'function_definition',
  'lambda',
  'class_definition',
]);

/** The operators of a binary or an assignment expression that choose whether to go on. */
const SHORT_CIRCUIT: ReadonlySet<string> = new Set(['&&', '||', '??', '&&=', '||=', '??=']);

/** One decision each, whatever their operands. */
const ALWAYS: ReadonlySet<string> = new Set([
  'ternary_expression',
  'conditional_expression',
  'boolean_operator',
  'for_in_clause',
  'if_clause',
]);

/** The decisions `node`'s expressions hold, outside its nested functions and classes. */
function expressionDecisions(root: SyntaxNode): number {
  let count = 0;
  const stack: SyntaxNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (ALWAYS.has(node.type)) {
      count += 1;
    } else if (
      node.type === 'binary_expression' ||
      node.type === 'augmented_assignment_expression'
    ) {
      const operator = node.childForFieldName('operator')?.type;
      if (operator !== undefined && SHORT_CIRCUIT.has(operator)) count += 1;
    }
    // A `case` guard is an `if_clause` too, but its CASE's `false` edge counts it already.
    const guard = node.type === 'case_clause' ? node.childForFieldName('guard') : null;
    for (const child of node.namedChildren) {
      if (NESTED.has(child.type) || (guard !== null && sameNode(child, guard))) continue;
      stack.push(child);
    }
  }
  return count;
}

/** Whether two reads are the one node: a native node is a fresh object on every read. */
const sameNode = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;
