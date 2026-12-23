// TypeScript and TSX object-literal function members are METHODs (unit A1, controller decision 415),
// through the Extractor on real wasm parse trees. Every expected value is derived by hand from
// decision 415's rules (shapes, naming and ids, decision 399 safety, the T' transparency rule, the
// damaged-statement skip), the id grammar (packages/model ids.ts: esc_seg
// escapes `.` and `:`), the SYMBOL grammar (symbols.ts), the I7 ordinal rule (walk.ts mintId: a
// repeat scope takes `:1`, and the CALLs of `f().run` and `f().run:1` share one counter), the
// statement tier's shape model (build.ts, decision 396) and decision 334 (`this`); never from
// running code. Ranges are 1-based lines and 0-based UTF-16 columns (formatRange).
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

const SAMPLE = [
  "import { defineItem } from './define';",
  '',
  'export const task = defineItem({',
  "  name: 'x',",
  '  run: async (i, { ap }) => {',
  '    if (i) {',
  '      await ap.a.b();',
  '    }',
  '  },',
  '});',
  '',
  'export function makeClient() {',
  '  return {',
  '    async fetch(r) {',
  '      if (r) foo();',
  '    },',
  '  };',
  '}',
  '',
  'function foo() {}',
  'function run() {}',
  'run();',
  '',
].join('\n');

const NAMES = [
  'function run() {}',
  'f({ run() { a(); } });',
  'f({ run() { b(); } });',
  'export default { async fetch(r) { if (r) c(); } };',
  "const h = { x: { y() { d(); } }, 'z-z': () => e(), [k]: () => g(), get v() { return 1; }, set v(x) {} };",
  'class C { m() { return { run() { function inner() { q(); } inner(); } }; } }',
  '',
].join('\n');

