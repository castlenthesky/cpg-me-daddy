// BMO-154 unit 1 (controller decisions 171, 172d-f): the native parser's loader and its trees'
// lifetime. Expected values come from the brief and the spike's findings, never from the addon:
// two platforms only (decision 170) with no fallback, a typed error that names the host and the
// supported platforms, the addon's directory as an absolute argument (as runtimeDir, I10), and a
// fresh node object per access (spike 66 finding 4). Equivalence with web-tree-sitter is
// native-equivalence.test.ts.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  loadNativeParser,
  NATIVE_ADDONS,
  NativeParserLoadError,
  type NativeParser,
} from './native';
import { NativeTable, type NativeSyntaxNode } from './native-node';

/** Where `bun run build:native` puts the host's addon (tools/build-native.mjs). */
const ADDON_DIR = join(__dirname, '../native/dist');
const EXPORTS = ['languages', 'kinds', 'fields', 'grammar', 'abiRange', 'parse', 'fill', 'sexp'];
const HOST = `${process.platform}-${process.arch}`;
const temp = mkdtempSync(join(tmpdir(), 'cpg-native-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/**
 * An object with every export the loader checks for, each a function; `without` leaves one out.
 * Its languages differ from the real addon's, so a loader that does not ask the addon shows.
 */
function fakeBinding(without?: string): Record<string, unknown> {
  const binding: Record<string, unknown> = {};
  for (const name of EXPORTS) if (name !== without) binding[name] = () => [];
  if (without !== 'languages') binding['languages'] = () => ['python', 'starlark'];
  return binding;
}

/** The raw addon, as lib.rs exports it (round two: its own checks are called directly). */
interface RawAddon {
  kinds(language: string): string[];
  fields(language: string): string[];
  grammar(language: string): number[];
  abiRange(): number[];
  parse(language: string, source: string, budgetMs: number): number;
  fill(table: Uint32Array): number[];
  sexp(language: string, source: string, row: number): string;
}
const isRaw = (value: unknown): value is RawAddon =>
  typeof value === 'object' &&
  value !== null &&
  EXPORTS.every((n) => typeof Reflect.get(value, n) === 'function');

/**
 * A parser over a fake addon whose parse answers `rows(source)`, whose fill records its table, whose
 * kinds, fields, grammar, abiRange and sexp record that they were asked, and whose abiRange answers
 * `range`. Its grammar facts and S-expressions are made up, each value distinct.
 */
function recordingParser(rows: (source: string) => number, range: number[] = [7, 9]) {
  const tables: Uint32Array[] = [];
  const asked: string[] = [];
  const binding = {
    languages: () => ['python', 'starlark'],
    kinds: (language: string) => {
      asked.push(`kinds ${language}`);
      return ['module'];
    },
    fields: (language: string) => {
      asked.push(`fields ${language}`);
      return [''];
    },
    grammar: (language: string) => {
      asked.push(`grammar ${language}`);
      return language === 'python' ? [11, 22, 33, 44] : [55, 66, 77, 88];
    },
    abiRange: () => {
      asked.push('abiRange');
      return range;
    },
    parse: (_language: string, source: string) => rows(source),
    fill: (table: Uint32Array) => {
      tables.push(table);
      return [];
    },
    sexp: (language: string, source: string, row: number) => {
      asked.push(`sexp ${language} ${source} ${String(row)}`);
      return `(sexp of ${String(row)})`;
    },
  };
  const parser = loadNativeParser({
    dir: temp,
    platform: 'linux',
    arch: 'x64',
    load: () => binding,
  });
  return { parser, tables, asked };
}

/** loadNativeParser on a chosen host, recording what it asked `load` for. */
function loadOn(host: string, dir: string, answer: (file: string) => unknown) {
  const files: string[] = [];
  const [platform = '', arch = ''] = host.split('-');
  const attempt = () =>
    loadNativeParser({
      dir,
      platform,
      arch,
      load: (file) => {
        files.push(file);
        return answer(file);
      },
    });
  return { attempt, files };
}

function caught(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** The typed error: its reason and host. Every message also names both supported platforms. */
const loadError = (reason: string, platform: string) =>
  expect.objectContaining({
    name: 'NativeParserLoadError',
    reason,
    platform,
    message: expect.stringMatching(/linux-x64[\s\S]*darwin-arm64|darwin-arm64[\s\S]*linux-x64/),
  });
/** The fragments the error's message lacks. */
const missing = (error: unknown, ...fragments: string[]): string[] =>
  fragments.filter((f) => !(error instanceof Error && error.message.includes(f)));

describe('the platform table (decision 170)', () => {
  it('names one addon file for each of the two supported platforms, and no other platform', () => {
    expect(NATIVE_ADDONS).toEqual({
      'linux-x64': 'cpg_parse.linux-x64-gnu.node',
      'darwin-arm64': 'cpg_parse.darwin-arm64.node',
    });
  });

  it.each([['win32-x64'], ['linux-arm64'], ['darwin-x64'], ['linux-ia32'], ['freebsd-x64']])(
    '%s has no addon: a typed error naming it and the supported platforms, nothing loaded',
    (host) => {
      const { attempt, files } = loadOn(host, temp, () => fakeBinding());
      const error = caught(attempt);
      expect(error).toBeInstanceOf(NativeParserLoadError);
      expect(error).toEqual(loadError('unsupported-platform', host));
      expect(missing(error, host, 'linux-x64', 'darwin-arm64')).toEqual([]);
      expect(files).toEqual([]);
    },
  );

  it.each([
    ['linux-x64', 'cpg_parse.linux-x64-gnu.node'],
    ['darwin-arm64', 'cpg_parse.darwin-arm64.node'],
  ])('%s loads <dir>/%s, once, and nothing else', (host, file) => {
    const { attempt, files } = loadOn(host, temp, () => fakeBinding());
    expect(attempt().languages).toEqual(['python', 'starlark']);
    expect(files).toEqual([join(temp, file)]);
  });
});

describe('the directory and the file', () => {
  it('an unsupported host is refused before its directory is looked at', () => {
    const { attempt, files } = loadOn('win32-x64', 'native/dist', () => fakeBinding());
    expect([caught(attempt), files]).toEqual([loadError('unsupported-platform', 'win32-x64'), []]);
  });

  it.each([['native/dist'], ['./dist'], ['']])(
    "a relative or empty directory ('%s') is refused before anything is loaded (as I10)",
    (dir) => {
      const { attempt, files } = loadOn('linux-x64', dir, () => fakeBinding());
      const error = caught(attempt);
      expect(error).toEqual(loadError('not-absolute', 'linux-x64'));
      expect(missing(error, 'absolute', `'${dir}'`)).toEqual([]);
      expect(files).toEqual([]);
    },
  );

  it('a load that throws is load-failed, naming the file, the host, the supported ones and the cause', () => {
    const cause = new Error('dlopen said no');
    const { attempt } = loadOn('darwin-arm64', temp, () => {
      throw cause;
    });
    const error = caught(attempt);
    expect(error).toEqual(loadError('load-failed', 'darwin-arm64'));
    expect(error).toHaveProperty('cause', cause);
    const file = join(temp, 'cpg_parse.darwin-arm64.node');
    expect(missing(error, file, 'darwin-arm64', 'linux-x64', 'dlopen said no')).toEqual([]);
  });

  it.each(EXPORTS)('an addon without %s() is load-failed, naming the file', (name) => {
    const { attempt } = loadOn('linux-x64', temp, () => fakeBinding(name));
    const error = caught(attempt);
    expect(error).toEqual(loadError('load-failed', 'linux-x64'));
    expect(missing(error, join(temp, 'cpg_parse.linux-x64-gnu.node'))).toEqual([]);
  });

  it.each(EXPORTS)('an addon whose %s is not a function is load-failed', (name) => {
    const { attempt } = loadOn('linux-x64', temp, () => ({ ...fakeBinding(), [name]: 123 }));
    expect(caught(attempt)).toEqual(loadError('load-failed', 'linux-x64'));
  });

  it.each([[undefined], [null], ['cpg_parse'], [42]])(
    'a load answering %s is load-failed, naming the file',
    (value) => {
      const { attempt } = loadOn('linux-x64', temp, () => value);
      const error = caught(attempt);
      expect(error).toEqual(loadError('load-failed', 'linux-x64'));
      expect(missing(error, join(temp, 'cpg_parse.linux-x64-gnu.node'))).toEqual([]);
    },
  );

  it("on this host, a directory without the addon is load-failed (Node's own loader)", () => {
    const error = caught(() => loadNativeParser({ dir: temp }));
    expect(error).toEqual(loadError('load-failed', HOST));
    expect(missing(error, join(temp, NATIVE_ADDONS[HOST] ?? ''))).toEqual([]);
  });

  it('on this host, a file that is not a shared library is load-failed', () => {
    const dir = mkdtempSync(join(temp, 'junk-'));
    writeFileSync(join(dir, NATIVE_ADDONS[HOST] ?? 'none'), 'not a shared library');
    expect(caught(() => loadNativeParser({ dir }))).toEqual(loadError('load-failed', HOST));
  });
});

describe("the built addon on this host (bun run build:native's output)", () => {
  let parser: NativeParser;
  beforeAll(() => {
    parser = loadNativeParser({ dir: ADDON_DIR });
  });

  it('loads with no options but the directory, and compiles in the five builtins (decisions 180a, NET-1)', () => {
    expect([parser.languages, parser.file]).toEqual([
      ['python', 'typescript', 'tsx', 'javascript', 'csharp'],
      join(ADDON_DIR, NATIVE_ADDONS[HOST] ?? ''),
    ]);
  });

  it("reports the runtime's ABI range: 13..15 (C-PARSE pinned abi_range, tree-sitter 0.27.0)", () => {
    expect(parser.abiRange).toEqual({ minCompatible: 13, languageVersion: 15 });
  });

  it('has no grammar facts for a language it lacks: undefined, not a throw', () => {
    expect([parser.grammar('ruby'), parser.grammar('Python'), parser.grammar('')]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it.each([
    ['python', 'module', 'def f(): pass\n'],
    ['typescript', 'program', 'const x: number = f<T>(1);\n'],
    ['tsx', 'program', 'const v = <div a="1" />;\n'],
    ['javascript', 'program', 'const v = <div a="1" />;\n'],
    ['csharp', 'compilation_unit', 'namespace N;\npublic class C { int F() => 1; }\n'],
  ])('parses %s to a %s with no error', (language, root, source) => {
    const tree = parser.parse(language, source);
    expect([tree?.root.type, tree?.root.hasError]).toEqual([root, false]);
    tree?.release();
  });

  it.each([['ruby'], ['Python'], ['']])(
    "has no grammar for '%s': undefined, not a throw",
    (language) => {
      expect(parser.parse(language, 'x = 1\n')).toBeUndefined();
    },
  );

  it('parses empty source to an empty module', () => {
    const tree = parser.parse('python', '');
    expect([tree?.root.type, tree?.root.startIndex, tree?.root.endIndex]).toEqual(['module', 0, 0]);
    expect(tree?.root.namedChildren).toEqual([]);
    tree?.release();
  });

  it('a syntax error is still a tree: the root is walkable and has an error (I22)', () => {
    const tree = parser.parse('python', 'def broken(:\n    pass\n');
    expect([tree?.root.type, tree?.root.hasError, tree?.root.children.length]).toEqual([
      'module',
      true,
      1,
    ]);
    tree?.release();
  });

  it("a long leaf's text is whole, never truncated (I21)", () => {
    const literal = `"${'ab'.repeat(5000)}"`;
    const tree = parser.parse('python', `x = ${literal}\n`);
    const right = tree?.root.namedChildren[0]?.namedChildren[0]?.childForFieldName('right');
    expect([right?.type, right?.text]).toEqual(['string', literal]);
    tree?.release();
  });

  it('the same source parses to the same tree every time (I33)', () => {
    const source = 'class A:\n    def m(self, x=[1, (2,)]):\n        return {x: y for y in x}\n';
    const shape = () => {
      const tree = parser.parse('python', source);
      const out: string[] = [];
      const walk = (n: NativeSyntaxNode) => {
        out.push(`${n.type}@${n.startIndex}-${n.endIndex}`);
        for (const kid of n.children) walk(kid);
      };
      if (tree) walk(tree.root);
      tree?.release();
      return out;
    };
    const first = shape();
    expect([first.length > 30, shape()]).toEqual([true, first]);
  });

  it('makes a fresh node object, and a fresh array, on every access of a node that is not wide (spike 66 finding 4)', () => {
    const tree = parser.parse('python', 'x = 1\n');
    const root = tree?.root;
    expect(root?.namedChildren).not.toBe(root?.namedChildren);
    expect(root?.namedChildren[0]).not.toBe(root?.namedChildren[0]);
    const statement = root?.namedChildren[0]?.namedChildren[0];
    expect(statement?.childForFieldName('left')).not.toBe(statement?.childForFieldName('left'));
    expect(statement?.childForFieldName('left')?.text).toBe('x');
    expect(root?.children).not.toBe(root?.children);
    expect(root?.children[0]).not.toBe(root?.children[0]);
    tree?.release();
  });

  // Loop 15, sprint 15I, decision 758: a reader that asks a node once for each of its children is square in
  // them when each answer walks them all. So a node of more than 64 children is walked once, and keeps it.
  it('builds the lists of a node with more than 64 children once, each its own', () => {
    // 40 items: 81 children with the brackets and commas, 40 of them named.
    const tree = parser.parse('python', `[${'0, '.repeat(39)}0]\n`);
    const list = tree?.root.namedChildren[0]?.namedChildren[0];
    const again = tree?.root.namedChildren[0]?.namedChildren[0];
    expect([list?.type, list?.children.length, list?.namedChildren.length]).toEqual([
      'list',
      81,
      40,
    ]);
    // Two objects of one node: the list is the node's, not the object's.
    expect(again).not.toBe(list);
    expect(again?.children).toBe(list?.children);
    expect(again?.namedChildren).toBe(list?.namedChildren);
    tree?.release();
  });

  it('keeps no list of a node with 64 children', () => {
    const [most, wide] = [64, 65].map((count) => parser.parse('python', 'x\n'.repeat(count)));
    expect(most?.root.children).toHaveLength(64);
    expect(most?.root.children).not.toBe(most?.root.children);
    expect(wide?.root.children).toHaveLength(65);
    expect(wide?.root.children).toBe(wide?.root.children);
    most?.release();
    wide?.release();
  });

  it('walks a wide node once for each field: the answer is kept, null too', () => {
    // 200 children with the commas and the word `import`; a statement with no field `body`.
    const names = Array.from({ length: 100 }, (_, i) => `a${String(i)}`).join(', ');
    const tree = parser.parse('python', `import ${names}\n`);
    const statement = tree?.root.namedChildren[0];
    const read = vi.spyOn(NativeTable.prototype, 'at');
    try {
      const ask = (field: string): [string | undefined, number] => {
        read.mockClear();
        const answer = statement?.childForFieldName(field);
        const reads = read.mock.calls.length;
        return [answer?.text, reads];
      };
      const [none, first] = ask('body');
      const [noneAgain, second] = ask('body');
      expect([none, noneAgain]).toEqual([undefined, undefined]);
      expect(first).toBeGreaterThan(200);
      expect(second).toBe(0);
      expect(ask('name')[0]).toBe('a0');
      expect(ask('name')[0]).toBe('a0');
    } finally {
      read.mockRestore();
    }
    tree?.release();
  });

  it("childForFieldName is null for a name the grammar lacks, for '', and on a leaf", () => {
    const tree = parser.parse('python', 'x = 1\n');
    const root = tree?.root;
    const assignment = root?.namedChildren[0]?.namedChildren[0];
    const left = assignment?.childForFieldName('left');
    expect([
      assignment?.type,
      left?.type,
      root?.childForFieldName(''),
      root?.childForFieldName('no_such_field'),
      assignment?.childForFieldName(''),
      left?.childForFieldName('left'),
    ]).toEqual(['assignment', 'identifier', null, null, null, null]);
    tree?.release();
  });

  it('a tree nobody released keeps its own nodes while later files parse', () => {
    const first = parser.parse('python', 'first = 1\n');
    const second = parser.parse('python', 'def second(): pass\n');
    const third = parser.parse('python', 'class Third: pass\n');
    expect([first?.root.text, second?.root.text, third?.root.text]).toEqual([
      'first = 1\n',
      'def second(): pass\n',
      'class Third: pass\n',
    ]);
    expect(first?.root.namedChildren.map((n) => n.type)).toEqual(['expression_statement']);
    for (const tree of [first, second, third]) tree?.release();
  });

  it('releasing a tree with a table of its own leaves the shared one to the tree that holds it', () => {
    const first = parser.parse('python', 'first = 1\n');
    const second = parser.parse('python', 'def second(): pass\n');
    second?.release();
    const third = parser.parse('python', 'class Third: pass\n');
    const spans = (tree: typeof first) =>
      tree?.root.namedChildren.map((n) => `${n.type}@${n.startIndex}-${n.endIndex}`);
    expect([spans(first), spans(third)]).toEqual([
      ['expression_statement@0-9'],
      ['class_definition@0-17'],
    ]);
    first?.release();
    third?.release();
  });

  it('release is idempotent: a second release does not hand a live tree its table', () => {
    const early = parser.parse('python', 'early = 0\n');
    early?.release();
    const live = parser.parse('python', 'live = 1\n');
    early?.release();
    const later = parser.parse('python', 'def later(): return 2\n');
    expect(live?.root.namedChildren[0]?.text).toBe('live = 1');
    expect(later?.root.namedChildren[0]?.type).toBe('function_definition');
    live?.release();
    later?.release();
  });

  it('a file larger than any before it parses whole, and a small one after it too', () => {
    const lines = 'value = [1, 2, 3]\n'.repeat(4000);
    const big = parser.parse('python', lines);
    const statements = big?.root.namedChildren ?? [];
    expect([statements.length, statements.at(-1)?.startPosition, big?.root.endIndex]).toEqual([
      4000,
      { row: 3999, column: 0 },
      lines.length,
    ]);
    big?.release();
    const small = parser.parse('python', 'z = 9\n');
    expect(small?.root.namedChildren.map((n) => n.text)).toEqual(['z = 9']);
    small?.release();
  });
});

describe('the shared table, seen through a recording addon', () => {
  it('a released tree lends its table to the next parse; an unreleased one never does', () => {
    const { parser, tables } = recordingParser(() => 10);
    parser.parse('python', 'a')?.release();
    const b = parser.parse('python', 'b');
    parser.parse('python', 'c')?.release();
    const d = parser.parse('python', 'd');
    const [a, bt, c, dt] = tables;
    expect([bt === a, c === bt, dt === bt, dt === c]).toEqual([true, false, false, false]);
    expect(tables.map((t) => t.length >= 110)).toEqual([true, true, true, true]);
    b?.release();
    d?.release();
  });

  it("reads a grammar's names from the addon once per language (NativeGrammar), not per file", () => {
    const { parser, asked } = recordingParser(() => 1);
    for (const source of ['a', 'b', 'c']) parser.parse('python', source)?.release();
    expect(asked.filter((a) => /^(kinds|fields)/.test(a)).toSorted()).toEqual([
      'fields python',
      'kinds python',
    ]);
  });

  it('reads the ABI range once, at load: its first number is minCompatible, its second languageVersion', () => {
    const { parser, asked } = recordingParser(() => 1);
    const loaded = asked.filter((a) => a === 'abiRange').length;
    expect([parser.abiRange, parser.abiRange]).toEqual([
      { minCompatible: 7, languageVersion: 9 },
      { minCompatible: 7, languageVersion: 9 },
    ]);
    expect([loaded, asked.filter((a) => a === 'abiRange').length]).toEqual([1, 1]);
  });

  it('passes a short range on as undefined, for the gate to refuse', () => {
    const { parser } = recordingParser(() => 1, [13]);
    expect(parser.abiRange).toEqual({ minCompatible: 13, languageVersion: undefined });
  });

  it("asks the addon for a supported language's facts on every call, in order, and never for another", () => {
    const { parser, asked } = recordingParser(() => 1);
    const facts = [parser.grammar('python'), parser.grammar('starlark'), parser.grammar('python')];
    expect(facts).toEqual([
      { abiVersion: 11, nodeKindCount: 22, fieldCount: 33, parseStateCount: 44 },
      { abiVersion: 55, nodeKindCount: 66, fieldCount: 77, parseStateCount: 88 },
      { abiVersion: 11, nodeKindCount: 22, fieldCount: 33, parseStateCount: 44 },
    ]);
    expect(parser.grammar('ruby')).toBeUndefined();
    expect(asked.filter((a) => a.startsWith('grammar'))).toEqual([
      'grammar python',
      'grammar starlark',
      'grammar python',
    ]);
  });

  it("a node's toString() is the addon's sexp of its language, its file's source and its row", () => {
    const { parser, asked } = recordingParser(() => 1);
    const tree = parser.parse('starlark', 'src text');
    expect(tree?.root.toString()).toBe('(sexp of 0)');
    expect(asked.filter((a) => a.startsWith('sexp'))).toEqual(['sexp starlark src text 0']);
    tree?.release();
  });

  it('a file larger than the table grows it, and the grown table is lent again', () => {
    const rows = new Map([
      ['small', 10],
      ['big', 100_000],
      ['after', 20],
    ]);
    const { parser, tables } = recordingParser((source) => rows.get(source) ?? 0);
    for (const source of ['small', 'big', 'after']) parser.parse('python', source)?.release();
    const [small, big, after] = tables;
    expect([(big?.length ?? 0) >= 1_100_000, big !== small, after === big]).toEqual([
      true,
      true,
      true,
    ]);
  });
});

/** A sexp for tables whose nodes' toString is never asked. */
const unused = (): string => {
  throw new Error('toString was not expected here');
};
const spanOf = (n: NativeSyntaxNode | null) => (n === null ? 'null' : `${n.type}@${n.startIndex}`);
const flagsOf = (n?: NativeSyntaxNode) => [
  n?.isNamed,
  n?.isMissing,
  n?.isError,
  n?.isExtra,
  n?.hasError,
];

describe('NativeTable over a hand-built table (the layout lib.rs documents)', () => {
  const NONE = 0xff_ff_ff_ff;
  // kind | flags, field, parent, first child, next sibling, start/end index, start/end row and column.
  // module "ab" (has_error) holds identifier "a" (field 1) then an ERROR "b" (field 2).
  const rows = Uint32Array.from(
    [
      [0 | (1 << 16) | (1 << 20), 0, NONE, 1, NONE, 0, 2, 0, 0, 0, 2],
      [1 | (1 << 16), 1, 0, NONE, 2, 0, 1, 0, 0, 0, 1],
      [0xff_ff | (1 << 18), 2, 0, NONE, NONE, 1, 2, 3, 4, 5, 6],
    ].flat(),
  );
  const grammar = {
    kinds: ['module', 'identifier'],
    fieldIds: new Map([
      ['left', 1],
      ['right', 2],
      ['body', 3],
    ]),
  };
  const FIELDS = ['left', 'right', 'body', 'nope', ''];

  it("toString() answers the table's sexp for the node's own row", () => {
    const rowsAsked: number[] = [];
    const table = new NativeTable('ab', rows, grammar, [], (row) => {
      rowsAsked.push(row);
      return `<${String(row)}>`;
    });
    const [first, second] = table.node(0).children;
    expect([second?.toString(), first?.toString(), table.node(0).toString()]).toEqual([
      '<2>',
      '<1>',
      '<0>',
    ]);
    expect(rowsAsked).toEqual([2, 1, 0]);
  });

  it('without overrides, a field is the first child that carries it, else null', () => {
    const root = new NativeTable('ab', rows, grammar, [], unused).node(0);
    expect(FIELDS.map((f) => spanOf(root.childForFieldName(f)))).toEqual([
      'identifier@0',
      'ERROR@1',
      'null',
      'null',
      'null',
    ]);
  });

  it('an override answers first, the first triple for a key wins, and NONE is null', () => {
    const root = new NativeTable('ab', rows, grammar, [0, 3, 2, 0, 3, 1, 0, 1, NONE], unused).node(
      0,
    );
    expect(FIELDS.map((f) => spanOf(root.childForFieldName(f)))).toEqual([
      'null',
      'ERROR@1',
      'ERROR@1',
      'null',
      'null',
    ]);
  });

  it('reads type, text, positions and flags from the row', () => {
    const root = new NativeTable('ab', rows, grammar, [], unused).node(0);
    const error = root.children[1];
    expect([root.type, root.hasError, root.isNamed, root.namedChildren.map(spanOf)]).toEqual([
      'module',
      true,
      true,
      ['identifier@0'],
    ]);
    expect([error?.type, error?.text, error?.startPosition, error?.endPosition]).toEqual([
      'ERROR',
      'b',
      { row: 3, column: 4 },
      { row: 5, column: 6 },
    ]);
    expect([flagsOf(error), flagsOf(root.children[0])]).toEqual([
      [false, false, true, false, false],
      [true, false, false, false, false],
    ]);
  });
});

describe("the addon's own checks (lib.rs), called directly", () => {
  let raw: RawAddon | undefined;
  beforeAll(() => {
    loadNativeParser({
      dir: ADDON_DIR,
      load: (file) => {
        const loaded: unknown = require(file);
        if (isRaw(loaded)) raw = loaded;
        return loaded;
      },
    });
  });

  it('an unknown language is an error naming it', () => {
    expect(() => raw?.kinds('cobol')).toThrow(/cobol/);
    expect(() => raw?.fields('cobol')).toThrow(/cobol/);
    expect(() => raw?.parse('cobol', 'x = 1\n', 1000)).toThrow(/cobol/);
    expect(() => raw?.grammar('cobol')).toThrow(/cobol/);
    expect(() => raw?.sexp('cobol', 'x = 1\n', 0)).toThrow(/cobol/);
  });

  it('abiRange is [MIN_COMPATIBLE_LANGUAGE_VERSION, LANGUAGE_VERSION]: [13, 15] in tree-sitter 0.27.0', () => {
    expect(raw?.abiRange()).toEqual([13, 15]);
  });

  it('grammar is [ABI, node kinds, fields, parse states], in that order (the wasm oracle, registry.test.ts)', () => {
    // @vscode/tree-sitter-wasm 0.3.1, read by web-tree-sitter 0.27.0 (sprint 73 design notes, item 1).
    // csharp: tree-sitter-c-sharp 0.25.0's npm wasm (decision NET-1).
    expect(
      ['python', 'typescript', 'tsx', 'javascript', 'csharp'].map((l) => raw?.grammar(l)),
    ).toEqual([
      [15, 274, 32, 2786],
      [14, 383, 40, 5870],
      [14, 400, 43, 5986],
      [15, 265, 36, 1870],
      [15, 599, 31, 8905],
    ]);
  });

  it("sexp answers tree-sitter's S-expression of a row; a row past the last answers the root's", () => {
    // web-tree-sitter 0.27.0's toString() of the pre-order rows of 'def f(): pass\n' (11 nodes).
    const source = 'def f(): pass\n';
    const root =
      '(module (function_definition name: (identifier) parameters: (parameters) body: (block (pass_statement))))';
    expect([0, 2, 4, 8, 10, 11, 4000].map((row) => raw?.sexp('python', source, row))).toEqual([
      root,
      '("def")',
      '(parameters)',
      '(block (pass_statement))',
      '("pass")',
      root,
      root,
    ]);
  });

  it('sexp leaves a held tree alone: the fill after it writes the parsed tree', () => {
    expect(raw?.parse('python', 'x = 1\n', 1000)).toBe(6);
    raw?.sexp('python', 'def f(): pass\n', 0);
    const table = new Uint32Array(6 * 11);
    expect(raw?.fill(table)).toEqual([]);
    // The root row ends at 'x = 1\n'.length, 6.
    expect([table[2], table[5], table[6]]).toEqual([0xff_ff_ff_ff, 0, 6]);
  });

  it("parse answers web-tree-sitter's descendantCount, and a second parse replaces an unfilled tree", () => {
    // web-tree-sitter: 'x = 1\n' has 6 nodes, 'def f(): pass\n' 11.
    expect(raw?.parse('python', 'x = 1\n', 1000)).toBe(6);
    expect(raw?.parse('python', 'def f(): pass\n', 1000)).toBe(11);
    const table = new Uint32Array(11 * 11);
    expect(raw?.fill(table)).toEqual([]);
    // The root row: no parent, indices 0 to the second source's length.
    expect([table[2], table[5], table[6]]).toEqual([0xff_ff_ff_ff, 0, 14]);
  });

  it("column 2 is each row's parent row, in pre-order (web-tree-sitter's tree of def f(): pass)", () => {
    expect(raw?.parse('python', 'def f(): pass\n', 1000)).toBe(11);
    const table = new Uint32Array(11 * 11);
    raw?.fill(table);
    // module, function_definition, def, identifier, parameters, (, ), :, block, pass_statement, pass
    const parents = Array.from({ length: 11 }, (_, row) => table[row * 11 + 2]);
    expect(parents).toEqual([0xff_ff_ff_ff, 0, 1, 1, 1, 4, 4, 1, 1, 8, 9]);
  });

  it('fill frees the tree it wrote, so a second fill has none', () => {
    raw?.parse('python', 'x = 1\n', 1000);
    expect(raw?.fill(new Uint32Array(66))).toEqual([]);
    // lib.rs fixes no wording for these errors: any message.
    expect(() => raw?.fill(new Uint32Array(66))).toThrow(/./);
  });

  it('a table shorter than rows × 11 is an error', () => {
    raw?.parse('python', 'x = 1\n', 1000);
    expect(() => raw?.fill(new Uint32Array(65))).toThrow(/./);
  });
});
