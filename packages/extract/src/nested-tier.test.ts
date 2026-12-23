// TypeScript and TSX nested METHOD statement tiers (sprint 9N1, BMO-228; controller decision 396,
// amending decision 326), through the Extractor on real wasm parse trees. Every expected value is
// derived by hand from the BMO-228 specification and acceptance criteria (S1-S4, S6, S7), emit.ts
// (ids, ranges, properties, repeated scopes), build.ts (CFG shape model), cdg.ts (post-dominance
// frontier) and typescript-statements.ts (statement types, closures, refusal on damage / using);
// never from running code.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, ExtractRequest } from './contract';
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

/** Parses `source` at `path` (its extension picks the grammar) and extracts it. */
async function extract(
  source: string,
  path = 'm.ts',
  tiers?: ExtractRequest['tiers'],
): Promise<ExtractedFile> {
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
      ...(tiers !== undefined ? { tiers } : {}),
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const TIER_LABELS = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'METHOD_RETURN']);
const TIER_EDGES = new Set(['CFG', 'CONTAINS', 'HAS_CALL', 'CDG']);

const bare = (file: ExtractedFile, id: string): string =>
  id.startsWith(`file:${file.path}:`) ? id.slice(`file:${file.path}:`.length) : id;

/** Tier nodes as `<id> <range> <props JSON>` without `file:<path>:`, sorted. */
const nodes = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => TIER_LABELS.has(n.label))
    .map((n) => `${bare(file, n.id)} ${formatRange(n.range)} ${JSON.stringify(n.properties)}`)
    .toSorted();

/** Tier edges (`CFG`, `CDG`, `CONTAINS`, `HAS_CALL`), or edges of one `type`, sorted. */
const edges = (file: ExtractedFile, type?: string): string[] =>
  file.edges
    .filter((e) => (type === undefined ? TIER_EDGES.has(e.type) : e.type === type))
    .map((e) => {
      const kind = e.properties['kind'];
      const prefix = type === undefined ? `${e.type} ` : '';
      return `${prefix}${bare(file, e.from.key)} -> ${bare(file, e.to.key)}${typeof kind === 'string' ? ` ${kind}` : ''}`;
    })
    .toSorted();

/** CALL and IMPORT ids with ranges, in node order. */
const callsAndImports = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => n.label === 'CALL' || n.label === 'IMPORT')
    .map((n) => `${bare(file, n.id)} ${formatRange(n.range)}`);

/**
 * `node` less its three complexity numbers: the tier's values (cfg/complexity.ts, owner request
 * 2026-12-23), so a METHOD has them only when its tier is written. Their suites: cyclomatic.test.ts, cognitive.test.ts.
 */
const untiered = (node: ExtractedFile['nodes'][number]): ExtractedFile['nodes'][number] => {
  const {
    cyclomatic_complexity: _cyclomatic,
    cognitive_complexity: _cognitive,
    max_nesting_depth: _nesting,
    ...properties
  } = node.properties;
  return { ...node, properties };
};

/** Every element outside the statement tier (nodes, edges, ref sites). */
const tierless = (file: ExtractedFile) => ({
  nodes: file.nodes.filter((n) => !TIER_LABELS.has(n.label)).map(untiered),
  edges: file.edges.filter((e) => !TIER_EDGES.has(e.type)),
  refSites: file.refSites,
});

/** Rows of `m.ts` as `m.js` would give them. */
const asJs = (rows: readonly string[]): string[] =>
  rows.map((row) => row.replaceAll('m.ts', 'm.js'));

const S1 = 'export function f() {\n  g();\n  function h() {\n    k();\n  }\n}';
const S2 = 'function outer() {\n  const inner = () => 1;\n  return inner();\n}';