describe('an object-literal function member is a METHOD that binds no name (decision 415)', () => {
  it('a pair under a declarator: task.run, lambda_named, inline, DECLARED by the MODULE', async () => {
    const file = await extract(SAMPLE);
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:foo',
      'METHOD:makeClient',
      'METHOD:makeClient.fetch',
      'METHOD:run',
      'METHOD:task.run',
    ]);
    expect(methodRow(file, 'METHOD:task.run')).toBe(
      'METHOD:task.run 5:2-9:3 name=run kind=lambda_named async=true exported=false inline=true',
    );
    const run = file.nodes.find((n) => bare(file, n.id) === 'METHOD:task.run');
    // The key token is the name range (decision 113); a destructuring parameter is in the
    // signature and emits no PARAM (its gap row), but it is a parameter, so params_count is 2
    // (BMO-247).
    expect([
      run?.nameRange === undefined ? undefined : formatRange(run.nameRange),
      run?.properties.signature,
      run?.properties.params_count,
      run?.properties.status,
    ]).toEqual(['5:2-5:5', 'run(i, { ap })', 2, 'ready']);
    expect(String(run?.properties.body_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(ids(file, 'PARAM').filter((id) => id.startsWith('PARAM:task.run.'))).toEqual([
      'PARAM:task.run.i',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.endsWith('-> METHOD:task.run'))).toEqual([
      'MODULE:$root -> METHOD:task.run',
    ]);
    // An ordinary METHOD carries no inline property at all (present only when true).
    const plain = file.nodes.find((n) => bare(file, n.id) === 'METHOD:run');
    expect(plain?.properties).not.toHaveProperty('inline');
  });

  it('binds no name: no SYMBOL and no DEFINES edge for an inline METHOD', async () => {
    const file = await extract(SAMPLE);
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:foo -> `m.ts`/foo().',
      'METHOD:makeClient -> `m.ts`/makeClient().',
      'METHOD:run -> `m.ts`/run().',
    ]);
    expect(
      file.symbols
        .map((s) => s.fqn)
        .filter((fqn) => fqn.includes('fetch') || fqn.includes('task.run')),
    ).toEqual([]);
  });

  it("its body is its own region: CALLs, IN_SCOPE and ref-site scope are the member's", async () => {
    const file = await extract(SAMPLE);
    expect(callRows(file)).toEqual([
      'CALL:$root:0 defineItem 3:20-10:2 -> MODULE:$root',
      'CALL:$root:1 run 22:0-22:5 -> MODULE:$root',
      'CALL:makeClient.fetch:0 foo 15:13-15:18 -> METHOD:makeClient.fetch',
      'CALL:task.run:0 b 7:6-7:20 -> METHOD:task.run',
    ]);
    const call = file.nodes.find((n) => bare(file, n.id) === 'CALL:task.run:0');
    expect([call?.properties.kind, call?.properties.receiver_text]).toEqual(['await', 'ap.a']);
    expect(
      file.refSites
        .filter((s) => s.kind === 'call')
        .map((s) => `${bare(file, s.id)} ${bare(file, s.scope)}`)
        .toSorted(),
    ).toEqual([
      'CALL:$root:0 $root',
      'CALL:$root:1 $root',
      'CALL:makeClient.fetch:0 METHOD:makeClient.fetch',
      'CALL:task.run:0 METHOD:task.run',
    ]);
  });

  it('its body gets the statement tier (decision 396): the IF, the statement, METHOD_RETURN, CFG, CDG, HAS_CALL', async () => {
    const file = await extract(SAMPLE);
    expect(tierRows(file, 'task.run')).toEqual([
      'CONTROL_STRUCTURE:task.run:0 6:4-8:5',
      'METHOD_RETURN:task.run 5:2-9:3',
      'STATEMENT:task.run:0 7:6-7:21',
    ]);
    const cs = file.nodes.find((n) => bare(file, n.id) === 'CONTROL_STRUCTURE:task.run:0');
    expect(cs?.properties.control_structure_type).toBe('IF');
    expect(edges(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:task.run ->'))).toEqual([
      'METHOD:task.run -> CONTROL_STRUCTURE:task.run:0',
      'METHOD:task.run -> METHOD_RETURN:task.run',
      'METHOD:task.run -> STATEMENT:task.run:0',
    ]);
    expect(cfgEdges(file).filter((e) => e.includes('task.run'))).toEqual([
      'CONTROL_STRUCTURE:task.run:0 -> METHOD_RETURN:task.run false',
      'CONTROL_STRUCTURE:task.run:0 -> STATEMENT:task.run:0 true',
      'METHOD:task.run -> CONTROL_STRUCTURE:task.run:0 next',
      'STATEMENT:task.run:0 -> METHOD_RETURN:task.run next',
    ]);
    expect(edges(file, 'CDG').filter((e) => e.includes('task.run'))).toEqual([
      'CONTROL_STRUCTURE:task.run:0 -> STATEMENT:task.run:0',
    ]);
    expect(edges(file, 'HAS_CALL').filter((e) => e.includes('task.run'))).toEqual([
      'STATEMENT:task.run:0 -> CALL:task.run:0',
    ]);
  });

  it('an object method in a returned object: makeClient.fetch, kind method, DECLARED by makeClient, with its own tier', async () => {
    const file = await extract(SAMPLE);
    expect(methodRow(file, 'METHOD:makeClient.fetch')).toBe(
      'METHOD:makeClient.fetch 14:4-16:5 name=fetch kind=method async=true exported=false inline=true',
    );
    expect(edges(file, 'DECLARES').filter((e) => e.endsWith('-> METHOD:makeClient.fetch'))).toEqual(
      ['METHOD:makeClient -> METHOD:makeClient.fetch'],
    );
    expect(ids(file, 'PARAM').filter((id) => id.startsWith('PARAM:makeClient.'))).toEqual([
      'PARAM:makeClient.fetch.r',
    ]);
    expect(tierRows(file, 'makeClient.fetch')).toEqual([
      'CONTROL_STRUCTURE:makeClient.fetch:0 15:6-15:19',
      'METHOD_RETURN:makeClient.fetch 14:4-16:5',
      'STATEMENT:makeClient.fetch:0 15:13-15:19',
    ]);
    expect(edges(file, 'HAS_CALL').filter((e) => e.includes('makeClient'))).toEqual([
      'STATEMENT:makeClient.fetch:0 -> CALL:makeClient.fetch:0',
    ]);
  });

  it('extracting twice gives byte-identical nodes and edges', async () => {
    const one = await extract(SAMPLE);
    const two = await extract(SAMPLE);
    expect(JSON.stringify(two.nodes)).toBe(JSON.stringify(one.nodes));
    expect(JSON.stringify(two.edges)).toBe(JSON.stringify(one.edges));
    expect(JSON.stringify(two.refSites)).toBe(JSON.stringify(one.refSites));
  });
});

