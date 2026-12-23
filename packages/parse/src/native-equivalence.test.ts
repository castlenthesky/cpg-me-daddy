// BMO-154 unit 1 (controller decision 172g): the native parser against web-tree-sitter, node by node.
// The oracle is web-tree-sitter 0.27.0 with @vscode/tree-sitter-wasm 0.3.1's grammars, the parser
// C-PARSE shipped before BMO-154 unit 2; nothing here is an answer the native code gave. Spike 66's
// findings name the two field cases a table must special-case (finding 2) and say which corpus finds
// them: the repo's Python fixtures, each followed by deterministic mutants that produce ERROR and
// MISSING nodes. Unit 2 (decision 180a) compiles typescript, tsx and javascript in too: their corpora
// are the repo's own sources and the ladder's, and a node's toString() is compared as well. Decision
// NET-1 compiles csharp in: its oracle is tree-sitter-c-sharp 0.25.0's own npm wasm, and its corpus is
// packages/parse/test/fixtures/csharp.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { beforeAll, describe, expect, it } from 'vitest';
import { Language, type Node, Parser } from 'web-tree-sitter';
import { resolveGrammarDir } from './grammar-dir';
import { loadNativeParser, PARSE_BUDGET_MS, type NativeParser } from './native';
import type { NativeSyntaxNode } from './native-node';
import { BUILTIN_LANGUAGES } from './registry';

const REPO = join(__dirname, '../../..');
const ADDON_DIR = join(__dirname, '../native/dist');
type LanguageId = 'python' | 'typescript' | 'tsx' | 'javascript' | 'csharp';
const LANGUAGES: readonly LanguageId[] = ['python', 'typescript', 'tsx', 'javascript', 'csharp'];
/** Each language's oracle wasm, as its registration names it: csharp's is its own package's (NET-1). */
function wasmOf(id: LanguageId): string {
  const ref = BUILTIN_LANGUAGES.find((r) => r.id === id)?.grammar;
  if (ref === undefined) throw new Error(`no builtin ${id}`);
  const at = resolveGrammarDir({
    packageName: ref.packageName,
    ...(ref.dir !== undefined ? { dir: ref.dir } : {}),
    resolvePackageJson: (pkg) => require.resolve(`${pkg}/package.json`),
  });
  if (!at.ok) throw new Error(at.message);
  return join(at.dir, ref.wasmFile);
}
const oracles = new Map<LanguageId, { parser: Parser; fields: string[] }>();
/** python's, which the cases written for unit 1 use. */
const oracle = {
  get parser() {
    return oracles.get('python')?.parser;
  },
};
let native: NativeParser;
beforeAll(async () => {
  native = loadNativeParser({ dir: ADDON_DIR });
  await Parser.init();
  for (const id of LANGUAGES) {
    // oxlint-disable-next-line no-await-in-loop -- five grammars, once
    const language = await Language.load(readFileSync(wasmOf(id)));
    const parser = new Parser();
    parser.setLanguage(language);
    oracles.set(id, {
      parser,
      fields: language.fields.filter((name): name is string => name !== null),
    });
  }
});

/** What one comparison saw: enough to show the corpus exercised what it claims to. */
interface Tally {
  trees: number;
  nodes: number;
  errorTrees: number;
  errorNodes: number;
  missingNodes: number;
  /** Field answers that are not a child of the node asked (spike 66 finding 2). */
  grandchildAnswers: number;
  /** Nodes whose toString() was compared. */
  strings: number;
  problems: string[];
}
const tally = (): Tally => ({
  trees: 0,
  nodes: 0,
  strings: 0,
  errorTrees: 0,
  errorNodes: 0,
  missingNodes: 0,
  grandchildAnswers: 0,
  problems: [],
});

const at = (n: { type: string; startIndex: number; endIndex: number } | null): string =>
  n === null ? 'null' : `${n.type}@${n.startIndex}-${n.endIndex}`;
const point = (p: { row: number; column: number }): string => `${p.row}:${p.column}`;
const SCALARS = ['type', 'startIndex', 'endIndex', 'text'] as const;
const FLAGS = ['isNamed', 'isMissing', 'isError', 'isExtra', 'hasError'] as const;

/**
 * Parses `source` both ways in `language` (default python) and compares every node, and the toString()
 * of the root and of its first three named children (each one is a re-parse, so not every node's; the
 * root's spells out the whole tree); differences go to `t.problems` (at most 20).
 */
