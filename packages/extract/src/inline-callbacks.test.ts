// TypeScript and TSX call or `new` argument functions and IIFEs are METHODs (unit A2a, controller
// decision 416), through the Extractor on real wasm parse trees. Every expected value is derived
// by hand from decision 416's rules (names `<callee>()`, a named function expression's own
// name, `$iife`, kind `lambda`, no SYMBOL, decision 399 safety,
// the re-mint of A1 members under a module-level callback) and the A1 rules it extends (decision
// 415: the anchor - the declarator wins, else the nearest call's callee, reset at an inline function
// - the T' transparency rule, the damaged-statement skip), the id grammar (packages/model ids.ts),
// the I7 ordinal rule (walk.ts mintId: a repeat takes `:1`; repeats share one CALL counter), the
// statement tier's shape model (build.ts, decision 396: an expression body is one RETURN) and
// decision 334 (`this`); never from running code. Ranges are 1-based lines and 0-based UTF-16
// columns (formatRange).
//
// The anchor of a callback, by the one rule for every inline function: an anonymous callback is
// `<anchor before its own call>.<callee>()`, so `const v = useMemo(() => q())` gives `v.useMemo()`
// and `f(g(() => 1))` gives `f().g()`; a named function expression and an IIFE take the anchor at
// their own position (`xs.map(function visit() {})` in `walk` gives `walk.map().visit`).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
import { createExtractor } from './extractor';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

/** Parses `source` at `path` (its extension picks the grammar) and extracts it (throws if not `ok`). */
async function extract(source: string, path = 'm.ts'): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** Strips `file:<path>:` from a file-owned id; leaves SYMBOL fqns and `$root` unchanged. */
const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

const ids = (file: ExtractedFile, label: string): string[] =>
  file.nodes
    .filter((n) => n.label === label)
    .map((n) => bare(file, n.id))
    .toSorted();

const edges = (file: ExtractedFile, type: string): string[] =>
  file.edges
    .filter((e) => e.type === type)
    .map((e) => `${bare(file, e.from.key)} -> ${bare(file, e.to.key)}`)
    .toSorted();

const cfgEdges = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'CFG')
    .map((e) => `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} ${String(e.properties.kind)}`)
    .toSorted();

/** Sorted `"<CALL id> <callee_name> <range> -> <IN_SCOPE target>"` for every CALL node. */
function callRows(file: ExtractedFile): string[] {
  return file.nodes
    .filter((n) => n.label === 'CALL')
    .map((n) => {
      const scopes = file.edges.filter((e) => e.type === 'IN_SCOPE' && e.from.key === n.id);
      if (scopes.length !== 1) throw new Error(`${n.id}: ${String(scopes.length)} IN_SCOPE edges`);
      return `${bare(file, n.id)} ${String(n.properties.callee_name)} ${formatRange(n.range)} -> ${bare(file, scopes[0]?.to.key ?? '')}`;
    })
    .toSorted();
}

/** Sorted `"<CALL id> <callee_name> -> <IN_SCOPE target>"`: callRows without the range. */
const callScopes = (file: ExtractedFile): string[] =>
  callRows(file).map((row) => row.replace(/ \d+:\d+-\d+:\d+ /, ' '));

/** Sorted `"<id> <range>"` for every node of the statement tier whose id names `scope`. */
const tierRows = (file: ExtractedFile, scope: string): string[] =>
  file.nodes
    .filter(
      (n) =>
        ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN'].includes(n.label) &&
        (bare(file, n.id) === `METHOD_RETURN:${scope}` ||
          bare(file, n.id).startsWith(`${n.label}:${scope}:`)),
    )
    .map((n) => `${bare(file, n.id)} ${formatRange(n.range)}`)
    .toSorted();

/** One METHOD as `"<id> <range> name=<name> kind=<kind> async=<bool> exported=<bool> inline=<v>"`. */
function methodRow(file: ExtractedFile, bareId: string): string | undefined {
  const n = file.nodes.find((node) => node.label === 'METHOD' && bare(file, node.id) === bareId);
  if (n === undefined) return undefined;
  const p = n.properties;
  return `${bareId} ${formatRange(n.range)} name=${String(p.name)} kind=${String(p.kind)} async=${String(p.async)} exported=${String(p.exported)} inline=${String(p.inline)}`;
}

