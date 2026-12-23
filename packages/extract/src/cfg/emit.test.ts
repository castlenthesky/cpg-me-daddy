// The statement tier as the extractor writes it (CPG layers phase 2, L2c; ND-14, controller decisions
// 220, 231 and 235; BMO-159), on real trees (the pinned wasm grammar). Expected values come from the
// spec, never from running the code: emit.ts's contract, the L1 design note's id rule (decision 220 §3:
// per-label ordinals in the METHOD's scope, in source order of the headers, continuing across repeated
// METHODs; METHOD_RETURN from the METHOD's own parts), the CFG builder's rules (L2b, readings 3.1-3.6),
// HAS_CALL's meaning (decision 231: running the statement may evaluate the call; a lambda body and a
// generator expression's lazy parts have none) and the schema's endpoints. Rows are 0-based, columns
// UTF-16, counted by hand from the source.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type SourceRange, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { ElementBuilder } from '../builder';
import type {
  EdgeElement,
  ExtractedFile,
  ExtractOutcome,
  ExtractRequest,
  FileOwnedLabel,
  NodeElement,
  SyntaxNode,
} from '../contract';
import { elementDigest } from '../digest';
import { createExtractor } from '../extractor';
import { pythonStatements } from '../python';
import { emitMethodTier, nodeKey } from './emit';
import type { StatementHook } from './types';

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

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}
const PATH = wsPath('m.py');
const REV = 'e1'.repeat(32);

/** Parses `source` as m.py, hands its root to `use`, and releases the tree whatever happens. */
async function withRoot<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

const extractPy = (
  source: string,
  options: Pick<ExtractRequest, 'tiers' | 'budget'> = {},
): Promise<ExtractOutcome> =>
  withRoot(source, (root) =>
    createExtractor().extract({
      path: PATH,
      grammarId: 'python',
      root,
      revision_id: REV,
      lineCount: source.split('\n').length,
      ...options,
    }),
  );

async function extractOk(source: string, tiers?: ExtractRequest['tiers']): Promise<ExtractedFile> {
  const outcome = await extractPy(source, tiers === undefined ? {} : { tiers });
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.file;
}

/** `r1:c1-r2:c2`, 0-based, as a SourceRange. */
function range(text: string): SourceRange {
  const m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(text);
  if (m === null) throw new Error(`bad range ${text}`);
  return {
    startRow: Number(m[1]),
    startColumn: Number(m[2]),
    endRow: Number(m[3]),
    endColumn: Number(m[4]),
  };
}

const TIER_LABELS: ReadonlySet<string> = new Set([
  'STATEMENT',
  'CONTROL_STRUCTURE',
  'RETURN',
  'METHOD_RETURN',
]);
// The tier's edge types: CDG joins them in L3 (CPG layers phase 3).
const TIER_EDGES: ReadonlySet<string> = new Set(['CONTAINS', 'CFG', 'HAS_CALL', 'CDG']);

const short = (key: string) => key.replace('file:m.py:', '');
const tierNodes = (file: ExtractedFile) => file.nodes.filter((n) => n.tier === 'cfg');
const tierEdges = (file: ExtractedFile) => file.edges.filter((e) => TIER_EDGES.has(e.type));
/** `TYPE from -> to`, and the kind of a CFG edge. */
const edgeLine = (e: EdgeElement) =>
  `${e.type} ${short(e.from.key)} -> ${short(e.to.key)}${e.type === 'CFG' ? ` ${String(e.properties.kind)}` : ''}`;

/** A statement-tier NodeElement as emit.ts writes it: tier cfg, no nameRange. */
const tierNode = (
  label: FileOwnedLabel,
  id: string,
  at: string,
  properties: Record<string, string> = {},
): NodeElement => ({
  label,
  id: `file:m.py:${id}`,
  file: PATH,
  revision_id: REV,
  tier: 'cfg',
  range: range(at),
  properties,
});

/** The CDG edges from METHOD `scope`'s tier nodes, as edge lines, in file order. */
const cdgOf = (file: ExtractedFile, scope: string): string[] =>
  file.edges.filter((e) => e.type === 'CDG' && e.from.key.includes(`:${scope}:`)).map(edgeLine);

/** The label an id names: `file:m.py:STATEMENT:f:0` -> STATEMENT. */
const labelOfId = (id: string) => /^file:m\.py:([A-Z_]+):/.exec(id)?.[1];

// ── Through the extractor ──