function compare(name: string, source: string, t: Tally, language: LanguageId = 'python'): void {
  const { parser, fields } = oracles.get(language) ?? { parser: undefined, fields: [] };
  // BMO-176: the oracle takes the native parse's budget, so a mutant that livelocks tree-sitter
  // 0.27.0 is a problem here, never a hung suite; a cancelled oracle is reset for the next source.
  const t0 = performance.now();
  const want = parser?.parse(source, null, {
    progressCallback: () => performance.now() - t0 > PARSE_BUDGET_MS,
  });
  if (parser !== undefined && want === null) {
    parser.reset();
    t.problems.push(`${name}: the oracle passed its ${String(PARSE_BUDGET_MS)} ms budget`);
    return;
  }
  // Round two (reviews A and B): a native timeout is one problem too, never an aborted comparison.
  let got: ReturnType<NativeParser['parse']>;
  try {
    got = native.parse(language, source);
  } catch (error) {
    t.problems.push(`${name}: native: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!want || !got) {
    t.problems.push(`${name}: no tree (oracle ${String(!!want)}, native ${String(!!got)})`);
    return;
  }
  const differ = (what: string, a: unknown, b: unknown) => {
    if (a !== b && t.problems.length < 20)
      t.problems.push(`${name}: ${what}: web-tree-sitter ${String(a)}, native ${String(b)}`);
  };
  t.trees++;
  if (want.rootNode.hasError) t.errorTrees++;
  const roots: [Node, NativeSyntaxNode][] = [[want.rootNode, got.root]];
  for (const [i, kid] of want.rootNode.namedChildren.slice(0, 3).entries()) {
    const mine = got.root.namedChildren[i];
    if (kid && mine) roots.push([kid, mine]);
  }
  for (const [a, b] of roots) {
    t.strings++;
    differ(`toString of ${a.type}@${a.startIndex}`, a.toString(), b.toString());
  }
  const stack: [Node, NativeSyntaxNode][] = [[want.rootNode, got.root]];
  for (let pair = stack.pop(); pair !== undefined; pair = stack.pop()) {
    const [a, b] = pair;
    const where = `${a.type}@${a.startIndex}`;
    t.nodes++;
    if (a.isError) t.errorNodes++;
    if (a.isMissing) t.missingNodes++;
    for (const key of [...SCALARS, ...FLAGS]) differ(`${key} of ${where}`, a[key], b[key]);
    differ(`startPosition of ${where}`, point(a.startPosition), point(b.startPosition));
    differ(`endPosition of ${where}`, point(a.endPosition), point(b.endPosition));
    const named = (ns: readonly { type: string; startIndex: number; endIndex: number }[]) =>
      ns.map(at).join(' ');
    differ(`namedChildren of ${where}`, named(a.namedChildren), named(b.namedChildren));
    const kids = a.children;
    differ(`children of ${where}`, named(kids), named(b.children));
    if (kids.length === 0 || kids.length !== b.children.length) continue;
    for (const field of fields) {
      const answer = a.childForFieldName(field);
      differ(`${where}.${field}`, at(answer), at(b.childForFieldName(field)));
      if (
        answer !== null &&
        !kids.some((k) => k.startIndex === answer.startIndex && k.type === answer.type)
      )
        t.grandchildAnswers++;
    }
    const nativeKids = b.children;
    for (const [i, kid] of kids.entries()) {
      const child = nativeKids[i];
      if (child) stack.push([kid, child]);
    }
  }
  want.delete();
  got.release();
}

// Deterministic mutants (spike 66's wide-compare): an LCG drawn from its high bits deletes a span or
// inserts a stray token, each mutant built on the one before it.
const STRAY = ['(', ')', ':', '[', '"', "'", 'def ', '\n    ', '=', 'é', '\t', '\\'];
function mutants(text: string, count: number, seed: number): string[] {
  let state = seed >>> 0;
  const draw = (n: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % n;
  };
  const out: string[] = [];
  let current = text;
  for (let k = 0; k < count; k++) {
    const pos = draw(Math.max(current.length, 1));
    current =
      draw(2) === 0
        ? current.slice(0, pos) + current.slice(pos + 1 + draw(40))
        : current.slice(0, pos) + (STRAY[draw(STRAY.length)] ?? '') + current.slice(pos);
    out.push(current);
  }
  return out;
}

/** The start of the second top-level statement. */
const second = (root: { namedChildren: readonly { startIndex: number }[] } | undefined) =>
  root?.namedChildren[1]?.startIndex;

function pythonFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) pythonFiles(path, found);
    else if (entry.endsWith('.py')) found.push(path);
  }
  return found.toSorted();
}

describe('the cases spike 66 found by hand (finding 2), pinned to web-tree-sitter', () => {
  it('match_statement.alternative is a case_clause inside body: block, a grandchild', () => {
    const source = 'match command:\n    case "go":\n        pass\n    case _:\n        pass\n';
    const want = oracle.parser?.parse(source);
    const match = want?.rootNode.namedChildren[0];
    const alternative = match?.childForFieldName('alternative');
    // The oracle's own answer, as finding 2 reports it.
    expect([match?.type, alternative?.type, alternative?.parent?.type]).toEqual([
      'match_statement',
      'case_clause',
      'block',
    ]);
    const got = native.parse('python', source);
    const nativeMatch = got?.root.namedChildren[0];
    expect(at(nativeMatch?.childForFieldName('alternative') ?? null)).toBe(at(alternative ?? null));
    // An override answer is a fresh node too (spike 66 finding 4).
    expect(nativeMatch?.childForFieldName('alternative')).not.toBe(
      nativeMatch?.childForFieldName('alternative'),
    );
    want?.delete();
    got?.release();
    const t = tally();
    compare('match', source, t);
    expect([t.problems, t.grandchildAnswers]).toEqual([[], 1]);
  });

  // web-tree-sitter: a comment is the aliased block's first child (it carries no field), and two match
  // statements give two answers to find; each alternative is a case_clause inside its block.
  it.each([
    [
      'a comment before the first case',
      'match command:\n    # first\n    case "go":\n        pass\n',
      1,
    ],
    [
      'two match statements',
      'match a:\n    case 1:\n        pass\nmatch b:\n    case 2:\n        pass\n',
      2,
    ],
  ])('match_statement.alternative, %s: zero differences', (_name, source, grandchildren) => {
    const t = tally();
    compare('match', source, t);
    expect([t.problems, t.grandchildAnswers]).toEqual([[], grandchildren]);
  });

  it('an ERROR parent answers null for a field its child carries (it has no field map)', () => {
    const source = 'a in b is c.';
    const want = oracle.parser?.parse(source);
    const error = want?.rootNode.namedChildren[0];
    const inToken = error?.children.find((k) => k.type === 'in');
    expect([error?.type, inToken?.type, error?.childForFieldName('operators')]).toEqual([
      'ERROR',
      'in',
      null,
    ]);
    want?.delete();
    const t = tally();
    compare('error-parent', source, t);
    expect(t.problems).toEqual([]);
  });
});

describe('sources that stress positions, text and recovery', () => {
  it.each([
    ['empty', ''],
    ['whitespace and a comment only', '   \n\t\n# nothing here\n'],
    ['CRLF and tabs', 'def f(a,\tb):\r\n\treturn a\r\n\r\nx = f(1, 2)\r\n'],
    ['non-ASCII and astral characters', 's = "héllo 😀 wörld"; café = 1\nt = "𝔘" + s  # ok ✓\n'],
    ['a lone surrogate and a NUL', `x = "\uD800" + "\0"\ny = 2\n`],
    [
      'unclosed brackets (ERROR recovery; web-tree-sitter makes no MISSING node)',
      'print(1\nx = [1, 2\n',
    ],
    ['deep nesting', `x = ${'['.repeat(300)}1${']'.repeat(300)}\n`],
    [
      'modern syntax',
      [
        '@dataclass(frozen=True)',
        'class P[T](Base, metaclass=M):',
        '    """Doc."""',
        '    x: int = 0',
        '    def m(self, /, a, *args, b=1, **kw) -> T:',
        '        if (n := len(args)) > 1: return [i async for i in g() if i]',
        '        return lambda q=2: f"{q!r:>{n}} {a}"',
        'type Alias = dict[str, list[int]]',
        'try:\n    pass\nexcept* (A, B) as e:\n    raise',
        'with (open(a) as f, open(b) as g): del f[1:2, ...]',
        'global z; print(*a, **k); x = yield from y',
        '',
      ].join('\n'),
    ],
  ])('%s: zero differences', (name, source) => {
    const t = tally();
    compare(name, source, t);
    expect(t.problems).toEqual([]);
  });

  it("a MISSING ')' (web-tree-sitter: def f(: has one): zero differences", () => {
    const t = tally();
    compare('missing', 'def f(:\n', t);
    expect([t.problems, t.missingNodes]).toEqual([[], 1]);
  });

  it('positions are UTF-16 code units, as web-tree-sitter gives them', () => {
    const source = 's = "😀"; t = 2\n';
    const want = oracle.parser?.parse(source);
    const got = native.parse('python', source);
    // s, space, =, space, quote, two code units for U+1F600, quote, semicolon, space: t at 10.
    expect([second(want?.rootNode), second(got?.root)]).toEqual([10, 10]);
    expect(got?.root.namedChildren[1]?.startPosition).toEqual({ row: 0, column: 10 });
    want?.delete();
    got?.release();
  });
});

describe("the repo's Python fixtures and their mutants (CI corpus)", () => {
  it('zero differences over every node, field and flag', { timeout: 120_000 }, () => {
    const files = [
      ...pythonFiles(join(REPO, 'fixtures')),
      ...pythonFiles(join(REPO, 'packages/extract/test/fixtures')),
    ];
    const t = tally();
    let nonAscii = 0;
    for (const [i, file] of files.entries()) {
      const name = relative(REPO, file);
      const text = readFileSync(file, 'utf8');
      compare(name, text, t);
      for (const [k, mutant] of mutants(text, 20, 0x25_45_f4_91 + i).entries()) {
        if (/[\u0080-\uFFFF]/.test(mutant)) nonAscii++;
        compare(`${name}#m${k}`, mutant, t);
      }
    }
    expect(t.problems).toEqual([]);
    // Anti-vacuity: the corpus is what it claims to be.
    expect(files.length).toBeGreaterThanOrEqual(31);
    expect(t.trees).toBe(files.length * 21);
    expect(t.errorTrees).toBeGreaterThan(t.trees / 2);
    expect([t.errorNodes > 0, t.missingNodes > 0, nonAscii > 0]).toEqual([true, true, true]);
  });
});

