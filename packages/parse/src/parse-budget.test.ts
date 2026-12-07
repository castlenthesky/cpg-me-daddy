// BMO-176 (controller decision 340, C2): every parse has a budget. The TSX line HANG livelocks
// tree-sitter 0.27.0's error recovery (tree-sitter#5997; measured before this unit: 95.5 s and
// 14,081,873 rows on the addon, the same on web-tree-sitter). Expected values come from the contract
// (C-PARSE's BMO-176 amendment) and C2, never from a run: PARSE_BUDGET_MS is 1000, the timeout's
// message is `the <language> parse passed its <budgetMs> ms budget`, the parser is reset after a
// cancel, and ParseService answers code `timeout`. CLEAN's S-expression is the typescript grammar's
// shape for `const v = 1;` (lexical_declaration > variable_declarator name: identifier, value: number).
//
// A native parse is synchronous: vitest's timeout cannot stop it. So the addon's budget is first
// proved in a child process the test kills at CHILD_MS (the canary); the cases that parse HANG in this
// process run only when it holds, and a regression fails the canary instead of hanging the suite.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Language, Parser } from 'web-tree-sitter';
import type { ParseOutcome, ParseService, SyntaxNode } from './contract';
import {
  loadNativeParser,
  NATIVE_ADDONS,
  NativeParseTimeoutError,
  PARSE_BUDGET_MS,
  type NativeParser,
} from './native';
import { BUILTIN_LANGUAGES, createLanguageRegistry } from './registry';
import { createParseService, type ParseServiceOptions } from './service';

const ADDON_DIR = join(__dirname, '../native/dist');
const ADDON_FILE = join(ADDON_DIR, NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '');
const WASM = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
/** tree-sitter#5997's TSX line, `<a {{b:>c:d(e f)`, as the fixture holds it (no newline). */
const HANG = readFileSync(join(__dirname, '../test/fixtures/tree-sitter-5997.tsx.txt'), 'utf8');
const CLEAN = 'const v = 1;\n';
const CLEAN_SEXP =
  '(program (lexical_declaration (variable_declarator name: (identifier) value: (number))))';
/** CLEAN's tree as node types and named children: CLEAN_SEXP without the field names. */
const CLEAN_SHAPE = '(program (lexical_declaration (variable_declarator (identifier) (number))))';
const shape = (n: SyntaxNode): string =>
  n.namedChildren.length === 0
    ? `(${n.type})`
    : `(${n.type} ${n.namedChildren.map((c) => shape(c)).join(' ')})`;
/** How long a child may run before the test kills it: far above any budget used here. */
const CHILD_MS = 20_000;
/** A vitest timeout far above the default budget, so a slow but finite parse fails, not hangs. */
const SLOW = 15_000;

function wp(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
  return path;
}

// The canary: the raw addon (lib.rs) in a child process. HANG under a 50 ms budget answers 0 rows
// within the budget's order, and the parser parses CLEAN next, fresh.
const CANARY = `
const addon = require(process.argv[1]);
const t0 = Date.now();
const rows = addon.parse('tsx', ${JSON.stringify(HANG)}, 50);
const ms = Date.now() - t0;
const next = addon.parse('tsx', ${JSON.stringify(CLEAN)}, 1000);
const sexp = next > 0 ? addon.sexp('tsx', ${JSON.stringify(CLEAN)}, 0) : '';
process.stdout.write(JSON.stringify({ rows, quick: ms < 900, nextRows: next > 0, sexp }));
`;
const canaryRun = spawnSync(process.execPath, ['-e', CANARY, ADDON_FILE], {
  timeout: CHILD_MS,
  killSignal: 'SIGKILL',
  encoding: 'utf8',
});
const canary: unknown =
  canaryRun.status === 0
    ? (JSON.parse(canaryRun.stdout) as unknown)
    : `killed or failed: ${String(canaryRun.signal ?? canaryRun.status)} ${canaryRun.stderr}`;