/** `[signature, params_count, name range or undefined, status]` of one METHOD. */
function methodShape(file: ExtractedFile, bareId: string): unknown[] {
  const n = file.nodes.find((node) => node.label === 'METHOD' && bare(file, node.id) === bareId);
  return [
    n?.properties.signature,
    n?.properties.params_count,
    n?.nameRange === undefined ? undefined : formatRange(n.nameRange),
    n?.properties.status,
  ];
}

// The first RED test: a route handler inside a function.
const CREATE = [
  'export function createApp(app) {', // 1
  "  app.get('/x', async (c) => {", // 2: the arrow is 2:16-4:3, the call 2:2-4:4
  '    if (c) d();', // 3
  '  });', // 4
  "  app.get('/y', (c) => d());", // 5: the arrow is 5:16-5:26, the call 5:2-5:27
  '}', // 6
  'function d() {}', // 7
  '',
].join('\n');

describe('a call argument function is a METHOD `<callee>()` that binds no name (decision 416)', () => {
  it('createApp.get(): kind lambda, inline, async, DECLARED by createApp; the repeat is createApp.get():1', async () => {
    const file = await extract(CREATE);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:createApp',
      'METHOD:createApp.get()',
      'METHOD:createApp.get():1',
      'METHOD:d',
    ]);
    expect([
      methodRow(file, 'METHOD:createApp.get()'),
      methodRow(file, 'METHOD:createApp.get():1'),
    ]).toEqual([
      'METHOD:createApp.get() 2:16-4:3 name=get() kind=lambda async=true exported=false inline=true',
      'METHOD:createApp.get():1 5:16-5:26 name=get() kind=lambda async=false exported=false inline=true',
    ]);
    // An anonymous function has no name token, so no name range; the signature is the name and
    // the parameter list.
    expect([
      methodShape(file, 'METHOD:createApp.get()'),
      methodShape(file, 'METHOD:createApp.get():1'),
    ]).toEqual([
      ['get()(c)', 1, undefined, 'ready'],
      ['get()(c)', 1, undefined, 'ready'],
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:createApp -> METHOD:createApp.get()',
      'METHOD:createApp -> METHOD:createApp.get():1',
      'MODULE:$root -> METHOD:createApp',
      'MODULE:$root -> METHOD:d',
    ]);
    // Each parameter is a PARAM of its callback; the repeat's takes `:1` (I7).
    expect(ids(file, 'PARAM')).toEqual([
      'PARAM:createApp.app',
      'PARAM:createApp.get().c',
      'PARAM:createApp.get().c:1',
    ]);
  });

  it('binds no name: no SYMBOL and no DEFINES edge for a callback', async () => {
    const file = await extract(CREATE);
    expect(edges(file, 'DEFINES')).toEqual([
      'METHOD:createApp -> `m.ts`/createApp().',
      'METHOD:d -> `m.ts`/d().',
      'MODULE:$root -> `m.ts`/',
    ]);
    expect(file.symbols.map((s) => s.fqn).filter((fqn) => fqn.includes('get'))).toEqual([]);
  });

  it("its body is its own region: `d()` is the callback's CALL; the outer app.get calls stay createApp's", async () => {
    const file = await extract(CREATE);
    expect(callRows(file)).toEqual([
      'CALL:createApp.get():0 d 3:11-3:14 -> METHOD:createApp.get()',
      // The repeat shares the CALL counter (I7): its call is `:1`.
      'CALL:createApp.get():1 d 5:23-5:26 -> METHOD:createApp.get():1',
      'CALL:createApp:0 get 2:2-4:4 -> METHOD:createApp',
      'CALL:createApp:1 get 5:2-5:27 -> METHOD:createApp',
    ]);
    expect(
      file.refSites
        .filter((s) => s.kind === 'call')
        .map((s) => `${bare(file, s.id)} ${bare(file, s.scope)}`)
        .toSorted(),
    ).toEqual([
      'CALL:createApp.get():0 METHOD:createApp.get()',
      'CALL:createApp.get():1 METHOD:createApp.get():1',
      'CALL:createApp:0 METHOD:createApp',
      'CALL:createApp:1 METHOD:createApp',
    ]);
  });

  it('its body gets the statement tier: the IF in a block body; an expression body is one RETURN', async () => {
    const file = await extract(CREATE);
    // tierRows' prefix `METHOD_RETURN:createApp.get():` also matches the repeat's own METHOD_RETURN.
    expect(tierRows(file, 'createApp.get()')).toEqual([
      'CONTROL_STRUCTURE:createApp.get():0 3:4-3:15',
      'METHOD_RETURN:createApp.get() 2:16-4:3',
      'METHOD_RETURN:createApp.get():1 5:16-5:26',
      'RETURN:createApp.get():0 5:23-5:26',
      'STATEMENT:createApp.get():0 3:11-3:15',
    ]);
    const cs = file.nodes.find((n) => bare(file, n.id) === 'CONTROL_STRUCTURE:createApp.get():0');
    expect(cs?.properties.control_structure_type).toBe('IF');
    expect(cfgEdges(file).filter((e) => e.includes('createApp.get()'))).toEqual([
      'CONTROL_STRUCTURE:createApp.get():0 -> METHOD_RETURN:createApp.get() false',
      'CONTROL_STRUCTURE:createApp.get():0 -> STATEMENT:createApp.get():0 true',
      'METHOD:createApp.get() -> CONTROL_STRUCTURE:createApp.get():0 next',
      'METHOD:createApp.get():1 -> RETURN:createApp.get():0 next',
      'RETURN:createApp.get():0 -> METHOD_RETURN:createApp.get():1 next',
      'STATEMENT:createApp.get():0 -> METHOD_RETURN:createApp.get() next',
    ]);
    expect(edges(file, 'CDG').filter((e) => e.includes('createApp.get()'))).toEqual([
      'CONTROL_STRUCTURE:createApp.get():0 -> STATEMENT:createApp.get():0',
    ]);
    expect(edges(file, 'HAS_CALL')).toEqual([
      'RETURN:createApp.get():0 -> CALL:createApp.get():1',
      'STATEMENT:createApp.get():0 -> CALL:createApp.get():0',
      'STATEMENT:createApp:0 -> CALL:createApp:0',
      'STATEMENT:createApp:1 -> CALL:createApp:1',
    ]);
  });

  it('extracting twice gives byte-identical nodes, edges and ref sites', async () => {
    const one = await extract(CREATE);
    const two = await extract(CREATE);
    expect(JSON.stringify(two.nodes)).toBe(JSON.stringify(one.nodes));
    expect(JSON.stringify(two.edges)).toBe(JSON.stringify(one.edges));
    expect(JSON.stringify(two.refSites)).toBe(JSON.stringify(one.refSites));
  });
});

