// A2b (controller decision 417): returned functions, class-field functions, JSX attribute functions
// and assigned functions end to end through createEngine and the memory store, on a planted
// workspace. Every count and answer is worked by hand from the sources below: each such function is
// a METHOD with its own tier and region and binds no name (no SYMBOL, decision 399), so its calls
// leave the MODULE or the enclosing function; ts-path rule 6 reads a bare name's definer by
// symbolNamed, rule 5b types `api.handler(1)` through `api: Api` to the class field's MEMBER (R1e),
// and a class field initializer sets no thisMethod (decision 334), so no call changes its answer.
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
  'src/api.ts': [
    'export class Api {',
    '  handler = async (x) => { if (x) helper(); };',
    '}',
    'function helper() {}',
    'export function route(api: Api, on: boolean) {',
    '  return on ? () => api.handler(1) : undefined;',
    '}',
    'export const add = (a) => (b) => helper();',
    '',
  ].join('\n'),
  'src/view.tsx': [
    'export function View() {',
    '  return <b onClick={() => paint()} />;',
    '}',
    'function paint() {}',
    '',
  ].join('\n'),
  'src/boot.ts': [
    'const w: any = {};',
    'w.onload = () => { if (w) start(); };',
    'function start() {}',
    'onload();',
    '',
  ].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

const fileOf = (n: GraphNode): unknown => n.data?.['file'];

describe('returned, class-field, JSX attribute and assigned functions end to end (A2b, decision 417)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-a2b-'));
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

  it('11 METHODs: the 6 declared functions and the 5 inline ones (kinds by shape, inline true)', () => {
    const methods = indexed().nodes.filter((n) => n.type === 'METHOD');
    expect(methods.map((n) => n.id).toSorted()).toEqual(
      [
        'file:src/api.ts:METHOD:Api.handler',
        'file:src/api.ts:METHOD:add',
        'file:src/api.ts:METHOD:add.$return',
        'file:src/api.ts:METHOD:helper',
        'file:src/api.ts:METHOD:route',
        'file:src/api.ts:METHOD:route.$return',
        'file:src/boot.ts:METHOD:start',
        'file:src/boot.ts:METHOD:w.onload',
        'file:src/view.tsx:METHOD:View',
        'file:src/view.tsx:METHOD:View.onClick',
        'file:src/view.tsx:METHOD:paint',
      ].toSorted(),
    );
    expect(
      methods
        .filter((n) => n.data?.['inline'] === true)
        .map((n) => `${n.id} ${String(n.data?.['kind'])}`)
        .toSorted(),
    ).toEqual(
      [
        'file:src/api.ts:METHOD:Api.handler lambda_named',
        'file:src/api.ts:METHOD:add.$return lambda',
        'file:src/api.ts:METHOD:route.$return lambda',
        'file:src/boot.ts:METHOD:w.onload lambda_named',
        'file:src/view.tsx:METHOD:View.onClick lambda_named',
      ].toSorted(),
    );
  });

  it('2 decisions, in the class field arrow and the assigned arrow (none before A2b)', () => {
    const g = indexed();
    const contains = (target: string): string | undefined =>
      g.edges.find((e) => e.type === 'CONTAINS' && e.target === target)?.source;
    expect(
      g.nodes
        .filter((n) => n.type === 'CONTROL_STRUCTURE')
        .map((n) => `${String(contains(n.id))} ${String(n.data?.['control_structure_type'])}`)
        .toSorted(),
    ).toEqual(['file:src/api.ts:METHOD:Api.handler IF', 'file:src/boot.ts:METHOD:w.onload IF']);
  });

  it('resolved calls IN_SCOPE to a MODULE: none (2 before A2b: helper in the field arrow, start in w.onload)', () => {
    const g = indexed();
    const types = new Map(g.nodes.map((n) => [n.id, n.type]));
    const scopeOf = new Map(
      g.edges.filter((e) => e.type === 'IN_SCOPE').map((e) => [e.source, e.target]),
    );
    const resolved = g.edges.filter((e) => e.type === 'CALLS' && e.data?.['status'] === 'resolved');
    expect(
      resolved
        .filter((e) => types.get(scopeOf.get(e.source) ?? '') === 'MODULE')
        .map((e) => `${e.source} -> ${e.target}`),
    ).toEqual([]);
  });

  it('each moved call keeps its answer: the same target and status from its new CALL', () => {
    const g = indexed();
    const callsOf = (id: string) =>
      g.edges
        .filter((e) => e.type === 'CALLS' && e.source === id)
        .map((e) => [e.target, e.data?.['status']]);
    expect([
      callsOf('file:src/api.ts:CALL:Api.handler:0'),
      callsOf('file:src/api.ts:CALL:route.$return:0'),
      callsOf('file:src/api.ts:CALL:add.$return:0'),
      callsOf('file:src/view.tsx:CALL:View.onClick:0'),
      callsOf('file:src/boot.ts:CALL:w.onload:0'),
    ]).toEqual([
      [['`src/api.ts`/helper().', 'resolved']],
      // Rule 5b through `api: Api` to the class field's MEMBER (R1e); the field's METHOD has no SYMBOL.
      [['`src/api.ts`/Api#handler.', 'resolved']],
      [['`src/api.ts`/helper().', 'resolved']],
      [['`src/view.tsx`/paint().', 'resolved']],
      [['`src/boot.ts`/start().', 'resolved']],
    ]);
  });

  it('decision 399 holds: a module-level bare onload() is not captured, and only a function stored on an object the file makes has a SYMBOL (514b)', () => {
    const g = indexed();
    const onload = g.nodes.find(
      (n) =>
        n.type === 'CALL' && fileOf(n) === 'src/boot.ts' && n.data?.['callee_name'] === 'onload',
    );
    expect(onload?.id).toBe('file:src/boot.ts:CALL:$root:0');
    expect(g.edges.filter((e) => e.type === 'CALLS' && e.source === onload?.id)).toEqual([]);
    expect(
      g.nodes
        .filter((n) => n.type === 'SYMBOL')
        .map((n) => n.id)
        .filter((id) => /\$return|onClick|onload|handler\(\)/.test(id)),
    ).toEqual(['`src/boot.ts`/w.onload().']);
  });
});
