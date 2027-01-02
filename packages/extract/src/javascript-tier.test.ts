// The JavaScript statement tier through the Extractor (loop 13 decision 589, sprint 13N): registry.ts serves
// typescript-statements.ts's `javascriptStatements` for javascript, so each walked METHOD gets the tier
// TypeScript gives the same source. That is javascript-nested.test.ts's twin check; here are the tier as
// the contract writes it, once per extension, and what is JavaScript's alone: `require('m');` (an IMPORT
// is the statement), `using`, `with`, and `a < b, c > (d)`, which is two comparisons and never a generic
// call. Expected values are written by hand from emit.ts's contract, build.ts's shape model and ECMA-262;
// never from running code. tools/ts-tier-oracle.mjs --javascript checks whole workspaces.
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
  path = 'm.js',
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

/** Each tier node as `LABEL id range` and its properties, sorted. */
const tierNodes = (file: ExtractedFile): string[] =>
  file.nodes
    .filter((n) => TIER_LABELS.has(n.label))
    .map((n) => `${n.id} ${formatRange(n.range)} ${JSON.stringify(n.properties)}`)
    .toSorted();
/** Each tier edge as `TYPE from -> to` and its kind when it has one, sorted. */
const tierEdges = (file: ExtractedFile): string[] =>
  file.edges
    .filter((e) => TIER_EDGES.has(e.type))
    .map((e) => {
      const kind = e.properties['kind'];
      return `${e.type} ${e.from.key} -> ${e.to.key}${typeof kind === 'string' ? ` ${kind}` : ''}`;
    })
    .toSorted();
const methodsWithTier = (file: ExtractedFile): string[] =>
  [...new Set(file.edges.filter((e) => e.type === 'CONTAINS').map((e) => e.from.key))].toSorted();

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

/** The file less its tier: every other node and edge, in order. */
const tierless = (file: ExtractedFile) => ({
  nodes: file.nodes.filter((n) => !TIER_LABELS.has(n.label)).map(untiered),
  edges: file.edges.filter((e) => !TIER_EDGES.has(e.type)),
});

const M = 'file:m.js';
const cs = (n: number): string => `${M}:CONTROL_STRUCTURE:f:${String(n)}`;
const st = (n: number): string => `${M}:STATEMENT:f:${String(n)}`;
const hasCalls = (file: ExtractedFile): string[] =>
  tierEdges(file).filter((e) => e.startsWith('HAS_CALL'));

describe('a JavaScript METHOD gets the statement tier (loop 13 decision 589)', () => {
  it.each([['js'], ['mjs'], ['cjs'], ['jsx']])('a .%s file', async (extension) => {
    const file = await extract('function f(a) {\n  g(a);\n  return a;\n}\n', `m.${extension}`);
    const m = `file:m.${extension}`;
    expect(tierNodes(file)).toEqual([
      `${m}:METHOD_RETURN:f 1:0-4:1 {}`,
      `${m}:RETURN:f:0 3:2-3:11 {}`,
      `${m}:STATEMENT:f:0 2:2-2:7 {"statement_type":"expression"}`,
    ]);
    expect(tierEdges(file)).toEqual(
      [
        `CFG ${m}:METHOD:f -> ${m}:STATEMENT:f:0 next`,
        `CFG ${m}:RETURN:f:0 -> ${m}:METHOD_RETURN:f next`,
        `CFG ${m}:STATEMENT:f:0 -> ${m}:RETURN:f:0 next`,
        `CONTAINS ${m}:METHOD:f -> ${m}:METHOD_RETURN:f`,
        `CONTAINS ${m}:METHOD:f -> ${m}:RETURN:f:0`,
        `CONTAINS ${m}:METHOD:f -> ${m}:STATEMENT:f:0`,
        `HAS_CALL ${m}:STATEMENT:f:0 -> ${m}:CALL:f:0`,
      ].toSorted(),
    );
  });

  it('a callback has its own tier, and the statement holding it records it as a closure', async () => {
    const file = await extract('function f(xs) {\n  xs.forEach((x) => {\n    one(x);\n  });\n}\n');
    expect(methodsWithTier(file)).toEqual([`${M}:METHOD:f`, `${M}:METHOD:f.forEach()`]);
    expect(tierNodes(file).filter((n) => n.includes(':STATEMENT:'))).toEqual([
      `${M}:STATEMENT:f.forEach():0 3:4-3:11 {"statement_type":"expression"}`,
      `${st(0)} 2:2-4:5 {"statement_type":"expression","closures":["2:13-4:3"]}`,
    ]);
    expect(hasCalls(file)).toEqual([
      `HAS_CALL ${M}:STATEMENT:f.forEach():0 -> ${M}:CALL:f.forEach():0`,
      `HAS_CALL ${st(0)} -> ${M}:CALL:f:0`,
    ]);
  });

  it('module-level code has none: it is no METHOD', async () => {
    const file = await extract("if (a) {\n  b();\n}\nrequire('./m');\n");
    expect([tierNodes(file), tierEdges(file)]).toEqual([[], []]);
  });

  it('tiers.cfg false: no tier element; with it on, the file is the same plus its tier', async () => {
    const source = 'export function f(a) {\n  g(a);\n  const b = a;\n  return g(b);\n}\n';
    const off = await extract(source, 'm.js', { cfg: false });
    const on = await extract(source);
    expect([tierNodes(off), tierEdges(off)]).toEqual([[], []]);
    expect(tierless(on)).toEqual(tierless(off));
    expect(methodsWithTier(on)).toEqual([`${M}:METHOD:f`]);
  });
});