/** The repo's own files under `dirs` ending in one of `extensions`, tests and builds left out, sorted. */
function sources(dirs: readonly string[], extensions: readonly string[]): string[] {
  const found: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (!['dist', 'node_modules', 'out'].includes(entry)) visit(path);
      } else if (extensions.some((e) => entry.endsWith(e)) && !/\.test(-d)?\./.test(entry)) {
        found.push(path);
      }
    }
  };
  for (const dir of dirs) visit(join(REPO, dir));
  return found.toSorted();
}

// BMO-154 unit 2 (decision 180a). Sprint 73's wide run found zero differences over ~10.6M nodes of
// these grammars (the whole repo, typescript's lib .d.ts, node_modules' .js and .tsx); CI keeps a
// slice of it. Each file is followed by its own deterministic mutants.
describe('typescript, tsx and javascript, compiled in (BMO-154 unit 2)', () => {
  it.each([
    ['typescript', 'program', 'const x: number = f<T>(1);\n'],
    ['tsx', 'program', 'export const v = <div a="1">{x}</div>;\n'],
    ['javascript', 'program', 'const v = <div a="1" />;\nexport default async function* g() {}\n'],
  ] as const)('%s: a %s with zero differences', (language, root, source) => {
    const t = tally();
    compare(language, source, t, language);
    expect([t.problems, t.trees]).toEqual([[], 1]);
    const tree = native.parse(language, source);
    expect(tree?.root.type).toBe(root);
    tree?.release();
  });

  // web-tree-sitter: typeof a.b, typeof f<T> and typeof import(...) answer two fields each from a
  // grandchild (sprint 73: the only such constructs in the repo's TypeScript).
  it.each([['typescript'], ['tsx']] as const)(
    '%s: type_query fields answered from a grandchild, six of them, zero differences',
    (language) => {
      const source =
        "type A = typeof a.b;\ntype B = typeof f<T>;\ntype C = typeof import('./c');\n";
      const t = tally();
      compare('type_query', source, t, language);
      expect([t.problems, t.grandchildAnswers]).toEqual([[], 6]);
    },
  );

  it.each([
    [
      'typescript',
      () => [
        ...sources(['packages/parse/src', 'packages/extract/src', 'packages/engine/src'], ['.ts']),
        ...sources(['fixtures/ladder'], ['.ts']),
      ],
      4,
    ],
    ['tsx', () => [...sources(['apps'], ['.ts']), ...sources(['fixtures/ladder'], ['.tsx'])], 3],
    ['javascript', () => sources(['tools'], ['.mjs']), 3],
  ] as const)(
    "%s over the repo's sources and their mutants: zero differences over every node, field, flag and string",
    // Its corpus is the repo's own sources, so its time grows with them: 118.5-118.9 s on slow CI
    // runners, then 120.5 s on 13S's run (loop 13 decision 619).
    { timeout: 240_000 },
    (language, files, count) => {
      const corpus = files();
      const t = tally();
      for (const [i, file] of corpus.entries()) {
        const text = readFileSync(file, 'utf8');
        compare(relative(REPO, file), text, t, language);
        for (const [k, mutant] of mutants(text, count, 0x6c_07_8b_65 + i).entries())
          compare(`${relative(REPO, file)}#m${k}`, mutant, t, language);
      }
      expect(t.problems).toEqual([]);
      // Anti-vacuity: the corpus is what it claims to be.
      expect(corpus.length).toBeGreaterThanOrEqual(20);
      expect(t.trees).toBe(corpus.length * (count + 1));
      expect(t.errorTrees).toBeGreaterThan(t.trees / 3);
      expect([t.errorNodes > 0, t.missingNodes > 0, t.strings > t.trees]).toEqual([
        true,
        true,
        true,
      ]);
    },
  );
});