describe('the statement tier of one walked METHOD (L2c)', () => {
  // Rows: 0 def, 1 assignment with call g (CALL:f:0), 2-3 an if holding a return with call h
  // (CALL:f:1), 4 an import (Pass B's IMPORT:f:0, no new node), 5 an expression call k (CALL:f:2).
  // CFG nodes: [0] METHOD, [1] METHOD_RETURN, [2] x = g(a), [3] IF, [4] return h(x), [5] import os,
  // [6] k(). No try or with, so no exception edge.
  const SOURCE = lines(
    'def f(a):',
    '    x = g(a)',
    '    if x:',
    '        return h(x)',
    '    import os',
    '    k()',
  );

  it('writes METHOD_RETURN, then each node in source order: tier cfg, its header range, its type', async () => {
    const file = await extractOk(SOURCE);
    expect(tierNodes(file)).toStrictEqual([
      tierNode('METHOD_RETURN', 'METHOD_RETURN:f', '0:0-5:7'),
      tierNode('STATEMENT', 'STATEMENT:f:0', '1:4-1:12', { statement_type: 'assignment' }),
      tierNode('CONTROL_STRUCTURE', 'CONTROL_STRUCTURE:f:0', '2:4-3:19', {
        control_structure_type: 'IF',
      }),
      tierNode('RETURN', 'RETURN:f:0', '3:8-3:19'),
      tierNode('STATEMENT', 'STATEMENT:f:1', '5:4-5:7', { statement_type: 'expression' }),
    ]);
    // The import is Pass B's IMPORT, once: no second node for it.
    expect(file.nodes.filter((n) => n.label === 'IMPORT').map((n) => short(n.id))).toEqual([
      'IMPORT:f:0',
    ]);
  });

  it("writes each node's CONTAINS and HAS_CALLs in node order, then the CFG edges, then the CDG edges, sorted by node", async () => {
    const file = await extractOk(SOURCE);
    expect(tierEdges(file).map(edgeLine)).toEqual([
      'CONTAINS METHOD:f -> METHOD_RETURN:f',
      'CONTAINS METHOD:f -> STATEMENT:f:0',
      'HAS_CALL STATEMENT:f:0 -> CALL:f:0',
      'CONTAINS METHOD:f -> CONTROL_STRUCTURE:f:0',
      'CONTAINS METHOD:f -> RETURN:f:0',
      'HAS_CALL RETURN:f:0 -> CALL:f:1',
      'CONTAINS METHOD:f -> IMPORT:f:0',
      'CONTAINS METHOD:f -> STATEMENT:f:1',
      'HAS_CALL STATEMENT:f:1 -> CALL:f:2',
      'CFG METHOD:f -> STATEMENT:f:0 next',
      'CFG STATEMENT:f:0 -> CONTROL_STRUCTURE:f:0 next',
      'CFG CONTROL_STRUCTURE:f:0 -> RETURN:f:0 true',
      'CFG CONTROL_STRUCTURE:f:0 -> IMPORT:f:0 false',
      'CFG RETURN:f:0 -> METHOD_RETURN:f next',
      'CFG IMPORT:f:0 -> STATEMENT:f:1 next',
      'CFG STATEMENT:f:1 -> METHOD_RETURN:f next',
      'CDG CONTROL_STRUCTURE:f:0 -> RETURN:f:0',
      'CDG CONTROL_STRUCTURE:f:0 -> IMPORT:f:0',
      'CDG CONTROL_STRUCTURE:f:0 -> STATEMENT:f:1',
    ]);
  });

  it('every tier endpoint is by id with the label its id names; CFG carries kind, the rest nothing', async () => {
    const file = await extractOk(SOURCE);
    const edges = tierEdges(file);
    expect(edges.length).toBe(19);
    const bad = edges.filter(
      (e) =>
        e.from.by !== 'id' ||
        e.to.by !== 'id' ||
        e.from.label !== labelOfId(e.from.key) ||
        e.to.label !== labelOfId(e.to.key),
    );
    expect(bad).toEqual([]);
    expect(edges.filter((e) => e.type === 'CFG').map((e) => Object.keys(e.properties))).toEqual(
      Array.from({ length: 7 }, () => ['kind']),
    );
    expect(edges.filter((e) => e.type !== 'CFG').map((e) => e.properties)).toEqual(
      Array.from({ length: 12 }, () => ({})),
    );
  });

  it('counts a tier node in neither structuralNodes nor expressionNodes', async () => {
    const file = await extractOk(lines('def f():', '    pass'));
    // MODULE and METHOD are structural; METHOD_RETURN and the pass are the tier's.
    expect(file.nodes.map((n) => [n.label, n.tier])).toEqual([
      ['MODULE', 'structural'],
      ['METHOD', 'structural'],
      ['METHOD_RETURN', 'cfg'],
      ['STATEMENT', 'cfg'],
    ]);
    expect([file.stats.structuralNodes, file.stats.expressionNodes]).toEqual([2, 0]);
  });

  it('an unreachable statement is a node with its CONTAINS and HAS_CALL, and no CFG in-edge', async () => {
    const file = await extractOk(lines('def f():', '    return 1', '    k()'));
    expect(tierEdges(file).map(edgeLine)).toEqual([
      'CONTAINS METHOD:f -> METHOD_RETURN:f',
      'CONTAINS METHOD:f -> RETURN:f:0',
      'CONTAINS METHOD:f -> STATEMENT:f:0',
      'HAS_CALL STATEMENT:f:0 -> CALL:f:0',
      'CFG METHOD:f -> RETURN:f:0 next',
      'CFG RETURN:f:0 -> METHOD_RETURN:f next',
      'CFG STATEMENT:f:0 -> METHOD_RETURN:f next',
    ]);
  });
});