describe('naming: callee segment, ordinals, argument order, `new`, the declarator anchor (decision 416)', () => {
  it('two xs.map callbacks in one scope give map() and map():1; the callee is its last segment', async () => {
    const file = await extract(
      ['xs.map((x) => a(x));', 'ys.map((y) => b(y));', 'p.q.r.each(() => c());', ''].join('\n'),
      'n.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:each()', 'METHOD:map()', 'METHOD:map():1']);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 map -> MODULE:$root',
      'CALL:$root:1 map -> MODULE:$root',
      'CALL:$root:2 each -> MODULE:$root',
      'CALL:each():0 c -> METHOD:each()',
      'CALL:map():0 a -> METHOD:map()',
      'CALL:map():1 b -> METHOD:map():1',
    ]);
  });

  it('13 callbacks in one scope give ordinals 0-12, one CALL each', async () => {
    const lines = Array.from({ length: 13 }, () => '  xs.map(() => a());');
    const file = await extract(['function h(xs) {', ...lines, '}', ''].join('\n'), 'o.ts');
    const callbacks = Array.from({ length: 13 }, (_, i) =>
      i === 0 ? 'METHOD:h.map()' : `METHOD:h.map():${String(i)}`,
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:h', ...callbacks].toSorted());
    // Callback i holds `a()`, the i-th call of the shared counter.
    expect(callScopes(file).filter((row) => row.includes(' a '))).toEqual(
      callbacks.map((m, i) => `CALL:h.map():${String(i)} a -> ${m}`).toSorted(),
    );
    expect(callScopes(file).filter((row) => row.startsWith('CALL:h:'))).toEqual(
      Array.from({ length: 13 }, (_, i) => `CALL:h:${String(i)} map -> METHOD:h`).toSorted(),
    );
  });

  it('two function arguments of one call take ordinals in argument order', async () => {
    const file = await extract('function f() { g(() => a(), () => b()); }\n', 'g.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.g()', 'METHOD:f.g():1']);
    expect(callScopes(file)).toEqual([
      'CALL:f.g():0 a -> METHOD:f.g()',
      'CALL:f.g():1 b -> METHOD:f.g():1',
      'CALL:f:0 g -> METHOD:f',
    ]);
  });

  it('a `new` argument: `new Promise((resolve) => ...)` gives f.Promise()', async () => {
    const file = await extract(
      'function f() { return new Promise((resolve) => { setTimeout(resolve, 1); }); }\n',
      'p.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.Promise()']);
    expect(methodRow(file, 'METHOD:f.Promise()')).toBe(
      'METHOD:f.Promise() 1:34-1:74 name=Promise() kind=lambda async=false exported=false inline=true',
    );
    expect(callScopes(file)).toEqual([
      'CALL:f.Promise():0 setTimeout -> METHOD:f.Promise()',
      'CALL:f:0 Promise -> METHOD:f',
    ]);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:f.Promise().resolve']);
  });

  it('the declarator anchor prefixes a callback (one anchor rule): v.useMemo(); a nested call anchors at the outer callee', async () => {
    const file = await extract(
      [
        'const v = useMemo(() => q());', // 1
        'f(g(() => r()));', // 2
        'function C() {', // 3
        '  const w = useCallback(() => s());', // 4
        '}', // 5
        '',
      ].join('\n'),
      'v.ts',
    );
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:C',
      'METHOD:C.w.useCallback()',
      'METHOD:f().g()',
      'METHOD:v.useMemo()',
    ]);
    // The name is the callee's segment; the anchor is only in the id.
    expect(methodRow(file, 'METHOD:v.useMemo()')).toBe(
      'METHOD:v.useMemo() 1:18-1:27 name=useMemo() kind=lambda async=false exported=false inline=true',
    );
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 useMemo -> MODULE:$root',
      'CALL:$root:1 f -> MODULE:$root',
      'CALL:$root:2 g -> MODULE:$root',
      'CALL:C.w.useCallback():0 s -> METHOD:C.w.useCallback()',
      'CALL:C:0 useCallback -> METHOD:C',
      'CALL:f().g():0 r -> METHOD:f().g()',
      'CALL:v.useMemo():0 q -> METHOD:v.useMemo()',
    ]);
  });

  // Review fix 1: a call whose result is the receiver of another call does not enclose that call's
  // arguments. Each callback's own call is the nearest call whose argument list holds it, and the
  // anchor before that call is searched only through calls whose arguments hold it, so neither
  // callback takes the other's callee. The outer CALLs are pre-order: `.catch(...)` (the whole
  // statement) first, then `p.then(...)` in its callee.
  it('a chain p.then(cb).catch(cb): then() and catch(), neither anchored at the other (module level)', async () => {
    const file = await extract('p.then(() => a()).catch(() => b());\n', 'c1.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:catch()', 'METHOD:then()']);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 catch -> MODULE:$root',
      'CALL:$root:1 then -> MODULE:$root',
      'CALL:catch():0 b -> METHOD:catch()',
      'CALL:then():0 a -> METHOD:then()',
    ]);
  });

  it('the same chain inside a function: f.then() and f.catch()', async () => {
    const file = await extract('function f(p) { p.then(() => a()).catch(() => b()); }\n', 'c2.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.catch()', 'METHOD:f.then()']);
    expect(callScopes(file)).toEqual([
      'CALL:f.catch():0 b -> METHOD:f.catch()',
      'CALL:f.then():0 a -> METHOD:f.then()',
      'CALL:f:0 catch -> METHOD:f',
      'CALL:f:1 then -> METHOD:f',
    ]);
  });

  // Review fix 4: the one anchor rule's `export default` arm (rule 3) and an A1 member anchored at a
  // call whose body holds a callback (anchor `f()`, key `cb`, then the callback's own `map()`, the
  // anchor reset at the member's function boundary).
  it('export default defineConfig(cb) gives default.defineConfig(); f({ cb() { xs.map(cb) } }) gives f().cb.map()', async () => {
    const file = await extract(
      [
        'export default defineConfig(() => a());', // 1
        'f({ cb() { xs.map(() => b()); } });', // 2
        '',
      ].join('\n'),
      'dc.ts',
    );
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:default.defineConfig()',
      'METHOD:f().cb',
      'METHOD:f().cb.map()',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 defineConfig -> MODULE:$root',
      'CALL:$root:1 f -> MODULE:$root',
      'CALL:default.defineConfig():0 a -> METHOD:default.defineConfig()',
      'CALL:f().cb.map():0 b -> METHOD:f().cb.map()',
      'CALL:f().cb:0 map -> METHOD:f().cb',
    ]);
  });

  // Review fix 5: the name is the callee's last segment whatever its receiver: `this.on` gives on(),
  // and an optional chain `o?.b` gives b().
  it('this.on(cb) gives on(); o?.b(cb) gives b()', async () => {
    const file = await extract('function f(o) { this.on(() => g()); o?.b(() => x()); }\n', 'oc.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.b()', 'METHOD:f.on()']);
    expect([methodRow(file, 'METHOD:f.on()'), methodRow(file, 'METHOD:f.b()')]).toEqual([
      'METHOD:f.on() 1:24-1:33 name=on() kind=lambda async=false exported=false inline=true',
      'METHOD:f.b() 1:41-1:50 name=b() kind=lambda async=false exported=false inline=true',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:f.b():0 x -> METHOD:f.b()',
      'CALL:f.on():0 g -> METHOD:f.on()',
      'CALL:f:0 on -> METHOD:f',
      'CALL:f:1 b -> METHOD:f',
    ]);
  });

  it('a named function expression keeps its own name, with its name range', async () => {
    const file = await extract(
      'function walk(xs) { xs.map(function visit(x) { k(x); }); }\n',
      'w.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:walk', 'METHOD:walk.map().visit']);
    expect(methodRow(file, 'METHOD:walk.map().visit')).toBe(
      'METHOD:walk.map().visit 1:27-1:54 name=visit kind=lambda async=false exported=false inline=true',
    );
    expect(methodShape(file, 'METHOD:walk.map().visit')).toEqual([
      'visit(x)',
      1,
      '1:36-1:41',
      'ready',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:walk.map().visit:0 k -> METHOD:walk.map().visit',
      'CALL:walk:0 map -> METHOD:walk',
    ]);
    // Its own name binds nothing either (decision 399).
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:walk -> `w.ts`/walk().',
    ]);
  });
});

