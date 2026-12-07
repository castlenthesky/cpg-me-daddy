// ParseService on the native parser (BMO-154 unit 2, controller decision 180). Expected values come from
// C-PARSE's invariants, createParseService's doc comment, Cargo.toml's pins and web-tree-sitter's answers
// for @vscode/tree-sitter-wasm 0.3.1 (the oracle the compiled-in grammars are held equal to), never from
// the service. Failure paths are driven through ParseServiceOptions.loadParser with a stand-in that wraps
// the real parser. The addon folder itself (runtimeDir) is runtime-dir.test.ts.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { afterEach, beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';
import { Language, Parser } from 'web-tree-sitter';
import type { GrammarRef, LanguageRegistration, ParseHandle, ParseService } from './contract';
import { loadNativeParser, NATIVE_ADDONS, type NativeAbiRange, type NativeParser } from './native';
import { BUILTIN_LANGUAGES, createLanguageRegistry } from './registry';
import { createParseService, HandleReleasedError, type ParseServiceOptions } from './service';

function wp(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`not a workspace path: ${path}`);
  return path;
}

const shape = (h: ParseHandle): string =>
  JSON.stringify(h.root, ['type', 'namedChildren', 'startIndex']);

/** Where `bun run build:native` writes the host's addon (tools/build-native.mjs). */
const ADDON_DIR = join(__dirname, '../native/dist');
const ADDON_NAME = NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '';
const ADDON_FILE = join(ADDON_DIR, ADDON_NAME);
/**
 * The wasm a grammar ref names, at its package anchor (`<package dir>/wasm`, as resolveGrammarDir finds
 * it), gunzipped when it is `.gz`: typescript and tsx are vendored in @cpg/parse (decision 337d).
 */
function oracleWasm(ref: GrammarRef): Uint8Array {
  const dir = join(dirname(require.resolve(`${ref.packageName}/package.json`)), 'wasm');
  const bytes = readFileSync(join(dir, ref.wasmFile));
  return ref.wasmFile.endsWith('.gz') ? gunzipSync(bytes) : bytes;
}
const CARGO_TOML = readFileSync(join(__dirname, '../native/Cargo.toml'), 'utf8');

/** Cargo.toml's exact pin of `crate` (`<crate> = "=<version>"`). */
function pinned(crate: string): string {
  const pin = new RegExp(`^${crate} = "=([^"]+)"$`, 'm').exec(CARGO_TOML)?.[1];
  if (pin === undefined) throw new Error(`Cargo.toml pins no ${crate}`);
  return pin;
}

/** web-tree-sitter's ABI version for each builtin's wasm grammar (the oracle). */
const oracleAbi = new Map<string, number>();
beforeAll(async () => {
  await Parser.init();
  for (const r of BUILTIN_LANGUAGES) {
    // oxlint-disable-next-line no-await-in-loop -- four small files, once
    const lang = await Language.load(oracleWasm(r.grammar));
    oracleAbi.set(r.id, lang.abiVersion);
  }
});

function registryOf(languages: readonly LanguageRegistration[] = BUILTIN_LANGUAGES) {
  const registry = createLanguageRegistry();
  for (const r of languages) registry.register(r);
  registry.freeze();
  return registry;
}

let service: ParseService | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  service?.dispose();
});
const make = (
  over: Partial<Omit<ParseServiceOptions, 'registry'>> = {},
  languages?: readonly LanguageRegistration[],
) =>
  (service = createParseService({
    registry: registryOf(languages),
    runtimeDir: ADDON_DIR,
    ...over,
  }));

/** The real parser from `dir`, with some of its members replaced. */
const wrapped =
  (over: (real: NativeParser) => Partial<NativeParser>) =>
  (dir: string): NativeParser => {
    const real = loadNativeParser({ dir });
    return {
      file: real.file,
      languages: real.languages,
      abiRange: real.abiRange,
      grammar: (id) => real.grammar(id),
      parse: (id, text) => real.parse(id, text),
      ...over(real),
    };
  };