describe('require() in a function body', () => {
  // `require('./a');` alone is F3: Pass B reads the whole statement as an IMPORT and its require() as no
  // CALL, so the IMPORT is the statement's node, as Python's import statement is. Loading runs the module,
  // so it may raise. `const b = require('./b')` in a function is a declaration, and its value the IMPORT.
  it("a bare `require('m');` is its IMPORT, which may raise; a declared one is a statement that holds it", async () => {
    const file = await extract(
      "function f() {\n  try {\n    require('./a');\n  } catch {\n    return 0;\n  }\n  const b = require('./b');\n}\n",
    );
    const imports = file.nodes.filter((n) => n.label === 'IMPORT');
    expect(imports.map((n) => formatRange(n.range))).toEqual(['3:4-3:19', '7:12-7:26']);
    const load = imports[0]?.id ?? 'no IMPORT';
    expect(tierNodes(file)).toEqual([
      `${cs(0)} 2:2-6:3 {"control_structure_type":"TRY"}`,
      `${cs(1)} 4:4-6:3 {"control_structure_type":"CATCH"}`,
      `${M}:METHOD_RETURN:f 1:0-8:1 {}`,
      `${M}:RETURN:f:0 5:4-5:13 {}`,
      `${st(0)} 7:2-7:27 {"statement_type":"variable"}`,
    ]);
    const method = `${M}:METHOD:f`;
    expect(tierEdges(file)).toEqual(
      [
        ...[cs(0), cs(1), load, `${M}:RETURN:f:0`, st(0), `${M}:METHOD_RETURN:f`].map(
          (to) => `CONTAINS ${method} -> ${to}`,
        ),
        `CFG ${method} -> ${cs(0)} next`,
        `CFG ${cs(0)} -> ${load} next`,
        `CFG ${load} -> ${st(0)} next`,
        `CFG ${load} -> ${cs(1)} exception`,
        `CFG ${cs(1)} -> ${M}:RETURN:f:0 true`,
        `CFG ${M}:RETURN:f:0 -> ${M}:METHOD_RETURN:f next`,
        `CFG ${st(0)} -> ${M}:METHOD_RETURN:f next`,
        // The import's two ways out decide everything after it: the declaration, the catch, its return.
        `CDG ${load} -> ${st(0)}`,
        `CDG ${load} -> ${cs(1)}`,
        `CDG ${load} -> ${M}:RETURN:f:0`,
      ].toSorted(),
    );
  });

  it('a declared one may raise too, as any call may', async () => {
    const file = await extract(
      "function f() {\n  try {\n    const b = require('./b');\n  } catch {\n    return 0;\n  }\n}\n",
    );
    expect(tierEdges(file).filter((edge) => edge.endsWith(' exception'))).toEqual([
      `CFG ${st(0)} -> ${cs(1)} exception`,
    ]);
  });

  // The file decides whether `require` is Node's, not the statement: in an ES module, or where the file
  // binds the name, Pass B gives a CALL, and the statement holds it.
  it.each([
    ['in an ES module', "import './x.js';\nfunction f() {\n  require('./a');\n}\n", '3:2-3:17'],
    [
      'where a parameter is named require',
      "function f(require) {\n  require('./a');\n}\n",
      '2:2-2:17',
    ],
  ])('%s it is an expression statement with a CALL', async (_title, source, range) => {
    const file = await extract(source);
    expect(tierNodes(file).filter((n) => n.includes(':STATEMENT:'))).toEqual([
      `${st(0)} ${range} {"statement_type":"expression"}`,
    ]);
    expect(hasCalls(file)).toEqual([`HAS_CALL ${st(0)} -> ${M}:CALL:f:0`]);
    expect(
      tierEdges(file).filter((e) => e.startsWith('CONTAINS') && e.includes(':IMPORT:')),
    ).toEqual([]);
  });
});