describe('an IIFE is METHOD $iife (decision 416)', () => {
  it('(async () => { if (x) y(); })() at module level: METHOD:$iife with an IF', async () => {
    // Columns: the arrow is 1:1-1:28; `if (x) y();` is 1:15-1:26.
    const file = await extract('(async () => { if (x) y(); })();\n', 'i.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:$iife']);
    expect(methodRow(file, 'METHOD:$iife')).toBe(
      'METHOD:$iife 1:1-1:28 name=$iife kind=lambda async=true exported=false inline=true',
    );
    expect(methodShape(file, 'METHOD:$iife')).toEqual(['$iife()', 0, undefined, 'ready']);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'MODULE:$root -> METHOD:$iife',
    ]);
    expect(callScopes(file).filter((row) => row.includes(' y '))).toEqual([
      'CALL:$iife:0 y -> METHOD:$iife',
    ]);
    expect(tierRows(file, '$iife')).toEqual([
      'CONTROL_STRUCTURE:$iife:0 1:15-1:26',
      'METHOD_RETURN:$iife 1:1-1:28',
      'STATEMENT:$iife:0 1:22-1:26',
    ]);
    const cs = file.nodes.find((n) => bare(file, n.id) === 'CONTROL_STRUCTURE:$iife:0');
    expect(cs?.properties.control_structure_type).toBe('IF');
    expect(file.symbols.map((s) => s.fqn).filter((fqn) => fqn.includes('iife'))).toEqual([]);
  });

  it('a function-expression IIFE inside a function, and an IIFE under a declarator, take the anchor', async () => {
    const file = await extract(
      ['function f() { (function () { a(); })(); }', 'const x = (() => b())();', ''].join('\n'),
      'j.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.$iife', 'METHOD:x.$iife']);
    expect(callScopes(file).filter((row) => / [ab] /.test(row))).toEqual([
      'CALL:f.$iife:0 a -> METHOD:f.$iife',
      'CALL:x.$iife:0 b -> METHOD:x.$iife',
    ]);
  });

  // Review fix 5: a repeated `$iife` takes an ordinal (I7), and its calls share one CALL counter.
  it('two IIFEs in one scope give $iife and $iife:1', async () => {
    const file = await extract('(() => a())();\n(() => b())();\n', 'i2.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:$iife', 'METHOD:$iife:1']);
    expect(callScopes(file)).toEqual([
      'CALL:$iife:0 a -> METHOD:$iife',
      'CALL:$iife:1 b -> METHOD:$iife:1',
    ]);
  });
});

