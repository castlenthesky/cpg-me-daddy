// D2 (BMO-185; owner decision 346, controller decisions 346d, 346e, 346f and 346h): the places where
// tree-sitter-typescript 0.23.2 reads a TypeScript generic call or generic tagged template otherwise
// than tsc 5.9.3 does, with no ERROR, in a shape the walker cannot repair exactly (family 2, C-EXTRACT).
// The typescript and tsx adapters answer LanguageAdapter.misreadAt with it; syntaxErrorOf reports the
// point as kind `misread`, and the statement tier gives no tier to a METHOD whose body holds one.

import type { SyntaxNode, SyntaxPoint } from './contract';

/**
 * REAL (D2): reads the tree for M1 to M5 below.
 *
 * The first point in source order (row, then column) under `root` where the grammar misreads a generic
 * call or tagged template, else `undefined`. tsc binds a call and a tagged template tighter than every
 * operator, and reads `<...>` after an expression as type arguments when the list parses as types and
 * `(`, a template, a line break, a binary operator or a token that cannot start an expression follows
 * (parseTypeArgumentsInExpression, canFollowTypeArgumentsInExpression). The points, each one `<`'s
 * `startPosition`:
 * - M1, comparisons: an opener (a `binary_expression` whose `operator` is `<` or `<<`) and a closer (a
 *   later `binary_expression` whose `operator` is `>`, `>>` or `>>>` and whose `right` operand's text
 *   starts with `(` or a backquote, or, decision 346h, follows a line break, in the closer's text between
 *   its operator and its `right` operand (comments included), and starts with neither `<` nor a lone `+`
 *   or `-`: tsc accepts type arguments before a line break unless `<`, `>`, `+` or `-` follows, and scans
 *   `++` and `--` as other tokens) in the same region, with nothing between the opener's operator and
 *   the closer's that no type holds. The point is the opener's operator; with several openers for one
 *   closer, the earliest.
 *   - A region is the nearest enclosing node (`root` itself aside) that is a `parenthesized_expression`,
 *     `arguments`, `array`, `object`, `template_string`, `template_substitution`,
 *     `subscript_expression`, `statement_block`, `class_body`, `formal_parameters`, `type_arguments`,
 *     `type_parameters`, `array_pattern`, `object_pattern`, `jsx_expression`, `jsx_element`,
 *     `jsx_self_closing_element`, `pair`, `switch_case`, `switch_default` or `program`, or whose type
 *     ends in `_statement`, `_declaration`, `_declarator`, `_definition` or `_signature`; else `root`.
 *   - Between the two operators, a type holds none of: a `binary_expression` whose operator lies there
 *     and is one of `&& || ?? == != === !== <= >= + - * / % ** ^ in instanceof`; a
 *     `ternary_expression` whose `?` or `:` lies there (the gap between its `condition` and
 *     `consequence`, or between its `consequence` and `alternative`); a node wholly there that is a
 *     `ternary_expression`, `assignment_expression`, `augmented_assignment_expression`,
 *     `update_expression`, `await_expression` or `yield_expression`, a `call_expression` whose
 *     `function` is not `import`, or a `unary_expression` whose operator is `~`, `+`, `delete` or `void`,
 *     or `-` before anything but a `number` (`-1` is a literal type; `!T` is tsc's JSDoc type, so `!` is
 *     no blocker). A region node wholly between the two is not looked into.
 * - M2, a tagged template on type arguments: a `call_expression` whose `arguments` is a
 *   `template_string` and whose `function`'s right edge (its last named child that is not a `comment`,
 *   repeatedly, stopping at a region node) is an `instantiation_expression` or a `new_expression` whose
 *   `type_arguments` ends where it does (`() => f<T>\`t\``, `new f<T>\`t\``). The point is that
 *   `type_arguments`' start.
 * - M3, `new new C!<T>(a)`: a `new_expression` with `type_arguments` whose `constructor`, through
 *   `non_null_expression`s, is a `new_expression` with no `arguments` (tsc gives the inner `new` the type
 *   arguments and arguments). The point is that `type_arguments`' start.
 * - M4, a logical operator in type arguments: the `type_arguments` of a `call_expression`,
 *   `new_expression` or `instantiation_expression` whose text, with the text of every `string`,
 *   `template_string`, `template_literal_type` and `comment` under it blanked, holds `&&`, `||` or `??`
 *   (tsc scans each as one token no type holds, so it reads comparisons; the grammar reads type
 *   operators). The point is that `type_arguments`' start.
 * - M5, type arguments tsc refuses (decision 346f): an `instantiation_expression` that is not a
 *   `type_query`'s operand, or a `new_expression` whose `type_arguments` ends where it does, when the
 *   text after it (spaces, line breaks and comments skipped) starts with `>`; with `<` but not `<<` or
 *   `<=`; with `+` or `-` but not `+=`, `-=`, `++` or `--`; or, with no line break skipped, with `++`,
 *   `--`, `[`, or `!` but not `!=`. tsc 5.9.3's canFollowTypeArgumentsInExpression (lib/typescript.js,
 *   line 37015) refuses type arguments followed by the token `<`, `>` (it scans `>` alone), `+` or `-`,
 *   line break or not, and, with no line break before it, by any other token that starts an expression
 *   and is no binary operator: it reads comparisons there (`h(a < c, o.b >> (o.d))`: two arguments,
 *   where the grammar reads one). A `type_query` (`typeof f<T>` in a type) takes type arguments with no
 *   such check (parseTypeQuery). The point is that `type_arguments`' start.
 * Reads the tree only (no parent, no I/O); a javascript tree holds no type arguments and is never asked.
 */