describe('the other IMPORTs in a function body', () => {
  // javascript.ts's REQUIRE NAMES (b): a module-level const made by a named import of createRequire is a
  // require in an ES module too, so F3 holds there. f's only statement is the IMPORT.
  it("an ES module's `require` made by createRequire: `require('m');` is its IMPORT", async () => {
    const file = await extract(
      "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nfunction f() {\n  require('./a');\n}\n",
      'm.mjs',
    );
    const m = 'file:m.mjs';
    const load = file.nodes.filter(
      (n) => n.label === 'IMPORT' && formatRange(n.range) === '4:2-4:17',
    );
    expect(load).toHaveLength(1);
    const id = load[0]?.id ?? 'no IMPORT';
    expect(tierNodes(file)).toEqual([`${m}:METHOD_RETURN:f 3:0-5:1 {}`]);
    expect(tierEdges(file)).toEqual(
      [
        `CFG ${m}:METHOD:f -> ${id} next`,
        `CFG ${id} -> ${m}:METHOD_RETURN:f next`,
        `CONTAINS ${m}:METHOD:f -> ${id}`,
        `CONTAINS ${m}:METHOD:f -> ${m}:METHOD_RETURN:f`,
      ].toSorted(),
    );
  });

  // BMO-221: a literal dynamic import() is an IMPORT that sits inside a statement, as in TypeScript; it is
  // the import() alone (2:2-2:15), and the statement around it (through its `;`) is what runs.
  it("`import('m');` is an expression statement that holds no CALL; its IMPORT is no tier node", async () => {
    const file = await extract("function f() {\n  import('./a');\n}\n");
    expect(file.nodes.filter((n) => n.label === 'IMPORT').map((n) => formatRange(n.range))).toEqual(
      ['2:2-2:15'],
    );
    expect(tierNodes(file)).toEqual([
      `${M}:METHOD_RETURN:f 1:0-3:1 {}`,
      `${st(0)} 2:2-2:16 {"statement_type":"expression"}`,
    ]);
    expect(tierEdges(file)).toEqual(
      [
        `CFG ${M}:METHOD:f -> ${st(0)} next`,
        `CFG ${st(0)} -> ${M}:METHOD_RETURN:f next`,
        `CONTAINS ${M}:METHOD:f -> ${st(0)}`,
        `CONTAINS ${M}:METHOD:f -> ${M}:METHOD_RETURN:f`,
      ].toSorted(),
    );
  });
});