describe("T': inside a function a callback is transparent; at module level it is a scope (decisions 415, 416)", () => {
  it('a callback inside a callback inside a function keeps the function scope, DECLARED by the outer callback', async () => {
    const file = await extract('function f() { a(() => { b(() => { c(); }); }); }\n', 't.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.a()', 'METHOD:f.b()']);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:f -> METHOD:f.a()',
      'METHOD:f.a() -> METHOD:f.b()',
      'MODULE:$root -> METHOD:f',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:f.a():0 b -> METHOD:f.a()',
      'CALL:f.b():0 c -> METHOD:f.b()',
      'CALL:f:0 a -> METHOD:f',
    ]);
  });

  it('at module level the inner callback takes the outer one as its scope: a().b()', async () => {
    const file = await extract('a(() => { b(() => { c(); }); });\n', 'u.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:a()', 'METHOD:a().b()']);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 a -> MODULE:$root',
      'CALL:a().b():0 c -> METHOD:a().b()',
      'CALL:a():0 b -> METHOD:a()',
    ]);
  });

  // Review fix 3: the declarator anchor stops at the outer callback's function boundary, so the
  // inner callback is `v.a()` (its scope) then `b()` (its own callee), never `v.a().v.b()`.
  it('const v = a(() => { b(() => c()); }) at module level gives v.a() and v.a().b()', async () => {
    const file = await extract('const v = a(() => { b(() => c()); });\n', 'va.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:v.a()', 'METHOD:v.a().b()']);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:v.a() -> METHOD:v.a().b()',
      'MODULE:$root -> METHOD:v.a()',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 a -> MODULE:$root',
      'CALL:v.a().b():0 c -> METHOD:v.a().b()',
      'CALL:v.a():0 b -> METHOD:v.a()',
    ]);
  });

  it('a callback in a module-level object member is under the member: task.run.forEach()', async () => {
    const file = await extract(
      'export const task = defineItem({ run: async (i) => { i.items.forEach((x) => g(x)); } });\n',
      'k.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:task.run', 'METHOD:task.run.forEach()']);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 defineItem -> MODULE:$root',
      'CALL:task.run.forEach():0 g -> METHOD:task.run.forEach()',
      'CALL:task.run:0 forEach -> METHOD:task.run',
    ]);
  });

  it('A1 members re-mint under a module-level callback (accepted): list.map(t => ({ run(){} })) gives map().run', async () => {
    const file = await extract('list.map((t) => ({ run() { r(); } }));\n', 'r.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:map()', 'METHOD:map().run']);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:map() -> METHOD:map().run',
      'MODULE:$root -> METHOD:map()',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 map -> MODULE:$root',
      'CALL:map().run:0 r -> METHOD:map().run',
    ]);
  });
});