const withRange = (range: NativeAbiRange) => wrapped(() => ({ abiRange: range }));
/** The real parser, with a spy on each tree's release: `releases()` is [text, calls] per tree, in parse order. */
function spyingTrees() {
  const trees: { text: string; release: MockInstance<() => void> }[] = [];
  const loadParser = wrapped((real) => ({
    parse: (id, text) => {
      const tree = real.parse(id, text);
      if (tree !== undefined) trees.push({ text, release: vi.spyOn(tree, 'release') });
      return tree;
    },
  }));
  const releases = () =>
    trees.flatMap(({ text, release }) =>
      release.mock.calls.length > 0 ? [[text, release.mock.calls.length]] : [],
    );
  return { loadParser, releases };
}

async function ok(s: ParseService, key: string, text: string): Promise<ParseHandle> {
  const outcome = await s.parse({ key: wp(key), text });
  if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
  return outcome.handle;
}

/** The fragments `message` lacks. */
const lacking = (message: string, ...fragments: string[]): string[] =>
  fragments.filter((f) => !message.includes(f));

describe('parse', () => {
  it('parses text it is handed, for a key with no file on disk (I19)', async () => {
    const handle = await ok(make(), 'nowhere/never.py', 'def f():\n    pass\n');
    expect([handle.language, handle.rootType, handle.hasError, handle.rootTypeMismatch]).toEqual([
      'python',
      'module',
      false,
      false,
    ]);
    expect(handle.root.namedChildren.map((n) => n.type)).toEqual(['function_definition']);
  });

  it('never truncates node text: a 200-character literal round-trips (I21)', async () => {
    const literal = `"${'x'.repeat(198)}"`;
    const handle = await ok(make(), 'a.py', `s = ${literal}\n`);
    const assignment = handle.root.namedChildren[0]?.namedChildren[0];
    expect(assignment?.childForFieldName('right')?.text).toBe(literal);
  });

  it('a syntax error is a successful parse; a missing token is counted, not spanned (I22)', async () => {
    // Ladder rung 09. tree-sitter recovers with one zero-width MISSING ")" and no ERROR node.
    const handle = await ok(make(), 'main.py', 'def broken(:\n    pass\n');
    expect(handle.hasError).toBe(true);
    expect(handle.diagnostics()).toEqual({
      errorNodeCount: 0,
      missingNodeCount: 1,
      errorSpanRatio: 0,
    });
  });

  it('an ERROR region is counted and spanned', async () => {
    // "x = 1 1 1": the two stray integers ("1 1", 3 of 10 characters) become one ERROR node.
    const handle = await ok(make(), 'a.py', 'x = 1 1 1\n');
    expect(handle.diagnostics()).toEqual({
      errorNodeCount: 1,
      missingNodeCount: 0,
      errorSpanRatio: 0.3,
    });
  });

  it('counts an ERROR inside an ERROR once, by the outer span', async () => {
    // Round two (review 5). web-tree-sitter: (module (ERROR (identifier) (ERROR) (identifier))), the
    // outer ERROR 18 of the 19 characters; diagnostics stop at the outer ERROR.
    const handle = await ok(make(), 'a.py', 'def f(:\n  ]]] (( x\n');
    const outer = handle.root.namedChildren[0];
    expect([outer?.type, outer?.namedChildren.map((n) => n.type)]).toEqual([
      'ERROR',
      ['identifier', 'ERROR', 'identifier'],
    ]);
    expect(handle.diagnostics()).toEqual({
      errorNodeCount: 1,
      missingNodeCount: 0,
      errorSpanRatio: 18 / 19,
    });
  });

  it('a clean parse has zero diagnostics, including an empty file', async () => {
    const s = make();
    expect((await ok(s, 'a.py', 'x = 1\n')).diagnostics()).toEqual({
      errorNodeCount: 0,
      missingNodeCount: 0,
      errorSpanRatio: 0,
    });
    expect((await ok(s, 'empty.py', '')).diagnostics().errorSpanRatio).toBe(0);
  });

  it('flags a root type the registration does not expect', async () => {
    const wrong = BUILTIN_LANGUAGES.map((r) =>
      r.id === 'python' ? { ...r, rootNodeType: 'program' } : r,
    );
    expect((await ok(make({}, wrong), 'a.py', 'x = 1\n')).rootTypeMismatch).toBe(true);
  });

  it('is deterministic: the same text gives the same tree (I33)', async () => {
    const s = make();
    const text = 'class A:\n    def m(self):\n        return 1\n';
    const a = await ok(s, 'a.py', text);
    const b = await ok(s, 'a.py', text);
    expect(shape(a)).toBe(shape(b));
  });

  it('an explicit language overrides routing by extension', async () => {
    const s = make();
    expect((await s.parse({ key: wp('script'), text: 'x = 1\n' })).ok).toBe(false);
    const outcome = await s.parse({ key: wp('script'), text: 'x = 1\n', language: 'python' });
    expect(outcome.ok && outcome.handle.rootType).toBe('module');
    const over = await s.parse({ key: wp('a.ts'), text: 'x = 1\n', language: 'python' });
    expect(over.ok && [over.handle.language, over.handle.rootType]).toEqual(['python', 'module']);
  });

  it('routes .jsx to the javascript grammar, which parses JSX the typescript one rejects (I5)', async () => {
    const handle = await ok(make(), 'view.jsx', 'const el = <div className="x" />;\n');
    expect([handle.language, handle.rootType, handle.hasError]).toEqual([
      'javascript',
      'program',
      false,
    ]);
  });

  it('the same JSX parses under .tsx and is flagged under .ts (I23, ladder rung 12)', async () => {
    const s = make();
    const jsx = 'export const view = <div className="x" />;\n';
    const tsx = await ok(s, 'view.tsx', jsx);
    const ts = await ok(s, 'misrouted.ts', jsx);
    expect([
      [tsx.language, tsx.rootType, tsx.hasError],
      [ts.language, ts.rootType, ts.hasError],
    ]).toEqual([
      ['tsx', 'program', false],
      ['typescript', 'program', true],
    ]);
  });

  it('parses a text past 100,000 characters whole (I21)', async () => {
    const handle = await ok(make(), 'big.py', 'x = 1\n'.repeat(20_000));
    expect([handle.root.endIndex, handle.root.namedChildren.length]).toEqual([120_000, 20_000]);
  });

  it('opens no file while parsing: the text is the request, and nothing is written (I19, I20)', async () => {
    const s = make();
    expect(await s.ensureReady(['python'])).toEqual([]);
    const fs = process.getBuiltinModule('node:fs');
    const spies = {
      existsSync: vi.spyOn(fs, 'existsSync'),
      readFileSync: vi.spyOn(fs, 'readFileSync'),
      statSync: vi.spyOn(fs, 'statSync'),
      openSync: vi.spyOn(fs, 'openSync'),
      writeFileSync: vi.spyOn(fs, 'writeFileSync'),
      appendFileSync: vi.spyOn(fs, 'appendFileSync'),
      readFile: vi.spyOn(fs.promises, 'readFile'),
      writeFile: vi.spyOn(fs.promises, 'writeFile'),
    };
    // The spies replace properties of the CommonJS module; this carries them to `import { … }`.
    syncBuiltinESMExports();
    const handle = await ok(s, 'src/main.py', 'x = 1\n');
    const touched = Object.entries(spies).filter(([, spy]) => spy.mock.calls.length > 0);
    expect([touched.map(([name]) => name), handle.root.text]).toEqual([[], 'x = 1\n']);
  });

  it('ignores a GrammarSource: no grammar bytes are read (RETIRED, decision 180a)', async () => {
    const asked: string[] = [];
    const s = make({
      source: {
        describe: () => 'retired',
        load: (ref) => {
          asked.push(ref.wasmFile);
          return Promise.resolve({ ok: false, message: 'never read' });
        },
      },
    });
    const handle = await ok(s, 'a.py', 'x = 1\n');
    expect([handle.rootType, asked]).toEqual(['module', []]);
  });
});