describe('nested TypeScript/TSX METHOD statement tiers (decision 396)', () => {
  it('S1: a nested function declaration has its own tier and parent tier is unchanged', async () => {
    const file = await extract(S1);
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:f 1:0-6:1 {}',
        'METHOD_RETURN:f.h 3:2-5:3 {}',
        'STATEMENT:f:0 2:2-2:6 {"statement_type":"expression"}',
        'STATEMENT:f.h:0 4:4-4:8 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:f -> METHOD_RETURN:f',
        'CONTAINS METHOD:f -> STATEMENT:f:0',
        'CONTAINS METHOD:f.h -> METHOD_RETURN:f.h',
        'CONTAINS METHOD:f.h -> STATEMENT:f.h:0',
        'CFG METHOD:f -> STATEMENT:f:0 next',
        'CFG STATEMENT:f:0 -> METHOD_RETURN:f next',
        'CFG METHOD:f.h -> STATEMENT:f.h:0 next',
        'CFG STATEMENT:f.h:0 -> METHOD_RETURN:f.h next',
        'HAS_CALL STATEMENT:f:0 -> CALL:f:0',
        'HAS_CALL STATEMENT:f.h:0 -> CALL:f.h:0',
      ].toSorted(),
    );
    expect(edges(file, 'CDG')).toEqual([]);
  });

  it('S2: a const arrow with an expression body gets one RETURN; parent keeps closures and HAS_CALL', async () => {
    const file = await extract(S2);
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:outer 1:0-4:1 {}',
        'STATEMENT:outer:0 2:2-2:24 {"statement_type":"variable","closures":["2:16-2:23"]}',
        'RETURN:outer:0 3:2-3:17 {}',
        'METHOD_RETURN:outer.inner 2:2-2:24 {}',
        'RETURN:outer.inner:0 2:22-2:23 {}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:outer -> METHOD_RETURN:outer',
        'CONTAINS METHOD:outer -> STATEMENT:outer:0',
        'CONTAINS METHOD:outer -> RETURN:outer:0',
        'CONTAINS METHOD:outer.inner -> METHOD_RETURN:outer.inner',
        'CONTAINS METHOD:outer.inner -> RETURN:outer.inner:0',
        'CFG METHOD:outer -> STATEMENT:outer:0 next',
        'CFG STATEMENT:outer:0 -> RETURN:outer:0 next',
        'CFG RETURN:outer:0 -> METHOD_RETURN:outer next',
        'CFG METHOD:outer.inner -> RETURN:outer.inner:0 next',
        'CFG RETURN:outer.inner:0 -> METHOD_RETURN:outer.inner next',
        'HAS_CALL RETURN:outer:0 -> CALL:outer:0',
      ].toSorted(),
    );
    expect(callsAndImports(file)).toEqual(['CALL:outer:0 3:9-3:16']);
  });

  it('S3a: a block-bodied const arrow gets IF CONTROL_STRUCTURE, RETURNs, CFG kinds and CDG', async () => {
    const source =
      'function f(a: number) {\n  const g = (x: number) => {\n    if (x > 0) return x;\n    return -x;\n  };\n  return g(a);\n}\n';
    const file = await extract(source);
    // Round two (review): TypeScript has no flow hook, so a nested tier adds no REACHING_DEF (g's
    // x reads reach no statement); the sparse edges are the tier-off ones: f's a reaches g(a).
    const off = await extract(source, 'm.ts', { cfg: false });
    expect(tierless(file)).toEqual(tierless(off));
    expect(edges(file, 'REACHING_DEF')).toEqual(['PARAM:f.a -> CALL:f:0']);
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:f 1:0-7:1 {}',
        'STATEMENT:f:0 2:2-5:4 {"statement_type":"variable","closures":["2:12-5:3"]}',
        'RETURN:f:0 6:2-6:14 {}',
        'METHOD_RETURN:f.g 2:2-5:4 {}',
        'CONTROL_STRUCTURE:f.g:0 3:4-3:24 {"control_structure_type":"IF"}',
        'RETURN:f.g:0 3:15-3:24 {}',
        'RETURN:f.g:1 4:4-4:14 {}',
      ].toSorted(),
    );
    // IF's true branch returns, so neither return post-dominates IF: IF controls both returns.
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:f -> METHOD_RETURN:f',
        'CONTAINS METHOD:f -> STATEMENT:f:0',
        'CONTAINS METHOD:f -> RETURN:f:0',
        'CONTAINS METHOD:f.g -> METHOD_RETURN:f.g',
        'CONTAINS METHOD:f.g -> CONTROL_STRUCTURE:f.g:0',
        'CONTAINS METHOD:f.g -> RETURN:f.g:0',
        'CONTAINS METHOD:f.g -> RETURN:f.g:1',
        'CFG METHOD:f -> STATEMENT:f:0 next',
        'CFG STATEMENT:f:0 -> RETURN:f:0 next',
        'CFG RETURN:f:0 -> METHOD_RETURN:f next',
        'CFG METHOD:f.g -> CONTROL_STRUCTURE:f.g:0 next',
        'CFG CONTROL_STRUCTURE:f.g:0 -> RETURN:f.g:0 true',
        'CFG CONTROL_STRUCTURE:f.g:0 -> RETURN:f.g:1 false',
        'CFG RETURN:f.g:0 -> METHOD_RETURN:f.g next',
        'CFG RETURN:f.g:1 -> METHOD_RETURN:f.g next',
        'CDG CONTROL_STRUCTURE:f.g:0 -> RETURN:f.g:0',
        'CDG CONTROL_STRUCTURE:f.g:0 -> RETURN:f.g:1',
        'HAS_CALL RETURN:f:0 -> CALL:f:0',
      ].toSorted(),
    );
  });

  // A2a (decision 416): the arrow is METHOD:f.a.map() (its range the arrow's, 3:11-3:22), so q(x)
  // is its CALL, under its own tier: `=> E` is read as `{ return E; }` (one RETURN with the HAS_CALL).
  // The enclosing statement is unchanged: it still lists the arrow in closures, with no HAS_CALL to q.
  it("S3d: a call inside a callback in a nested body is the callback METHOD's; the enclosing statement keeps its closure and no HAS_CALL to it", async () => {
    // Round two (review): the statement evaluates xs.map(...) only; q(x) runs when the arrow does.
    const file = await extract(
      'function f(xs: number[]) {\n  function a() {\n    xs.map((x) => q(x));\n  }\n}\n',
    );
    expect(callsAndImports(file)).toEqual(['CALL:f.a:0 3:4-3:23', 'CALL:f.a.map():0 3:18-3:22']);
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:f 1:0-5:1 {}',
        'METHOD_RETURN:f.a 2:2-4:3 {}',
        'STATEMENT:f.a:0 3:4-3:24 {"statement_type":"expression","closures":["3:11-3:22"]}',
        'METHOD_RETURN:f.a.map() 3:11-3:22 {}',
        'RETURN:f.a.map():0 3:18-3:22 {}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:f -> METHOD_RETURN:f',
        'CONTAINS METHOD:f.a -> METHOD_RETURN:f.a',
        'CONTAINS METHOD:f.a -> STATEMENT:f.a:0',
        'CONTAINS METHOD:f.a.map() -> METHOD_RETURN:f.a.map()',
        'CONTAINS METHOD:f.a.map() -> RETURN:f.a.map():0',
        'CFG METHOD:f -> METHOD_RETURN:f next',
        'CFG METHOD:f.a -> STATEMENT:f.a:0 next',
        'CFG STATEMENT:f.a:0 -> METHOD_RETURN:f.a next',
        'CFG METHOD:f.a.map() -> RETURN:f.a.map():0 next',
        'CFG RETURN:f.a.map():0 -> METHOD_RETURN:f.a.map() next',
        'HAS_CALL STATEMENT:f.a:0 -> CALL:f.a:0',
        'HAS_CALL RETURN:f.a.map():0 -> CALL:f.a.map():0',
      ].toSorted(),
    );
  });

  it('S3b: a class method parent with nested function expression and generator', async () => {
    const file = await extract(
      'class K {\n  m() {\n    const e = function () { return 2; };\n    function* gen() { yield 1; }\n    return e;\n  }\n}\n',
    );
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:K.m 2:2-6:3 {}',
        'STATEMENT:K.m:0 3:4-3:40 {"statement_type":"variable","closures":["3:14-3:39"]}',
        'RETURN:K.m:0 5:4-5:13 {}',
        'METHOD_RETURN:K.m.e 3:4-3:40 {}',
        'RETURN:K.m.e:0 3:28-3:37 {}',
        'METHOD_RETURN:K.m.gen 4:4-4:32 {}',
        'STATEMENT:K.m.gen:0 4:22-4:30 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:K.m -> METHOD_RETURN:K.m',
        'CONTAINS METHOD:K.m -> STATEMENT:K.m:0',
        'CONTAINS METHOD:K.m -> RETURN:K.m:0',
        'CONTAINS METHOD:K.m.e -> METHOD_RETURN:K.m.e',
        'CONTAINS METHOD:K.m.e -> RETURN:K.m.e:0',
        'CONTAINS METHOD:K.m.gen -> METHOD_RETURN:K.m.gen',
        'CONTAINS METHOD:K.m.gen -> STATEMENT:K.m.gen:0',
        'CFG METHOD:K.m -> STATEMENT:K.m:0 next',
        'CFG STATEMENT:K.m:0 -> RETURN:K.m:0 next',
        'CFG RETURN:K.m:0 -> METHOD_RETURN:K.m next',
        'CFG METHOD:K.m.e -> RETURN:K.m.e:0 next',
        'CFG RETURN:K.m.e:0 -> METHOD_RETURN:K.m.e next',
        'CFG METHOD:K.m.gen -> STATEMENT:K.m.gen:0 next',
        'CFG STATEMENT:K.m.gen:0 -> METHOD_RETURN:K.m.gen next',
      ].toSorted(),
    );
  });

  it('S3c: a TSX component with a nested const arrow gets STATEMENT and HAS_CALL', async () => {
    const file = await extract(
      'export function App() {\n  const onClick = () => { go(); };\n  return <b onClick={onClick} />;\n}\n',
      'm.tsx',
    );
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:App 1:0-4:1 {}',
        'STATEMENT:App:0 2:2-2:34 {"statement_type":"variable","closures":["2:18-2:33"]}',
        'RETURN:App:0 3:2-3:33 {}',
        'METHOD_RETURN:App.onClick 2:2-2:34 {}',
        'STATEMENT:App.onClick:0 2:26-2:31 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:App -> METHOD_RETURN:App',
        'CONTAINS METHOD:App -> STATEMENT:App:0',
        'CONTAINS METHOD:App -> RETURN:App:0',
        'CONTAINS METHOD:App.onClick -> METHOD_RETURN:App.onClick',
        'CONTAINS METHOD:App.onClick -> STATEMENT:App.onClick:0',
        'CFG METHOD:App -> STATEMENT:App:0 next',
        'CFG STATEMENT:App:0 -> RETURN:App:0 next',
        'CFG RETURN:App:0 -> METHOD_RETURN:App next',
        'CFG METHOD:App.onClick -> STATEMENT:App.onClick:0 next',
        'CFG STATEMENT:App.onClick:0 -> METHOD_RETURN:App.onClick next',
        'HAS_CALL STATEMENT:App.onClick:0 -> CALL:App.onClick:0',
      ].toSorted(),
    );
  });

  it("S4a: repeated nested names continue their scope's count and keep CALL ids unchanged", async () => {
    const file = await extract(
      'function f() {\n  function h() { a(); }\n  function h() { b(); }\n}\n',
    );
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:f 1:0-4:1 {}',
        'METHOD_RETURN:f.h 2:2-2:23 {}',
        'STATEMENT:f.h:0 2:17-2:21 {"statement_type":"expression"}',
        'METHOD_RETURN:f.h:1 3:2-3:23 {}',
        'STATEMENT:f.h:1 3:17-3:21 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:f -> METHOD_RETURN:f',
        'CONTAINS METHOD:f.h -> METHOD_RETURN:f.h',
        'CONTAINS METHOD:f.h -> STATEMENT:f.h:0',
        'CONTAINS METHOD:f.h:1 -> METHOD_RETURN:f.h:1',
        'CONTAINS METHOD:f.h:1 -> STATEMENT:f.h:1',
        'CFG METHOD:f -> METHOD_RETURN:f next',
        'CFG METHOD:f.h -> STATEMENT:f.h:0 next',
        'CFG STATEMENT:f.h:0 -> METHOD_RETURN:f.h next',
        'CFG METHOD:f.h:1 -> STATEMENT:f.h:1 next',
        'CFG STATEMENT:f.h:1 -> METHOD_RETURN:f.h:1 next',
        'HAS_CALL STATEMENT:f.h:0 -> CALL:f.h:0',
        'HAS_CALL STATEMENT:f.h:1 -> CALL:f.h:1',
      ].toSorted(),
    );
    expect(callsAndImports(file)).toEqual(['CALL:f.h:0 2:17-2:20', 'CALL:f.h:1 3:17-3:20']);
  });

  it("S4b: a scope shared with a later class method runs last and continues the scope's count", async () => {
    const source =
      'function f() {\n  a();\n  function h() {\n    b();\n  }\n  return 1;\n}\nclass f {\n  h() {\n    c();\n  }\n}\n';
    const file = await extract(source);
    const off = await extract(source, 'm.ts', { cfg: false });
    expect(tierless(file)).toEqual(tierless(off));
    expect(callsAndImports(file)).toEqual([
      'CALL:f:0 2:2-2:5',
      'CALL:f.h:0 10:4-10:7',
      'CALL:f.h:1 4:4-4:7',
    ]);
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:f 1:0-7:1 {}',
        'STATEMENT:f:0 2:2-2:6 {"statement_type":"expression"}',
        'RETURN:f:0 6:2-6:11 {}',
        'METHOD_RETURN:f.h:1 9:2-11:3 {}',
        'STATEMENT:f.h:0 10:4-10:8 {"statement_type":"expression"}',
        'METHOD_RETURN:f.h 3:2-5:3 {}',
        'STATEMENT:f.h:1 4:4-4:8 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(file, 'CONTAINS')).toEqual(
      [
        'METHOD:f -> METHOD_RETURN:f',
        'METHOD:f -> STATEMENT:f:0',
        'METHOD:f -> RETURN:f:0',
        'METHOD:f.h:1 -> METHOD_RETURN:f.h:1',
        'METHOD:f.h:1 -> STATEMENT:f.h:0',
        'METHOD:f.h -> METHOD_RETURN:f.h',
        'METHOD:f.h -> STATEMENT:f.h:1',
      ].toSorted(),
    );
    expect(edges(file, 'HAS_CALL')).toEqual(
      [
        'STATEMENT:f:0 -> CALL:f:0',
        'STATEMENT:f.h:0 -> CALL:f.h:0',
        'STATEMENT:f.h:1 -> CALL:f.h:1',
      ].toSorted(),
    );
  });

  it('S4c: CALL, IMPORT, ref-site and parent-tier ids are unchanged with nested tiers', async () => {
    const source =
      "import { g } from './g';\nexport function f() {\n  g();\n  function a() { g(); }\n  function b() { g(); }\n  function b() { g(); }\n}\n";
    const file = await extract(source);
    const off = await extract(source, 'm.ts', { cfg: false });
    expect(tierless(file)).toEqual(tierless(off));
    expect([callsAndImports(file), file.refSites.map((s) => bare(file, s.id))]).toEqual([
      [
        'IMPORT:$root:0 1:0-1:24',
        'CALL:f:0 3:2-3:5',
        'CALL:f.a:0 4:17-4:20',
        'CALL:f.b:0 5:17-5:20',
        'CALL:f.b:1 6:17-6:20',
      ],
      ['IMPORT:$root:0#0', 'CALL:f:0', 'CALL:f.a:0', 'CALL:f.b:0', 'CALL:f.b:1'],
    ]);
    expect(edges(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:f -> '))).toEqual([
      'METHOD:f -> METHOD_RETURN:f',
      'METHOD:f -> STATEMENT:f:0',
    ]);
  });

  it('S6a: using in a nested body refuses the tier for both the nested METHOD and its parent', async () => {
    const file = await extract(
      'function f() {\n  function h() {\n    using r = open();\n  }\n  return 1;\n}\n',
    );
    expect([nodes(file), edges(file)]).toEqual([[], []]);
  });

  it('S6b: damage in a nested body refuses d and f, while a clean sibling ok gets its tier', async () => {
    const file = await extract(
      'function f() {\n  function d() {\n    let x = ;\n  }\n  function ok() { return 1; }\n}\n',
    );
    expect(nodes(file)).toEqual(['METHOD_RETURN:f.ok 5:2-5:29 {}', 'RETURN:f.ok:0 5:18-5:27 {}']);
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:f.ok -> METHOD_RETURN:f.ok',
        'CONTAINS METHOD:f.ok -> RETURN:f.ok:0',
        'CFG METHOD:f.ok -> RETURN:f.ok:0 next',
        'CFG RETURN:f.ok:0 -> METHOD_RETURN:f.ok next',
      ].toSorted(),
    );
  });

  it('S6c: tiers.cfg false writes no tier node or tier edge, and leaves non-tier elements identical', async () => {
    const on = await extract(S1);
    const off = await extract(S1, 'm.ts', { cfg: false });
    expect([nodes(off), edges(off)]).toEqual([[], []]);
    expect(tierless(on)).toEqual(tierless(off));
  });

  // Decision 402 (BMO-202): was Python nested def keeps no tier.
  it('S7a: Python nested def gets its own tier (outer keeps its own)', async () => {
    const file = await extract('def outer():\n    def inner():\n        g()\n    h()\n', 'main.py');
    expect([
      file.nodes.filter((n) => n.label === 'METHOD_RETURN').map((n) => bare(file, n.id)),
      edges(file, 'CONTAINS').filter((e) => e.startsWith('METHOD:outer.inner')),
      nodes(file).filter((n) => n.includes('outer.inner')),
      edges(file).filter((e) => e.includes('outer.inner')),
    ]).toEqual([
      ['METHOD_RETURN:outer', 'METHOD_RETURN:outer.inner'],
      [
        'METHOD:outer.inner -> METHOD_RETURN:outer.inner',
        'METHOD:outer.inner -> STATEMENT:outer.inner:0',
      ],
      [
        'METHOD_RETURN:outer.inner 2:4-3:11 {}',
        'STATEMENT:outer.inner:0 3:8-3:11 {"statement_type":"expression"}',
      ],
      [
        'CFG METHOD:outer.inner -> STATEMENT:outer.inner:0 next',
        'CFG STATEMENT:outer.inner:0 -> METHOD_RETURN:outer.inner next',
        'CONTAINS METHOD:outer.inner -> METHOD_RETURN:outer.inner',
        'CONTAINS METHOD:outer.inner -> STATEMENT:outer.inner:0',
        'HAS_CALL STATEMENT:outer.inner:0 -> CALL:outer.inner:0',
      ],
    ]);
  });

  // Loop 13 decision 589: was "JavaScript writes no tier node or tier edge at all". S1 has no type syntax,
  // so the same source read as JavaScript has the tier the TypeScript tests above pin.
  it('S7b: JavaScript nested bodies get the tier TypeScript gives the same source', async () => {
    const js = await extract(S1, 'm.js');
    const ts = await extract(S1, 'm.ts');
    expect(nodes(js).length).toBeGreaterThan(0);
    expect([nodes(js), edges(js)]).toEqual([asJs(nodes(ts)), asJs(edges(ts))]);
  });
});