describe('ids (decision 220 §3)', () => {
  // K.m is defined twice: METHOD:K.m and METHOD:K.m:1. The second continues the scope's count per
  // label (its pass is STATEMENT:K.m:1) and its exit takes the METHOD's repeat ordinal.
  it('a repeated METHOD continues its scope count, and its METHOD_RETURN takes the repeat ordinal', async () => {
    const file = await extractOk(
      lines(
        'class K:',
        '    def m(self):',
        '        pass',
        '    def m(self):',
        '        pass',
        '        return 1',
      ),
    );
    expect(tierNodes(file)).toStrictEqual([
      tierNode('METHOD_RETURN', 'METHOD_RETURN:K.m', '1:4-2:12'),
      tierNode('STATEMENT', 'STATEMENT:K.m:0', '2:8-2:12', { statement_type: 'pass' }),
      tierNode('METHOD_RETURN', 'METHOD_RETURN:K.m:1', '3:4-5:16'),
      tierNode('STATEMENT', 'STATEMENT:K.m:1', '4:8-4:12', { statement_type: 'pass' }),
      tierNode('RETURN', 'RETURN:K.m:0', '5:8-5:16'),
    ]);
    expect(tierEdges(file).map(edgeLine)).toEqual([
      'CONTAINS METHOD:K.m -> METHOD_RETURN:K.m',
      'CONTAINS METHOD:K.m -> STATEMENT:K.m:0',
      'CFG METHOD:K.m -> STATEMENT:K.m:0 next',
      'CFG STATEMENT:K.m:0 -> METHOD_RETURN:K.m next',
      'CONTAINS METHOD:K.m:1 -> METHOD_RETURN:K.m:1',
      'CONTAINS METHOD:K.m:1 -> STATEMENT:K.m:1',
      'CONTAINS METHOD:K.m:1 -> RETURN:K.m:0',
      'CFG METHOD:K.m:1 -> STATEMENT:K.m:1 next',
      'CFG STATEMENT:K.m:1 -> RETURN:K.m:0 next',
      'CFG RETURN:K.m:0 -> METHOD_RETURN:K.m:1 next',
    ]);
  });

  it('a decorated METHOD exits at its own range, the decorator included', async () => {
    const file = await extractOk(lines('@d', 'def f():', '    pass'));
    expect(tierNodes(file)[0]).toStrictEqual(
      tierNode('METHOD_RETURN', 'METHOD_RETURN:f', '0:0-2:8'),
    );
  });
});

describe('HAS_CALL (decision 231)', () => {
  // Calls in Pass B's pre-order: h() in the lambda body CALL:f:0, list(...) CALL:f:1, p(x) in the
  // generator's element CALL:f:2, q(xs) its first iterable CALL:f:3, r() an and-operand CALL:f:4.
  const SOURCE = lines(
    'def f(xs):',
    '    g = lambda: h()',
    '    return list(p(x) for x in q(xs)) and r()',
  );

  it('links what running the statement may evaluate: not a lambda body, not a lazy generator part', async () => {
    const file = await extractOk(SOURCE);
    expect(
      file.nodes
        .filter((n) => n.label === 'CALL')
        .map((n) => `${short(n.id)} ${String(n.properties.callee_name)}`),
    ).toEqual(['CALL:f:0 h', 'CALL:f:1 list', 'CALL:f:2 p', 'CALL:f:3 q', 'CALL:f:4 r']);
    expect(file.edges.filter((e) => e.type === 'HAS_CALL').map(edgeLine)).toEqual([
      'HAS_CALL RETURN:f:0 -> CALL:f:1',
      'HAS_CALL RETURN:f:0 -> CALL:f:3',
      'HAS_CALL RETURN:f:0 -> CALL:f:4',
    ]);
  });

  it('gives every CALL of the body exactly one HAS_CALL, but the counted ones no statement runs', async () => {
    const file = await extractOk(SOURCE);
    const into = (id: string) =>
      file.edges.filter((e) => e.type === 'HAS_CALL' && e.to.key === id).length;
    const counts = file.nodes
      .filter((n) => n.label === 'CALL')
      .map((n) => [short(n.id), into(n.id)]);
    expect(counts).toEqual([
      ['CALL:f:0', 0],
      ['CALL:f:1', 1],
      ['CALL:f:2', 0],
      ['CALL:f:3', 1],
      ['CALL:f:4', 1],
    ]);
  });

  // Post-implementation (L2c sabotage gap): a chained call's two CALLs start at one offset, so the key
  // Pass B files each id under must tell them apart; each still gets exactly one HAS_CALL.
  it('a chained call: the two CALLs that start at one offset each get their own HAS_CALL', async () => {
    const file = await extractOk(lines('def f(a):', '    return a.b().c()'));
    const calls = file.nodes.filter((n) => n.label === 'CALL').map((n) => short(n.id));
    expect(calls).toHaveLength(2);
    const hasCall = file.edges.filter((e) => e.type === 'HAS_CALL');
    expect(hasCall.map((e) => short(e.from.key))).toEqual(['RETURN:f:0', 'RETURN:f:0']);
    expect(hasCall.map((e) => short(e.to.key)).toSorted()).toEqual(calls.toSorted());
  });
});