// Round two (reviews A and B): the raw addon alone does not prove the TypeScript layers hand it the
// budget; a NativeParser or ParseService that drops it would hang the in-process cases. So the same
// child-process guard runs this package's own source (bun runs the .ts as it is, so a change to
// native.ts or service.ts is what it sees): NativeParser.parse and ParseService.parse on HANG, under
// 50 ms and under the default budget, each a timeout.
const SRC_CANARY = `
const src = ${JSON.stringify(__dirname)};
const dir = ${JSON.stringify(ADDON_DIR)};
const hang = ${JSON.stringify(HANG)};
const { loadNativeParser } = await import(src + '/native.ts');
const { createParseService } = await import(src + '/service.ts');
const { BUILTIN_LANGUAGES, createLanguageRegistry } = await import(src + '/registry.ts');
const thrown = (f) => { try { f(); return 'no throw'; } catch (e) { return e.name; } };
const parser = loadNativeParser({ dir });
const out = { native50: thrown(() => parser.parse('tsx', hang, 50)), nativeDefault: thrown(() => parser.parse('tsx', hang)) };
const registry = createLanguageRegistry();
for (const l of BUILTIN_LANGUAGES) registry.register(l);
registry.freeze();
for (const [name, extra] of [['service50', { parseBudgetMs: 50 }], ['serviceDefault', {}]]) {
  const service = createParseService({ registry, runtimeDir: dir, ...extra });
  const outcome = await service.parse({ key: 'a.tsx', text: hang });
  out[name] = outcome.ok ? 'ok' : outcome.error.code;
  service.dispose();
}
process.stdout.write(JSON.stringify(out));
`;
const srcRun = spawnSync('bun', ['-e', SRC_CANARY], {
  timeout: CHILD_MS,
  killSignal: 'SIGKILL',
  encoding: 'utf8',
});
const srcCanary: unknown =
  srcRun.status === 0
    ? (JSON.parse(srcRun.stdout) as unknown)
    : `killed or failed: ${String(srcRun.signal ?? srcRun.status)} ${srcRun.stderr}`;
const SRC_CANARY_WANT = {
  native50: 'NativeParseTimeoutError',
  nativeDefault: 'NativeParseTimeoutError',
  service50: 'timeout',
  serviceDefault: 'timeout',
};
const BUDGET_HOLDS =
  JSON.stringify(canary) ===
    JSON.stringify({ rows: 0, quick: true, nextRows: true, sexp: CLEAN_SEXP }) &&
  JSON.stringify(srcCanary) === JSON.stringify(SRC_CANARY_WANT);

/** `attempt`'s throw (or undefined) and how long it took, in ms. */
function timed(attempt: () => unknown): { error: unknown; ms: number } {
  const t0 = performance.now();
  try {
    attempt();
  } catch (error) {
    return { error, ms: performance.now() - t0 };
  }
  return { error: undefined, ms: performance.now() - t0 };
}

const timeoutError = (language: string, budgetMs: number) =>
  expect.objectContaining({
    name: 'NativeParseTimeoutError',
    language,
    budgetMs,
    message: `the ${language} parse passed its ${String(budgetMs)} ms budget`,
  });

describe('the addon cancels a parse at its budget (the canary, in a child process)', () => {
  it('HANG under 50 ms answers 0 rows quickly, and the next parse is a fresh, correct tree', () => {
    expect(canary).toEqual({ rows: 0, quick: true, nextRows: true, sexp: CLEAN_SEXP });
  });

  it('NativeParser and ParseService, run from this source, time HANG out at 50 ms and by default', () => {
    expect(srcCanary).toEqual(SRC_CANARY_WANT);
  });

  it('PARSE_BUDGET_MS is 1000 (C2 Q2)', () => {
    expect(PARSE_BUDGET_MS).toBe(1000);
  });
});