describe('failures are outcomes, never throws', () => {
  it('an unrouted key or unregistered language is unsupported-language (I6)', async () => {
    const s = make();
    expect(await s.parse({ key: wp('Makefile'), text: 'all:' })).toMatchObject({
      ok: false,
      error: { code: 'unsupported-language', key: 'Makefile' },
    });
    expect(await s.parse({ key: wp('a.rb'), text: '', language: 'ruby' })).toMatchObject({
      ok: false,
      error: { code: 'unsupported-language', language: 'ruby' },
    });
    expect(await s.ensureReady(['python', 'ruby'])).toMatchObject([
      { code: 'unsupported-language', language: 'ruby' },
    ]);
  });

  it('a load that throws is runtime-unavailable with its message, and a fixed cause succeeds (I15, decision 180b)', async () => {
    let failures = 1;
    const loads: string[] = [];
    const s = make({
      loadParser: (dir) => {
        loads.push(dir);
        if (failures-- > 0) throw new Error('the addon would not load');
        return loadNativeParser({ dir });
      },
    });
    const first = await s.parse({ key: wp('a.py'), text: 'x = 1\n' });
    expect(first).toEqual({
      ok: false,
      error: {
        code: 'runtime-unavailable',
        key: 'a.py',
        message: expect.stringContaining('the addon would not load'),
      },
    });
    // Round two (review 11): grammarLoads counts only attempts made after the runtime started.
    expect(s.stats().grammarLoads).toBe(0);
    expect(await s.ensureReady(['python'])).toEqual([]);
    expect([loads, s.stats().grammarLoads]).toEqual([[ADDON_DIR, ADDON_DIR], 1]);
  });

  it('a NativeParserLoadError is runtime-unavailable, never a throw (decision 180b)', async () => {
    const s = make({
      loadParser: (dir) => loadNativeParser({ dir, platform: 'win32', arch: 'x64' }),
    });
    const errors = await s.ensureReady(['python']);
    expect(errors).toEqual([{ code: 'runtime-unavailable', message: expect.any(String) }]);
    expect(lacking(errors[0]?.message ?? '', 'win32-x64', 'linux-x64', 'darwin-arm64')).toEqual([]);
  });

  it('an addon file that cannot be read for provenance is runtime-unavailable, naming it', async () => {
    const gone = join(ADDON_DIR, 'no-such-addon.node');
    const s = make({ loadParser: wrapped(() => ({ file: gone })) });
    expect(await s.ensureReady(['python'])).toEqual([
      { code: 'runtime-unavailable', message: expect.stringContaining(gone) },
    ]);
  });

  it('a language the addon has no grammar for is grammar-unavailable, not memoised (I15)', async () => {
    let missing = true;
    const s = make({
      loadParser: wrapped((real) => ({
        grammar: (id) => (missing && id === 'python' ? undefined : real.grammar(id)),
      })),
    });
    const errors = await s.ensureReady(['python']);
    expect(errors).toEqual([
      { code: 'grammar-unavailable', language: 'python', message: expect.any(String) },
    ]);
    expect(lacking(errors[0]?.message ?? '', ADDON_FILE, 'python')).toEqual([]);
    // Round two (review 11): a failed attempt after the runtime and the range counts.
    expect(s.stats().grammarLoads).toBe(1);
    missing = false;
    expect(await s.ensureReady(['python'])).toEqual([]);
    expect(s.stats().grammarLoads).toBe(2);
  });

  it.each([
    ['abiVersion', 14],
    ['nodeKindCount', 275],
    ['fieldCount', 31],
    ['parseStateCount', 2787],
  ] as const)(
    "a registry that expects another %s (%i) than the addon's is grammar-rejected, naming both",
    async (fact, expected) => {
      const python = BUILTIN_LANGUAGES.find((r) => r.id === 'python');
      if (python === undefined) throw new Error('no python builtin');
      const reported = python.compiled[fact];
      const skewed = { ...python, compiled: { ...python.compiled, [fact]: expected } };
      const s = make({}, [skewed]);
      const errors = await s.ensureReady(['python']);
      expect(errors).toEqual([
        { code: 'grammar-rejected', language: 'python', message: expect.any(String) },
      ]);
      const message = errors[0]?.message ?? '';
      expect(
        lacking(message, 'tree-sitter-python', '0.25.0', fact, String(expected), String(reported)),
      ).toEqual([]);
      expect(s.provenance()).toEqual([]);
    },
  );

  // Round two (review 4): tsx, whose crate (tree-sitter-typescript-next) does not contain its id, with two
  // facts skewed: the message names the language, the crate and version, and each differing fact.
  it('names the language, its crate and version, and every fact that differs (tsx, two facts)', async () => {
    const tsx = BUILTIN_LANGUAGES.find((r) => r.id === 'tsx');
    if (tsx === undefined) throw new Error('no tsx builtin');
    const skewed = { ...tsx, compiled: { ...tsx.compiled, fieldCount: 46, parseStateCount: 9524 } };
    const errors = await make({}, [skewed]).ensureReady(['tsx']);
    expect(errors).toEqual([
      { code: 'grammar-rejected', language: 'tsx', message: expect.any(String) },
    ]);
    const message = errors[0]?.message ?? '';
    // the oracle (BMO-173, the vendored v0.25.4 wasm): tsx has 45 fields and 9523 parse states
    expect(
      lacking(
        message,
        'tsx',
        'tree-sitter-typescript-next',
        '0.25.4',
        'fieldCount',
        '46',
        '45',
        'parseStateCount',
        '9524',
        '9523',
      ),
    ).toEqual([]);
  });

  it("an addon that reports another fact than the registry's is grammar-rejected too", async () => {
    const s = make({
      loadParser: wrapped((real) => ({
        grammar: (id) => {
          const facts = real.grammar(id);
          return facts && { ...facts, fieldCount: 77 };
        },
      })),
    });
    const errors = await s.ensureReady(['python']);
    expect(errors).toMatchObject([{ code: 'grammar-rejected', language: 'python' }]);
    expect(lacking(errors[0]?.message ?? '', 'fieldCount', '77', '32')).toEqual([]);
  });

  it.each([
    ['answers no tree', () => undefined],
    [
      'throws',
      () => {
        throw new Error('parse returned no tree');
      },
    ],
  ])('a parser that %s is no-tree, naming the language', async (_how, parse) => {
    const s = make({ loadParser: wrapped(() => ({ parse })) });
    const outcome = await s.parse({ key: wp('a.py'), text: 'x = 1\n' });
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: 'no-tree',
        key: 'a.py',
        language: 'python',
        // Round two (review 6): the message names it too.
        message: expect.stringContaining('python'),
      },
    });
    expect(s.stats().liveHandles).toBe(0);
  });

  it('a grammar still loading when dispose() runs is dropped, not leaked', async () => {
    const s = make();
    const pending = s.ensureReady(['python']);
    s.dispose();
    expect(await pending).toMatchObject([{ code: 'disposed', language: 'python' }]);
    expect(s.provenance()).toEqual([]);
    expect(await s.ensureReady(['python'])).toMatchObject([{ code: 'disposed' }]);
  });

  it('diagnoses a deeply nested file without overflowing the stack', async () => {
    const depth = 20_000;
    const handle = await ok(make(), 'deep.py', `x = ${'('.repeat(depth)}1${')'.repeat(depth)}\n`);
    expect(() => handle.diagnostics()).not.toThrow();
  });

  it('after dispose, parse is disposed', async () => {
    const s = make();
    s.dispose();
    expect(await s.parse({ key: wp('a.py'), text: '' })).toMatchObject({
      ok: false,
      error: { code: 'disposed' },
    });
  });
});

