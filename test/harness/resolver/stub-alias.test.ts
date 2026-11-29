// stub-alias.ts (U6c.3c, BMO-58; controller decisions 151d and 159). Expected values: the rule as
// decision 159 states it, symbols.ts's fqn grammar, and stub-alias.ts's docs. Nothing is captured
// from a run.
import type { NodeLocation, SourceRange, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { OracleAnswer, PlacedLocation, ResolverAnswer } from './compare';
import {
  isStubAlias,
  lastDescriptorName,
  nameAtRange,
  stubTextReader,
  type StubText,
} from './stub-alias';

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

describe('lastDescriptorName (symbols.ts grammar)', () => {
  it.each<[string, string | undefined]>([
    ['`queue.py`/Empty#', 'Empty'],
    ['`stat.py`/ST_DEV.', 'ST_DEV'],
    ['`heapq.py`/heappush().', 'heappush'],
    ['`m.py`/C#run().', 'run'],
    ['`m.py`/pkg/Thing#', 'Thing'],
    ['`m.py`/a.b.', 'b'],
    ['`m.py`/C#D#e.', 'e'],
    ['`pkg/m.py`/f().', 'f'],
    ['`we``ird.py`/f().', 'f'],
    ['`m.py`/`a b`.', 'a b'],
    ['`m.py`/`x``y`#', 'x`y'],
    ['`m.py`/C#`run`().', 'run'],
    ['`m.py`/a-b+c$.', 'a-b+c$'],
    // Round two (review A1, A3): a trailing namespace; suffix characters inside an escaped name.
    ['`m.py`/pkg/', 'pkg'],
    ['`m.py`/`a.b`.', 'a.b'],
    ['`m.py`/`a#b`#', 'a#b'],
    ['`m.py`/', undefined],
    ['site:python-stdlib`print().', undefined],
    ['', undefined],
    ['`m.py`', undefined],
    ['`m.py`C#', undefined],
    // Post-implementation (sabotage #4): the character after the path must be `/`, not skipped.
    ['`m.py`.C#', undefined],
    ['`m.py/C#', undefined],
    ['x`m.py`/C#', undefined],
    ['`m.py`/C', undefined],
    ['`m.py`/C#run(', undefined],
    ['`m.py`/C#run()', undefined],
    ['`m.py`/C#x', undefined],
    ['`m.py`/!#', undefined],
    ['`m.py`/#', undefined],
    ['`m.py`/`a b#', undefined],
    // Round two (review A2): not the whole string.
    ['`m.py`/Empty#.', undefined],
    ['`m.py`/C#run(). ', undefined],
  ])('%s', (fqn, want) => {
    expect(lastDescriptorName(fqn)).toBe(want);
  });
});

describe('nameAtRange', () => {
  // Rows: 0 ends LF, 1 and 2 end CRLF (typeshed's typing.pyi is CRLF), 3 ends CR alone, 4 holds a
  // character outside the BMP (two UTF-16 units), 5 is the empty row after the last LF.
  const TEXT = [
    'class Mapping(Collection):\n',
    '    def warn(\r\n',
    'Callable: _SpecialForm\r\n',
    'a\r',
    'b = "\u{1F600}"; ok\n',
  ].join('');

  it.each<[string, SourceRange, string | undefined]>([
    ['a class name', r(0, 6, 0, 13), 'Mapping'],
    ['a name on a row after LF, before CRLF', r(1, 8, 1, 12), 'warn'],
    ['a whole CRLF row, to its length', r(2, 0, 2, 22), 'Callable: _SpecialForm'],
    ['one past a CRLF row: the CR is no column', r(2, 0, 2, 23), undefined],
    ['a row that ends with CR alone', r(3, 0, 3, 1), 'a'],
    ['UTF-16 columns past a non-BMP character', r(4, 10, 4, 12), 'ok'],
    ['the empty last row, zero width', r(5, 0, 5, 0), ''],
    ['a range across rows', r(0, 6, 1, 4), undefined],
    // Post-implementation (sabotage #11): across rows with its start column before its end column.
    ['a range across rows, columns in order', r(0, 6, 1, 13), undefined],
    ['a start after its end', r(0, 13, 0, 6), undefined],
    ['a row past the text', r(6, 0, 6, 0), undefined],
  ])('%s', (_name, range, want) => {
    expect(nameAtRange(TEXT, range)).toBe(want);
  });
});

const STUB_FILES: Readonly<Record<string, string>> = {
  '/ts/typing.pyi': 'class Mapping:\n    def get(self): ...\n',
  '/ts/sp ace.pyi': 'def warn(): ...\n',
  // Round two (review A4): row 0 ends CRLF; row 1 has a character outside the BMP before `warn`.
  '/ts/crlf.pyi': 'x\r\n"\u{1F600}" warn\r\n',
};

/** A stubTextReader over STUB_FILES that records each path it reads; another path throws. */
function recordingReader() {
  const reads: string[] = [];
  const read = stubTextReader((path) => {
    reads.push(path);
    const text = STUB_FILES[path];
    if (text === undefined) throw new Error(`ENOENT ${path}`);
    return text;
  });
  return { read, reads };
}

const answered = (...locations: PlacedLocation[]): OracleAnswer => ({
  kind: 'answered',
  locations,
});

describe('stubTextReader', () => {
  it('reads a file uri at its path once, and answers each range from that text', () => {
    const { read, reads } = recordingReader();
    expect(read('file:///ts/typing.pyi', r(0, 6, 0, 13))).toBe('Mapping');
    expect(read('file:///ts/typing.pyi', r(1, 8, 1, 11))).toBe('get');
    expect(read('file:///ts/sp%20ace.pyi', r(0, 4, 0, 8))).toBe('warn');
    expect(reads).toStrictEqual(['/ts/typing.pyi', '/ts/sp ace.pyi']);
  });

  it('a read that throws is undefined, and is not tried again', () => {
    const { read, reads } = recordingReader();
    expect(read('file:///ts/gone.pyi', r(0, 0, 0, 1))).toBeUndefined();
    expect(read('file:///ts/gone.pyi', r(0, 0, 0, 1))).toBeUndefined();
    expect(reads).toStrictEqual(['/ts/gone.pyi']);
  });

  it('answers by nameAtRange: CRLF rows, UTF-16 columns (round two, review A4)', () => {
    const { read } = recordingReader();
    expect(read('file:///ts/crlf.pyi', r(1, 5, 1, 9))).toBe('warn');
    expect(read('file:///ts/crlf.pyi', r(0, 0, 0, 2))).toBeUndefined();
  });

  it('a uri that is not a file uri is undefined, and nothing is read', () => {
    const { read, reads } = recordingReader();
    expect(read('untitled:typing.pyi', r(0, 6, 0, 13))).toBeUndefined();
    expect(read('https://ts/typing.pyi', r(0, 6, 0, 13))).toBeUndefined();
    expect(reads).toStrictEqual([]);
  });
});

describe('isStubAlias (decision 151d, literal by decision 159)', () => {
  const DEF: NodeLocation = { filePath: wp('_collections_abc.py'), range: r(786, 0, 835, 23) };
  const res = (target: string): ResolverAnswer => ({ status: 'resolved', target, definition: DEF });
  const MAPPING = res('`_collections_abc.py`/Mapping#');
  const RUN = res('`m.py`/C#run().');
  /** Each location is told apart by its uri and start row; the stub text is keyed by both. */
  const TEXTS: Readonly<Record<string, string>> = {
    'file:///ts/typing.pyi@878': 'Mapping',
    'file:///ts/collections/abc.pyi@5': 'Mapping',
    'file:///ts/typing.pyi@9': 'Mappings',
    'file:///ts/typing.pyi@10': 'Mappin',
    'file:///ts/typing.pyi@258': 'Callable: _SpecialForm',
    'file:///ts/typing.py@878': 'Mapping',
    'file:///w/typing.py@2620': 'Mapping',
    'file:///w/typing.pyi@878': 'Mapping',
    'file:///ts/m.pyi@1': 'run',
    'file:///ts/m.pyi@2': 'C',
    'file:///ts/m.pyi@3': '',
    // Round two (review A5, A6).
    'file:///ts/typing.pyi.bak@878': 'Mapping',
    'file:///ts/typing.PYI@878': 'Mapping',
    'file:///ts/typing.pyi@11': ' Mapping',
    'file:///ts/typing.pyi@12': 'mapping',
    'file:///ts/builtins.pyi@4': 'print',
  };
  const stubText: StubText = (uri, range) => TEXTS[`${uri}@${String(range.startRow)}`];
  const out = (uri: string, row: number): PlacedLocation => ({ uri, range: r(row, 6, row, 13) });
  const inside = (path: string, row: number): PlacedLocation => ({
    uri: `file:///w/${path}`,
    filePath: wp(path),
    range: r(row, 0, row, 7),
  });
  const TYPING_PYI = out('file:///ts/typing.pyi', 878);
  const ABC_PYI = out('file:///ts/collections/abc.pyi', 5);

  it.each<[string, ResolverAnswer, OracleAnswer, boolean]>([
    ['one outside .pyi naming N', MAPPING, answered(TYPING_PYI), true],
    ['two outside .pyi files, both naming N', MAPPING, answered(TYPING_PYI, ABC_PYI), true],
    [
      'plus an indexed file (the Mapping family)',
      MAPPING,
      answered(TYPING_PYI, inside('typing.py', 2620)),
      false,
    ],
    ['an indexed file first', MAPPING, answered(inside('typing.py', 2620), TYPING_PYI), false],
    [
      'plus an outside .py naming N',
      MAPPING,
      answered(TYPING_PYI, out('file:///ts/typing.py', 878)),
      false,
    ],
    ['an outside .py alone', MAPPING, answered(out('file:///ts/typing.py', 878)), false],
    ['an indexed .pyi', MAPPING, answered(inside('typing.pyi', 878)), false],
    ['text longer than N', MAPPING, answered(out('file:///ts/typing.pyi', 9)), false],
    ['text a prefix of N', MAPPING, answered(out('file:///ts/typing.pyi', 10)), false],
    [
      'two .pyi files, one not naming N',
      MAPPING,
      answered(TYPING_PYI, out('file:///ts/typing.pyi', 9)),
      false,
    ],
    [
      'a whole declaration row',
      res('`_collections_abc.py`/Callable#'),
      answered(out('file:///ts/typing.pyi', 258)),
      false,
    ],
    ['an unreadable stub', MAPPING, answered(out('file:///ts/typing.pyi', 1)), false],
    ['N is the last descriptor', RUN, answered(out('file:///ts/m.pyi', 1)), true],
    ['the first descriptor is not N', RUN, answered(out('file:///ts/m.pyi', 2)), false],
    ['a module fqn has no N', res('`m.py`/'), answered(out('file:///ts/m.pyi', 3)), false],
    [
      'resolved with no definition',
      { status: 'resolved', target: '`_collections_abc.py`/Mapping#' },
      answered(TYPING_PYI),
      false,
    ],
    [
      'ambiguous',
      { status: 'ambiguous', target: '`_collections_abc.py`/Mapping#', definition: DEF },
      answered(TYPING_PYI),
      false,
    ],
    [
      'external',
      { status: 'external', target: '`_collections_abc.py`/Mapping#' },
      answered(TYPING_PYI),
      false,
    ],
    ['unresolved', { status: 'unresolved' }, answered(TYPING_PYI), false],
    ['dynamic', { status: 'dynamic' }, answered(TYPING_PYI), false],
    ['the oracle unanswered', MAPPING, { kind: 'unanswered', reason: 'empty' }, false],
    ['answered with no location', MAPPING, answered(), false],
    // Round two (review A5): the uri ENDS `.pyi`; the text EQUALS N.
    [
      'a uri with .pyi before its end',
      MAPPING,
      answered(out('file:///ts/typing.pyi.bak', 878)),
      false,
    ],
    ['an upper-case .PYI', MAPPING, answered(out('file:///ts/typing.PYI', 878)), false],
    ['N with a space before it', MAPPING, answered(out('file:///ts/typing.pyi', 11)), false],
    ['N in another case', MAPPING, answered(out('file:///ts/typing.pyi', 12)), false],
    // Round two (review A6): an external-form fqn has no N, even on a resolved answer.
    [
      'resolved to an external-form fqn',
      { status: 'resolved', target: 'site:python-stdlib`print().', definition: DEF },
      answered(out('file:///ts/builtins.pyi', 4)),
      false,
    ],
  ])('%s', (_name, resolver, oracle, want) => {
    expect(isStubAlias(resolver, oracle, stubText)).toBe(want);
  });
});