describe('decision 399 safety: a callback binds no name (decision 416)', () => {
  it('a module-level f(function run(){}) gives METHOD f().run, no SYMBOL run; the function helper keeps its own', async () => {
    const file = await extract(
      ['f(function run() { helper(); });', 'function helper() {}', 'run();', ''].join('\n'),
      's.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f().run', 'METHOD:helper']);
    expect(file.symbols.map((s) => s.fqn).toSorted()).toEqual(['`s.ts`/', '`s.ts`/helper().']);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 f -> MODULE:$root',
      'CALL:$root:1 run -> MODULE:$root',
      'CALL:f().run:0 helper -> METHOD:f().run',
    ]);
  });

  // Review fix 2 (A1's descriptor rule, decision 415, applied to a callback): a declaration below a
  // module-level callback takes its scope, is DECLARED by it (not the MODULE, so it is no bare-name
  // definer and the module-level `helper()` can only mean the top-level one), and its SYMBOL
  // descriptor carries the callback's terms: the callback's name `f()` is no simple identifier, so it
  // is written escaped as a method, `` `f()`(). ``, then `helper().`.
  it('f(() => { function helper(){} }) beside a top-level helper: two distinct fqns, the nested one under `f()`', async () => {
    const file = await extract(
      ['f(() => { function helper() {} });', 'function helper() {}', 'helper();', ''].join('\n'),
      'h.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f()', 'METHOD:f().helper', 'METHOD:helper']);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:f() -> METHOD:f().helper',
      'MODULE:$root -> METHOD:f()',
      'MODULE:$root -> METHOD:helper',
    ]);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:f().helper -> `h.ts`/`f()`().helper().',
      'METHOD:helper -> `h.ts`/helper().',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 f -> MODULE:$root',
      'CALL:$root:1 helper -> MODULE:$root',
    ]);
  });
});

