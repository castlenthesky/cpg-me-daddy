// Finding a child by its place, for a reader that asks once per child: a scan from the first child each
// time grows with the square of a node's children (loop 15, sprint 15I).

import type { SyntaxNode } from './contract';

/**
 * The index in `children` of the first one that starts at or before `start` and ends at or after `end`, or
 * -1: `findIndex`'s answer, by halving. `children` are a node's named children: they stand in source order,
 * so neither their starts nor their ends ever go back.
 */
function indexAround(children: readonly SyntaxNode[], start: number, end: number): number {
  let low = 0;
  let high = children.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((children[mid]?.endIndex ?? 0) < end) low = mid + 1;
    else high = mid;
  }
  const child = children[low];
  return child !== undefined && child.startIndex <= start ? low : -1;
}

/** REAL: the first of `node`'s named children whose span holds `target`'s. */
export function childAround(node: SyntaxNode, target: SyntaxNode): SyntaxNode | undefined {
  const children = node.namedChildren;
  return children[indexAround(children, target.startIndex, target.endIndex)];
}

const isEmpty = (node: SyntaxNode | undefined): boolean =>
  node !== undefined && node.startIndex === node.endIndex;

const sameSpan = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

/**
 * REAL (controller decision 222(3)): whether the grammar ended `node` (a type
 * annotation, a type parameter's constraint or default) early. `scope` is the node read with it that
 * holds it: a variable statement (for its declarator's annotation), a parameter list, a function or
 * signature for its return type, a class field or property signature, a type parameter list. Descend
 * from `scope` to `node` (at each step the named child whose span holds `node`'s); of the nodes on
 * that path below `scope`, from `node` up, take the first that has a next named sibling (the named
 * child after it in the node above it): that sibling is an ERROR that starts at or after `node`'s
 * end with only whitespace between, and its text does not start with a `=` that is not `=>` (a lone
 * `=` there is a damaged default or initializer, `function f(a: number = )`, which leaves the
 * annotation as written, decision 218). None having one: false. `let x: Map<@@> = 1` reads `Map` with
 * the ERROR `<@@>` beside it in the declarator, `let x: Map<@@>;` puts it beside the declarator in
 * the statement, `let x: string | = 1` reads `string` with the ERROR `|`: each text is then a guess
 * (218). `function f(a: A, @@)` has a `,` between and keeps `A`. A class or interface body member
 * with no value (`y: Map<@@>;`, `m(): Map<@@>;`) puts the ERROR in the body, which the adapter is
 * not given (C-PARSE's SyntaxNode has no parent): not seen, a gap row.
 */
export function endsEarly(node: SyntaxNode, scope: SyntaxNode): boolean {
  /** The next named sibling of each node on the way down to `node`, outermost first. */
  const nexts: (SyntaxNode | undefined)[] = [];
  for (let current = scope; !sameSpan(current, node);) {
    const siblings = current.namedChildren;
    let at = indexAround(siblings, node.startIndex, node.endIndex);
    // A node with no width holds nothing: the one after it may hold a `node` that has none either.
    while (isEmpty(siblings[at])) at += 1;
    const child = siblings[at];
    if (child === undefined || child.startIndex > node.startIndex) return false;
    nexts.push(siblings[at + 1]);
    current = child;
  }
  const next = nexts.findLast((sibling) => sibling !== undefined);
  if (next === undefined || next.type !== 'ERROR' || next.startIndex < node.endIndex) return false;
  const between = scope.text.slice(
    node.endIndex - scope.startIndex,
    next.startIndex - scope.startIndex,
  );
  if (!/^\s*$/.test(between)) return false;
  return !(next.text.startsWith('=') && !next.text.startsWith('=>'));
}