describe('grammar loading', () => {
  it('loads the parser once and each grammar once, shared by concurrent first use (I16)', async () => {
    const loads: string[] = [];
    const asked: string[] = [];
    const s = make({
      loadParser: (dir) => {
        loads.push(dir);
        return wrapped((real) => ({
          grammar: (id) => {
            asked.push(id);
            return real.grammar(id);
          },
        }))(dir);
      },
    });
    // Round two (review 3): the first uses are concurrent and of three languages, so they share the
    // runtime's start as well as each grammar's load.
    await Promise.all(
      ['f1.py', 'g.ts', 'f2.py', 'h.tsx', 'f3.py'].map((k) => s.parse({ key: wp(k), text: '' })),
    );
    await s.parse({ key: wp('i.ts'), text: '' });
    expect([loads, asked.toSorted(), s.stats().grammarLoads]).toEqual([
      [ADDON_DIR],
      ['python', 'tsx', 'typescript'],
      3,
    ]);
  });

  it("checks every builtin's compiled facts against the addon: all four load", async () => {
    expect(await make().ensureReady(['python', 'typescript', 'tsx', 'javascript'])).toEqual([]);
  });

  // Round two (review 9): the bytes are read once per runtime, not once per grammar. A read is
  // readFileSync, fs.promises.readFile or createReadStream of the addon file.
  it('reads the addon file once for every grammar it loads', async () => {
    const fs = process.getBuiltinModule('node:fs');
    const spies = [
      vi.spyOn(fs, 'readFileSync'),
      vi.spyOn(fs.promises, 'readFile'),
      vi.spyOn(fs, 'createReadStream'),
    ];
    syncBuiltinESMExports();
    const s = make();
    expect(await s.ensureReady(['python', 'typescript'])).toEqual([]);
    expect(await s.ensureReady(['tsx', 'javascript'])).toEqual([]);
    const reads = spies.flatMap((spy) =>
      spy.mock.calls.filter(
        ([file]) =>
          file === ADDON_FILE || (file instanceof URL && fileURLToPath(file) === ADDON_FILE),
      ),
    );
    expect([reads.length, s.provenance().length]).toEqual([1, 4]);
  });

  it('records provenance: the crate, the addon file and its sha256, the ABI and its range (I34)', async () => {
    const s = make();
    // Round two (review 8): in load order, which here is neither the registry's nor alphabetical.
    expect(await s.ensureReady(['tsx'])).toEqual([]);
    expect(await s.ensureReady(['python'])).toEqual([]);
    const sha = createHash('sha256').update(readFileSync(ADDON_FILE)).digest('hex');
    // C-PARSE pinned abi_range "13–15"; the oracle: python 15, tsx 15 (BMO-173).
    expect(s.provenance()).toEqual([
      {
        language: 'tsx',
        packageName: 'tree-sitter-typescript-next',
        packageVersion: pinned('tree-sitter-typescript-next'),
        wasmFile: basename(ADDON_FILE),
        origin: ADDON_FILE,
        bytesSha256: sha,
        abiVersion: oracleAbi.get('tsx'),
        abiSupported: { minCompatible: 13, languageVersion: 15 },
      },
      {
        language: 'python',
        packageName: 'tree-sitter-python',
        packageVersion: pinned('tree-sitter-python'),
        wasmFile: basename(ADDON_FILE),
        origin: ADDON_FILE,
        bytesSha256: sha,
        abiVersion: oracleAbi.get('python'),
        abiSupported: { minCompatible: 13, languageVersion: 15 },
      },
    ]);
  });
});

