// Sprint 15N (loop 15; closes decision 649): a TypeScript expression with its operators on the operands they bind to.
// tree-sitter-typescript 0.23.2 misreads two of them, with no ERROR:
//
// - a postfix `!` binds looser than every operator before it: `a && b!.c()` is `(a && b)!.c()`, `!a.b!(c)` is
//   `(!a.b)!(c)` and `new B!.C()` is `(new B)!.C()`. In TypeScript it is a part of its operand, as `.c`, `[0]` and
//   `(x)` are (tsc's parseMemberExpressionRest): `a && (b!.c())`;
// - `as` and `satisfies` bind looser than every operator but `await` and `**`: `a || b as T` is `(a || b) as T`, and
//   `await f() as T` is `await (f() as T)`. In TypeScript they bind as `<` does (getBinaryOperatorPrecedence):
//   `a || (b as T)`, `(await f()) as T` and `(a ** b) as T`.
//
// So an expression that holds one is laid out flat and read again as tsc reads it (parseBinaryExpressionRest): each
// operator takes what binds tighter on both sides. Brackets, a conditional, an assignment, a comma and an arrow are
// operands or hold the expression whole; the grammar reads them right. JavaScript has neither operator.

import { copy, isSame, made } from './javascript-await';
import { isAnyIn } from './typescript-views';
import type { SyntaxNode } from './contract';

/** The first `!` that may follow an operand (no `!=`, and before it what an operand or a comment ends with), and a cast. */
const SUSPECT = /(?<=[\p{ID_Continue}$)\]}'"`/>]\s*)!(?!=)|\b(?:as|satisfies)\b/gu;

/** How tight each operator binds (ECMA-262 13.6 to 13.13), and a cast. */
const BINDS: ReadonlyMap<string, number> = new Map(
  [
    ['??', '||'],
    ['&&'],
    ['|'],
    ['^'],
    ['&'],
    ['==', '!=', '===', '!=='],
    ['<', '>', '<=', '>=', 'in', 'instanceof', 'as_expression', 'satisfies_expression'],
    ['<<', '>>', '>>>'],
    ['+', '-'],
    ['*', '/', '%'],
    ['**'],
  ].flatMap((operators, level) => operators.map((each) => [each, level] as const)),
);

const POWER = BINDS.get('**');

const CASTS = /^(?:as|satisfies)_expression$/;
/** What follows an operand as a part of it. */
const LINKS = /^(?:non_null|member|subscript|call|update)_expression$/;

const isCode = ({ type }: SyntaxNode): boolean => type !== 'comment';
const firstOf = (node: SyntaxNode): SyntaxNode | undefined => node.namedChildren.find(isCode);

/** The last operand of `node`, an expression that ends with one (`a + b`, `!a`, `new A`); undefined for any other. */
function lastOperand(node: SyntaxNode): SyntaxNode | undefined {
  switch (node.type) {
    case 'binary_expression':
    case 'unary_expression':
    case 'await_expression':
    case 'type_assertion':
      return node.namedChildren.findLast(isCode);
    case 'update_expression': {
      const operand = firstOf(node);
      return operand?.startIndex === node.startIndex ? undefined : operand;
    }
    case 'new_expression':
      return node.childForFieldName('arguments') === null
        ? (node.childForFieldName('constructor') ?? undefined)
        : undefined;
    default:
      return undefined;
  }
}

/** Whether a call or `new` has arguments in brackets, and is no tagged template. */
const hasArguments = (node: SyntaxNode): boolean =>
  node.childForFieldName('arguments')?.type === 'arguments';

const bindsOf = (node: SyntaxNode): number =>
  BINDS.get(node.childForFieldName('operator')?.type ?? node.type) ?? 0;

/** Whether the chain `node` starts with an operator that is not a part of it: `(!g)<T>(x)`, as the grammar has `!g<T>(x)`. */
function isOpen(node: SyntaxNode): boolean {
  let start: SyntaxNode | undefined = node;
  // A `!` in the chain is asked for itself, or a long chain would be read once for each.
  while (start !== undefined && lastOperand(start) === undefined) {
    if (!LINKS.test(start.type) || start.type === 'non_null_expression') return false;
    start = firstOf(start);
  }
  return start !== undefined;
}

/** Whether the grammar gives `node`, a `!`, a cast, an `await` or a `**`, more or less than it binds to. */
function isMisread(node: SyntaxNode): boolean {
  const first = firstOf(node);
  if (first === undefined) return false;
  switch (node.type) {
    case 'non_null_expression':
      return isOpen(first);
    case 'await_expression':
      return CASTS.test(first.type);
    case 'as_expression':
    case 'satisfies_expression':
      return first.type === 'binary_expression' && bindsOf(first) < bindsOf(node);
    case 'binary_expression': {
      if (bindsOf(node) !== POWER) return false;
      // `a ** b as T ** c` too: what its right side starts with.
      let start = lastOperand(node);
      while (start?.type === 'binary_expression') start = firstOf(start);
      return CASTS.test(start?.type ?? '');
    }
    default:
      return false;
  }
}

/** A part of a flat expression: an operand, or an operator's `node` with `of`, the operands that the grammar gives it. */
interface Part {
  readonly kind: 'operand' | 'prefix' | 'infix' | 'link' | 'cast';
  readonly node: SyntaxNode;
  readonly of: readonly SyntaxNode[];
}