describe('no tier', () => {
  // Decision 402 (BMO-202): was no tier for a module body, a class body or a nested METHOD.
  it('for a module body or a class body: the walked METHOD f and its nested METHOD g each have one', async () => {
    const file = await extractOk(
      lines(
        'x = k()',
        'class C:',
        '    y = k()',
        'def f():',
        '    def g():',
        '        return k()',
        '    return g()',
      ),
    );
    expect(tierNodes(file)).toStrictEqual([
      tierNode('METHOD_RETURN', 'METHOD_RETURN:f', '3:0-6:14'),
      tierNode('STATEMENT', 'STATEMENT:f:0', '4:4-5:18', { statement_type: 'def' }),
      tierNode('RETURN', 'RETURN:f:0', '6:4-6:14'),
      tierNode('METHOD_RETURN', 'METHOD_RETURN:f.g', '4:4-5:18'),
      tierNode('RETURN', 'RETURN:f.g:0', '5:8-5:18'),
    ]);
    expect(file.edges.filter((e) => e.type === 'HAS_CALL').map(edgeLine)).toEqual([
      'HAS_CALL RETURN:f:0 -> CALL:f:0',
      'HAS_CALL RETURN:f.g:0 -> CALL:f.g:0',
    ]);
  });

  it('for a METHOD whose body is damaged (an ERROR in it, or an empty block); the next keeps its own', async () => {
    // bad1's ERROR is inside its block; bad2's statement is swallowed by an ERROR before a zero-width
    // block. Neither may get a flow invented over damaged code (decision 220).
    const file = await extractOk(
      lines(
        'def bad1():',
        '    x = 1 +',
        '    return x',
        'def bad2():',
        '    return )',
        'def good():',
        '    pass',
      ),
    );
    expect(file.nodes.filter((n) => n.label === 'METHOD').map((n) => short(n.id))).toEqual([
      'METHOD:bad1',
      'METHOD:bad2',
      'METHOD:good',
    ]);
    expect(tierNodes(file).map((n) => short(n.id))).toEqual([
      'METHOD_RETURN:good',
      'STATEMENT:good:0',
    ]);
    expect(tierEdges(file).filter((e) => !e.from.key.includes(':good'))).toEqual([]);
  });

  it('for a METHOD whose body holds only an anonymous MISSING (L5f, decision 327): no CFG nodes', async () => {
    // bad's `for` header lacks its `)`: tree-sitter flags the body (hasError) though it holds no ERROR
    // and no zero-width named node. The METHOD is written; its statement tier is not.
    const source = lines(
      'def bad():',
      '    for x in (a, b:',
      '        pass',
      'def good():',
      '    pass',
    );
    const isDamagedShape = (n: SyntaxNode): boolean =>
      n.type === 'ERROR' || n.startIndex === n.endIndex || n.namedChildren.some(isDamagedShape);
    const guard = await withRoot(source, (root) => {
      const body = root.namedChildren[0]?.childForFieldName('body');
      return [root.namedChildren.map((n) => n.type), body?.hasError, body && isDamagedShape(body)];
    });
    expect(guard).toEqual([['function_definition', 'function_definition'], true, false]);
    const file = await extractOk(source);
    expect(file.nodes.filter((n) => n.label === 'METHOD').map((n) => short(n.id))).toEqual([
      'METHOD:bad',
      'METHOD:good',
    ]);
    expect(tierNodes(file).map((n) => short(n.id))).toEqual([
      'METHOD_RETURN:good',
      'STATEMENT:good:0',
    ]);
    expect(tierEdges(file).filter((e) => !e.from.key.includes(':good'))).toEqual([]);
  });

  it('in a truncated file: Pass B does not run, so neither CALLs nor the tier (I17)', async () => {
    const outcome = await extractPy(lines('def f():', '    pass', 'def g():', '    pass'), {
      budget: { maxNodes: 2 },
    });
    if (outcome.kind !== 'truncated') throw new Error(`expected truncated, got ${outcome.kind}`);
    expect(outcome.file.nodes.map((n) => short(n.id))).toEqual(['MODULE:$root', 'METHOD:f']);
    expect(tierEdges(outcome.file)).toEqual([]);
  });

  // L6.2b (decision 326d): TypeScript has the tier (CPG layers phase 5); its no-tier cases (a parse
  // error, with, using) and its emitted tier are typescript-tier.test.ts's.
});

