// The parse-level damage fact (L5f: owner decision 328 (a), controller decisions 327 and 328b): the
// first ERROR or MISSING in a file's tree, for every grammar. ExtractedFile.syntaxError carries it.

import type { SyntaxNode } from './contract';

/**
 * REAL (L5f): the first damage in `root`'s tree, `<line>:<column> <kind>`, or `undefined`.
 * - `undefined` unless `root.hasError === true`.
 * - Otherwise, with n = root, repeat: when `n.type === 'ERROR'` the kind is `error`; else when
 *   `n.startIndex === n.endIndex` (a zero-width named node) the kind is `missing`; else n becomes the
 *   first of `n.namedChildren`, in order, whose `hasError === true`, and the rule repeats. When there is
 *   none, the kind is `missing-token`: an anonymous MISSING token that SyntaxNode cannot show, so n is
 *   the smallest named node holding it.
 * - The value is `${n.startPosition.row + 1}:${n.startPosition.column} ${kind}`: the line 1-based, the
 *   column 0-based in UTF-16 code units (SyntaxPoint's).
 */
export function syntaxErrorOf(root: SyntaxNode): string | undefined {
  if (root.hasError !== true) return undefined;
  let n = root;
  for (;;) {
    if (n.type === 'ERROR') return describe(n, 'error');
    if (n.startIndex === n.endIndex) return describe(n, 'missing');
    const next = n.namedChildren.find((child) => child.hasError === true);
    if (next === undefined) return describe(n, 'missing-token');
    n = next;
  }
}

function describe(n: SyntaxNode, kind: 'error' | 'missing' | 'missing-token'): string {
  return `${n.startPosition.row + 1}:${n.startPosition.column} ${kind}`;
}
