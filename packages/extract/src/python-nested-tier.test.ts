// Python nested METHOD statement tiers (sprint 9N3, BMO-202; controller decision 402, amending
// decisions 326 and 396), through the Extractor on real wasm parse trees. Every expected value is
// derived by hand from the BMO-202 specification and acceptance criteria (S1-S6), cfg/emit.ts (ids,
// ranges, properties, repeated scopes), cfg/build.ts (CFG shape model), cfg/cdg.ts (post-dominance
// frontier), cfg/dataflow.ts + python-flow.ts (REACHING_DEF locals, bare-argument call rule,
// nonlocal/global, unreachable code, body imports), python.ts (pythonStatements), pass-b.ts (sparse
// PARAM holding and MEMBER preservation) and javascript.ts; never from running code.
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
  path = 'm.py',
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
const TIER_AND_FLOW_EDGES = new Set(['CFG', 'CONTAINS', 'HAS_CALL', 'CDG', 'REACHING_DEF']);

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

/** Every REACHING_DEF edge as `<from> -> <to> variable=<name>`, sorted without deduplicating. */
const reaching = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => e.type === 'REACHING_DEF')
    .map(
      (e) =>
        `${bare(file, e.from.key)} -> ${bare(file, e.to.key)} variable=${String(e.properties['variable'])}`,
    )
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

/** Every element outside the statement tier and REACHING_DEF (structural nodes, edges, ref sites). */
const nonTier = (file: ExtractedFile) => ({
  nodes: file.nodes.filter((n) => !TIER_LABELS.has(n.label)).map(untiered),
  edges: file.edges.filter((e) => !TIER_AND_FLOW_EDGES.has(e.type)),
  refSites: file.refSites,
});

/** Tier nodes belonging to `scope` (`<LABEL>:<scope>` or `<LABEL>:<scope>:<n>`). */
const scopeNodes = (file: ExtractedFile, scope: string): string[] => {
  const match = new RegExp(`^[A-Z_]+:${scope.replaceAll('.', '\\.')}(?::\\d+)? `);
  return nodes(file).filter((row) => match.test(row));
};

/** Tier edges touching a node in `scope`. */
const scopeEdges = (file: ExtractedFile, scope: string): string[] => {
  const match = new RegExp(`:${scope.replaceAll('.', '\\.')}(?::\\d+)?(?: |$)`);
  return edges(file).filter((row) => match.test(row));
};

/** REACHING_DEF edges touching `scope` (its PARAMs, tier nodes or CALLs). */
const scopeReaching = (file: ExtractedFile, scope: string): string[] => {
  const escaped = scope.replaceAll('.', '\\.');
  const match = new RegExp(`(?:^|-> )(?:PARAM:${escaped}\\.|[A-Z_]+:${escaped}(?::\\d+)? )`);
  return reaching(file).filter((row) => match.test(row));
};

const lines = (...rows: string[]): string => `${rows.join('\n')}\n`;

/** Round two (review): S3's defs in compound statements, [scope, METHOD range, `pass` range]. */
const PASS_TIERS: readonly (readonly [string, string, string])[] = [
  ['f.in_if', '13:8-14:16', '14:12-14:16'],
  ['f.in_loop', '17:12-18:20', '18:16-18:20'],
  ['f.in_exc', '22:8-23:16', '23:12-23:16'],
];

const S1 = lines(
  'def f(a):', // 1
  '    g(a)', // 2
  '    def h(x):', // 3
  '        if x:', // 4
  '            return k(x)', // 5
  '        return a', // 6
  '    return h', // 7
);

const S2A = lines(
  'import os', // 1
  'def f(a):', // 2
  '    g(a)', // 3
  '    def p():', // 4
  '        q()', // 5
  '    def h():', // 6
  '        u()', // 7
  '    def h():', // 8
  '        v()', // 9
  '    return h', // 10
);

const S2B = lines(
  'def f():', // 1
  '    a()', // 2
  '    def h():', // 3
  '        b()', // 4
  '    return 1', // 5
  'class f:', // 6
  '    def h(self):', // 7
  '        c()', // 8
);

