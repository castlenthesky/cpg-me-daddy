// compare.ts (U6c.3a, BMO-58). Expected values: controller decision 143 (what agrees, what disagrees,
// recall and ceiling per RefKind) and the doc comments of compare.ts. Nothing is captured from a run.
import type { NodeLocation, SourceRange, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { RefKind } from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import {
  classify,
  overlaps,
  placeAnswer,
  tabulate,
  type HarnessSite,
  type OracleAnswer,
  type PlacedLocation,
  type ResolverAnswer,
  type SiteRow,
  type Verdict,
} from './compare';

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
const site = (kind: RefKind, file = 'a.py'): HarnessSite => ({
  file: wp(file),
  row: 3,
  column: 4,
  kind,
  name: 'f',
});

const answered = (...locations: PlacedLocation[]): OracleAnswer => ({
  kind: 'answered',
  locations,
});
const row = (
  kind: RefKind,
  resolver: ResolverAnswer,
  oracle: OracleAnswer,
  verdict: Verdict,
): SiteRow => ({ site: site(kind), resolver, oracle, verdict });

describe('overlaps (closed intervals)', () => {
  it.each([
    ['partial', r(1, 0, 1, 5), r(1, 3, 1, 8), true],
    ['touching ends', r(1, 0, 1, 5), r(1, 5, 1, 8), true],
    ['one column apart', r(1, 0, 1, 5), r(1, 6, 1, 8), false],
    ['one column apart, reversed', r(1, 6, 1, 8), r(1, 0, 1, 5), false],
    ['zero width at the start', r(0, 0, 0, 0), r(0, 0, 9, 0), true],
    ['zero width at the end', r(9, 0, 9, 0), r(0, 0, 9, 0), true],
    ['zero width just past the end', r(9, 1, 9, 1), r(0, 0, 9, 0), false],
    ['held across rows', r(2, 0, 4, 0), r(3, 10, 3, 12), true],
    ['an earlier row ends before', r(2, 5, 2, 9), r(1, 0, 2, 4), false],
    ['a later column on an earlier row', r(1, 9, 1, 12), r(2, 0, 2, 3), false],
    ['a later row with a smaller column', r(2, 0, 2, 3), r(1, 9, 1, 12), false],
  ])('%s', (_name, a, b, want) => {
    expect(overlaps(a, b)).toBe(want);
  });
});

describe('placeAnswer', () => {
  const ctx = {
    rootUri: 'file:///w',
    indexed: new Set(['a.py', 'pkg/b.py', 'sp ace.py']),
    importRanges: new Map([
      ['a.py', [r(0, 0, 0, 20)]],
      ['pkg/b.py', [r(0, 0, 0, 20)]],
    ]),
  };
  const raw = (uri: string, range = r(7, 1, 7, 3)) => ({ uri, range });
  const placed = (uri: string, filePath?: string, range = r(7, 1, 7, 3)): PlacedLocation =>
    filePath === undefined ? { uri, range } : { uri, filePath: wp(filePath), range };

  it('no location is unanswered, empty', () => {
    expect(placeAnswer(site('call'), [], ctx)).toEqual({ kind: 'unanswered', reason: 'empty' });
  });

  it('an indexed file under the root is inside; its path is percent-decoded', () => {
    expect(
      placeAnswer(site('call'), [raw('file:///w/pkg/b.py'), raw('file:///w/sp%20ace.py')], ctx),
    ).toStrictEqual({
      kind: 'answered',
      locations: [
        placed('file:///w/pkg/b.py', 'pkg/b.py'),
        placed('file:///w/sp%20ace.py', 'sp ace.py'),
      ],
    });
  });

  it('a file not indexed, a file outside the root and a sibling of the root are outside', () => {
    // file:///wxa.py is a sibling whose tail past `file:///w/`'s length reads `a.py`, an indexed file.
    const uris = [
      'file:///w/notindexed.py',
      'file:///ts/builtins.pyi',
      'file:///wa.py',
      'file:///wxa.py',
    ];
    expect(
      placeAnswer(
        site('call'),
        uris.map((u) => raw(u)),
        ctx,
      ),
    ).toStrictEqual({
      kind: 'answered',
      locations: uris.map((u) => placed(u)),
    });
  });

  it("a location on the site's own import binding is dropped", () => {
    const binding = raw('file:///w/a.py', r(0, 5, 0, 6));
    expect(placeAnswer(site('call'), [binding], ctx)).toEqual({
      kind: 'unanswered',
      reason: 'import-binding',
    });
    expect(placeAnswer(site('call'), [binding, raw('file:///w/pkg/b.py')], ctx)).toStrictEqual({
      kind: 'answered',
      locations: [placed('file:///w/pkg/b.py', 'pkg/b.py')],
    });
  });

  it("only the site's own file's imports count, and only where they overlap", () => {
    const otherFilesImport = raw('file:///w/pkg/b.py', r(0, 5, 0, 6));
    const ownFileBelowImports = raw('file:///w/a.py', r(5, 0, 5, 3));
    expect(placeAnswer(site('call'), [otherFilesImport, ownFileBelowImports], ctx)).toStrictEqual({
      kind: 'answered',
      locations: [
        placed('file:///w/pkg/b.py', 'pkg/b.py', r(0, 5, 0, 6)),
        placed('file:///w/a.py', 'a.py', r(5, 0, 5, 3)),
      ],
    });
  });
});

describe('classify (decision 143)', () => {
  const DEF: NodeLocation = {
    filePath: wp('b.py'),
    range: r(10, 0, 20, 0),
    nameRange: r(10, 4, 10, 7),
  };
  const at = (filePath: string | undefined, range: SourceRange): PlacedLocation =>
    filePath === undefined
      ? { uri: 'file:///ts/x.pyi', range }
      : { uri: `file:///w/${filePath}`, filePath: wp(filePath), range };
  const ON_NAME = at('b.py', r(10, 4, 10, 7));
  const IN_BODY = at('b.py', r(15, 8, 15, 10));
  const OTHER_FILE = at('c.py', r(10, 4, 10, 7));
  const OUTSIDE = at(undefined, r(10, 4, 10, 7));
  const UNANSWERED: OracleAnswer = { kind: 'unanswered', reason: 'timeout' };
  const resolved: ResolverAnswer = { status: 'resolved', target: 'T', definition: DEF };
  const external: ResolverAnswer = { status: 'external', target: 'site:python-stdlib`print().' };

  it.each<[string, ResolverAnswer, OracleAnswer, string]>([
    ['resolved, oracle on the name', resolved, answered(ON_NAME), 'agree'],
    ['resolved, an outside then an inside match', resolved, answered(OUTSIDE, ON_NAME), 'agree'],
    ['resolved, oracle inside the body, not the name', resolved, answered(IN_BODY), 'disagree'],
    ['resolved, same range in another file', resolved, answered(OTHER_FILE), 'disagree'],
    ['resolved, oracle outside the workspace', resolved, answered(OUTSIDE), 'disagree'],
    ['resolved, oracle unanswered', resolved, UNANSWERED, 'unconfirmed'],
    [
      'resolved with no definition, oracle unanswered',
      { status: 'resolved', target: 'T' },
      UNANSWERED,
      'unconfirmed',
    ],
    [
      'resolved with no definition',
      { status: 'resolved', target: 'T' },
      answered(ON_NAME),
      'disagree',
    ],
    [
      'resolved, a definition with no name range falls back to its range',
      {
        status: 'resolved',
        target: 'T',
        definition: { filePath: wp('b.py'), range: r(30, 0, 30, 9) },
      },
      answered(at('b.py', r(30, 2, 30, 3))),
      'agree',
    ],
    ['external, oracle outside', external, answered(OUTSIDE), 'agree'],
    ['external, oracle inside', external, answered(OUTSIDE, OTHER_FILE), 'miss'],
    ['external, oracle unanswered', external, UNANSWERED, 'unconfirmed'],
    ['unresolved, oracle inside', { status: 'unresolved' }, answered(ON_NAME), 'miss'],
    ['unresolved, oracle outside', { status: 'unresolved' }, answered(OUTSIDE), 'neither'],
    ['unresolved, oracle unanswered', { status: 'unresolved' }, UNANSWERED, 'neither'],
    ['dynamic, oracle inside', { status: 'dynamic' }, answered(ON_NAME), 'miss'],
    [
      'ambiguous on the name is not resolved',
      { status: 'ambiguous', target: 'T', definition: DEF },
      answered(ON_NAME),
      'miss',
    ],
    [
      'ambiguous, oracle outside',
      { status: 'ambiguous', target: 'T', definition: DEF },
      answered(OUTSIDE),
      'neither',
    ],
  ])('%s', (_name, resolver, oracle, want) => {
    expect(classify(resolver, oracle)).toBe(want);
  });
});

describe('tabulate', () => {
  const DEF: NodeLocation = { filePath: wp('b.py'), range: r(1, 0, 1, 9) };
  const IN: OracleAnswer = {
    kind: 'answered',
    locations: [{ uri: 'file:///w/b.py', filePath: wp('b.py'), range: r(1, 2, 1, 3) }],
  };
  const OUT: OracleAnswer = {
    kind: 'answered',
    locations: [{ uri: 'file:///ts/x.pyi', range: r(1, 2, 1, 3) }],
  };
  const NONE: OracleAnswer = { kind: 'unanswered', reason: 'empty' };
  /** Outside first, then inside: the site is inside (some location is). */
  const OUT_THEN_IN: OracleAnswer = {
    kind: 'answered',
    locations: [
      { uri: 'file:///ts/x.pyi', range: r(1, 2, 1, 3) },
      { uri: 'file:///w/b.py', filePath: wp('b.py'), range: r(1, 2, 1, 3) },
    ],
  };
  const RES: ResolverAnswer = { status: 'resolved', target: 'T', definition: DEF };

  it('counts each kind over its own sites, in vocabulary order, null on a 0 denominator', () => {
    const rows = [
      row('import', { status: 'unresolved' }, OUT, 'neither'),
      row('call', RES, IN, 'agree'),
      row('base', { status: 'external', target: 'X' }, OUT, 'agree'),
      row('call', { status: 'unresolved' }, IN, 'miss'),
      row('receiver-type', { status: 'unresolved' }, IN, 'miss'),
      row('call', RES, IN, 'agree'),
      row('import', RES, NONE, 'unconfirmed'),
      row('call', RES, OUT, 'disagree'),
      row('call', { status: 'unresolved' }, OUT_THEN_IN, 'miss'),
      row('call', { status: 'external', target: 'X' }, IN, 'miss'),
      row('call', RES, NONE, 'unconfirmed'),
      // U6c.3c: stub aliases are resolved and outside, in no count but their own.
      row('import', RES, OUT, 'stub-alias'),
      row('base', RES, OUT, 'stub-alias'),
      row('base', RES, OUT, 'stub-alias'),
    ];
    expect(tabulate(rows)).toStrictEqual([
      {
        kind: 'call',
        sites: 7,
        inside: 5,
        resolved: 4,
        agreeing: 2,
        disagreements: 1,
        stubAliases: 0,
        ceiling: 5 / 7,
        recall: 0.4,
      },
      {
        kind: 'import',
        sites: 3,
        inside: 0,
        resolved: 2,
        agreeing: 0,
        disagreements: 0,
        stubAliases: 1,
        ceiling: 0,
        recall: null,
      },
      {
        kind: 'receiver',
        sites: 0,
        inside: 0,
        resolved: 0,
        agreeing: 0,
        disagreements: 0,
        stubAliases: 0,
        ceiling: null,
        recall: null,
      },
      {
        kind: 'receiver-type',
        sites: 1,
        inside: 1,
        resolved: 0,
        agreeing: 0,
        disagreements: 0,
        stubAliases: 0,
        ceiling: 1,
        recall: 0,
      },
      {
        kind: 'base',
        sites: 3,
        inside: 0,
        resolved: 2,
        agreeing: 0,
        disagreements: 0,
        stubAliases: 2,
        ceiling: 0,
        recall: null,
      },
    ]);
  });
});
