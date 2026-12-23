// The TypeScript and TSX statement tier through the Extractor (L6.2b, U11.5, BMO-159 phase 5; controller
// decisions 326 and 326d): registry.ts serves typescript-statements.ts for both grammars, so each walked
// METHOD gets its tier. Expected values are written by hand from emit.ts's contract (ids, ranges,
// properties, element order aside), the reader's (typescript-statements.ts: statement kinds, no tier) and
// build.ts's shape model (CFG kinds); never from running code. The reader's own cases are
// typescript-statements.test.ts's; tools/ts-tier-oracle.mjs checks whole workspaces.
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

const M = 'file:m.ts';

describe('a TypeScript METHOD gets the statement tier (L6.2b)', () => {
  it('a call statement and a return: nodes, CONTAINS, HAS_CALL and CFG as the contract writes them', async () => {
    const file = await extract('function f(a: number) {\n  g(a);\n  return a;\n}\n');
    // METHOD_RETURN takes the METHOD's range; each statement its own node's (the `;` included).
    expect(tierNodes(file)).toEqual([
      `${M}:METHOD_RETURN:f 1:0-4:1 {}`,
      `${M}:RETURN:f:0 3:2-3:11 {}`,
      `${M}:STATEMENT:f:0 2:2-2:7 {"statement_type":"expression"}`,
    ]);
    // No exception edge: nothing is in a try, and a raise out of the METHOD is no CFG edge. No CDG:
    // nothing branches.
    expect(tierEdges(file)).toEqual(
      [
        `CFG ${M}:METHOD:f -> ${M}:STATEMENT:f:0 next`,
        `CFG ${M}:RETURN:f:0 -> ${M}:METHOD_RETURN:f next`,
        `CFG ${M}:STATEMENT:f:0 -> ${M}:RETURN:f:0 next`,
        `CONTAINS ${M}:METHOD:f -> ${M}:METHOD_RETURN:f`,
        `CONTAINS ${M}:METHOD:f -> ${M}:RETURN:f:0`,
        `CONTAINS ${M}:METHOD:f -> ${M}:STATEMENT:f:0`,
        `HAS_CALL ${M}:STATEMENT:f:0 -> ${M}:CALL:f:0`,
      ].toSorted(),
    );
  });

  it('a TSX METHOD too: a JSX return holds no call', async () => {
    const file = await extract('export function View() {\n  return <div>hi</div>;\n}\n', 'v.tsx');
    expect(tierNodes(file)).toEqual([
      'file:v.tsx:METHOD_RETURN:View 1:0-3:1 {}',
      'file:v.tsx:RETURN:View:0 2:2-2:23 {}',
    ]);
    expect(tierEdges(file)).toEqual([
      'CFG file:v.tsx:METHOD:View -> file:v.tsx:RETURN:View:0 next',
      'CFG file:v.tsx:RETURN:View:0 -> file:v.tsx:METHOD_RETURN:View next',
      'CONTAINS file:v.tsx:METHOD:View -> file:v.tsx:METHOD_RETURN:View',
      'CONTAINS file:v.tsx:METHOD:View -> file:v.tsx:RETURN:View:0',
    ]);
  });

  it('an if: its branches, the CDG of the statement it guards, and the exception edge into a catch', async () => {
    // 2: try (TRY); 3: if (CONTROL_STRUCTURE IF, its condition raises); 4: h(); 6: catch (CATCH, an
    // identifier binding: it does not raise); 7: return 0; then the METHOD_RETURN.
    const file = await extract(
      'function k(x: number) {\n  try {\n    if (x) {\n      h();\n    }\n  } catch (e) {\n    return 0;\n  }\n}\n',
    );
    expect(tierNodes(file)).toEqual([
      `${M}:CONTROL_STRUCTURE:k:0 2:2-8:3 {"control_structure_type":"TRY"}`,
      `${M}:CONTROL_STRUCTURE:k:1 3:4-5:5 {"control_structure_type":"IF"}`,
      `${M}:CONTROL_STRUCTURE:k:2 6:4-8:3 {"control_structure_type":"CATCH"}`,
      `${M}:METHOD_RETURN:k 1:0-9:1 {}`,
      `${M}:RETURN:k:0 7:4-7:13 {}`,
      `${M}:STATEMENT:k:0 4:6-4:10 {"statement_type":"expression"}`,
    ]);
    const cs = (n: number) => `${M}:CONTROL_STRUCTURE:k:${String(n)}`;
    expect(tierEdges(file).filter((e) => e.startsWith('CFG') || e.startsWith('CDG'))).toEqual(
      [
        `CFG ${M}:METHOD:k -> ${cs(0)} next`,
        `CFG ${cs(0)} -> ${cs(1)} next`,
        `CFG ${cs(1)} -> ${M}:STATEMENT:k:0 true`,
        `CFG ${cs(1)} -> ${M}:METHOD_RETURN:k false`,
        `CFG ${cs(1)} -> ${cs(2)} exception`,
        `CFG ${M}:STATEMENT:k:0 -> ${M}:METHOD_RETURN:k next`,
        `CFG ${M}:STATEMENT:k:0 -> ${cs(2)} exception`,
        `CFG ${cs(2)} -> ${M}:RETURN:k:0 true`,
        `CFG ${M}:RETURN:k:0 -> ${M}:METHOD_RETURN:k next`,
        // Post-dominance frontier: the if (true, false, exception) decides h();, the catch and the
        // catch's return; h(); (next, exception) decides the catch and its return. The catch has one
        // successor, so it decides nothing; the try's one successor too.
        `CDG ${cs(1)} -> ${M}:STATEMENT:k:0`,
        `CDG ${cs(1)} -> ${cs(2)}`,
        `CDG ${cs(1)} -> ${M}:RETURN:k:0`,
        `CDG ${M}:STATEMENT:k:0 -> ${cs(2)}`,
        `CDG ${M}:STATEMENT:k:0 -> ${M}:RETURN:k:0`,
      ].toSorted(),
    );
  });

  it('an arrow bound to a const with an expression body: its body is one RETURN', async () => {
    const file = await extract('const d = (n: number) => n * 2;\n');
    const method = file.nodes.find((n) => n.id === `${M}:METHOD:d`);
    if (method === undefined) throw new Error('no METHOD d');
    expect(tierNodes(file)).toEqual([
      `${M}:METHOD_RETURN:d ${formatRange(method.range)} {}`,
      `${M}:RETURN:d:0 1:25-1:30 {}`,
    ]);
    expect(tierEdges(file).filter((e) => e.startsWith('CFG'))).toEqual([
      `CFG ${M}:METHOD:d -> ${M}:RETURN:d:0 next`,
      `CFG ${M}:RETURN:d:0 -> ${M}:METHOD_RETURN:d next`,
    ]);
  });

  // Decision 396 (BMO-228, amending decision 326): methodsWithTier was [METHOD:outer] alone; nested TS METHODs now get their own tier.
  it('a nested METHOD has its own tier (decision 396); the statement holding it still records it as a closure', async () => {
    const file = await extract(
      'function outer() {\n  const inner = () => 1;\n  return inner();\n}\n',
    );
    expect(methodsWithTier(file)).toEqual([`${M}:METHOD:outer`, `${M}:METHOD:outer.inner`]);
    const statement = file.nodes.find((n) => n.id === `${M}:STATEMENT:outer:0`);
    expect([statement?.properties, statement && formatRange(statement.range)]).toEqual([
      { statement_type: 'variable', closures: ['2:16-2:23'] },
      '2:2-2:24',
    ]);
    const call = file.nodes.find((n) => n.label === 'CALL' && formatRange(n.range) === '3:9-3:16');
    expect(tierEdges(file).filter((e) => e.startsWith('HAS_CALL'))).toEqual([
      `HAS_CALL ${M}:RETURN:outer:0 -> ${call?.id ?? 'no CALL inner()'}`,
    ]);
  });
});