const S3 = lines(
  'def f(a, xs, ctx):', // 1
  '    def g():', // 2
  '        def h(x):', // 3
  '            return x', // 4
  '        return h', // 5
  '    class C:', // 6
  '        def m(self, y):', // 7
  '            return y', // 8
  '        class D:', // 9
  '            def n(self):', // 10
  '                p()', // 11
  '    if a:', // 12
  '        def in_if():', // 13
  '            pass', // 14
  '    for _ in xs:', // 15
  '        with ctx:', // 16
  '            def in_loop():', // 17
  '                pass', // 18
  '    try:', // 19
  '        pass', // 20
  '    except Exception:', // 21
  '        def in_exc():', // 22
  '            pass', // 23
  'class K:', // 24
  '    def meth(self):', // 25
  '        def inner(z):', // 26
  '            return q(z)', // 27
  '        return inner', // 28
  'async def af():', // 29
  '    async def ag(w):', // 30
  '        return await r(w)', // 31
  '    return ag', // 32
);

const S6_TS = lines(
  'export function f() {',
  '  function h(x: number) {',
  '    k(x);',
  '  }',
  '  h(1);',
  '}',
);

const S6_JS = lines(
  'export function f(a) {',
  '  function h(x) {',
  '    k(x);',
  '  }',
  '  g(a);',
  '}',
);