// Through the ABI gate (abi.ts, decision 99): its range is the addon's, compiled in (decision 180a).
// The pinned grammars all report ABI 15 since BMO-173 (typescript and tsx were 14).
describe('the runtime and the ABI gate (I13, I15)', () => {
  it.each([
    [undefined, undefined],
    [15, 13],
    [0, 15],
  ])(
    'a range of %o..%o is abi-unreadable and asks the addon for no grammar (DEFECT-ABI-VACUOUS)',
    async (minCompatible, languageVersion) => {
      const asked: string[] = [];
      const s = make({
        loadParser: wrapped((real) => ({
          abiRange: { minCompatible, languageVersion },
          grammar: (id) => {
            asked.push(id);
            return real.grammar(id);
          },
        })),
      });
      expect(await s.ensureReady(['python'])).toMatchObject([
        { code: 'abi-unreadable', language: 'python' },
      ]);
      expect(await s.parse({ key: wp('a.py'), text: '' })).toMatchObject({
        ok: false,
        error: { code: 'abi-unreadable', key: 'a.py' },
      });
      // Round two (review 11): no grammar attempt is counted before the range is read.
      expect([asked, s.provenance(), s.stats().grammarLoads]).toEqual([[], [], 0]);
    },
  );

  it('an unreadable range is not memoised: a fixed range loads next time (I15)', async () => {
    let languageVersion: number | undefined;
    const s = make({
      loadParser: wrapped(() => ({
        get abiRange() {
          return { minCompatible: 13, languageVersion };
        },
      })),
    });
    expect(await s.ensureReady(['python'])).toMatchObject([{ code: 'abi-unreadable' }]);
    languageVersion = 15;
    expect(await s.ensureReady(['python'])).toEqual([]);
  });

  // BMO-173: every pinned grammar is ABI 15 now (typescript was 14), so each end is shown with both
  // languages refused, and a range holding 15 loads both.
  it('a grammar outside the range is abi-out-of-range at either end, naming the addon file', async () => {
    const upTo14 = make({ loadParser: withRange({ minCompatible: 13, languageVersion: 14 }) });
    const tooNew = await upTo14.ensureReady(['python', 'typescript']);
    expect(tooNew).toMatchObject([
      { code: 'abi-out-of-range', language: 'python', message: expect.stringContaining('too new') },
      {
        code: 'abi-out-of-range',
        language: 'typescript',
        message: expect.stringContaining('too new'),
      },
    ]);
    expect(lacking(tooNew[0]?.message ?? '', ADDON_FILE)).toEqual([]);
    expect(upTo14.provenance()).toEqual([]);
    upTo14.dispose();
    const from16 = make({ loadParser: withRange({ minCompatible: 16, languageVersion: 16 }) });
    expect(await from16.ensureReady(['typescript'])).toMatchObject([
      {
        code: 'abi-out-of-range',
        language: 'typescript',
        message: expect.stringContaining('too old'),
      },
    ]);
    from16.dispose();
    const upTo15 = make({ loadParser: withRange({ minCompatible: 15, languageVersion: 15 }) });
    expect(await upTo15.ensureReady(['python', 'typescript'])).toEqual([]);
    expect(upTo15.provenance()).toMatchObject([
      { language: 'python', abiSupported: { minCompatible: 15, languageVersion: 15 } },
      { language: 'typescript', abiSupported: { minCompatible: 15, languageVersion: 15 } },
    ]);
  });
});