export function firstMisread(root: SyntaxNode): SyntaxPoint | undefined {
  const points: SyntaxPoint[] = [];
  const openers: Site[] = [];
  const closers: Site[] = [];
  const queryOperands = new Set<string>();

  const visit = (node: SyntaxNode, region: SyntaxNode): void => {
    if (node.type === 'type_query') {
      for (const child of node.namedChildren) queryOperands.add(spanKey(child));
    }
    if (node.type === 'binary_expression') {
      const op = node.childForFieldName('operator');
      if (op !== null) {
        if (op.text === '<' || op.text === '<<') openers.push({ op, region });
        else if (['>', '>>', '>>>'].includes(op.text)) {
          const right = node.childForFieldName('right');
          if (right !== null && closes(node, op, right)) {
            closers.push({ op, region });
          }
        }
      }
    }
    pointsOf(node, queryOperands, root, points);
    const childRegion = node !== root && isRegion(node) ? node : region;
    for (const child of node.namedChildren) visit(child, childRegion);
  };
  visit(root, root);

  for (const closer of closers) {
    for (const opener of openers) {
      if (opener.op.endIndex > closer.op.startIndex) continue;
      if (spanKey(opener.region) !== spanKey(closer.region)) continue;
      if (blocked(opener.region, opener.op.endIndex, closer.op.startIndex)) continue;
      points.push(opener.op.startPosition);
    }
  }

  let first: SyntaxPoint | undefined;
  for (const point of points) {
    if (
      first === undefined ||
      point.row < first.row ||
      (point.row === first.row && point.column < first.column)
    ) {
      first = point;
    }
  }
  return first;
}

/** M1's closer: its right operand starts a call's arguments or a template, or follows a line break. */
function closes(node: SyntaxNode, op: SyntaxNode, right: SyntaxNode): boolean {
  if (right.text.startsWith('(') || right.text.startsWith('`')) return true;
  const gap = node.text.slice(op.endIndex - node.startIndex, right.startIndex - node.startIndex);
  if (!/[\n\r]/.test(gap)) return false;
  const [first, second] = right.text;
  if (first === '<') return false;
  return !((first === '+' || first === '-') && second !== first);
}

interface Site {
  readonly op: SyntaxNode;
  readonly region: SyntaxNode;
}

const REGION_TYPES = new Set([
  'parenthesized_expression',
  'arguments',
  'array',
  'object',
  'template_string',
  'template_substitution',
  'subscript_expression',
  'statement_block',
  'class_body',
  'formal_parameters',
  'type_arguments',
  'type_parameters',
  'array_pattern',
  'object_pattern',
  'jsx_expression',
  'jsx_element',
  'jsx_self_closing_element',
  'pair',
  'switch_case',
  'switch_default',
  'program',
]);
const REGION_SUFFIXES = ['_statement', '_declaration', '_declarator', '_definition', '_signature'];

function isRegion(node: SyntaxNode): boolean {
  return (
    REGION_TYPES.has(node.type) || REGION_SUFFIXES.some((suffix) => node.type.endsWith(suffix))
  );
}

/** Nodes are fresh objects on every access, so they are compared by type and span, never identity. */
function spanKey(node: SyntaxNode): string {
  return `${node.type}:${node.startIndex}:${node.endIndex}`;
}

const BLOCKING_OPERATORS = new Set([
  '&&',
  '||',
  '??',
  '==',
  '!=',
  '===',
  '!==',
  '<=',
  '>=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '^',
  'in',
  'instanceof',
]);
const BLOCKING_INSIDE = new Set([
  'ternary_expression',
  'assignment_expression',
  'augmented_assignment_expression',
  'update_expression',
  'await_expression',
  'yield_expression',
]);
const BLOCKING_UNARY = new Set(['~', '+', 'delete', 'void']);