describe('naming: anchor, enclosing keys, key; repeats take ordinals (decision 415)', () => {
  it('the METHOD set: a call anchor `f()`, `default`, nested keys, a string key, a getter and its setter; no computed key', async () => {
    const file = await extract(NAMES, 'n.ts');
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:C.m',
      'METHOD:C.m.inner',
      'METHOD:C.m.run',
      'METHOD:default.fetch',
      'METHOD:f().run',
      'METHOD:f().run:1',
      'METHOD:h.v',
      'METHOD:h.v:1',
      'METHOD:h.x.y',
      'METHOD:h.z-z',
      'METHOD:run',
    ]);
    expect(
      [
        'METHOD:f().run',
        'METHOD:f().run:1',
        'METHOD:default.fetch',
        'METHOD:h.x.y',
        'METHOD:h.z-z',
        'METHOD:h.v',
        'METHOD:h.v:1',
        'METHOD:C.m.run',
      ].map((id) => methodRow(file, id)),
    ).toEqual([
      'METHOD:f().run 2:4-2:18 name=run kind=method async=false exported=false inline=true',
      'METHOD:f().run:1 3:4-3:18 name=run kind=method async=false exported=false inline=true',
      'METHOD:default.fetch 4:17-4:47 name=fetch kind=method async=true exported=false inline=true',
      'METHOD:h.x.y 5:17-5:29 name=y kind=method async=false exported=false inline=true',
      'METHOD:h.z-z 5:33-5:49 name=z-z kind=lambda_named async=false exported=false inline=true',
      'METHOD:h.v 5:67-5:88 name=v kind=getter async=false exported=false inline=true',
      // The setter comes after the getter in source order, so it is the repeat: `:1` (I7).
      'METHOD:h.v:1 5:90-5:101 name=v kind=setter async=false exported=false inline=true',
      'METHOD:C.m.run 6:25-6:69 name=run kind=method async=false exported=false inline=true',
    ]);
    // The function `run` is a phase-1 id: it keeps `METHOD:run`, and binds its name as before.
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:C.m -> `n.ts`/C#m().',
      'METHOD:C.m.inner -> `n.ts`/C#m().inner().',
      // h is a variable an object literal makes, so its functions have a SYMBOL (decision 528b).
      'METHOD:h.x.y -> `n.ts`/h.x.y().',
      // A computed name after it may hide it from a call; it is stored under its name all the same (514b).
      'METHOD:h.z-z -> `n.ts`/h.z-z().',
      'METHOD:run -> `n.ts`/run().',
    ]);
  });

  it("CALLs: `f().run` and `f().run:1` share one counter (I7); a computed member's call stays `$root`'s", async () => {
    const file = await extract(NAMES, 'n.ts');
    expect(callRows(file)).toEqual([
      'CALL:$root:0 f 2:0-2:21 -> MODULE:$root',
      'CALL:$root:1 f 3:0-3:21 -> MODULE:$root',
      'CALL:$root:2 g 5:62-5:65 -> MODULE:$root',
      'CALL:C.m.inner:0 q 6:52-6:55 -> METHOD:C.m.inner',
      'CALL:C.m.run:0 inner 6:59-6:66 -> METHOD:C.m.run',
      'CALL:default.fetch:0 c 4:41-4:44 -> METHOD:default.fetch',
      'CALL:f().run:0 a 2:12-2:15 -> METHOD:f().run',
      'CALL:f().run:1 b 3:12-3:15 -> METHOD:f().run:1',
      'CALL:h.x.y:0 d 5:23-5:26 -> METHOD:h.x.y',
      'CALL:h.z-z:0 e 5:46-5:49 -> METHOD:h.z-z',
    ]);
    // Repeat scopes share the tier's counters too (S5a): the second member's statement is `:1`.
    // tierRows' prefix `METHOD_RETURN:f().run:` also matches the repeat's own METHOD_RETURN (its
    // range is METHOD:f().run:1's, and the CONTAINS rows below list it).
    expect(tierRows(file, 'f().run')).toEqual([
      'METHOD_RETURN:f().run 2:4-2:18',
      'METHOD_RETURN:f().run:1 3:4-3:18',
      'STATEMENT:f().run:0 2:12-2:16',
      'STATEMENT:f().run:1 3:12-3:16',
    ]);
    expect(edges(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:f().run'))).toEqual([
      'METHOD:f().run -> METHOD_RETURN:f().run',
      'METHOD:f().run -> STATEMENT:f().run:0',
      'METHOD:f().run:1 -> METHOD_RETURN:f().run:1',
      'METHOD:f().run:1 -> STATEMENT:f().run:1',
    ]);
    expect(edges(file, 'HAS_CALL').filter((e) => e.includes('f().run'))).toEqual([
      'STATEMENT:f().run:0 -> CALL:f().run:0',
      'STATEMENT:f().run:1 -> CALL:f().run:1',
    ]);
    expect(tierRows(file, 'default.fetch')).toEqual([
      'CONTROL_STRUCTURE:default.fetch:0 4:34-4:45',
      'METHOD_RETURN:default.fetch 4:17-4:47',
      'STATEMENT:default.fetch:0 4:41-4:45',
    ]);
  });

  it("T': inside a function, a declaration below an inline METHOD keeps its decision-399 name and is DECLARED by it", async () => {
    const file = await extract(NAMES, 'n.ts');
    expect(edges(file, 'DECLARES').filter((e) => e.includes('METHOD:C.m.'))).toEqual([
      'METHOD:C.m -> METHOD:C.m.run',
      'METHOD:C.m.run -> METHOD:C.m.inner',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.startsWith('MODULE:$root -> METHOD:'))).toEqual([
      'MODULE:$root -> METHOD:default.fetch',
      'MODULE:$root -> METHOD:f().run',
      'MODULE:$root -> METHOD:f().run:1',
      'MODULE:$root -> METHOD:h.v',
      'MODULE:$root -> METHOD:h.v:1',
      'MODULE:$root -> METHOD:h.x.y',
      'MODULE:$root -> METHOD:h.z-z',
      'MODULE:$root -> METHOD:run',
    ]);
  });
});