// BMO-175 (decision 345): HAS_CALL reaches the awaited generic call's CALL and each CALL of a chain on
// it, by range: the statement tier and Pass B walk the same nodes. Ranges are tsc 5.9.3's: the await's
// CALL is the whole await expression, a call inside the chain starts at its callee.
describe('BMO-175: HAS_CALL to the awaited generic call and a chain on it (decision 345)', () => {
  it('a statement holding a chain: HAS_CALL to both CALLs; a return of the awaited call: HAS_CALL to it', async () => {
    const file = await extract(
      'async function f(a: any) {\n  await g<Row>(a).then(a);\n  return await h<Row>(a).data;\n}\n',
    );
    const at = (range: string): string =>
      file.nodes.find((n) => n.label === 'CALL' && formatRange(n.range) === range)?.id ??
      `no CALL at ${range}`;
    expect(tierEdges(file).filter((e) => e.startsWith('HAS_CALL'))).toEqual(
      [
        `HAS_CALL ${M}:RETURN:f:0 -> ${at('3:15-3:24')}`,
        `HAS_CALL ${M}:STATEMENT:f:0 -> ${at('2:2-2:25')}`,
        `HAS_CALL ${M}:STATEMENT:f:0 -> ${at('2:8-2:17')}`,
      ].toSorted(),
    );
  });
});

