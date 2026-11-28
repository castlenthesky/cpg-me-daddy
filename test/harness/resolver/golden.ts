// REAL (U6c.3a, BMO-58; controller decision 145): a golden corpus's hand-written cross-file
// references, checked against what shipped and against the oracle.
import type { NodeLocation } from '@cpg/model';
import type { RefKind } from '@cpg/resolve';
import { overlaps, type SiteRow } from './compare';

export interface GoldenRef {
  readonly file: string;
  /** 1-based, as written. */
  readonly line: number;
  /** 0-based UTF-16. */
  readonly column: number;
  readonly kind: RefKind;
  readonly target: string;
}

const DIGITS = /^\d+$/;

function isGoldenKind(kind: string): kind is 'call' | 'import' | 'base' {
  return kind === 'call' || kind === 'import' || kind === 'base';
}

function siteKey(file: string, row: number, column: number, kind: RefKind): string {
  return `${file}\0${String(row)}\0${String(column)}\0${kind}`;
}

function oracleMatchesTarget(
  row: SiteRow,
  target: string,
  definitions: ReadonlyMap<string, NodeLocation>,
): boolean {
  if (row.oracle.kind !== 'answered') return false;
  const def = definitions.get(target);
  if (def === undefined) return false;
  const targetRange = def.nameRange ?? def.range;
  return row.oracle.locations.some(
    (loc) => loc.filePath === def.filePath && overlaps(loc.range, targetRange),
  );
}

/**
 * `expected.tsv`: one reference per line, `<file>:<line>:<column>\t<kind>\t<fqn>`; the file is
 * everything before the last two `:`. Each line is trimmed first; an empty one, or one that starts
 * with `#`, is skipped. Any other line that does not have exactly three tab-separated fields, a positive integer
 * line, a non-negative integer column and a kind of `call`, `import` or `base` throws an Error whose
 * message starts `expected.tsv:<line number>:`.
 */
export function parseGolden(text: string): readonly GoldenRef[] {
  const refs: GoldenRef[] = [];
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    const lineNo = i + 1;
    const fields = trimmed.split('\t');
    if (fields.length !== 3) {
      throw new Error(`expected.tsv:${String(lineNo)}: expected 3 tab-separated fields`);
    }
    const [siteField, kindField, target] = fields;
    if (
      siteField === undefined ||
      kindField === undefined ||
      target === undefined ||
      target === ''
    ) {
      throw new Error(`expected.tsv:${String(lineNo)}: missing field`);
    }

    const lastColon = siteField.lastIndexOf(':');
    const prevColon = lastColon === -1 ? -1 : siteField.lastIndexOf(':', lastColon - 1);
    if (prevColon === -1) {
      throw new Error(`expected.tsv:${String(lineNo)}: malformed site ${siteField}`);
    }
    const file = siteField.slice(0, prevColon);
    const lineStr = siteField.slice(prevColon + 1, lastColon);
    const colStr = siteField.slice(lastColon + 1);
    if (file === '' || !DIGITS.test(lineStr) || !DIGITS.test(colStr)) {
      throw new Error(`expected.tsv:${String(lineNo)}: invalid site coordinates ${siteField}`);
    }
    const line = Number(lineStr);
    const column = Number(colStr);
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 0) {
      throw new Error(`expected.tsv:${String(lineNo)}: out-of-range coordinates ${siteField}`);
    }
    if (!isGoldenKind(kindField)) {
      throw new Error(`expected.tsv:${String(lineNo)}: unsupported kind ${kindField}`);
    }

    refs.push({ file, line, column, kind: kindField, target });
  }

  return refs;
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
  refs: readonly GoldenRef[],
  rows: readonly SiteRow[],
  definitions: ReadonlyMap<string, NodeLocation>,
): GoldenResult {
  const rowByKey = new Map<string, SiteRow>();
  for (const row of rows) {
    const key = siteKey(row.site.file, row.site.row, row.site.column, row.site.kind);
    if (!rowByKey.has(key)) {
      rowByKey.set(key, row);
    }
  }

  const listedKeys = new Set<string>();
  let matched = 0;
  let missed = 0;
  const problems: GoldenProblem[] = [];
  const oracleMismatches: GoldenRef[] = [];

  for (const ref of refs) {
    const key = siteKey(ref.file, ref.line - 1, ref.column, ref.kind);
    listedKeys.add(key);
    const row = rowByKey.get(key);
    if (row === undefined) {
      problems.push({ problem: 'no-site', ref });
      oracleMismatches.push(ref);
      continue;
    }

    const { resolver } = row;
    if (resolver.status === 'resolved' && resolver.target === ref.target) {
      matched += 1;
    } else if (
      (resolver.status === 'resolved' ||
        resolver.status === 'ambiguous' ||
        resolver.status === 'external') &&
      resolver.target !== ref.target
    ) {
      problems.push({ problem: 'wrong-target', ref, got: resolver.target });
    } else {
      missed += 1;
    }

    if (!oracleMatchesTarget(row, ref.target, definitions)) {
      oracleMismatches.push(ref);
    }
  }

  for (const row of rows) {
    if (row.resolver.status !== 'resolved') continue;
    const key = siteKey(row.site.file, row.site.row, row.site.column, row.site.kind);
    if (listedKeys.has(key)) continue;
    const def = definitions.get(row.resolver.target);
    if (def === undefined || def.filePath !== row.site.file) {
      problems.push({ problem: 'unlisted', row, got: row.resolver.target });
    }
  }

  return {
    listed: refs.length,
    matched,
    missed,
    problems,
    oracleMismatches,
  };
}