// One statement per line; `F`, `G`, `H`, `T`, `k`, `sh`, `sp`, `foo`, `app` and `Router` are free names.
const EDGES = [
  'const o = { a: (() => x()) };',
  'const p = { b: (async () => y()) as F };',
  'const v = { d: (() => z()) satisfies G };',
  'const q = Object.freeze({ c() {} });',
  "const r = { 'a.b:c'() {} };",
  'const s = { 0: () => 1 };',
  'const t = { constructor() {} };',
  'const w = { e() {} } satisfies H;',
  'const n = { [k]() { a2(); }, sh, ...sp };',
  'app.use({ handle() { k3(); } });',
  'new Router({ get: () => m4() });',
  'const u = { g: function* () { gg(); }, h: async function* () {}, n: foo, m: 1 };',
  'const xa = { m() {} } as T;',
  '',
].join('\n');

describe('second phase and anchor reset (decision 415)', () => {
  it('a repeat takes its ordinal in the second phase: the nested function keeps METHOD:a.b and its SYMBOL, the inline member that comes first in the source is a.b:1', async () => {
    // `function b` sits directly in `a`'s body, so it is a phase-1 declaration (decision 193 (4));
    // the inline member is minted in Pass A's second phase, after it, whatever the source order.
    const file = await extract('const a = { b() {} };\nfunction a() { function b() {} }\n', 'c.ts');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:a', 'METHOD:a.b', 'METHOD:a.b:1']);
    expect([methodRow(file, 'METHOD:a.b'), methodRow(file, 'METHOD:a.b:1')]).toEqual([
      'METHOD:a.b 2:15-2:30 name=b kind=function async=false exported=false inline=undefined',
      'METHOD:a.b:1 1:12-1:18 name=b kind=method async=false exported=false inline=true',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:a -> METHOD:a.b',
      'MODULE:$root -> METHOD:a',
      'MODULE:$root -> METHOD:a.b:1',
    ]);
    // The nested function's DEFINES fqn is the one it had before A1; the inline member defines nothing.
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:a -> `c.ts`/a().',
      'METHOD:a.b -> `c.ts`/a().b().',
    ]);
  });

  it('the anchor search stops at a function boundary: a member in a module-level callback is anchored at the callback METHOD alone (re-minted by A2a)', async () => {
    // Decision 415: the anchor resets at an inline function, so neither `const x`, `foo()` nor
    // `map()` anchors these members. A2a (decision 416, the accepted one-time A1 -> A2 movement):
    // each callback is now a METHOD (`x.foo()` by its declarator, `map()` by its callee), and at
    // module level a member below it takes its scope, so the members are `x.foo().run` and
    // `map().run` (were `run` and `run:1`).
    const file = await extract(
      [
        'const x = foo(() => ({ run() { r1(); } }));',
        'list.map((t) => ({ run() { r2(); } }));',
        '',
      ].join('\n'),
      'a.ts',
    );
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:map()',
      'METHOD:map().run',
      'METHOD:x.foo()',
      'METHOD:x.foo().run',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:map() -> METHOD:map().run',
      'METHOD:x.foo() -> METHOD:x.foo().run',
      'MODULE:$root -> METHOD:map()',
      'MODULE:$root -> METHOD:x.foo()',
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 foo -> MODULE:$root',
      'CALL:$root:1 map -> MODULE:$root',
      'CALL:map().run:0 r2 -> METHOD:map().run',
      'CALL:x.foo().run:0 r1 -> METHOD:x.foo().run',
    ]);
  });
});