/** A file with its edges as sorted JSON lines (L4b.2 round two: edge order is not the contract). */
const canonEdges = (f: ExtractedFile) => ({
  ...f,
  edges: f.edges.map((e) => JSON.stringify(e)).toSorted(),
});

describe('tiers.cfg (decision 231: on unless turned off; the config key is L2d)', () => {
  const SOURCE = lines(
    'import os',
    'class Box:',
    '    def grow(self, by):',
    '        if by:',
    '            self.resize(by)',
    '        return Box()',
    'def helper(n):',
    '    try:',
    '        return len(str(n))',
    '    except ValueError:',
    '        raise',
  );

  it('off gives the graph without the tier, byte for byte: the on graph minus the tier, digest recomputed', async () => {
    const on = await extractOk(SOURCE);
    const off = await extractOk(SOURCE, { cfg: false });
    expect(tierNodes(on).length).toBeGreaterThan(0);
    expect(on.edges.filter((e) => e.type === 'CDG').length).toBeGreaterThan(0);
    // METHOD's three complexity numbers are the tier's (complexity.ts): off, no METHOD has one.
    const nodes = on.nodes
      .filter((n) => !TIER_LABELS.has(n.label))
      .map((n) => {
        const {
          cyclomatic_complexity: _cyclomatic,
          cognitive_complexity: _cognitive,
          max_nesting_depth: _nesting,
          ...properties
        } = n.properties;
        return { ...n, properties };
      });
    // L4b.2 (ND-14 as amended by decision 281 Q-B): a REACHING_DEF with a tier endpoint is the tier's.
    // by and n are parameters the bodies never rebind, each reaching its call on every path, so the
    // sparse rule's PARAM edges with the tier off are exactly the analysis's PARAM edges into a CALL.
    // Decision 288: an endpoint a METHOD CONTAINS (the model ladder test's rule).
    const tierIds = new Set(on.edges.filter((e) => e.type === 'CONTAINS').map((e) => e.to.key));
    const edges = on.edges.filter(
      (e) =>
        !TIER_EDGES.has(e.type) &&
        !(e.type === 'REACHING_DEF' && (tierIds.has(e.from.key) || tierIds.has(e.to.key))),
    );
    expect(
      off.edges.filter((e) => e.type === 'REACHING_DEF').map((e) => `${e.from.key} -> ${e.to.key}`),
    ).toEqual([
      'file:m.py:PARAM:Box.grow.by -> file:m.py:CALL:Box.grow:0',
      'file:m.py:PARAM:helper.n -> file:m.py:CALL:helper:1',
    ]);
    const expected: ExtractedFile = {
      ...on,
      nodes,
      edges,
      elementDigest: elementDigest({ nodes, symbols: on.symbols, edges, refSites: on.refSites }),
    };
    // Round two (both reviews): edges compared as a sorted set; the contract does not fix the order in
    // which Pass B and the tier write them (the digest is order-free).
    expect(JSON.stringify(canonEdges(off))).toBe(JSON.stringify(canonEdges(expected)));
    expect(off.elementDigest).not.toBe(on.elementDigest);
    expect([off.interfaceHash, off.stats]).toEqual([on.interfaceHash, on.stats]);
  });

  it('absent, {} and cfg: true all mean on', async () => {
    const absent = JSON.stringify(await extractOk(SOURCE));
    expect(JSON.stringify(await extractOk(SOURCE, {}))).toBe(absent);
    expect(JSON.stringify(await extractOk(SOURCE, { cfg: true }))).toBe(absent);
    expect(JSON.stringify(await extractOk(SOURCE, { cfg: false }))).not.toBe(absent);
  });
});

// ── emitMethodTier directly ──

/** Every node of `type` under `node`, in pre-order. */
function allOfType(node: SyntaxNode, type: string): SyntaxNode[] {
  return [
    ...(node.type === type ? [node] : []),
    ...node.namedChildren.flatMap((child) => allOfType(child, type)),
  ];
}

/** A structural stand-in for an element Pass A or Pass B wrote, so the builder's I9 check passes. */
const structural = (label: FileOwnedLabel, id: string): NodeElement => ({
  label,
  id: `file:m.py:${id}`,
  file: PATH,
  revision_id: REV,
  tier: 'structural',
  range: range('0:0-0:0'),
  properties: {},
});

// Rows: 0 def f, 1 x = g() (call g at 1:8-1:11), 2 import os (2:4-2:13).
const DIRECT = lines('def f():', '    x = g()', '    import os');

/**
 * Runs emitMethodTier over f's body with Pass B's ids for the call and the import as `known` says,
 * the ordinals map `ordinals`, and `hook`; returns what the builder built and the map after.
 */
