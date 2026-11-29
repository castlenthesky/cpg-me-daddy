// golden.ts (U6c.3a, BMO-58). Expected values: controller decision 145 and golden.ts's doc comments.
import type { NodeLocation, SourceRange, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { RefKind } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import type { OracleAnswer, ResolverAnswer, SiteRow } from './compare';
import { checkGolden, parseGolden, type GoldenRef } from './golden';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const r = (sr: number, sc: number, er: number, ec: number): SourceRange => ({
  startRow: sr,
  startColumn: sc,
  endRow: er,
  endColumn: ec,
});
const ref = (file: string, line: number, column: number, kind: RefKind, target: string) =>
  ({ file, line, column, kind, target }) satisfies GoldenRef;

describe('parseGolden', () => {
  it('reads tab-separated lines, skipping blanks and comments; the file is before the last two colons', () => {
    const text = [
      '# header',
      'src/a.py:3:4\tcall\t`src/b.py`/f().',
      '',
      '   # indented comment',
      'c:/x.py:10:0\timport\t`x.py`/\r',
      'lib/m.py:1:2\tbase\t`lib/n.py`/N#',
    ].join('\n');
    expect(parseGolden(text)).toStrictEqual([
      ref('src/a.py', 3, 4, 'call', '`src/b.py`/f().'),
      ref('c:/x.py', 10, 0, 'import', '`x.py`/'),
      ref('lib/m.py', 1, 2, 'base', '`lib/n.py`/N#'),
    ]);
  });

  it.each([
    ['a missing column', 'a.py:3\tcall\tX'],
    ['an empty column', 'a.py:1:\tcall\tX'],
    ['a fractional column', 'a.py:1:2.5\tcall\tX'],
    ['line 0', 'a.py:0:1\tcall\tX'],
    ['a negative column', 'a.py:1:-1\tcall\tX'],
    ['a fractional line', 'a.py:1.5:2\tcall\tX'],
    ['a receiver kind', 'a.py:1:2\treceiver\tX'],
    ['two fields', 'a.py:1:2\tcall'],
    ['four fields', 'a.py:1:2\tcall\tX\tY'],
    ['an empty target', 'a.py:1:2\tcall\t'],
  ])('throws on %s, naming its line', (_name, bad) => {
    const text = `# one\na.py:1:2\tcall\tOK\n${bad}\n`;
    expect(() => parseGolden(text)).toThrow(/^expected\.tsv:3:/);
  });
});

describe('checkGolden', () => {
  const T1 = '`b.py`/f().';
  const T2 = '`b.py`/g().';
  const T3 = '`c.py`/h().';
  const T9 = '`z.py`/gone().';
  const T4 = '`b.py`/K#';
  const definitions = new Map<string, NodeLocation>([
    [T1, { filePath: wp('b.py'), range: r(1, 0, 5, 0), nameRange: r(1, 4, 1, 6) }],
    [T2, { filePath: wp('b.py'), range: r(10, 0, 12, 0), nameRange: r(10, 4, 10, 6) }],
    [T3, { filePath: wp('c.py'), range: r(1, 0, 5, 0), nameRange: r(1, 4, 1, 6) }],
    [T4, { filePath: wp('b.py'), range: r(20, 0, 25, 0) }],
  ]);
  const at = (file: string, range: SourceRange): OracleAnswer => ({
    kind: 'answered',
    locations: [{ uri: `file:///w/${file}`, filePath: wp(file), range }],
  });
  const row = (
    file: string,
    rowNo: number,
    column: number,
    kind: RefKind,
    resolver: ResolverAnswer,
    oracle: OracleAnswer,
  ): SiteRow => ({
    site: { file: wp(file), row: rowNo, column, kind, name: 'n' },
    resolver,
    oracle,
    verdict: 'neither',
  });
  const resolvedTo = (target: string): ResolverAnswer => {
    const definition = definitions.get(target);
    return definition === undefined
      ? { status: 'resolved', target }
      : { status: 'resolved', target, definition };
  };
  const NONE: OracleAnswer = { kind: 'unanswered', reason: 'empty' };

  const R1 = row('a.py', 1, 4, 'call', resolvedTo(T1), at('b.py', r(1, 4, 1, 6)));
  const R2 = row('a.py', 4, 8, 'call', resolvedTo(T2), at('c.py', r(1, 4, 1, 6)));
  const R3 = row('a.py', 5, 0, 'import', { status: 'unresolved' }, NONE);
  const R4 = row(
    'a.py',
    6,
    2,
    'import',
    { status: 'external', target: 'site:x' },
    at('b.py', r(3, 0, 3, 2)),
  );
  const R5 = row('a.py', 7, 3, 'base', resolvedTo(T1), at('b.py', r(1, 4, 1, 6)));
  const R6 = row('c.py', 1, 1, 'call', resolvedTo(T1), NONE);
  const R7 = row('b.py', 3, 0, 'call', resolvedTo(T1), NONE);
  const R8 = row('c.py', 2, 0, 'call', resolvedTo(T9), NONE);
  const R9 = row('c.py', 3, 0, 'call', { status: 'external', target: 'site:y' }, NONE);
  const R10 = row('a.py', 9, 0, 'call', resolvedTo(T4), at('b.py', r(20, 6, 20, 7)));
  const T1_DEF = definitions.get(T1);
  const ambiguous = (target: string): ResolverAnswer =>
    T1_DEF === undefined
      ? { status: 'ambiguous', target }
      : { status: 'ambiguous', target, definition: T1_DEF };
  const R11 = row('a.py', 10, 0, 'call', ambiguous(T1), NONE);
  const R12 = row('a.py', 11, 0, 'call', ambiguous(T2), at('b.py', r(1, 4, 1, 6)));
  const rows = [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11, R12];

  const REF1 = ref('a.py', 2, 4, 'call', T1);
  const REF2 = ref('a.py', 5, 8, 'call', T3);
  const REF3 = ref('a.py', 6, 0, 'import', T1);
  const REF4 = ref('a.py', 7, 2, 'import', T1);
  const REF_NO_ROW = ref('a.py', 9, 9, 'call', T1);
  const REF_OTHER_KIND = ref('a.py', 8, 3, 'call', T1);
  const REF10 = ref('a.py', 10, 0, 'call', T4);
  const REF11 = ref('a.py', 11, 0, 'call', T1);
  const REF12 = ref('a.py', 12, 0, 'call', T1);
  const refs = [REF1, REF2, REF3, REF4, REF_NO_ROW, REF_OTHER_KIND, REF10, REF11, REF12];

  it('matches, misses, problems in ref order then unlisted rows, and oracle mismatches against each ref’s own target', () => {
    expect(checkGolden(refs, rows, definitions)).toStrictEqual({
      listed: 9,
      matched: 2,
      missed: 2,
      problems: [
        { problem: 'wrong-target', ref: REF2, got: T2 },
        { problem: 'wrong-target', ref: REF4, got: 'site:x' },
        { problem: 'no-site', ref: REF_NO_ROW },
        { problem: 'no-site', ref: REF_OTHER_KIND },
        { problem: 'wrong-target', ref: REF12, got: T2 },
        { problem: 'unlisted', row: R5, got: T1 },
        { problem: 'unlisted', row: R6, got: T1 },
        { problem: 'unlisted', row: R8, got: T9 },
      ],
      oracleMismatches: [REF3, REF4, REF_NO_ROW, REF_OTHER_KIND, REF11],
    });
  });

  it('an oracle location in another file is a mismatch, even at the same range', () => {
    const elsewhere = row('a.py', 12, 0, 'call', resolvedTo(T1), at('c.py', r(1, 4, 1, 6)));
    const listed = ref('a.py', 13, 0, 'call', T1);
    expect(checkGolden([listed], [elsewhere], definitions)).toStrictEqual({
      listed: 1,
      matched: 1,
      missed: 0,
      problems: [],
      oracleMismatches: [listed],
    });
  });

  it('a clean corpus has no problems and no mismatches', () => {
    expect(checkGolden([REF1], [R1, R7, R9], definitions)).toStrictEqual({
      listed: 1,
      matched: 1,
      missed: 0,
      problems: [],
      oracleMismatches: [],
    });
  });
});