describe('value unwrapping, key forms and anchors (decision 415)', () => {
  it('parentheses, `as` and `satisfies` are unwrapped; string and numeric keys count; generator values count; the declarator wins over a call; computed, shorthand, spread and non-function values give none', async () => {
    const file = await extract(EDGES, 'u.ts');
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:Router().get',
      'METHOD:o.a',
      'METHOD:p.b',
      'METHOD:q.c',
      // esc_seg (ids.ts): `.` -> %2E and `:` -> %3A in a scope segment.
      'METHOD:r.a%2Eb%3Ac',
      'METHOD:s.0',
      'METHOD:t.constructor',
      // A generator pair is a member; a pair whose value is no function (`n: foo`, `m: 1`) is not.
      'METHOD:u.g',
      'METHOD:u.h',
      'METHOD:use().handle',
      'METHOD:v.d',
      'METHOD:w.e',
      // `as` around the object: the anchor passes through it to the declarator.
      'METHOD:xa.m',
    ]);
    const props = (id: string) => {
      const n = file.nodes.find((node) => bare(file, node.id) === id);
      return [n?.properties.name, n?.properties.kind, n?.properties.async, n?.properties.inline];
    };
    expect(
      [
        'METHOD:o.a',
        'METHOD:p.b',
        'METHOD:v.d',
        'METHOD:q.c',
        'METHOD:r.a%2Eb%3Ac',
        'METHOD:s.0',
        'METHOD:t.constructor',
        'METHOD:w.e',
        'METHOD:use().handle',
        'METHOD:Router().get',
        'METHOD:u.g',
        'METHOD:u.h',
        'METHOD:xa.m',
      ].map(props),
    ).toEqual([
      ['a', 'lambda_named', false, true],
      ['b', 'lambda_named', true, true],
      ['d', 'lambda_named', false, true],
      ['c', 'method', false, true],
      ['a.b:c', 'method', false, true],
      ['0', 'lambda_named', false, true],
      // A key named `constructor` is an ordinary method of the object, never kind constructor.
      ['constructor', 'method', false, true],
      ['e', 'method', false, true],
      ['handle', 'method', false, true],
      ['get', 'lambda_named', false, true],
      ['g', 'lambda_named', false, true],
      ['h', 'lambda_named', true, true],
      ['m', 'method', false, true],
    ]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 freeze -> MODULE:$root',
      'CALL:$root:1 a2 -> MODULE:$root',
      'CALL:$root:2 use -> MODULE:$root',
      'CALL:$root:3 Router -> MODULE:$root',
      'CALL:Router().get:0 m4 -> METHOD:Router().get',
      'CALL:o.a:0 x -> METHOD:o.a',
      'CALL:p.b:0 y -> METHOD:p.b',
      'CALL:u.g:0 gg -> METHOD:u.g',
      'CALL:use().handle:0 k3 -> METHOD:use().handle',
      'CALL:v.d:0 z -> METHOD:v.d',
    ]);
  });

  it('an inline member is never exported, even when the module exports a binding of its key', async () => {
    const file = await extract(
      'function run() {}\nexport { run };\nexport const t = { run() { k(); } };\n',
      'x.ts',
    );
    expect([methodRow(file, 'METHOD:run'), methodRow(file, 'METHOD:t.run')]).toEqual([
      'METHOD:run 1:0-1:17 name=run kind=function async=false exported=true inline=undefined',
      'METHOD:t.run 3:19-3:33 name=run kind=method async=false exported=false inline=true',
    ]);
  });

  // Decision 444 (sprint 11D) reverses A3 for JavaScript: TypeScript's answer for the same source.
  it('JavaScript as TypeScript (decision 444): an object member in a .js file is a METHOD', async () => {
    const file = await extract('const o = { m() { h(); }, k: () => j() };\n', 'm.js');
    expect(ids(file, 'METHOD')).toEqual(['METHOD:o.k', 'METHOD:o.m']);
    expect(callScopes(file)).toEqual(['CALL:o.k:0 j -> METHOD:o.k', 'CALL:o.m:0 h -> METHOD:o.m']);
  });
});

