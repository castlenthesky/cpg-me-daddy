// The parse-level damage fact (L5f: owner decision 328 (a), controller decisions 327 and 328b): the
// first ERROR or MISSING in a file's tree, for every grammar, or the adapter's first misreading when that
// comes first (D2, controller decision 346d). ExtractedFile.syntaxError carries it.

import type { SyntaxNode, SyntaxPoint } from './contract';

/**
 * REAL (L5f): the first damage in `root`'s tree, `<line>:<column> <kind>`, or `undefined`.
 * REAL (D2): D2's rule (controller decision 346d): with `misread`
 * defined, the value is `${misread.row + 1}:${misread.column} misread` when `misread` comes before the
 * damage point below (an earlier row, or the same row and an earlier column) or the tree has no damage;
 * else the damage's value (at the same point the damage wins). With `misread` undefined, the L5f rule:
 * - `undefined` unless `root.hasError === true`.
 * - Otherwise, with n = root, repeat: when `n.type === 'ERROR'` the kind is `error`; else when
 *   `n.startIndex === n.endIndex` (a zero-width named node) the kind is `missing`; else n becomes the
 *   first of `n.namedChildren`, in order, whose `hasError === true`, and the rule repeats. When there is
 *   none, the kind is `missing-token`: an anonymous MISSING token that SyntaxNode cannot show, so n is
 *   the smallest named node holding it.
 * - The value is `${n.startPosition.row + 1}:${n.startPosition.column} ${kind}`: the line 1-based, the
 *   column 0-based in UTF-16 code units (SyntaxPoint's).
 */
export function syntaxErrorOf(root: SyntaxNode, misread?: SyntaxPoint): string | undefined {
  const damage = damageOf(root);
  if (misread === undefined)
    return damage === undefined ? undefined : describe(damage.n, damage.kind);
  if (damage !== undefined) {
    const at = damage.n.startPosition;
    const before = misread.row < at.row || (misread.row === at.row && misread.column < at.column);
    if (!before) return describe(damage.n, damage.kind);
  }
  return `${misread.row + 1}:${misread.column} misread`;
}

type Kind = 'error' | 'missing' | 'missing-token';

export function damageOf(root: SyntaxNode): { n: SyntaxNode; kind: Kind } | undefined {
  if (root.hasError !== true) return undefined;
  let n = root;
  for (;;) {
    if (n.type === 'ERROR') return { n, kind: 'error' };
    if (n.startIndex === n.endIndex) return { n, kind: 'missing' };
    const next = n.namedChildren.find((child) => child.hasError === true);
    if (next === undefined) return { n, kind: 'missing-token' };
    n = next;
  }
}

function describe(n: SyntaxNode, kind: Kind): string {
  return `${n.startPosition.row + 1}:${n.startPosition.column} ${kind}`;
}