describe.runIf(BUDGET_HOLDS)('NativeParser.parse on the built addon (BMO-176)', () => {
  let parser: NativeParser;
  beforeAll(() => {
    parser = loadNativeParser({ dir: ADDON_DIR });
  });

  it(
    'with no budget given, HANG throws NativeParseTimeoutError(tsx, 1000) after 1000 ms, not before',
    () => {
      const { error, ms } = timed(() => parser.parse('tsx', HANG));
      expect(error).toEqual(timeoutError('tsx', 1000));
      expect(error).toBeInstanceOf(NativeParseTimeoutError);
      // Round two (review A): at most 1.5x the budget, so a slack comparison (2x, whole seconds) fails.
      expect([ms >= 999, ms < 1500]).toEqual([true, true]);
    },
    SLOW,
  );

  it('a budget of 50 ms throws NativeParseTimeoutError(tsx, 50) well before 1000 ms', () => {
    const { error, ms } = timed(() => parser.parse('tsx', HANG, 50));
    expect(error).toEqual(timeoutError('tsx', 50));
    expect([ms >= 49, ms < 900]).toEqual([true, true]);
  });

  it('after a timeout, the next tsx and python parses are fresh, correct trees', () => {
    expect(timed(() => parser.parse('tsx', HANG, 50)).error).toEqual(timeoutError('tsx', 50));
    const tsx = parser.parse('tsx', CLEAN);
    expect([tsx?.root.toString(), tsx?.root.hasError, tsx?.root.endIndex]).toEqual([
      CLEAN_SEXP,
      false,
      CLEAN.length,
    ]);
    tsx?.release();
    const py = parser.parse('python', 'x = 1\n', 50);
    expect([py?.root.type, py?.root.hasError, py?.root.namedChildren.length]).toEqual([
      'module',
      false,
      1,
    ]);
    py?.release();
  });

  // Round two (review A): the default budget, and no wall-clock bound of its own, so a loaded machine
  // cannot fail it; a budget read as microseconds or as callback counts still cancels this ~10 ms parse.
  it('an honest file is never cancelled: 100,000+ characters under the default budget parse whole', () => {
    const source = readFileSync(join(__dirname, 'service.test.ts'), 'utf8').repeat(4);
    expect(source.length).toBeGreaterThan(100_000);
    expect(timed(() => parser.parse('typescript', source)?.release()).error).toBeUndefined();
    const tree = parser.parse('typescript', source);
    expect([tree?.root.type, tree?.root.endIndex]).toEqual(['program', source.length]);
    tree?.release();
  });
});

/** A parser over a fake addon whose parse answers `rows` in turn and records its arguments. */
function fakeParser(rows: readonly number[]) {
  const parses: unknown[][] = [];
  const tables: Uint32Array[] = [];
  let i = 0;
  const binding = {
    languages: () => ['python'],
    kinds: () => ['module'],
    fields: () => [''],
    grammar: () => [1, 2, 3, 4],
    abiRange: () => [13, 15],
    parse: (...args: unknown[]) => {
      parses.push(args);
      const n = rows[i] ?? 1;
      i += 1;
      return n;
    },
    fill: (table: Uint32Array) => {
      tables.push(table);
      return [];
    },
    sexp: () => '(module)',
  };
  const parser = loadNativeParser({
    dir: ADDON_DIR,
    platform: 'linux',
    arch: 'x64',
    load: () => binding,
  });
  return { parser, parses, tables };
}

/** The raw addon (lib.rs), as native.ts loads it. */
interface RawAddon {
  parse(language: string, source: string, budgetMs: number): number;
  fill(table: Uint32Array): number[];
  sexp(language: string, source: string, row: number): string;
}
const isRaw = (value: unknown): value is RawAddon =>
  typeof value === 'object' &&
  value !== null &&
  ['parse', 'fill', 'sexp'].every((n) => typeof Reflect.get(value, n) === 'function');