describe('handle lifetime (I24)', () => {
  it('counts live handles, makes release idempotent, and refuses root after release', async () => {
    const s = make();
    const a = await ok(s, 'a.py', 'x = 1\n');
    const b = await ok(s, 'b.py', 'y = 2\n');
    expect(s.stats().liveHandles).toBe(2);
    a.release();
    a.release();
    expect([a.released, s.stats().liveHandles]).toEqual([true, 1]);
    expect(() => a.root).toThrow(HandleReleasedError);
    expect(() => a.diagnostics()).toThrow(HandleReleasedError);
    expect(a.rootType).toBe('module');
    expect(b.root.type).toBe('module');
  });

  // Round two (review 1): the tree's own release is observed.
  it("releasing a handle releases its tree once; a live handle's tree is untouched and still reads", async () => {
    const r = spyingTrees();
    const s = make({ loadParser: r.loadParser });
    const kept = await ok(s, 'a.py', 'x = 1\n');
    const dropped = await ok(s, 'b.py', 'def f():\n    pass\n');
    dropped.release();
    dropped.release();
    const next = await ok(s, 'c.py', 'class C:\n    pass\n');
    expect(r.releases()).toEqual([['def f():\n    pass\n', 1]]);
    expect([kept.root.namedChildren[0]?.type, next.root.namedChildren[0]?.type]).toEqual([
      'expression_statement',
      'class_definition',
    ]);
  });

  it('dispose reports and releases the handles a caller leaked, and forgets every grammar', async () => {
    // Round two (review 7): the leaked tree itself is released, once, and provenance() empties.
    const r = spyingTrees();
    const s = make({ loadParser: r.loadParser });
    const leaked = await ok(s, 'a.py', '');
    const gone = await ok(s, 'b.py', 'x = 1\n');
    gone.release();
    expect(s.provenance().map((p) => p.language)).toEqual(['python']);
    expect(s.dispose()).toEqual({ leakedHandles: 1, cachedTreesReleased: 0 });
    expect([leaked.released, r.releases(), s.provenance()]).toEqual([
      true,
      [
        ['', 1],
        ['x = 1\n', 1],
      ],
      [],
    ]);
  });

  it('writes no debug dumps and caches no trees (I20, I26)', async () => {
    const s = make();
    await ok(s, 'a.py', '');
    expect(s.stats()).toMatchObject({ debugDumpsWritten: 0, cachedTrees: 0 });
  });

  it('retain and releaseDocument are SEAT and say so', () => {
    const s = make();
    expect(() => s.retain(wp('a.py'))).toThrow(/SEAT/);
    expect(() => s.releaseDocument(wp('a.py'))).toThrow(/SEAT/);
  });
});