// Decision NET-1. The fixtures are written for the C# the NET-1 corpus repositories use (ASP.NET Core,
// EF Core, xUnit, Newtonsoft.Json, agent-framework): attributes, LINQ query syntax, preprocessor
// branches, unsafe code, records, async streams, list patterns, raw strings, C# 14 extension blocks,
// the field keyword and a file-based app directive. Each file is followed by its own mutants.
describe('csharp, compiled in (decision NET-1)', () => {
  it('a compilation_unit with zero differences', () => {
    const source = 'namespace N;\npublic record R(int X) { public int Y => X * 2; }\n';
    const t = tally();
    compare('record', source, t, 'csharp');
    expect([t.problems, t.trees]).toEqual([[], 1]);
    const tree = native.parse('csharp', source);
    expect([tree?.root.type, tree?.root.hasError]).toEqual(['compilation_unit', false]);
    tree?.release();
  });

  it(
    'the C# fixtures and their mutants: zero differences over every node, field, flag and string',
    { timeout: 120_000 },
    () => {
      const corpus = sources(['packages/parse/test/fixtures/csharp'], ['.cs']);
      const count = 6;
      const t = tally();
      for (const [i, file] of corpus.entries()) {
        const text = readFileSync(file, 'utf8');
        compare(relative(REPO, file), text, t, 'csharp');
        for (const [k, mutant] of mutants(text, count, 0x0c_5a_4b_01 + i).entries())
          compare(`${relative(REPO, file)}#m${k}`, mutant, t, 'csharp');
      }
      expect(t.problems).toEqual([]);
      // Anti-vacuity: nine fixtures, each clean before it is mutated, and the mutants damage trees.
      expect(
        corpus.map((file) => relative(join(REPO, 'packages/parse/test/fixtures/csharp'), file)),
      ).toEqual([
        'Agents.cs',
        'Controllers.cs',
        'Encoding.cs',
        'Generics.cs',
        'Json.cs',
        'Model.cs',
        'Modern.cs',
        'Program.cs',
        'Tests.cs',
      ]);
      // Round two (review): Visual Studio's defaults are in it, a BOM and CRLF, and so is non-ASCII
      // text, where UTF-16 columns and byte offsets part.
      const texts = corpus.map((file) => readFileSync(file, 'utf8'));
      expect([
        texts.some((text) => text.startsWith('\uFEFF')),
        texts.some((text) => text.includes('\r\n')),
        texts.some((text) => /[\u0080-\uFFFF]/.test(text)),
        texts.some((text) => /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text)),
      ]).toEqual([true, true, true, true]);
      expect(
        corpus.filter((file) => native.parse('csharp', readFileSync(file, 'utf8'))?.root.hasError),
      ).toEqual([]);
      expect(t.trees).toBe(corpus.length * (count + 1));
      expect(t.errorTrees).toBeGreaterThan(t.trees / 3);
      expect([t.errorNodes > 0, t.missingNodes > 0, t.strings > t.trees]).toEqual([
        true,
        true,
        true,
      ]);
    },
  );
});