describe('parameters and `this` (decisions 334, 416)', () => {
  // Loop 13 decision 622, amending decision 416: each call of the callback evaluates its default.
  it("a default value's call is the callback's, before its body's", async () => {
    const file = await extract('function f() { g((x = d1()) => { d2(); }); }\n', 'd.ts');
    expect(callScopes(file)).toEqual([
      'CALL:f.g():0 d1 -> METHOD:f.g()',
      'CALL:f.g():1 d2 -> METHOD:f.g()',
      'CALL:f:0 g -> METHOD:f',
    ]);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:f.g().x']);
  });

  it('an arrow callback keeps the enclosing method for `this`; a function-expression callback rebinds it', async () => {
    const file = await extract(
      [
        'class A {',
        '  m() {',
        '    [1].forEach(() => this.#p());',
        '    [1].forEach(function () { this.#p(); });',
        '  }',
        '  #p() {}',
        '}',
        '',
      ].join('\n'),
      't.ts',
    );
    const thisSites = file.refSites
      .filter((s) => s.kind === 'call' && s.nameParts[0] === 'this')
      .map((s) => `${bare(file, s.id)} ${bare(file, s.scope)} ${s.thisMethod ?? '-'}`)
      .toSorted();
    expect(thisSites).toEqual([
      'CALL:A.m.forEach():0 METHOD:A.m.forEach() `t.ts`/A#`#p`().',
      'CALL:A.m.forEach():1 METHOD:A.m.forEach():1 -',
    ]);
  });
});