function emitDirect(
  known: { call: boolean; import: boolean },
  ordinals: Map<string, number>,
  hook: StatementHook = pythonStatements,
) {
  return withRoot(DIRECT, (root) => {
    const fn = root.namedChildren[0];
    const body = fn?.childForFieldName('body');
    const call = allOfType(root, 'call')[0];
    const importNode = allOfType(root, 'import_statement')[0];
    if (fn === undefined || body == null || call === undefined || importNode === undefined)
      throw new Error('unexpected tree');
    const ids = new Map<string, string>();
    if (known.call) ids.set(nodeKey(call), 'file:m.py:CALL:f:0');
    if (known.import) ids.set(nodeKey(importNode), 'file:m.py:IMPORT:f:0');
    const builder = new ElementBuilder(PATH, REV);
    builder.addNode(structural('METHOD', 'METHOD:f'));
    builder.addNode(structural('CALL', 'CALL:f:0'));
    builder.addNode(structural('IMPORT', 'IMPORT:f:0'));
    emitMethodTier(
      {
        path: PATH,
        revision_id: REV,
        method: { id: 'file:m.py:METHOD:f', scope: ['f'], range: range('0:0-2:13') },
        body,
        methodBodies: new Set(),
        ids,
        ordinals,
      },
      hook,
      builder,
    );
    return builder.build();
  });
}

const STAND_INS = ['METHOD:f', 'CALL:f:0', 'IMPORT:f:0'];
const by = (label: FileOwnedLabel, id: string) => ({ by: 'id', label, key: `file:m.py:${id}` });

describe('CDG (L3, CPG layers phase 3): the sprint hand checks through the extractor', () => {
  // H1-H3 of `.ctl/l3/hand-checks.md`, ids by the L1 note §3 rule (per label, source pre-order, in the
  // METHOD's scope). CDG edges follow every CFG edge, sorted by node (source order), one per pair.
  const SOURCE = lines(
    'def h1(a, b):',
    '    n = len(a)',
    '    if n > 1:',
    '        x = f(a)',
    '    elif b:',
    '        x = g(b)',
    '        h(x)',
    '    else:',
    '        x = 0',
    '    return x',
    'def h2(items):',
    '    for it in items:',
    '        if it is None:',
    '            break',
    '        use(it)',
    '    else:',
    '        done()',
    '    end()',
    'def h3(path):',
    '    try:',
    '        f = open(path)',
    '        if f.closed:',
    '            return None',
    '        data = f.read()',
    '    except OSError:',
    "        data = ''",
    '    finally:',
    '        log(path)',
    '    return data',
  );
  it('H1 if/elif/else chain', async () => {
    expect(cdgOf(await extractOk(SOURCE), 'h1')).toEqual([
      'CDG CONTROL_STRUCTURE:h1:0 -> STATEMENT:h1:1',
      'CDG CONTROL_STRUCTURE:h1:0 -> CONTROL_STRUCTURE:h1:1',
      'CDG CONTROL_STRUCTURE:h1:1 -> STATEMENT:h1:2',
      'CDG CONTROL_STRUCTURE:h1:1 -> STATEMENT:h1:3',
      'CDG CONTROL_STRUCTURE:h1:1 -> STATEMENT:h1:4',
    ]);
  });

  it('H2 a loop with break and else', async () => {
    expect(cdgOf(await extractOk(SOURCE), 'h2')).toEqual([
      'CDG CONTROL_STRUCTURE:h2:0 -> CONTROL_STRUCTURE:h2:1',
      'CDG CONTROL_STRUCTURE:h2:0 -> STATEMENT:h2:1',
      'CDG CONTROL_STRUCTURE:h2:1 -> CONTROL_STRUCTURE:h2:0',
      'CDG CONTROL_STRUCTURE:h2:1 -> CONTROL_STRUCTURE:h2:2',
      'CDG CONTROL_STRUCTURE:h2:1 -> STATEMENT:h2:0',
    ]);
  });

  it('H3 try/except/finally: nothing depends on the finally, and the finally depends on nothing', async () => {
    expect(cdgOf(await extractOk(SOURCE), 'h3')).toEqual([
      'CDG STATEMENT:h3:0 -> CONTROL_STRUCTURE:h3:1',
      'CDG STATEMENT:h3:0 -> CONTROL_STRUCTURE:h3:2',
      'CDG CONTROL_STRUCTURE:h3:1 -> RETURN:h3:0',
      'CDG CONTROL_STRUCTURE:h3:1 -> STATEMENT:h3:1',
      'CDG CONTROL_STRUCTURE:h3:1 -> CONTROL_STRUCTURE:h3:2',
      'CDG STATEMENT:h3:1 -> CONTROL_STRUCTURE:h3:2',
      'CDG STATEMENT:h3:1 -> RETURN:h3:1',
      'CDG CONTROL_STRUCTURE:h3:2 -> STATEMENT:h3:2',
      'CDG CONTROL_STRUCTURE:h3:2 -> RETURN:h3:1',
    ]);
  });

  it("after its METHOD's CFG edges; by id, labelled as the id says; no property; never from METHOD or to METHOD_RETURN", async () => {
    const file = await extractOk(SOURCE);
    for (const scope of ['h1', 'h2', 'h3']) {
      const mine = file.edges.flatMap((e, i) =>
        e.from.key.includes(`:${scope}`) ? [[e.type, i] as const] : [],
      );
      const lastCfg = Math.max(...mine.filter(([type]) => type === 'CFG').map(([, i]) => i));
      const cdgAt = mine.filter(([type]) => type === 'CDG').map(([, i]) => i);
      // Right after (round two, reviewers A and B): one run of CDG edges straight after the METHOD's
      // last CFG edge, nothing between.
      expect(cdgAt.length).toBeGreaterThan(0);
      expect(cdgAt).toEqual(cdgAt.map((_at, k) => lastCfg + 1 + k));
    }
    const cdg = file.edges.filter((e) => e.type === 'CDG');
    expect(cdg).toHaveLength(19);
    const labels = new Set(['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT']);
    const bad = cdg.filter(
      (e) =>
        e.from.by !== 'id' ||
        e.to.by !== 'id' ||
        !labels.has(e.from.label) ||
        !labels.has(e.to.label) ||
        e.from.label !== labelOfId(e.from.key) ||
        e.to.label !== labelOfId(e.to.key) ||
        Object.keys(e.properties).length > 0,
    );
    expect(bad).toEqual([]);
  });

  it('a loop whose body always returns to its header: the header depends on itself (written, not dropped)', async () => {
    // Round two (reviewer B). No try, so no exception edges: M -> WHILE, WHILE -true-> g(), g() -next->
    // WHILE, WHILE -false-> EXIT. ipdom(g()) = WHILE, ipdom(WHILE) = EXIT: the WHILE controls g() and
    // itself; sorted by stored node, (WHILE, WHILE) first.
    const file = await extractOk(lines('def w(c):', '    while c:', '        g()'));
    expect(cdgOf(file, 'w')).toEqual([
      'CDG CONTROL_STRUCTURE:w:0 -> CONTROL_STRUCTURE:w:0',
      'CDG CONTROL_STRUCTURE:w:0 -> STATEMENT:w:0',
    ]);
  });

  it('a METHOD whose exit no path reaches (a `while True` worker, queue `_loop` shape): a CFG, no CDG', async () => {
    const file = await extractOk(
      lines(
        'def loop(q):',
        '    while True:',
        '        item = q.get()',
        '        if item is None:',
        '            q.idle()',
        '            continue',
        '        q.handle(item)',
      ),
    );
    expect(file.edges.filter((e) => e.type === 'CFG').length).toBeGreaterThan(0);
    expect(file.edges.filter((e) => e.type === 'CDG')).toEqual([]);
  });

  it('a damaged METHOD body: no CDG, as no tier', async () => {
    const file = await extractOk(lines('def f(a):', '    if a:', '        g(', '    return a'));
    expect(file.edges.filter((e) => e.type === 'CDG')).toEqual([]);
  });
});