// Loop 13 decision 622, amending decision 415: each call of the member evaluates its default.
describe('parameter defaults', () => {
  it("a default value's call is the member's, before its body's", async () => {
    const file = await extract(
      [
        'function f() { const o = { m(x = d3()) { d4(); } }; }',
        'const g = { m(y = d5()) { d6(); } };',
        '',
      ].join('\n'),
      'p.ts',
    );
    expect(callScopes(file)).toEqual([
      'CALL:f.o.m:0 d3 -> METHOD:f.o.m',
      'CALL:f.o.m:1 d4 -> METHOD:f.o.m',
      'CALL:g.m:0 d5 -> METHOD:g.m',
      'CALL:g.m:1 d6 -> METHOD:g.m',
    ]);
    expect(ids(file, 'PARAM')).toEqual(['PARAM:f.o.m.x', 'PARAM:g.m.y']);
  });
});

describe('`this` in an inline member (decision 334)', () => {
  const THIS = [
    'class A {',
    '  m() {',
    '    const o1 = { k: () => this.#p() };',
    '    const o2 = { k() { this.#p(); } };',
    '    const o3 = { k: function () { this.#p(); } };',
    '    const o4 = { k() { const o5 = { j: () => this.#p() }; return o5; } };',
    '    return [o1, o2, o3, o4];',
    '  }',
    '  #p() {}',
    '}',
    '',
  ].join('\n');

  it('an arrow pair keeps the method; an object method and a function pair rebind; an arrow pair inside an object method is rebound', async () => {
    const file = await extract(THIS, 't.ts');
    const thisSites = file.refSites
      .filter((s) => s.kind === 'call' && s.nameParts[0] === 'this')
      .map((s) => `${String(s.position.row + 1)} ${s.thisMethod ?? '-'}`)
      .toSorted();
    expect(thisSites).toEqual(['3 `t.ts`/A#`#p`().', '4 -', '5 -', '6 -']);
  });

  it('each of those calls is IN_SCOPE to its own inline METHOD', async () => {
    const file = await extract(THIS, 't.ts');
    expect(callScopes(file).filter((row) => row.includes(' #p '))).toEqual([
      'CALL:A.m.o1.k:0 #p -> METHOD:A.m.o1.k',
      'CALL:A.m.o2.k:0 #p -> METHOD:A.m.o2.k',
      'CALL:A.m.o3.k:0 #p -> METHOD:A.m.o3.k',
      'CALL:A.m.o5.j:0 #p -> METHOD:A.m.o5.j',
    ]);
  });
});