// Post-implementation (sabotage of lib.rs, two survivors): the raw addon's own promises. A timeout
// holds no tree, an earlier unfilled one included (NativeAddon.parse's doc), and sexp parses with no
// budget (tests and debugging only).
describe.runIf(BUDGET_HOLDS)('the raw addon after a timeout (post-implementation)', () => {
  const loaded: unknown = require(ADDON_FILE);
  const raw = isRaw(loaded) ? loaded : undefined;

  it('a timeout drops an unfilled tree: the next fill has no tree to write', () => {
    expect(raw?.parse('python', 'x = 1\n', 1000)).toBe(6);
    expect(raw?.parse('tsx', HANG, 50)).toBe(0);
    expect(() => raw?.fill(new Uint32Array(6 * 11))).toThrow(/no tree held/);
  });

  it("sexp is not budgeted: a file far past the parser's first progress check is spelled whole", () => {
    const source = readFileSync(join(__dirname, 'service.test.ts'), 'utf8').repeat(4);
    expect(raw?.sexp('typescript', source, 0).startsWith('(program ')).toBe(true);
  });
});

describe('NativeParser.parse and the addon, seen through a fake addon', () => {
  it('hands the addon the budget: PARSE_BUDGET_MS by default, else the one given', () => {
    const { parser, parses } = fakeParser([3, 3, 3]);
    parser.parse('python', 'a')?.release();
    parser.parse('python', 'b', 7)?.release();
    parser.parse('python', 'c', 2500)?.release();
    expect(parses).toEqual([
      ['python', 'a', 1000],
      ['python', 'b', 7],
      ['python', 'c', 2500],
    ]);
  });

  it('0 rows is a timeout: it throws with the language and budget, fills nothing, and lends no table', () => {
    const { parser, tables } = fakeParser([2, 0, 2]);
    parser.parse('python', 'a')?.release();
    expect(timed(() => parser.parse('python', 'b', 7)).error).toEqual(timeoutError('python', 7));
    const kept = parser.parse('python', 'c');
    // Only a and c filled a table, and c got the shared one back: the timeout never took it.
    expect([tables.length, tables[1] === tables[0]]).toEqual([2, true]);
    kept?.release();
  });

  it('a language the addon lacks is undefined before any budget is asked for', () => {
    const { parser, parses } = fakeParser([0]);
    expect(parser.parse('ruby', 'x', 7)).toBeUndefined();
    expect(parses).toEqual([]);
  });
});

function registry() {
  const r = createLanguageRegistry();
  for (const l of BUILTIN_LANGUAGES) r.register(l);
  r.freeze();
  return r;
}
let service: ParseService | undefined;
afterEach(() => {
  service?.dispose();
  service = undefined;
});
const make = (over: Partial<Omit<ParseServiceOptions, 'registry'>> = {}) =>
  (service = createParseService({ registry: registry(), runtimeDir: ADDON_DIR, ...over }));
const parseTimed = async (s: ParseService, key: string, text: string) => {
  const t0 = performance.now();
  const outcome: ParseOutcome = await s.parse({ key: wp(key), text });
  return { outcome, ms: performance.now() - t0 };
};

