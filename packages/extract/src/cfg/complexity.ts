// METHOD.cyclomatic_complexity (owner request 2026-12-23; the schema's R6 property, written for the first
// time): McCabe's cyclomatic complexity of one METHOD with a statement tier, from its CFG and its body.

import type { SyntaxNode } from '../contract';
import type { MethodCfg } from './types';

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
