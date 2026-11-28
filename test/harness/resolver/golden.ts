// SEAT (U6c.3a, BMO-58; controller decision 145): a golden corpus's hand-written cross-file
// references, checked against what shipped and against the oracle.
import type { NodeLocation } from '@cpg/model';
import type { RefKind } from '@cpg/resolve';
import type { SiteRow } from './compare';

export interface GoldenRef {
  readonly file: string;
  /** 1-based, as written. */
  readonly line: number;
  /** 0-based UTF-16. */
  readonly column: number;
  readonly kind: RefKind;
  readonly target: string;
}

/**
 * `expected.tsv`: one reference per line, `<file>:<line>:<column>\t<kind>\t<fqn>`; the file is
 * everything before the last two `:`. Each line is trimmed first; an empty one, or one that starts
 * with `#`, is skipped. Any other line that does not have exactly three tab-separated fields, a positive integer
 * line, a non-negative integer column and a kind of `call`, `import` or `base` throws an Error whose
 * message starts `expected.tsv:<line number>:`.
 */
export function parseGolden(_text: string): readonly GoldenRef[] {
  throw new Error('SEAT: parseGolden (U6c.3a)');
}

export type GoldenProblem =
  | { readonly problem: 'no-site'; readonly ref: GoldenRef }
  | { readonly problem: 'wrong-target'; readonly ref: GoldenRef; readonly got: string }
  | { readonly problem: 'unlisted'; readonly row: SiteRow; readonly got: string };

export interface GoldenResult {
  readonly listed: number;
  readonly matched: number;
  /** Listed references the resolver left unresolved: recall against the truth. */
  readonly missed: number;
  readonly problems: readonly GoldenProblem[];
  /** Listed references the oracle did not answer at their target's definition. */
  readonly oracleMismatches: readonly GoldenRef[];
}

/**
 * Each ref, in order, against the row whose site has its file, row `line - 1`, column and kind:
 * - no such row: `no-site`;
 * - the row's resolver answer is resolved with the ref's target: matched;
 * - it names another target (resolved, ambiguous or external): `wrong-target`, `got` that target;
 * - else: missed.
 * The oracle agrees with a ref when some location of its answer has a filePath equal to
 * `definitions.get(target).filePath` and a range that overlaps (compare.ts `overlaps`) that
 * definition's `nameRange ?? range`; every other ref, a no-site one included, is in
 * `oracleMismatches`.
 * Then, in `rows` order, each row resolved to a target whose definition is absent or in another file
 * than the site's, at a site no ref names (file, row, column and kind): `unlisted`, `got` the
 * target. `problems` holds the refs'
 * problems in ref order, then the unlisted ones.
 */
export function checkGolden(
  _refs: readonly GoldenRef[],
  _rows: readonly SiteRow[],
  _definitions: ReadonlyMap<string, NodeLocation>,
): GoldenResult {
  throw new Error('SEAT: checkGolden (U6c.3a)');
}
