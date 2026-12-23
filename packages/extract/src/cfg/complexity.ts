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
 * REAL. All three count the METHOD's own code: its body and `parameters`, less each nested function that
 * is a METHOD (it has its own numbers, from nesting 0; but a Python def's defaults run where the def stands,
 * and count there) and each nested class, whole (its methods are METHODs; its bases, field values, static
 * blocks and class body statements are in no number). A nested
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
 *   right through parentheses and type assertions: `a && b && c` is 1, `a && b || c` is 2. What a `!` or
 *   `not` negates has runs of its own, and the one around it goes on: `a && !(b && c) && d` is 2.
 * One level deeper are the branches of an `if`, `else if`, `else` and conditional expression, the body of a
 * loop or a catch, the cases of a `switch` or `match` with their guards, and a nested function that is no
 * METHOD, its parameters too. A condition, a loop's header and a `switch`'s subject are not.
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
export function complexityOf(cfg: MethodCfg, code: MethodCode): Complexity {
  let cyclomatic = 1 + cfgDecisions(cfg);
  let cognitive = 0;
  let nesting = 0;
  const stack: Item[] = [];

  /** Queues the node's named children, those `inner` picks one level deeper. */
  const descend = (item: Item, inner: (child: SyntaxNode) => boolean): void => {
    const { node, level, folded } = item;
    for (const child of node.namedChildren) {
      stack.push({ node: child, level: inner(child) ? level + 1 : level, folded });
    }
  };
  /** A statement that decides: the CFG has counted it, but for one in a function that has none. */
  const decides = (item: Item): void => {
    if (item.folded) cyclomatic += 1;
  };
  const structure = (item: Item): void => {
    cognitive += 1 + item.level;
    nesting = Math.max(nesting, item.level + 1);
  };
  /** The parts of an `if`, `else if` or `elif`: an else part is a clause of its own. */
  const branch = (item: Item): void => {
    decides(item);
    descend(item, isField(item.node, 'consequence'));
  };

  /** A run of logical operators from its outermost one: 1 at the first and at each change. */
  const run = (first: Item): void => {
    const operators: { readonly at: number; readonly text: string }[] = [];
    const parts = [first.node];
    for (let node = parts.pop(); node !== undefined; node = parts.pop()) {
      const operator = logicalOperator(node);
      if (operator !== undefined) operators.push({ at: operator.startIndex, text: operator.type });
      const [left, ...rest] = node.namedChildren;
      if (operator !== undefined || TRANSPARENT.has(node.type)) {
        parts.push(...node.namedChildren);
      } else if (left !== undefined && startsInMisreading(node)) {
        parts.push(left);
        stack.push(...rest.map((part) => ({ ...first, node: part })));
      } else {
        stack.push({ ...first, node });
      }
    }
    cyclomatic += operators.length;
    let previous: string | undefined;
    for (const { text } of operators.toSorted((a, b) => a.at - b.at)) {
      if (text !== previous) cognitive += 1;
      previous = text;
    }
  };

  const visit = (item: Item): void => {
    const { node, level } = item;
    const { type } = node;
    if (CLASSES.has(type)) return;
    if (FUNCTIONS.has(type)) {
      const body = node.childForFieldName('body');
      if (body === null || !code.methodBodies.has(bodyKey(body))) {
        stack.push(...node.namedChildren.map((n) => ({ node: n, level: level + 1, folded: true })));
        return;
      }
      // Python evaluates a def's defaults where the def stands: here.
      const defaults = type === 'function_definition' ? node.childForFieldName('parameters') : null;
      if (defaults !== null) stack.push({ ...item, node: defaults });
    } else if (type === 'if_statement') {
      structure(item);
      branch(item);
    } else if (type === 'elif_clause') {
      cognitive += 1;
      branch(item);
    } else if (type === 'else_clause') {
      cognitive += 1;
      const elseIf = node.namedChildren.find((child) => child.type === 'if_statement');
      if (elseIf === undefined) descend(item, always);
      else branch({ ...item, node: elseIf });
    } else if (LOOPS.has(type)) {
      structure(item);
      decides(item);
      descend(item, isField(node, 'body'));
    } else if (CATCHES.has(type)) {
      structure(item);
      decides(item);
      descend(item, (child) => child.type === 'statement_block' || child.type === 'block');
    } else if (type === 'switch_statement' || type === 'match_statement') {
      structure(item);
      descend(item, isField(node, 'body'));
    } else if (type === 'ternary_expression' || type === 'conditional_expression') {
      structure(item);
      cyclomatic += 1;
      const condition = conditionOf(node);
      descend(item, (child) => condition === undefined || !sameNode(child, condition));
    } else if (type === 'case_clause') {
      // Its guard is an `if_clause`, as a comprehension's is, but the CASE's `false` edge counts it.
      const isGuard = isField(node, 'guard');
      const parts = node.namedChildren.flatMap((n) => (isGuard(n) ? n.namedChildren : [n]));
      stack.push(...parts.map((part) => ({ ...item, node: part })));
    } else if (logicalOperator(node) !== undefined) {
      run(item);
    } else {
      if (type === 'switch_case') decides(item);
      else if (isJumpToLabel(node)) cognitive += 1;
      else if (COMPREHENSION.has(type) || isShortCircuit(node)) cyclomatic += 1;
      descend(item, never);
    }
  };

  if (code.parameters !== undefined) {
    stack.push({ node: code.parameters, level: 0, folded: false });
  }
  stack.push({ node: code.body, level: 0, folded: false });
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) visit(item);
  return { cyclomatic, cognitive, nesting };
}