describe('no tier in JavaScript: the same bodies TypeScript refuses, and a loop that disposes', () => {
  // `using` calls the value's dispose method where the block ends or the pass does, a call at no
  // statement: a tier without it would miss a call and a raise. The function is counted no-tier instead.
  it.each([
    ['a parse error in the body', 'function bad() {\n  const = 1;\n}\n'],
    ['a with statement', 'function bad(o) {\n  with (o) {\n    p();\n  }\n}\n'],
    ['using', 'function bad() {\n  using r = open();\n}\n'],
    ['await using', 'async function bad() {\n  await using r = open();\n}\n'],
    ['using in a block', 'function bad(a) {\n  if (a) {\n    using r = open();\n  }\n}\n'],
    [
      'using in a case',
      'function bad(a) {\n  switch (a) {\n    case 1:\n      using r = open();\n  }\n}\n',
    ],
    ['for (using of)', 'function bad(rs) {\n  for (using r of rs) use(r);\n}\n'],
    [
      'for (using of) with a comment',
      'function bad(rs) {\n  for (using /* c */ r of rs) use(r);\n}\n',
    ],
    ['for (await using of)', 'async function bad(rs) {\n  for (await using r of rs) use(r);\n}\n'],
    ['for await (using of)', 'async function bad(rs) {\n  for await (using r of rs) use(r);\n}\n'],
  ])('%s: that METHOD has none, its neighbour keeps its own', async (_title, bad) => {
    const file = await extract(`${bad}function good() {\n  return 1;\n}\n`);
    expect(methodsWithTier(file)).toEqual([`${M}:METHOD:good`]);
  });

  it.each([
    ['an arrow', 'const g = () => {\n    using r = open();\n  };'],
    ['a function declaration', 'function g() {\n    using r = open();\n  }'],
    ['a class method', 'class A {\n    m() {\n      using r = open();\n    }\n  }'],
    ['an object method', 'const o = {\n    m() {\n      using r = open();\n    },\n  };'],
  ])(
    'a using inside %s refuses that METHOD alone, not the function around it',
    async (_t, inner) => {
      const file = await extract(`function f() {\n  ${inner}\n  return 1;\n}\n`);
      expect(methodsWithTier(file)).toEqual([`${M}:METHOD:f`]);
    },
  );

  it("a function's own using leaves the function inside it its tier", async () => {
    const file = await extract(
      'function f() {\n  using r = open();\n  const g = () => {\n    return 1;\n  };\n  return g;\n}\n',
    );
    expect(methodsWithTier(file)).toEqual([`${M}:METHOD:f.g`]);
  });

  it.each([
    ['a variable named using', 'for (var using of rs) use(using);'],
    ['a pattern that binds using', 'for (const { using } of rs) use(using);'],
    ['a comment that says using', 'for (/* using */ const r of rs) use(r);'],
    ['a value named using', 'for (const r of using) use(r);'],
  ])('%s is an ordinary for-of', async (_title, loop) => {
    const file = await extract(`function f(rs) {\n  ${loop}\n}\n`);
    expect(tierNodes(file).filter((n) => n.includes(':CONTROL_STRUCTURE:'))).toEqual([
      `${cs(0)} 2:2-2:${String(2 + loop.length)} {"control_structure_type":"FOR","for_kind":"of"}`,
    ]);
  });
});

describe('what the javascript grammar reads its own way', () => {
  it('`a < b, c > (d)` is two comparisons: the call around them is the only one', async () => {
    const file = await extract('function f(a, b, c, d) {\n  return g(a < b, c > (d));\n}\n');
    expect(tierNodes(file)).toEqual([
      `${M}:METHOD_RETURN:f 1:0-3:1 {}`,
      `${M}:RETURN:f:0 2:2-2:27 {}`,
    ]);
    expect(hasCalls(file)).toEqual([`HAS_CALL ${M}:RETURN:f:0 -> ${M}:CALL:f:0`]);
    expect(file.nodes.filter((n) => n.label === 'CALL')).toHaveLength(1);
  });

  // typescript.ts reads an import() beside a `<` as a type argument (no CALL); JavaScript has none.
  it('`a < import(p)`: the import() is a CALL its return holds', async () => {
    const file = await extract('function f(a, p) {\n  return a < import(p);\n}\n');
    expect(file.nodes.filter((n) => n.label === 'CALL').map((n) => formatRange(n.range))).toEqual([
      '2:13-2:22',
    ]);
    expect(hasCalls(file)).toEqual([`HAS_CALL ${M}:RETURN:f:0 -> ${M}:CALL:f:0`]);
  });

  // Decision 326 Q4: a statement's closures are in source order, and the initialiser stands before `in`.
  it("a for-in's `var` initialiser holds its closures, before the object's", async () => {
    const file = await extract(
      'function f(o) {\n  for (var i = (() => 1) in g(() => o)) k(i);\n}\n',
    );
    const loop = file.nodes.find((n) => n.label === 'CONTROL_STRUCTURE');
    expect(loop?.properties['closures']).toEqual(['2:16-2:23', '2:30-2:37']);
  });

  // ECMA-262 Annex B.3.5: a sloppy `for (var i = e in o)` evaluates e once, before o.
  it("a for-in's `var` initialiser is the loop header's call", async () => {
    const file = await extract('function f(o) {\n  for (var i = first() in o) use(i);\n}\n');
    expect(
      file.nodes.filter((n) => n.label === 'CALL').map((n) => n.properties.callee_name),
    ).toEqual(['first', 'use']);
    expect(hasCalls(file)).toEqual([
      `HAS_CALL ${cs(0)} -> ${M}:CALL:f:0`,
      `HAS_CALL ${st(0)} -> ${M}:CALL:f:1`,
    ]);
  });
});