describe('emitMethodTier (L2c)', () => {
  it("continues the scope's count from Pass B's ordinals map, adds one per node, and links by Pass B's ids", async () => {
    const ordinals = new Map([['file:m.py:STATEMENT:f', 2]]);
    const built = await emitDirect({ call: true, import: true }, ordinals);
    expect(built.nodes.slice(3)).toStrictEqual([
      tierNode('METHOD_RETURN', 'METHOD_RETURN:f', '0:0-2:13'),
      tierNode('STATEMENT', 'STATEMENT:f:2', '1:4-1:11', { statement_type: 'assignment' }),
    ]);
    expect([...ordinals]).toEqual([['file:m.py:STATEMENT:f', 3]]);
    expect(built.edges).toStrictEqual([
      {
        type: 'CONTAINS',
        from: by('METHOD', 'METHOD:f'),
        to: by('METHOD_RETURN', 'METHOD_RETURN:f'),
        properties: {},
      },
      {
        type: 'CONTAINS',
        from: by('METHOD', 'METHOD:f'),
        to: by('STATEMENT', 'STATEMENT:f:2'),
        properties: {},
      },
      {
        type: 'HAS_CALL',
        from: by('STATEMENT', 'STATEMENT:f:2'),
        to: by('CALL', 'CALL:f:0'),
        properties: {},
      },
      {
        type: 'CONTAINS',
        from: by('METHOD', 'METHOD:f'),
        to: by('IMPORT', 'IMPORT:f:0'),
        properties: {},
      },
      {
        type: 'CFG',
        from: by('METHOD', 'METHOD:f'),
        to: by('STATEMENT', 'STATEMENT:f:2'),
        properties: { kind: 'next' },
      },
      {
        type: 'CFG',
        from: by('STATEMENT', 'STATEMENT:f:2'),
        to: by('IMPORT', 'IMPORT:f:0'),
        properties: { kind: 'next' },
      },
      {
        type: 'CFG',
        from: by('IMPORT', 'IMPORT:f:0'),
        to: by('METHOD_RETURN', 'METHOD_RETURN:f'),
        properties: { kind: 'next' },
      },
    ]);
  });

  it.each([
    ['a header call', { call: false, import: true }],
    ['an IMPORT', { call: true, import: false }],
  ] as const)(
    'writes nothing, and leaves the ordinals as they were, when %s has no id (an edge is never guessed)',
    async (_what, known) => {
      const ordinals = new Map([['file:m.py:STATEMENT:f', 2]]);
      const built = await emitDirect(known, ordinals);
      expect(built.nodes.map((n) => short(n.id))).toEqual(STAND_INS);
      expect(built.edges).toEqual([]);
      expect([...ordinals]).toEqual([['file:m.py:STATEMENT:f', 2]]);
    },
  );

  // Post-implementation (L2c sabotage gap): one header with two calls, only one of them filed.
  it("writes nothing when one of a header's two calls has no id and the other has one", async () => {
    // Rows: 0 def f, 1 x = g(h()): the header's calls are g(h()) and h(), in pre-order.
    const ordinals = new Map([['file:m.py:STATEMENT:f', 2]]);
    const built = await withRoot(lines('def f():', '    x = g(h())'), (root) => {
      const body = root.namedChildren[0]?.childForFieldName('body');
      const [outer, inner] = allOfType(root, 'call');
      if (body == null || outer === undefined || inner === undefined)
        throw new Error('unexpected tree');
      const builder = new ElementBuilder(PATH, REV);
      builder.addNode(structural('METHOD', 'METHOD:f'));
      builder.addNode(structural('CALL', 'CALL:f:0'));
      emitMethodTier(
        {
          path: PATH,
          revision_id: REV,
          method: { id: 'file:m.py:METHOD:f', scope: ['f'], range: range('0:0-1:14') },
          body,
          methodBodies: new Set(),
          ids: new Map([[nodeKey(outer), 'file:m.py:CALL:f:0']]),
          ordinals,
        },
        pythonStatements,
        builder,
      );
      return builder.build();
    });
    expect(built.nodes.map((n) => short(n.id))).toEqual(['METHOD:f', 'CALL:f:0']);
    expect(built.edges).toEqual([]);
    expect([...ordinals]).toEqual([['file:m.py:STATEMENT:f', 2]]);
  });

  it('writes nothing when the hook cannot read a statement (no tier rather than a guessed one)', async () => {
    const unreadable: StatementHook = {
      methodBody: (body) => pythonStatements.methodBody(body),
      statement: (node) =>
        node.type === 'import_statement' ? undefined : pythonStatements.statement(node),
    };
    const ordinals = new Map<string, number>();
    const built = await emitDirect({ call: true, import: true }, ordinals, unreadable);
    expect(built.nodes.map((n) => short(n.id))).toEqual(STAND_INS);
    expect(built.edges).toEqual([]);
    expect([...ordinals]).toEqual([]);
  });

  it("a repeat METHOD's exit carries its ordinal from tier.method, never parsed from its id", async () => {
    // One ordinals map across both calls, as Pass B shares its own: the second pass is STATEMENT:f:1.
    const ordinals = new Map<string, number>();
    const built = await withRoot(lines('def f():', '    pass'), (root) => {
      const body = root.namedChildren[0]?.childForFieldName('body');
      if (body == null) throw new Error('unexpected tree');
      const builder = new ElementBuilder(PATH, REV);
      // An id whose last segment looks like an ordinal, with no ordinal given: the exit has none.
      builder.addNode(structural('METHOD', 'METHOD:f:7'));
      builder.addNode(structural('METHOD', 'METHOD:f:2'));
      emitMethodTier(
        {
          path: PATH,
          revision_id: REV,
          method: { id: 'file:m.py:METHOD:f:7', scope: ['f'], range: range('0:0-1:8') },
          body,
          methodBodies: new Set(),
          ids: new Map(),
          ordinals,
        },
        pythonStatements,
        builder,
      );
      emitMethodTier(
        {
          path: PATH,
          revision_id: REV,
          method: { id: 'file:m.py:METHOD:f:2', scope: ['f'], range: range('0:0-1:8'), ordinal: 2 },
          body,
          methodBodies: new Set(),
          ids: new Map(),
          ordinals,
        },
        pythonStatements,
        builder,
      );
      return builder.build();
    });
    expect(built.nodes.slice(2).map((n) => short(n.id))).toEqual([
      'METHOD_RETURN:f',
      'STATEMENT:f:0',
      'METHOD_RETURN:f:2',
      'STATEMENT:f:1',
    ]);
    expect(
      built.edges
        .filter((e) => e.type === 'CONTAINS' && e.to.label === 'METHOD_RETURN')
        .map(edgeLine),
    ).toEqual([
      'CONTAINS METHOD:f:7 -> METHOD_RETURN:f',
      'CONTAINS METHOD:f:2 -> METHOD_RETURN:f:2',
    ]);
  });
});