describe('declarations below a module-level member (decision 415, decision 399 safety)', () => {
  const SOURCE = [
    'const task = { run() { function helper() {} } };',
    'function run() { function helper() {} }',
    '',
  ].join('\n');

  it("take the member's scope, and their SYMBOL descriptors carry the anchor terms", async () => {
    const file = await extract(SOURCE, 'd.ts');
    expect(ids(file, 'METHOD')).toEqual([
      'METHOD:run',
      'METHOD:run.helper',
      'METHOD:task.run',
      'METHOD:task.run.helper',
    ]);
    expect(edges(file, 'DECLARES').filter((e) => e.includes('-> METHOD:'))).toEqual([
      'METHOD:run -> METHOD:run.helper',
      'METHOD:task.run -> METHOD:task.run.helper',
      'MODULE:$root -> METHOD:run',
      'MODULE:$root -> METHOD:task.run',
    ]);
    // The two helpers' fqns differ: the inline one ends `task.run().helper().`.
    expect(edges(file, 'DEFINES').filter((e) => e.startsWith('METHOD:'))).toEqual([
      'METHOD:run -> `d.ts`/run().',
      'METHOD:run.helper -> `d.ts`/run().helper().',
      'METHOD:task.run -> `d.ts`/task.run().',
      'METHOD:task.run.helper -> `d.ts`/task.run().helper().',
    ]);
  });
});

describe('a statement with syntax errors is not scanned for inline members (decisions 95, 215)', () => {
  it('TSX: a member whose value the grammar damages gives no METHOD', async () => {
    const file = await extract(
      'export const S = { render: () => <img src="x?w=8&dpr=2" /> };\n',
      'main.tsx',
    );
    expect(ids(file, 'METHOD')).toEqual([]);
  });

  it('a damaged type annotation on the declarator: no inline METHOD; the same statement intact gives one', async () => {
    const damaged = await extract('const T: Map<, > = { run: () => { a(); } };\n', 'e.ts');
    expect(ids(damaged, 'METHOD')).toEqual([]);
    const intact = await extract(
      'const T: Map<string, number> = { run: () => { a(); } };\n',
      'e.ts',
    );
    expect(ids(intact, 'METHOD')).toEqual(['METHOD:T.run']);
    expect(callScopes(intact)).toEqual(['CALL:T.run:0 a -> METHOD:T.run']);
  });
});