// BMO-221 (decisions 366, 367, 376): a non-literal dynamic import() is a CALL, so its statement has
// HAS_CALL to it; a literal import() is an IMPORT (no CALL), while a call in its options argument is.
describe('BMO-221: HAS_CALL for dynamic import()', () => {
  it('non-literal await import(p) gets HAS_CALL as CALL f:0 before g f:1; literal import() gives only k in { with: k() }', async () => {
    const file = await extract(
      [
        'async function f(p: string) {',
        '  await import(p);',
        '  g();',
        '}',
        'function h() {',
        "  import('./b', { with: k() });",
        '}',
        '',
      ].join('\n'),
    );
    expect(
      file.nodes
        .filter((n) => n.label === 'CALL')
        .map((n) => [
          n.id,
          n.properties['callee_name'],
          n.properties['kind'],
          formatRange(n.range),
        ]),
    ).toStrictEqual([
      [`${M}:CALL:f:0`, 'import', 'await', '2:2-2:17'],
      [`${M}:CALL:f:1`, 'g', 'call', '3:2-3:5'],
      [`${M}:CALL:h:0`, 'k', 'call', '6:24-6:27'],
    ]);
    expect(tierEdges(file).filter((e) => e.startsWith('HAS_CALL'))).toEqual([
      `HAS_CALL ${M}:STATEMENT:f:0 -> ${M}:CALL:f:0`,
      `HAS_CALL ${M}:STATEMENT:f:1 -> ${M}:CALL:f:1`,
      `HAS_CALL ${M}:STATEMENT:h:0 -> ${M}:CALL:h:0`,
    ]);
  });
});

describe('no tier (decision 326)', () => {
  it.each([
    ['a parse error in the body', 'function bad() {\n  const = 1;\n}\n'],
    ['a with statement', 'function bad(o: any) {\n  with (o) {\n    p();\n  }\n}\n'],
    ['a using declaration', 'function bad() {\n  using r = open();\n}\n'],
  ])('%s: that METHOD has none, its neighbour keeps its own', async (_title, bad) => {
    const file = await extract(`${bad}function good() {\n  return 1;\n}\n`);
    expect(methodsWithTier(file)).toEqual([`${M}:METHOD:good`]);
  });

  it('tiers.cfg false: no tier element; with it on, the file is the same plus its tier, REACHING_DEF unchanged', async () => {
    const source = 'export function f(a: number) {\n  g(a);\n  const b = a;\n  return g(b);\n}\n';
    const off = await extract(source, 'm.ts', { cfg: false });
    const on = await extract(source);
    expect([tierNodes(off), tierEdges(off)]).toEqual([[], []]);
    expect(tierless(on)).toEqual(tierless(off));
    expect(methodsWithTier(on)).toEqual([`${M}:METHOD:f`]);
  });
});
