// Finding a child by its place, by halving (loop 15, sprint 15I): the answers are those of the scan from the
// first child that it replaced, which stands here as the oracle, on random trees. Zero-width nodes (a MISSING
// token) and equal spans are where halving could answer another child.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { childAround, endsEarly } from './child-around';
import type { SyntaxNode } from './contract';

const TEXT = 'a: b =>c =d  e';

const nodeOf = (
  type: string,
  start: number,
  end: number,
  kids: readonly SyntaxNode[],
): SyntaxNode => ({
  type,
  text: TEXT.slice(start, end),
  startIndex: start,
  endIndex: end,
  startPosition: { row: 0, column: start },
  endPosition: { row: 0, column: end },
  namedChildren: kids,
  childForFieldName: () => null,
});

/** A node from `start` to `end` whose children stand in order, side by side or apart, some with no width. */
function treeIn(start: number, end: number, depth: number): fc.Arbitrary<SyntaxNode> {
  const type = fc.constantFrom('t', 'u', 'ERROR');
  if (depth === 0) return type.map((name) => nodeOf(name, start, end, []));
  const cuts = fc
    .array(fc.integer({ min: start, max: end }), { maxLength: 8 })
    .map((places) => places.toSorted((a, b) => a - b));
  return fc.tuple(type, cuts).chain(([name, places]) => {
    const kids: fc.Arbitrary<SyntaxNode>[] = [];
    for (let i = 0; i + 1 < places.length; i += 2) {
      kids.push(treeIn(places[i] ?? start, places[i + 1] ?? end, depth - 1));
    }
    return fc.tuple(...kids).map((made) => nodeOf(name, start, end, made));
  });
}
const tree = treeIn(0, TEXT.length, 3);

const nodesOf = (root: SyntaxNode): SyntaxNode[] => [root, ...root.namedChildren.flatMap(nodesOf)];
const sameSpan = (a: SyntaxNode, b: SyntaxNode): boolean =>
  a.type === b.type && a.startIndex === b.startIndex && a.endIndex === b.endIndex;

/** `endsEarly` as it was until loop 15: a scan of the siblings at each step. */
function scanned(node: SyntaxNode, scope: SyntaxNode): boolean {
  const path: SyntaxNode[] = [];
  let current = scope;
  while (!sameSpan(current, node)) {
    const child = current.namedChildren.find(
      (c) =>
        c.startIndex <= node.startIndex && node.endIndex <= c.endIndex && c.endIndex > c.startIndex,
    );
    if (child === undefined) return false;
    path.push(child);
    current = child;
  }
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const pathNode = path[i];
    const parent = i === 0 ? scope : path[i - 1];
    if (pathNode === undefined || parent === undefined) return false;
    const siblings = parent.namedChildren;
    const index = siblings.findIndex((sibling) => sameSpan(sibling, pathNode));
    const next = index < 0 ? undefined : siblings[index + 1];
    if (next === undefined) continue;
    if (next.type !== 'ERROR' || next.startIndex < node.endIndex) return false;
    const between = scope.text.slice(
      node.endIndex - scope.startIndex,
      next.startIndex - scope.startIndex,
    );
    if (!/^\s*$/.test(between)) return false;
    return !(next.text.startsWith('=') && !next.text.startsWith('=>'));
  }
  return false;
}

describe('a child by its place', () => {
  it('childAround is the first child whose span holds the target', () => {
    fc.assert(
      fc.property(tree, tree, (root, other) => {
        for (const target of nodesOf(other)) {
          const first = root.namedChildren.find(
            (c) => c.startIndex <= target.startIndex && target.endIndex <= c.endIndex,
          );
          expect(childAround(root, target)).toBe(first);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('endsEarly answers as the scan of the siblings did', () => {
    let early = 0;
    fc.assert(
      fc.property(tree, (root) => {
        for (const node of nodesOf(root)) {
          const expected = scanned(node, root);
          expect(endsEarly(node, root)).toBe(expected);
          if (expected) early += 1;
        }
      }),
      { numRuns: 3000 },
    );
    expect(early, 'nodes that end early').toBeGreaterThanOrEqual(100);
  });
});