describe('what stays as it was (decision 416)', () => {
  it('a statement with syntax errors is not scanned: no callback METHOD; the same statement intact gives one', async () => {
    const damaged = await extract('const T: Map<, > = g(() => { a(); });\n', 'e.ts');
    expect(ids(damaged, 'METHOD')).toEqual([]);
    const intact = await extract('const T: Map<string, number> = g(() => { a(); });\n', 'e.ts');
    expect(ids(intact, 'METHOD')).toEqual(['METHOD:T.g()']);
    expect(callScopes(intact)).toEqual([
      'CALL:$root:0 g -> MODULE:$root',
      'CALL:T.g():0 a -> METHOD:T.g()',
    ]);
  });

  // Decision 444 (sprint 11D) reverses A3 for JavaScript: TypeScript's answer for the same source.
  it('JavaScript as TypeScript (decision 444): a callback in a .js file is METHOD f.g()', async () => {
    const file = await extract('function f() { g(() => { a(); }); }\n', 'j.js');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.g()']);
    expect(callScopes(file)).toEqual(['CALL:f.g():0 a -> METHOD:f.g()', 'CALL:f:0 g -> METHOD:f']);
  });

  it('a function that is no argument (an array element, a variable value) is no callback METHOD', async () => {
    const file = await extract(
      ['function f() { const fns = [() => a()]; const h = () => b(); }', ''].join('\n'),
      'x.ts',
    );
    // `h` is a function-valued const (decision 399): METHOD f.h. The array element stays inline.
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.h']);
  });

  it('TSX: a callback in a JSX expression is a METHOD too', async () => {
    const file = await extract(
      'export function View({ xs }) { return <ul>{xs.map((x) => <li>{fmt(x)}</li>)}</ul>; }\n',
      'v.tsx',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:View', 'METHOD:View.map()']);
    expect(callScopes(file)).toEqual([
      'CALL:View.map():0 fmt -> METHOD:View.map()',
      'CALL:View:0 map -> METHOD:View',
    ]);
  });
});

// Sabotage survivors (A2a round three): the callback slot is the argument itself (through
// parentheses), never a function deeper in it; a callee with no plain last segment names nothing;
// a named function-expression IIFE keeps its own name, as every named function expression does.
describe('sabotage survivors: what is and is not a callback (decision 416)', () => {
  it('a function inside an argument but not the argument (an array element, a `||` operand) is no callback METHOD', async () => {
    const file = await extract('function f(a) { g([() => h()]); k(a || (() => m())); }\n', 's1.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f']);
    // Pre-order: g, then h inside its array; k, then m inside its `||`. All four are f's.
    expect(callScopes(file)).toEqual([
      'CALL:f:0 g -> METHOD:f',
      'CALL:f:1 h -> METHOD:f',
      'CALL:f:2 k -> METHOD:f',
      'CALL:f:3 m -> METHOD:f',
    ]);
  });

  it('a callee with no plain last segment (`o[k](cb)`, `f()(cb)`, `(a ?? b)(cb)`) gives no callback METHOD', async () => {
    const file = await extract(
      "function f(o, a, b) { o['k'](() => h()); f()(() => m()); (a ?? b)(() => n()); }\n",
      's2.ts',
    );
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f']);
    // The inner calls stay in the enclosing region (ordinals aside, which other CALL rules set).
    const inner = callScopes(file)
      .filter((row) => / [hmn] -> /.test(row))
      .map((row) => row.replace(/^CALL:f:\d+ /, ''));
    expect(inner).toEqual(['h -> METHOD:f', 'm -> METHOD:f', 'n -> METHOD:f']);
  });

  it('a named function-expression IIFE keeps its own name and name range: f.boot, not f.$iife', async () => {
    // Columns: `function boot() { a(); }` is 1:16-1:40; `boot` is 1:25-1:29.
    const file = await extract('function f() { (function boot() { a(); })(); }\n', 's3.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.boot']);
    expect(methodRow(file, 'METHOD:f.boot')).toBe(
      'METHOD:f.boot 1:16-1:40 name=boot kind=lambda async=false exported=false inline=true',
    );
    expect(methodShape(file, 'METHOD:f.boot')).toEqual(['boot()', 0, '1:25-1:29', 'ready']);
    expect(callScopes(file).filter((row) => row.includes(' a '))).toEqual([
      'CALL:f.boot:0 a -> METHOD:f.boot',
    ]);
  });
});