/** Adds the parts of the expression `node` to `parts`, in order. */
function layOut(node: SyntaxNode, parts: Part[]): void {
  const first = firstOf(node);
  const last = lastOperand(node);
  // With its arguments too: in `new new B!()()` the grammar gives the outer `new` those of the inner one.
  const callee = node.type === 'new_expression' ? node.childForFieldName('constructor') : null;
  if (first !== undefined && last !== undefined) {
    const isInfix = node.type === 'binary_expression';
    if (isInfix) layOut(first, parts);
    parts.push({ kind: isInfix ? 'infix' : 'prefix', node, of: isInfix ? [first, last] : [last] });
    layOut(last, parts);
  } else if (first !== undefined && (LINKS.test(node.type) || CASTS.test(node.type))) {
    layOut(first, parts);
    parts.push({ kind: LINKS.test(node.type) ? 'link' : 'cast', node, of: [first] });
  } else if (callee !== null) {
    parts.push({ kind: 'prefix', node, of: [callee] });
    layOut(callee, parts);
    parts.push({ kind: 'link', node, of: [callee] });
  } else {
    parts.push({ kind: 'operand', node, of: [] });
  }
}

/** The expression `whole` read from its `parts` as tsc reads them, every other node in it as `view` gives it. */
function readAgain(
  whole: SyntaxNode,
  parts: readonly Part[],
  view: (node: SyntaxNode) => SyntaxNode,
): SyntaxNode {
  let at = 0;
  const next = (...kinds: readonly Part['kind'][]): Part | undefined => {
    const part = parts[at];
    return part !== undefined && kinds.includes(part.kind) ? part : undefined;
  };

  /** The operator `node` from the start of `from` to the end of `to`, on `operands` in the place of its own. */
  const on = (
    { node, of }: Part,
    operands: readonly SyntaxNode[],
    from: SyntaxNode,
    to: SyntaxNode,
  ): SyntaxNode => {
    const read = (child: SyntaxNode): SyntaxNode =>
      operands[of.findIndex((old) => isSame(child, old))] ?? view(child);
    return made(
      node.type,
      whole,
      [from.startIndex, to.endIndex],
      () => node.namedChildren.map(read),
      (field) => {
        const child = node.childForFieldName(field);
        return child === null ? null : read(child);
      },
    );
  };

  /** `operand` with what follows it as a part of it; to the first arguments, for the callee of a `new`. */
  const linked = (operand: SyntaxNode, isCallee: boolean): SyntaxNode => {
    let chain = operand;
    for (let link = next('link'); link !== undefined; link = next('link')) {
      if (isCallee && hasArguments(link.node)) break;
      at += 1;
      chain = on(link, [chain], chain, link.node);
    }
    return chain;
  };

  /** A `new`, its callee and the first arguments after it. */
  const newed = (part: Part): SyntaxNode => {
    const callee = linked(primary(), true);
    const link = next('link');
    if (link === undefined) return on(part, [callee], part.node, callee);
    at += 1;
    const given = link.node.namedChildren.filter(
      (child) => !link.of.some((old) => isSame(child, old)),
    );
    return made(
      'new_expression',
      whole,
      [part.node.startIndex, link.node.endIndex],
      () => [callee, ...given.map(view)],
      (field) => {
        if (field === 'constructor') return callee;
        const child = field === 'function' ? null : link.node.childForFieldName(field);
        return child === null ? null : view(child);
      },
    );
  };

  const primary = (): SyntaxNode => {
    const part = parts[at];
    at += 1;
    if (part === undefined) return whole;
    return part.kind === 'prefix' ? newed(part) : view(part.node);
  };

  const operand = (): SyntaxNode => {
    const prefix = next('prefix');
    if (prefix === undefined || prefix.node.type === 'new_expression')
      return linked(primary(), false);
    at += 1;
    const value = operand();
    return on(prefix, [value], prefix.node, value);
  };

  /** An operand, and each operator after it that binds as tight as `least`. */
  const operation = (least: number): SyntaxNode => {
    let left = operand();
    for (let part = next('infix', 'cast'); part !== undefined; part = next('infix', 'cast')) {
      const binds = bindsOf(part.node);
      if (binds < least) break;
      at += 1;
      if (part.kind === 'cast') {
        // A `!` after the type is no TypeScript; it stays where the grammar has it.
        left = linked(on(part, [left], left, part.node), false);
      } else {
        // `a ** b ** c` is `a ** (b ** c)`.
        const right = operation(binds === POWER ? binds : binds + 1);
        left = on(part, [left, right], left, right);
      }
    }
    return left;
  };
  return operation(0);
}

/** REAL: the tree under `root` with each `!`, `as` and `satisfies` on what it binds to; `root` itself when the grammar read all right. */
export function rebindOperators(root: SyntaxNode): SyntaxNode {
  const { text, startIndex: base } = root;
  const candidates = Array.from(text.matchAll(SUSPECT), ({ index }) => base + index);
  if (candidates.length === 0) return root;
  const places: number[] = [];
  const find = (node: SyntaxNode): void => {
    if (!isAnyIn(candidates, node.startIndex, node.endIndex)) return;
    if (isMisread(node)) places.push(node.endIndex - 1);
    for (const child of node.namedChildren) find(child);
  };
  find(root);
  if (places.length === 0) return root;
  places.sort((a, b) => a - b);

  const view = (node: SyntaxNode): SyntaxNode => {
    if (!isAnyIn(places, node.startIndex, node.endIndex)) return node;
    const parts: Part[] = [];
    layOut(node, parts);
    return parts.length > 1 ? readAgain(node, parts, view) : copy(node, node.startIndex, view);
  };
  return view(root);
}