describe('nested Python METHOD statement tiers (decision 402, BMO-202)', () => {
  it('S1: a nested def gets its own tier, CDG, HAS_CALL and REACHING_DEF; enclosing tier is unchanged', async () => {
    const file = await extract(S1);
    expect(nodes(file)).toEqual(
      [
        'METHOD_RETURN:f 1:0-7:12 {}',
        'STATEMENT:f:0 2:4-2:8 {"statement_type":"expression"}',
        'STATEMENT:f:1 3:4-6:16 {"statement_type":"def"}',
        'RETURN:f:0 7:4-7:12 {}',
        'METHOD_RETURN:f.h 3:4-6:16 {}',
        'CONTROL_STRUCTURE:f.h:0 4:8-5:23 {"control_structure_type":"IF"}',
        'RETURN:f.h:0 5:12-5:23 {}',
        'RETURN:f.h:1 6:8-6:16 {}',
      ].toSorted(),
    );
    expect(edges(file)).toEqual(
      [
        'CONTAINS METHOD:f -> METHOD_RETURN:f',
        'CONTAINS METHOD:f -> STATEMENT:f:0',
        'CONTAINS METHOD:f -> STATEMENT:f:1',
        'CONTAINS METHOD:f -> RETURN:f:0',
        'CONTAINS METHOD:f.h -> METHOD_RETURN:f.h',
        'CONTAINS METHOD:f.h -> CONTROL_STRUCTURE:f.h:0',
        'CONTAINS METHOD:f.h -> RETURN:f.h:0',
        'CONTAINS METHOD:f.h -> RETURN:f.h:1',
        'CFG METHOD:f -> STATEMENT:f:0 next',
        'CFG STATEMENT:f:0 -> STATEMENT:f:1 next',
        'CFG STATEMENT:f:1 -> RETURN:f:0 next',
        'CFG RETURN:f:0 -> METHOD_RETURN:f next',
        'CFG METHOD:f.h -> CONTROL_STRUCTURE:f.h:0 next',
        'CFG CONTROL_STRUCTURE:f.h:0 -> RETURN:f.h:0 true',
        'CFG CONTROL_STRUCTURE:f.h:0 -> RETURN:f.h:1 false',
        'CFG RETURN:f.h:0 -> METHOD_RETURN:f.h next',
        'CFG RETURN:f.h:1 -> METHOD_RETURN:f.h next',
        'CDG CONTROL_STRUCTURE:f.h:0 -> RETURN:f.h:0',
        'CDG CONTROL_STRUCTURE:f.h:0 -> RETURN:f.h:1',
        'HAS_CALL STATEMENT:f:0 -> CALL:f:0',
        'HAS_CALL RETURN:f.h:0 -> CALL:f.h:0',
      ].toSorted(),
    );
    expect(reaching(file)).toEqual(
      [
        'PARAM:f.a -> CALL:f:0 variable=a',
        'PARAM:f.a -> STATEMENT:f:0 variable=a',
        'STATEMENT:f:1 -> RETURN:f:0 variable=h',
        'PARAM:f.h.x -> CALL:f.h:0 variable=x',
        'PARAM:f.h.x -> CONTROL_STRUCTURE:f.h:0 variable=x',
        'PARAM:f.h.x -> RETURN:f.h:0 variable=x',
      ].toSorted(),
    );
  });

  it('S2a: repeated nested names continue their scope count and non-tier ids never move', async () => {
    const on = await extract(S2A);
    const off = await extract(S2A, 'm.py', { cfg: false });
    expect(nonTier(on)).toEqual(nonTier(off));
    expect(callsAndImports(on)).toEqual([
      'IMPORT:$root:0 1:0-1:9',
      'CALL:f:0 3:4-3:8',
      'CALL:f.p:0 5:8-5:11',
      'CALL:f.h:0 7:8-7:11',
      'CALL:f.h:1 9:8-9:11',
    ]);
    expect(nodes(on)).toEqual(
      [
        'METHOD_RETURN:f 2:0-10:12 {}',
        'STATEMENT:f:0 3:4-3:8 {"statement_type":"expression"}',
        'STATEMENT:f:1 4:4-5:11 {"statement_type":"def"}',
        'STATEMENT:f:2 6:4-7:11 {"statement_type":"def"}',
        'STATEMENT:f:3 8:4-9:11 {"statement_type":"def"}',
        'RETURN:f:0 10:4-10:12 {}',
        'METHOD_RETURN:f.p 4:4-5:11 {}',
        'STATEMENT:f.p:0 5:8-5:11 {"statement_type":"expression"}',
        'METHOD_RETURN:f.h 6:4-7:11 {}',
        'STATEMENT:f.h:0 7:8-7:11 {"statement_type":"expression"}',
        'METHOD_RETURN:f.h:1 8:4-9:11 {}',
        'STATEMENT:f.h:1 9:8-9:11 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(on, 'CONTAINS')).toEqual(
      [
        'METHOD:f -> METHOD_RETURN:f',
        'METHOD:f -> STATEMENT:f:0',
        'METHOD:f -> STATEMENT:f:1',
        'METHOD:f -> STATEMENT:f:2',
        'METHOD:f -> STATEMENT:f:3',
        'METHOD:f -> RETURN:f:0',
        'METHOD:f.p -> METHOD_RETURN:f.p',
        'METHOD:f.p -> STATEMENT:f.p:0',
        'METHOD:f.h -> METHOD_RETURN:f.h',
        'METHOD:f.h -> STATEMENT:f.h:0',
        'METHOD:f.h:1 -> METHOD_RETURN:f.h:1',
        'METHOD:f.h:1 -> STATEMENT:f.h:1',
      ].toSorted(),
    );
    expect(edges(on, 'HAS_CALL')).toEqual(
      [
        'STATEMENT:f:0 -> CALL:f:0',
        'STATEMENT:f.p:0 -> CALL:f.p:0',
        'STATEMENT:f.h:0 -> CALL:f.h:0',
        'STATEMENT:f.h:1 -> CALL:f.h:1',
      ].toSorted(),
    );
  });

  it("S2b: a nested scope shared with a later class method runs last and continues the scope's count", async () => {
    const on = await extract(S2B);
    const off = await extract(S2B, 'm.py', { cfg: false });
    expect(nonTier(on)).toEqual(nonTier(off));
    expect(callsAndImports(on)).toEqual([
      'CALL:f:0 2:4-2:7',
      'CALL:f.h:0 8:8-8:11',
      'CALL:f.h:1 4:8-4:11',
    ]);
    expect(nodes(on)).toEqual(
      [
        'METHOD_RETURN:f 1:0-5:12 {}',
        'STATEMENT:f:0 2:4-2:7 {"statement_type":"expression"}',
        'STATEMENT:f:1 3:4-4:11 {"statement_type":"def"}',
        'RETURN:f:0 5:4-5:12 {}',
        'METHOD_RETURN:f.h:1 7:4-8:11 {}',
        'STATEMENT:f.h:0 8:8-8:11 {"statement_type":"expression"}',
        'METHOD_RETURN:f.h 3:4-4:11 {}',
        'STATEMENT:f.h:1 4:8-4:11 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(on, 'CONTAINS')).toEqual(
      [
        'METHOD:f -> METHOD_RETURN:f',
        'METHOD:f -> STATEMENT:f:0',
        'METHOD:f -> STATEMENT:f:1',
        'METHOD:f -> RETURN:f:0',
        'METHOD:f.h:1 -> METHOD_RETURN:f.h:1',
        'METHOD:f.h:1 -> STATEMENT:f.h:0',
        'METHOD:f.h -> METHOD_RETURN:f.h',
        'METHOD:f.h -> STATEMENT:f.h:1',
      ].toSorted(),
    );
    expect(edges(on, 'HAS_CALL')).toEqual(
      [
        'STATEMENT:f:0 -> CALL:f:0',
        'STATEMENT:f.h:0 -> CALL:f.h:0',
        'STATEMENT:f.h:1 -> CALL:f.h:1',
      ].toSorted(),
    );
  });

  it('S3: every nested depth and shape gets a METHOD_RETURN and its own tier', async () => {
    const file = await extract(S3);
    const returns = file.nodes
      .filter((n) => n.label === 'METHOD_RETURN')
      .map((n) => `${bare(file, n.id)} ${formatRange(n.range)} ${JSON.stringify(n.properties)}`)
      .toSorted();
    expect(returns).toEqual(
      [
        'METHOD_RETURN:f 1:0-23:16 {}',
        'METHOD_RETURN:f.g 2:4-5:16 {}',
        'METHOD_RETURN:f.g.h 3:8-4:20 {}',
        'METHOD_RETURN:f.C.m 7:8-8:20 {}',
        'METHOD_RETURN:f.C.D.n 10:12-11:19 {}',
        'METHOD_RETURN:f.in_if 13:8-14:16 {}',
        'METHOD_RETURN:f.in_loop 17:12-18:20 {}',
        'METHOD_RETURN:f.in_exc 22:8-23:16 {}',
        'METHOD_RETURN:K.meth 25:4-28:20 {}',
        'METHOD_RETURN:K.meth.inner 26:8-27:23 {}',
        'METHOD_RETURN:af 29:0-32:13 {}',
        'METHOD_RETURN:af.ag 30:4-31:25 {}',
      ].toSorted(),
    );

    // Full tier of f.g.h (two deep), f.C.D.n (nested class in function), K.meth.inner (def in
    // class method) and af.ag (async def in async def).
    expect(scopeNodes(file, 'f.g.h')).toEqual([
      'METHOD_RETURN:f.g.h 3:8-4:20 {}',
      'RETURN:f.g.h:0 4:12-4:20 {}',
    ]);
    expect(scopeEdges(file, 'f.g.h')).toEqual(
      [
        'CONTAINS METHOD:f.g.h -> METHOD_RETURN:f.g.h',
        'CONTAINS METHOD:f.g.h -> RETURN:f.g.h:0',
        'CFG METHOD:f.g.h -> RETURN:f.g.h:0 next',
        'CFG RETURN:f.g.h:0 -> METHOD_RETURN:f.g.h next',
      ].toSorted(),
    );
    expect(scopeReaching(file, 'f.g.h')).toEqual(['PARAM:f.g.h.x -> RETURN:f.g.h:0 variable=x']);

    expect(scopeNodes(file, 'f.C.D.n')).toEqual([
      'METHOD_RETURN:f.C.D.n 10:12-11:19 {}',
      'STATEMENT:f.C.D.n:0 11:16-11:19 {"statement_type":"expression"}',
    ]);
    expect(scopeEdges(file, 'f.C.D.n')).toEqual(
      [
        'CONTAINS METHOD:f.C.D.n -> METHOD_RETURN:f.C.D.n',
        'CONTAINS METHOD:f.C.D.n -> STATEMENT:f.C.D.n:0',
        'CFG METHOD:f.C.D.n -> STATEMENT:f.C.D.n:0 next',
        'CFG STATEMENT:f.C.D.n:0 -> METHOD_RETURN:f.C.D.n next',
        'HAS_CALL STATEMENT:f.C.D.n:0 -> CALL:f.C.D.n:0',
      ].toSorted(),
    );

    expect(scopeNodes(file, 'K.meth.inner')).toEqual([
      'METHOD_RETURN:K.meth.inner 26:8-27:23 {}',
      'RETURN:K.meth.inner:0 27:12-27:23 {}',
    ]);
    expect(scopeEdges(file, 'K.meth.inner')).toEqual(
      [
        'CONTAINS METHOD:K.meth.inner -> METHOD_RETURN:K.meth.inner',
        'CONTAINS METHOD:K.meth.inner -> RETURN:K.meth.inner:0',
        'CFG METHOD:K.meth.inner -> RETURN:K.meth.inner:0 next',
        'CFG RETURN:K.meth.inner:0 -> METHOD_RETURN:K.meth.inner next',
        'HAS_CALL RETURN:K.meth.inner:0 -> CALL:K.meth.inner:0',
      ].toSorted(),
    );
    expect(scopeReaching(file, 'K.meth.inner')).toEqual([
      'PARAM:K.meth.inner.z -> CALL:K.meth.inner:0 variable=z',
      'PARAM:K.meth.inner.z -> RETURN:K.meth.inner:0 variable=z',
    ]);

    expect(scopeNodes(file, 'af.ag')).toEqual([
      'METHOD_RETURN:af.ag 30:4-31:25 {}',
      'RETURN:af.ag:0 31:8-31:25 {}',
    ]);
    expect(scopeEdges(file, 'af.ag')).toEqual(
      [
        'CONTAINS METHOD:af.ag -> METHOD_RETURN:af.ag',
        'CONTAINS METHOD:af.ag -> RETURN:af.ag:0',
        'CFG METHOD:af.ag -> RETURN:af.ag:0 next',
        'CFG RETURN:af.ag:0 -> METHOD_RETURN:af.ag next',
        'HAS_CALL RETURN:af.ag:0 -> CALL:af.ag:0',
      ].toSorted(),
    );
    expect(scopeReaching(file, 'af.ag')).toEqual([
      'PARAM:af.ag.w -> CALL:af.ag:0 variable=w',
      'PARAM:af.ag.w -> RETURN:af.ag:0 variable=w',
    ]);

    // Round two (review): a method of a class in a function reads its own PARAM by the top-level
    // rule (no class-body rule), and the defs in if / for+with / except get their whole tier.
    expect(scopeNodes(file, 'f.C.m')).toEqual([
      'METHOD_RETURN:f.C.m 7:8-8:20 {}',
      'RETURN:f.C.m:0 8:12-8:20 {}',
    ]);
    expect(scopeEdges(file, 'f.C.m')).toEqual(
      [
        'CONTAINS METHOD:f.C.m -> METHOD_RETURN:f.C.m',
        'CONTAINS METHOD:f.C.m -> RETURN:f.C.m:0',
        'CFG METHOD:f.C.m -> RETURN:f.C.m:0 next',
        'CFG RETURN:f.C.m:0 -> METHOD_RETURN:f.C.m next',
      ].toSorted(),
    );
    expect(scopeReaching(file, 'f.C.m')).toEqual(['PARAM:f.C.m.y -> RETURN:f.C.m:0 variable=y']);
    for (const [scope, method, pass] of PASS_TIERS) {
      expect(scopeNodes(file, scope)).toEqual([
        `METHOD_RETURN:${scope} ${method} {}`,
        `STATEMENT:${scope}:0 ${pass} {"statement_type":"pass"}`,
      ]);
      expect(scopeEdges(file, scope)).toEqual(
        [
          `CONTAINS METHOD:${scope} -> METHOD_RETURN:${scope}`,
          `CONTAINS METHOD:${scope} -> STATEMENT:${scope}:0`,
          `CFG METHOD:${scope} -> STATEMENT:${scope}:0 next`,
          `CFG STATEMENT:${scope}:0 -> METHOD_RETURN:${scope} next`,
        ].toSorted(),
      );
    }
  });

  it('S4a: own PARAM and local binding reach reader statements and bare-argument CALLs', async () => {
    const file = await extract(
      lines('def f():', '    def h(x):', '        y = x + 1', '        k(y, x)'),
    );
    expect(scopeNodes(file, 'f.h')).toEqual([
      'METHOD_RETURN:f.h 2:4-4:15 {}',
      'STATEMENT:f.h:0 3:8-3:17 {"statement_type":"assignment"}',
      'STATEMENT:f.h:1 4:8-4:15 {"statement_type":"expression"}',
    ]);
    expect(reaching(file)).toEqual(
      [
        'PARAM:f.h.x -> CALL:f.h:0 variable=x',
        'PARAM:f.h.x -> STATEMENT:f.h:0 variable=x',
        'PARAM:f.h.x -> STATEMENT:f.h:1 variable=x',
        'STATEMENT:f.h:0 -> CALL:f.h:0 variable=y',
        'STATEMENT:f.h:0 -> STATEMENT:f.h:1 variable=y',
      ].toSorted(),
    );
  });

  it("S4b: no REACHING_DEF crosses the closure boundary from f's parameter or binding into h", async () => {
    const file = await extract(
      lines(
        'def f(a):',
        '    b = 1',
        '    def h():',
        '        k(a, b)',
        '        return a',
        '    return h',
      ),
    );
    expect(scopeNodes(file, 'f.h')).toEqual([
      'METHOD_RETURN:f.h 3:4-5:16 {}',
      'RETURN:f.h:0 5:8-5:16 {}',
      'STATEMENT:f.h:0 4:8-4:15 {"statement_type":"expression"}',
    ]);
    expect(reaching(file)).toEqual(['STATEMENT:f:1 -> RETURN:f:0 variable=h']);
  });

  it('S4c: a name declared nonlocal in h has no def; own PARAM y still reaches', async () => {
    const file = await extract(
      lines(
        'def f():',
        '    x = 1',
        '    def h(y):',
        '        nonlocal x',
        '        x = y',
        '        k(x, y)',
      ),
    );
    expect(scopeNodes(file, 'f.h')).toEqual([
      'METHOD_RETURN:f.h 3:4-6:15 {}',
      'STATEMENT:f.h:0 4:8-4:18 {"statement_type":"nonlocal"}',
      'STATEMENT:f.h:1 5:8-5:13 {"statement_type":"assignment"}',
      'STATEMENT:f.h:2 6:8-6:15 {"statement_type":"expression"}',
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:f.h.y -> CALL:f.h:0 variable=y',
      'PARAM:f.h.y -> STATEMENT:f.h:1 variable=y',
      'PARAM:f.h.y -> STATEMENT:f.h:2 variable=y',
    ]);
  });

  it('S4c (global): a name declared global in h has no def; own PARAM y still reaches', async () => {
    const file = await extract(
      lines(
        'x = 1',
        'def f():',
        '    def h(y):',
        '        global x',
        '        x = y',
        '        k(x, y)',
      ),
    );
    expect(scopeNodes(file, 'f.h')).toEqual([
      'METHOD_RETURN:f.h 3:4-6:15 {}',
      'STATEMENT:f.h:0 4:8-4:16 {"statement_type":"global"}',
      'STATEMENT:f.h:1 5:8-5:13 {"statement_type":"assignment"}',
      'STATEMENT:f.h:2 6:8-6:15 {"statement_type":"expression"}',
    ]);
    expect(reaching(file)).toEqual([
      'PARAM:f.h.y -> CALL:f.h:0 variable=y',
      'PARAM:f.h.y -> STATEMENT:f.h:1 variable=y',
      'PARAM:f.h.y -> STATEMENT:f.h:2 variable=y',
    ]);
  });

  it('S4c (deeper nonlocal): a name a deeper def declares nonlocal and binds has no def in h', async () => {
    const file = await extract(
      lines(
        'def f():',
        '    def h(y):',
        '        p = y',
        '        def d():',
        '            nonlocal p',
        '            p = 2',
        '        k(p, y)',
      ),
    );
    expect(reaching(file)).toEqual([
      'PARAM:f.h.y -> CALL:f.h:0 variable=y',
      'PARAM:f.h.y -> STATEMENT:f.h:0 variable=y',
      'PARAM:f.h.y -> STATEMENT:f.h:2 variable=y',
    ]);
  });

  it('S4d: PARAM:f.h.x -> CALL:f.h:0 is written exactly once (sparse edge replaced, never doubled)', async () => {
    const file = await extract(lines('def f():', '    def h(x):', '        k(x)'));
    const all = reaching(file);
    expect(all.filter((row) => row === 'PARAM:f.h.x -> CALL:f.h:0 variable=x')).toHaveLength(1);
    expect(all).toEqual([
      'PARAM:f.h.x -> CALL:f.h:0 variable=x',
      'PARAM:f.h.x -> STATEMENT:f.h:0 variable=x',
    ]);
  });

  it('S4e: a module-level MEMBER passed bare into a nested call keeps its sparse REACHING_DEF edge', async () => {
    // Round two (review): f also passes M bare, so a nested walk that reuses or re-flushes f's held
    // edges shows as a second copy of f's MEMBER edge.
    const file = await extract(
      lines('M = 1', 'def f():', '    k(M)', '    def h(x):', '        k(M, x)'),
    );
    expect(reaching(file)).toEqual([
      'MEMBER:M -> CALL:f.h:0 variable=M',
      'MEMBER:M -> CALL:f:0 variable=M',
      'PARAM:f.h.x -> CALL:f.h:0 variable=x',
      'PARAM:f.h.x -> STATEMENT:f.h:0 variable=x',
    ]);
  });

  it('S4f: an unreachable call in a nested def gets no PARAM REACHING_DEF (sparse edge dropped)', async () => {
    const file = await extract(
      lines('def f():', '    def h(x):', '        return', '        k(x)'),
    );
    expect(scopeNodes(file, 'f.h')).toEqual([
      'METHOD_RETURN:f.h 2:4-4:12 {}',
      'RETURN:f.h:0 3:8-3:14 {}',
      'STATEMENT:f.h:0 4:8-4:12 {"statement_type":"expression"}',
    ]);
    expect(scopeEdges(file, 'f.h')).toEqual(
      [
        'CONTAINS METHOD:f.h -> METHOD_RETURN:f.h',
        'CONTAINS METHOD:f.h -> RETURN:f.h:0',
        'CONTAINS METHOD:f.h -> STATEMENT:f.h:0',
        'CFG METHOD:f.h -> RETURN:f.h:0 next',
        'CFG RETURN:f.h:0 -> METHOD_RETURN:f.h next',
        'CFG STATEMENT:f.h:0 -> METHOD_RETURN:f.h next',
        'HAS_CALL STATEMENT:f.h:0 -> CALL:f.h:0',
      ].toSorted(),
    );
    expect(reaching(file)).toEqual([]);
  });

  it('S4g: a body import in a nested def is a tier statement and reaches its readers', async () => {
    const file = await extract(
      lines('def f():', '    def h():', '        import os', '        k(os)'),
    );
    expect(scopeNodes(file, 'f.h')).toEqual([
      'METHOD_RETURN:f.h 2:4-4:13 {}',
      'STATEMENT:f.h:0 4:8-4:13 {"statement_type":"expression"}',
    ]);
    expect(scopeEdges(file, 'f.h')).toEqual(
      [
        'CONTAINS METHOD:f.h -> IMPORT:f.h:0',
        'CONTAINS METHOD:f.h -> METHOD_RETURN:f.h',
        'CONTAINS METHOD:f.h -> STATEMENT:f.h:0',
        'CFG METHOD:f.h -> IMPORT:f.h:0 next',
        'CFG IMPORT:f.h:0 -> STATEMENT:f.h:0 next',
        'CFG STATEMENT:f.h:0 -> METHOD_RETURN:f.h next',
        'HAS_CALL STATEMENT:f.h:0 -> CALL:f.h:0',
      ].toSorted(),
    );
    expect(reaching(file)).toEqual([
      'IMPORT:f.h:0 -> CALL:f.h:0 variable=os',
      'IMPORT:f.h:0 -> STATEMENT:f.h:0 variable=os',
    ]);
  });

  // Round two (review): only a bare identifier argument is a call argument (python-flow.ts
  // callArgNames); an attribute reads its object, so x reaches the statement and not the CALL.
  it('S4h: an attribute argument reaches the statement, never the CALL', async () => {
    const file = await extract(lines('def f():', '    def h(x):', '        k(x.a)'));
    expect(scopeReaching(file, 'f.h')).toEqual(['PARAM:f.h.x -> STATEMENT:f.h:0 variable=x']);
  });

  // Post-implementation (controller decision 404, after the implementation commit): a nested
  // region's sparse rule is the top-level names-hook rule (L4b.2), so a body import or a for target
  // shadows a module-level MEMBER of the same name, tiers on or off (reaching-def.test.ts's
  // top-level cases: 'tiers on, a for target' and the cfg-false MEMBER table). Was: python.ts
  // localBindings' shadow rule counted only `x = ...`, so MEMBER:os / MEMBER:M reached the call.
  it('S4i: a body import shadows a module-level MEMBER of its name (decision 404)', async () => {
    const source = lines(
      'os = None',
      'def f():',
      '    def h():',
      '        import os',
      '        k(os)',
    );
    const file = await extract(source);
    expect(reaching(file)).toEqual([
      'IMPORT:f.h:0 -> CALL:f.h:0 variable=os',
      'IMPORT:f.h:0 -> STATEMENT:f.h:0 variable=os',
    ]);
    const off = await extract(source, 'm.py', { cfg: false });
    expect(reaching(off)).toEqual([]);
  });

  it('S4j: a for target shadows a module-level MEMBER of its name (decision 404)', async () => {
    const source = lines(
      'M = 1',
      'def f():',
      '    def h(xs):',
      '        for M in xs:',
      '            k(M)',
    );
    const file = await extract(source);
    expect(reaching(file)).toEqual([
      'CONTROL_STRUCTURE:f.h:0 -> CALL:f.h:0 variable=M',
      'CONTROL_STRUCTURE:f.h:0 -> STATEMENT:f.h:0 variable=M',
      'PARAM:f.h.xs -> CONTROL_STRUCTURE:f.h:0 variable=xs',
    ]);
    const off = await extract(source, 'm.py', { cfg: false });
    expect(reaching(off)).toEqual([]);
  });

  it('S5a: a damaged nested body gets no tier (nor does enclosing f) and keeps its sparse PARAM edge once', async () => {
    const file = await extract(lines('def f():', '    def h(x):', '        k(x)', '        y = )'));
    expect([nodes(file), edges(file)]).toEqual([[], []]);
    expect(reaching(file)).toEqual(['PARAM:f.h.x -> CALL:f.h:0 variable=x']);
  });

  it('S5a (clean sibling): damage in bad refuses bad and f, while a clean sibling ok still gets its tier', async () => {
    const file = await extract(
      lines(
        'def f():',
        '    def bad(x):',
        '        k(x)',
        '        y = )',
        '    def ok(z):',
        '        return z',
      ),
    );
    expect(nodes(file)).toEqual(['METHOD_RETURN:f.ok 5:4-6:16 {}', 'RETURN:f.ok:0 6:8-6:16 {}']);
    expect(reaching(file)).toEqual([
      'PARAM:f.bad.x -> CALL:f.bad:0 variable=x',
      'PARAM:f.ok.z -> RETURN:f.ok:0 variable=z',
    ]);
  });

  it('S5b: tiers.cfg false writes no tier anywhere and keeps the nested sparse PARAM edge once', async () => {
    const off = await extract(
      lines('def f(a):', '    g(a)', '    def h(x):', '        k(x)'),
      'm.py',
      {
        cfg: false,
      },
    );
    expect([nodes(off), edges(off)]).toEqual([[], []]);
    expect(reaching(off)).toEqual([
      'PARAM:f.a -> CALL:f:0 variable=a',
      'PARAM:f.h.x -> CALL:f.h:0 variable=x',
    ]);
  });

  it.each(['m.ts', 'm.tsx'] as const)(
    'S6 (%s): TypeScript/TSX keeps nested sparse PARAM edge once alongside its tier',
    async (path) => {
      const on = await extract(S6_TS, path);
      const off = await extract(S6_TS, path, { cfg: false });
      expect(nodes(on)).toEqual(
        [
          'METHOD_RETURN:f 1:0-6:1 {}',
          'METHOD_RETURN:f.h 2:2-4:3 {}',
          'STATEMENT:f:0 5:2-5:7 {"statement_type":"expression"}',
          'STATEMENT:f.h:0 3:4-3:9 {"statement_type":"expression"}',
        ].toSorted(),
      );
      expect(reaching(on)).toEqual(['PARAM:f.h.x -> CALL:f.h:0 variable=x']);
      expect(reaching(off)).toEqual(['PARAM:f.h.x -> CALL:f.h:0 variable=x']);
    },
  );

  it('S6 (m.js): JavaScript keeps its sparse edges beside its tier', async () => {
    // Decision 444 (sprint 11D) reverses the unwalked body: h's body is a nested region (TypeScript's
    // answer for the same source), its call k(x) a CALL with a sparse edge from its own PARAM x. Loop
    // 13 decision 589: f and f.h each have the statement tier now (it was none), by hand from S6_JS. The
    // sparse edges stay: like TypeScript, JavaScript has no flow reader to replace them.
    const js = await extract(S6_JS, 'm.js');
    expect(nodes(js)).toEqual(
      [
        'METHOD_RETURN:f 1:0-6:1 {}',
        'METHOD_RETURN:f.h 2:2-4:3 {}',
        'STATEMENT:f:0 5:2-5:7 {"statement_type":"expression"}',
        'STATEMENT:f.h:0 3:4-3:9 {"statement_type":"expression"}',
      ].toSorted(),
    );
    expect(edges(js)).toEqual(
      ['f', 'f.h']
        .flatMap((m) => [
          `CFG METHOD:${m} -> STATEMENT:${m}:0 next`,
          `CFG STATEMENT:${m}:0 -> METHOD_RETURN:${m} next`,
          `CONTAINS METHOD:${m} -> METHOD_RETURN:${m}`,
          `CONTAINS METHOD:${m} -> STATEMENT:${m}:0`,
          `HAS_CALL STATEMENT:${m}:0 -> CALL:${m}:0`,
        ])
        .toSorted(),
    );
    expect(callsAndImports(js)).toEqual(['CALL:f:0 5:2-5:6', 'CALL:f.h:0 3:4-3:8']);
    expect(reaching(js)).toEqual([
      'PARAM:f.a -> CALL:f:0 variable=a',
      'PARAM:f.h.x -> CALL:f.h:0 variable=x',
    ]);
  });
});