/** A node to read: its nesting level, and whether it stands in a nested function that is no METHOD. */
interface Item {
  readonly node: SyntaxNode;
  readonly level: number;
  readonly folded: boolean;
}

const always = (): boolean => true;
const never = (): boolean => false;

/** The decisions among the CFG's nodes. */
function cfgDecisions(cfg: MethodCfg): number {
  const falseFrom = new Set(cfg.edges.flatMap((e) => (e.kind === 'false' ? [e.from] : [])));
  return cfg.nodes.filter(
    (node, index) =>
      node.label === 'CONTROL_STRUCTURE' &&
      (node.type === 'CASE' ? falseFrom.has(index) : BRANCHING.has(node.type)),
  ).length;
}

/** The CONTROL_STRUCTURE types that always choose between two ways (CASE is read by its edges). */
const BRANCHING: ReadonlySet<string> = new Set(['IF', 'WHILE', 'DO', 'FOR', 'CATCH']);

const FUNCTIONS: ReadonlySet<string> = new Set([
  // TypeScript, TSX and JavaScript
  'function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'generator_function_declaration',
  'arrow_function',
  'method_definition',
  // Python
  'function_definition',
  'lambda',
]);

const CLASSES: ReadonlySet<string> = new Set([
  // TypeScript, TSX and JavaScript
  'class',
  'class_declaration',
  'abstract_class_declaration',
  // Python
  'class_definition',
]);

const LOOPS: ReadonlySet<string> = new Set([
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
]);

const CATCHES: ReadonlySet<string> = new Set([
  'catch_clause',
  'except_clause',
  'except_group_clause',
]);

/** A Python comprehension's clauses. */
const COMPREHENSION: ReadonlySet<string> = new Set(['for_in_clause', 'if_clause']);

/** What a run of logical operators reads through. */
const TRANSPARENT: ReadonlySet<string> = new Set([
  'parenthesized_expression',
  'as_expression',
  'satisfies_expression',
  'type_assertion',
  'non_null_expression',
]);

/** The TypeScript expressions whose first part is an operand with nothing before it. */
const OPERAND_FIRST: ReadonlySet<string> = new Set([
  'binary_expression',
  'member_expression',
  'subscript_expression',
  'call_expression',
  'non_null_expression',
]);

/**
 * Whether the node's first operand is a misreading: tree-sitter-typescript binds a `!` after an operand
 * looser than a binary operator, so in `a && b! > c` the left of `>` is `(a && b)!`, and in `a && b!.c()` the
 * object of `.c` is. A `!` after a binary expression with no brackets is always one.
 */
function startsInMisreading(node: SyntaxNode): boolean {
  let first: SyntaxNode | undefined = node;
  while (first !== undefined && OPERAND_FIRST.has(first.type)) {
    const inner: SyntaxNode | undefined = first.namedChildren[0];
    if (first.type === 'non_null_expression' && inner?.type === 'binary_expression') return true;
    first = inner;
  }
  return false;
}

const LOGICAL: ReadonlySet<string> = new Set(['&&', '||', 'and', 'or']);

/** The other operators that choose whether to go on: shorthand to a reader, a decision to a test. */
const SHORT_CIRCUIT: ReadonlySet<string> = new Set(['??', '&&=', '||=', '??=']);

const OPERATIONS: ReadonlySet<string> = new Set([
  'binary_expression',
  'boolean_operator',
  'augmented_assignment_expression',
]);

/** The operator of a binary, boolean or assigning operation in `among`. */
function operatorOf(node: SyntaxNode, among: ReadonlySet<string>): SyntaxNode | undefined {
  if (!OPERATIONS.has(node.type)) return undefined;
  const operator = node.childForFieldName('operator');
  return operator !== null && among.has(operator.type) ? operator : undefined;
}
const logicalOperator = (node: SyntaxNode): SyntaxNode | undefined => operatorOf(node, LOGICAL);
const isShortCircuit = (node: SyntaxNode): boolean => operatorOf(node, SHORT_CIRCUIT) !== undefined;

const isJumpToLabel = (node: SyntaxNode): boolean =>
  (node.type === 'break_statement' || node.type === 'continue_statement') &&
  node.childForFieldName('label') !== null;

/** `c` of `c ? a : b`; of Python's `a if c else b`, whose grammar names no field, the second of three. */
function conditionOf(node: SyntaxNode): SyntaxNode | undefined {
  return node.type === 'ternary_expression'
    ? (node.childForFieldName('condition') ?? undefined)
    : node.namedChildren.filter((child) => child.type !== 'comment')[1];
}

/** Whether a child is the node under the field `name`. */
function isField(node: SyntaxNode, name: string): (child: SyntaxNode) => boolean {
  const field = node.childForFieldName(name);
  return (child) => field !== null && sameNode(child, field);
}

/** Whether two reads are the one node: a native node is a fresh object on every read. */
const sameNode = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;
