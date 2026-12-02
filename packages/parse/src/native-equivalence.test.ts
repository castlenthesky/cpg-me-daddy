// BMO-154 unit 1 (controller decision 172g): the native parser against web-tree-sitter, node by node.
// The oracle is web-tree-sitter 0.27.0 with @vscode/tree-sitter-wasm 0.3.1's python grammar, the
// parser C-PARSE ships today; nothing here is an answer the native code gave. Spike 66's findings name
// the two field cases a table must special-case (finding 2) and say which corpus finds them: the
// repo's Python fixtures, each followed by deterministic mutants that produce ERROR and MISSING nodes.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Language, type Node, Parser } from 'web-tree-sitter';
import { loadNativeParser, type NativeParser } from './native';
import type { NativeSyntaxNode } from './native-node';

const REPO = join(__dirname, '../../..');
const ADDON_DIR = join(__dirname, '../native/dist');
const WASM = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const oracle = { parser: undefined as Parser | undefined, fields: [] as string[] };
let native: NativeParser;
beforeAll(async () => {
  native = loadNativeParser({ dir: ADDON_DIR });
  await Parser.init();
  const python = await Language.load(readFileSync(join(WASM, 'tree-sitter-python.wasm')));
  oracle.parser = new Parser();
  oracle.parser.setLanguage(python);
  oracle.fields = python.fields.filter((name): name is string => name !== null);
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
  problems: string[];
}
const tally = (): Tally => ({
  trees: 0,
  nodes: 0,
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

/** Parses `source` both ways and compares every node; differences go to `t.problems` (at most 20). */
function compare(name: string, source: string, t: Tally): void {
  const want = oracle.parser?.parse(source);
  const got = native.parse('python', source);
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
    for (const field of oracle.fields) {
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
