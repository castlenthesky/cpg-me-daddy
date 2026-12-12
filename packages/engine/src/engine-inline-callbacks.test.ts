// A2a (controller decision 416): call or `new` argument functions and IIFEs end to end through
// createEngine and the memory store, on a planted workspace with a route handler `app.get('/x',
// async (c) => ...)` inside createApp, a module-level `f(function run() {...})` beside a bare
// `run()` (decision 399), and a module-level async IIFE. Every count is worked by hand from the
// sources below: a callback is a METHOD with its own tier and region and binds no name, so its
// calls leave the MODULE and the enclosing function, and ts-path rule 6 still reads definers by
// symbolNamed.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const NEVER = new AbortController().signal;
const NOOP = (): void => {};

const WORKSPACE: Readonly<Record<string, string>> = {
  'src/app.ts': [
    'export function createApp(app) {',
    "  app.get('/x', async (c) => { if (c) d(); });",
    '}',
    'function d() {}',
    '',
  ].join('\n'),
  'src/tools.ts': [
    'export function f(cb) { return cb; }',
    'f(function run() { helper(); });',
    'function helper() {}',
    'run();',
    '',
  ].join('\n'),
  'src/iife.ts': ['(async () => { if (x) y(); })();', 'function y() {}', ''].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

const fileOf = (n: GraphNode): unknown => n.data?.['file'];

describe('call argument functions and IIFEs end to end (A2a, decision 416)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-callbacks-'));
    root = dir;
    await Promise.all(
      Object.entries(WORKSPACE).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      NOOP,
      NEVER,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  const indexed = (): IndexedGraph => {
    if (graph === undefined) throw new Error('workspace not indexed');
    return graph;
  };

  it('indexes with no warnings', () => {
    expect(indexed().warnings).toEqual([]);
  });

  it('8 METHODs: the 5 declared functions and the 3 inline ones, each kind lambda with inline true', () => {
    const methods = indexed().nodes.filter((n) => n.type === 'METHOD');
    expect(methods.map((n) => n.id).toSorted()).toEqual([
      'file:src/app.ts:METHOD:createApp',
      'file:src/app.ts:METHOD:createApp.get()',
      'file:src/app.ts:METHOD:d',
      'file:src/iife.ts:METHOD:$iife',
      'file:src/iife.ts:METHOD:y',
      'file:src/tools.ts:METHOD:f',
      'file:src/tools.ts:METHOD:f().run',
      'file:src/tools.ts:METHOD:helper',
    ]);
    expect(
      methods
        .filter((n) => n.data?.['inline'] === true)
        .map((n) => `${n.id} ${String(n.data?.['kind'])}`)
        .toSorted(),
    ).toEqual([
      'file:src/app.ts:METHOD:createApp.get() lambda',
      'file:src/iife.ts:METHOD:$iife lambda',
      'file:src/tools.ts:METHOD:f().run lambda',
    ]);
  });

  it('2 decisions, one per callback body with an IF (none before A2a)', () => {
    const g = indexed();
    const contains = (target: string): string | undefined =>
      g.edges.find((e) => e.type === 'CONTAINS' && e.target === target)?.source;
    expect(
      g.nodes
        .filter((n) => n.type === 'CONTROL_STRUCTURE')
        .map((n) => `${String(contains(n.id))} ${String(n.data?.['control_structure_type'])}`)
        .toSorted(),
    ).toEqual(['file:src/app.ts:METHOD:createApp.get() IF', 'file:src/iife.ts:METHOD:$iife IF']);
  });

  it('resolved calls IN_SCOPE to a MODULE: only f(...) itself (3 before A2a: f, helper and y)', () => {
    const g = indexed();
    const types = new Map(g.nodes.map((n) => [n.id, n.type]));
    const scopeOf = new Map(
      g.edges.filter((e) => e.type === 'IN_SCOPE').map((e) => [e.source, e.target]),
    );
    const resolved = g.edges.filter((e) => e.type === 'CALLS' && e.data?.['status'] === 'resolved');
    expect(
      resolved
        .filter((e) => types.get(scopeOf.get(e.source) ?? '') === 'MODULE')
        .map((e) => `${e.source} -> ${e.target}`)
        .toSorted(),
    ).toEqual(['file:src/tools.ts:CALL:$root:0 -> `src/tools.ts`/f().']);
  });

  it("a callback's bare call resolves to its file's own function (rule 6, confidence 0.9)", () => {
    const g = indexed();
    const callsOf = (id: string) =>
      g.edges
        .filter((e) => e.type === 'CALLS' && e.source === id)
        .map((e) => [e.target, e.data?.['status'], e.data?.['resolvedBy'], e.data?.['confidence']]);
    expect([
      callsOf('file:src/app.ts:CALL:createApp.get():0'),
      callsOf('file:src/tools.ts:CALL:f().run:0'),
      callsOf('file:src/iife.ts:CALL:$iife:0'),
    ]).toEqual([
      [['`src/app.ts`/d().', 'resolved', 'ts-path', 0.9]],
      [['`src/tools.ts`/helper().', 'resolved', 'ts-path', 0.9]],
      [['`src/iife.ts`/y().', 'resolved', 'ts-path', 0.9]],
    ]);
  });

  it('decision 399 holds: a module-level bare run() beside f(function run(){}) is not captured', () => {
    const g = indexed();
    const run = g.nodes.find(
      (n) => n.type === 'CALL' && fileOf(n) === 'src/tools.ts' && n.data?.['callee_name'] === 'run',
    );
    expect(run?.id).toBe('file:src/tools.ts:CALL:$root:1');
    expect(g.edges.filter((e) => e.type === 'CALLS' && e.source === run?.id)).toEqual([]);
    // No SYMBOL for a callback anywhere in the workspace.
    expect(
      g.nodes
        .filter((n) => n.type === 'SYMBOL')
        .map((n) => n.id)
        .filter((id) => id.includes('run') || id.includes('get') || id.includes('$iife')),
    ).toEqual([]);
  });
});