// Sabotage survivors (A1, decision 415). Each expected value is derived by hand from the rule named
// in its title (decision 415, the C-EXTRACT region contract in pass-b.ts walkNestedRegions' doc).
describe('sabotage survivors (decision 415)', () => {
  it('the damage skip is per statement: an intact statement beside a damaged one in the same block still declares its member', async () => {
    const inFunction = await extract(
      'function f(c) { if (c) { const bad: Map<, > = 1; const o = { run: () => { a(); } }; } }\n',
      'b1.ts',
    );
    expect(ids(inFunction, 'METHOD')).toEqual(['METHOD:f', 'METHOD:f.o.run']);
    expect(callScopes(inFunction)).toEqual(['CALL:f.o.run:0 a -> METHOD:f.o.run']);
    const atModule = await extract(
      'if (c) { const bad: Map<, > = 1; const o = { run: () => { a(); } }; }\n',
      'b2.ts',
    );
    expect(ids(atModule, 'METHOD')).toEqual(['METHOD:o.run']);
    expect(callScopes(atModule)).toEqual(['CALL:o.run:0 a -> METHOD:o.run']);
  });

  it("a string key with an escape sequence is no static key (its text is not its value): no METHOD, its calls stay the module's", async () => {
    const file = await extract(
      'const o = { "a\\nb": () => { a(); }, "x\\u0041": () => { b(); } };\n',
      'k.ts',
    );
    expect(ids(file, 'METHOD')).toEqual([]);
    expect(callScopes(file)).toEqual([
      'CALL:$root:0 a -> MODULE:$root',
      'CALL:$root:1 b -> MODULE:$root',
    ]);
  });

  it("a module-level member's parameter binds its name in its body: the call is boundLocally", async () => {
    const file = await extract(
      'function a() {}\nconst t = { go: (a: () => void) => { a(); } };\n',
      'l.ts',
    );
    expect(
      file.refSites
        .filter((s) => s.kind === 'call')
        .map((s) => `${bare(file, s.id)} ${String(s.boundLocally === true)}`),
    ).toEqual(['CALL:t.go:0 true']);
  });

  it('a class static block is not walked (decisions 92, 399): no inline METHOD in it', async () => {
    const file = await extract(
      [
        'class C {',
        '  static {',
        '    const o = { run() { a(); } };',
        '    register({ go: () => { b(); } });',
        '  }',
        '}',
        '',
      ].join('\n'),
      's.ts',
    );
    expect(ids(file, 'METHOD')).toEqual([]);
    expect(edges(file, 'DECLARES')).toEqual(['MODULE:$root -> TYPE_DECL:C']);
  });

  it("a module-level member's region holds only the MEMBERs declared before it: a later MEMBER never reaches its calls", async () => {
    const file = await extract(
      'const early = 1;\nconst o = { run() { use(later, early); } };\nconst later = 2;\n',
      'r.ts',
    );
    expect(edges(file, 'REACHING_DEF').filter((e) => e.endsWith('-> CALL:o.run:0'))).toEqual([
      'MEMBER:early -> CALL:o.run:0',
    ]);
  });

  it('an inline member elsewhere in a file does not change how an ordinary nested declaration is walked', async () => {
    const body = 'function outer() { function inner(a = g()) { h(); } return inner; }\n';
    const expected = [
      'CALL:outer.inner:0 g -> METHOD:outer.inner',
      'CALL:outer.inner:1 h -> METHOD:outer.inner',
    ];
    expect(callScopes(await extract(body, 'w.ts'))).toEqual(expected);
    expect(callScopes(await extract(`${body}const o = { m() {} };\n`, 'w.ts'))).toEqual(expected);
  });
});