describe.runIf(BUDGET_HOLDS)(
  'ParseService on the built addon: a timeout is an outcome (BMO-176)',
  () => {
    it(
      'HANG is timeout after 1000 ms by default, no handle is left, and the next file parses',
      async () => {
        const s = make();
        const { outcome, ms } = await parseTimed(s, 'src/a.tsx', HANG);
        expect(outcome).toEqual({
          ok: false,
          error: {
            code: 'timeout',
            key: 'src/a.tsx',
            language: 'tsx',
            message: 'the tsx parse passed its 1000 ms budget',
          },
        });
        expect([ms >= 999, ms < 1500, s.stats().liveHandles]).toEqual([true, true, 0]);
        const next = await s.parse({ key: wp('src/b.tsx'), text: CLEAN });
        if (!next.ok) throw new Error(next.error.message);
        expect([next.handle.rootType, next.handle.hasError, shape(next.handle.root)]).toEqual([
          'program',
          false,
          CLEAN_SHAPE,
        ]);
        next.handle.release();
      },
      SLOW,
    );

    it('parseBudgetMs 50: a timeout says 50 ms, comes quickly, and is not memoised', async () => {
      const s = make({ parseBudgetMs: 50 });
      const first = await parseTimed(s, 'src/a.tsx', HANG);
      expect(first.outcome).toEqual({
        ok: false,
        error: {
          code: 'timeout',
          key: 'src/a.tsx',
          language: 'tsx',
          message: 'the tsx parse passed its 50 ms budget',
        },
      });
      expect(first.ms < 900).toBe(true);
      const py = await s.parse({ key: wp('src/b.py'), text: 'x = 1\n' });
      expect(py.ok && [py.handle.rootType, py.handle.hasError]).toEqual(['module', false]);
      if (py.ok) py.handle.release();
      // The same key again: parsed afresh, and a timeout again (never a cached answer).
      const again = await parseTimed(s, 'src/a.tsx', HANG);
      expect([again.outcome.ok, again.outcome.ok ? '' : again.outcome.error.code]).toEqual([
        false,
        'timeout',
      ]);
      // Round two (reviews A and B): it ran its budget again, so no cached outcome answered it.
      expect(again.ms >= 49).toBe(true);
      const fixed = await s.parse({ key: wp('src/a.tsx'), text: CLEAN });
      expect(fixed.ok && shape(fixed.handle.root)).toBe(CLEAN_SHAPE);
      if (fixed.ok) fixed.handle.release();
    });
  },
);

/** The real parser from `dir`, its parse replaced by `parse`. */
const standIn =
  (parse: NativeParser['parse']) =>
  (dir: string): NativeParser => {
    const real = loadNativeParser({ dir });
    return {
      file: real.file,
      languages: real.languages,
      abiRange: real.abiRange,
      grammar: (id) => real.grammar(id),
      parse,
    };
  };

describe('ParseService over a stand-in parser', () => {
  it('hands each parse the budget: PARSE_BUDGET_MS by default, else parseBudgetMs', async () => {
    const budgets: unknown[] = [];
    const loadParser = standIn((_id, _text, budgetMs) => {
      budgets.push(budgetMs);
      return undefined;
    });
    await make({ loadParser }).parse({ key: wp('a.py'), text: 'x' });
    service?.dispose();
    await make({ loadParser, parseBudgetMs: 7 }).parse({ key: wp('a.py'), text: 'x' });
    expect(budgets).toEqual([1000, 7]);
  });

  it("a NativeParseTimeoutError is timeout with the error's own message; any other throw stays no-tree", async () => {
    let thrown: Error = new NativeParseTimeoutError('python', 1234);
    const s = make({
      loadParser: standIn(() => {
        throw thrown;
      }),
    });
    expect(await s.parse({ key: wp('src/a.py'), text: 'x' })).toEqual({
      ok: false,
      error: {
        code: 'timeout',
        key: 'src/a.py',
        language: 'python',
        message: 'the python parse passed its 1234 ms budget',
      },
    });
    thrown = new Error('planted');
    expect(await s.parse({ key: wp('src/a.py'), text: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'no-tree', key: 'src/a.py', language: 'python' },
    });
  });
});

describe('web-tree-sitter 0.27.0, the dev-only oracle: the same budget and reset', () => {
  let parser: Parser;
  beforeAll(async () => {
    await Parser.init();
    parser = new Parser();
    parser.setLanguage(await Language.load(readFileSync(join(WASM, 'tree-sitter-tsx.wasm'))));
  });

  it('a progressCallback over 50 ms cancels HANG (null), and after reset the next parse is fresh', () => {
    const t0 = performance.now();
    const cancelled = parser.parse(HANG, null, {
      progressCallback: () => performance.now() - t0 > 50,
    });
    const ms = performance.now() - t0;
    expect([cancelled, ms < 900]).toEqual([null, true]);
    parser.reset();
    expect(parser.parse(CLEAN)?.rootNode.toString()).toBe(CLEAN_SEXP);
  });
});