/** True when a node between `lo` and `hi` in `region` is one no type holds (M1). */
function blocked(region: SyntaxNode, lo: number, hi: number): boolean {
  const lies = (n: SyntaxNode): boolean => n.startIndex >= lo && n.endIndex <= hi;
  const gapOverlaps = (a: SyntaxNode | null, b: SyntaxNode | null): boolean =>
    a !== null && b !== null && a.endIndex < hi && b.startIndex > lo;
  const check = (node: SyntaxNode): boolean => {
    if (node.endIndex <= lo || node.startIndex >= hi) return false;
    const inside = lies(node);
    if (inside && isRegion(node)) return false;
    if (node.type === 'binary_expression') {
      const op = node.childForFieldName('operator');
      if (op !== null && lies(op) && BLOCKING_OPERATORS.has(op.text)) return true;
    }
    if (node.type === 'ternary_expression') {
      const condition = node.childForFieldName('condition');
      const consequence = node.childForFieldName('consequence');
      const alternative = node.childForFieldName('alternative');
      if (gapOverlaps(condition, consequence) || gapOverlaps(consequence, alternative)) return true;
    }
    if (inside) {
      if (BLOCKING_INSIDE.has(node.type)) return true;
      if (node.type === 'call_expression') {
        if (node.childForFieldName('function')?.type !== 'import') return true;
      }
      if (node.type === 'unary_expression') {
        const op = node.childForFieldName('operator')?.text;
        if (op !== undefined && BLOCKING_UNARY.has(op)) return true;
        if (op === '-' && node.childForFieldName('argument')?.type !== 'number') return true;
      }
    }
    return node.namedChildren.some(check);
  };
  return region.namedChildren.some(check);
}

function lastNonComment(node: SyntaxNode): SyntaxNode | undefined {
  for (let i = node.namedChildren.length - 1; i >= 0; i--) {
    const child = node.namedChildren[i]!;
    if (child.type !== 'comment') return child;
  }
  return undefined;
}

/** M2 to M5 at `node`: each point found is pushed. */
function pointsOf(
  node: SyntaxNode,
  queryOperands: ReadonlySet<string>,
  root: SyntaxNode,
  points: SyntaxPoint[],
): void {
  const typeArguments = node.childForFieldName('type_arguments');
  if (
    node.type === 'call_expression' &&
    node.childForFieldName('arguments')?.type === 'template_string'
  ) {
    let current: SyntaxNode | undefined = node.childForFieldName('function') ?? undefined;
    while (current !== undefined && !isRegion(current)) {
      if (current.type === 'instantiation_expression' || current.type === 'new_expression') {
        const args = current.childForFieldName('type_arguments');
        if (args !== null && args.endIndex === current.endIndex) {
          points.push(args.startPosition);
          break;
        }
      }
      current = lastNonComment(current);
    }
  }
  if (node.type === 'new_expression' && typeArguments !== null) {
    let ctor = node.childForFieldName('constructor');
    while (ctor !== null && ctor.type === 'non_null_expression')
      ctor = ctor.namedChildren[0] ?? null;
    if (
      ctor !== null &&
      ctor.type === 'new_expression' &&
      ctor.childForFieldName('arguments') === null
    ) {
      points.push(typeArguments.startPosition);
    }
  }
  if (
    typeArguments !== null &&
    (node.type === 'call_expression' ||
      node.type === 'new_expression' ||
      node.type === 'instantiation_expression') &&
    holdsLogical(typeArguments)
  ) {
    points.push(typeArguments.startPosition);
  }
  if (typeArguments !== null && typeArguments.endIndex === node.endIndex) {
    const subject =
      node.type === 'instantiation_expression'
        ? !queryOperands.has(spanKey(node))
        : node.type === 'new_expression';
    if (subject && refused(root.text.slice(node.endIndex - root.startIndex))) {
      points.push(typeArguments.startPosition);
    }
  }
}

const BLANKED = new Set(['string', 'template_string', 'template_literal_type', 'comment']);

/** M4: `&&`, `||` or `??` in the type arguments' text, strings, templates and comments blanked. */
function holdsLogical(typeArguments: SyntaxNode): boolean {
  const chars = typeArguments.text.split('');
  const blank = (node: SyntaxNode): void => {
    if (BLANKED.has(node.type)) {
      for (let i = node.startIndex; i < node.endIndex; i++)
        chars[i - typeArguments.startIndex] = ' ';
      return;
    }
    for (const child of node.namedChildren) blank(child);
  };
  blank(typeArguments);
  const text = chars.join('');
  return text.includes('&&') || text.includes('||') || text.includes('??');
}

/** M5: whether tsc refuses type arguments followed by `text` (comments and white space skipped). */
function refused(text: string): boolean {
  let i = 0;
  let lineBreak = false;
  for (;;) {
    const c = text[i];
    if (c === ' ' || c === '\t') i++;
    else if (c === '\n' || c === '\r') {
      lineBreak = true;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return false;
      if (/[\n\r]/.test(text.slice(i, end))) lineBreak = true;
      i = end + 2;
    } else break;
  }
  const c1 = text[i];
  const c2 = text[i + 1];
  if (c1 === '>') return true;
  if (c1 === '<') return c2 !== '<' && c2 !== '=';
  if (c1 === '+' || c1 === '-') {
    if (c2 === '=') return false;
    // `++` and `--` are tokens of their own, refused only on the same line; a lone `+` or `-` always.
    return c2 === c1 ? !lineBreak : true;
  }
  if (lineBreak) return false;
  return c1 === '[' || (c1 === '!' && c2 !== '=');
}
