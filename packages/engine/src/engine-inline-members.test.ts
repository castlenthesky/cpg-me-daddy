// A1 (controller decision 415): object-literal function members end to end through createEngine
// and the memory store, on a planted workspace with handler objects passed to a registration call
// (`defineItem({ run })`), a returned factory object (`return { async fetch() }`) and a worker's
// `export default { fetch }`. Every count is worked by hand from the sources below and decision 415:
// an inline member is a METHOD with its own tier and region, binds no name, so
// decision 399's module-level capture cannot happen (ts-path rule 6 reads definers by symbolNamed).
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createExtractor, sealExtractedFiles, type ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type GraphEdge, type GraphNode, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { createDefinitionLookup } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCodeTier } from './code-tier';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const NEVER = new AbortController().signal;
const NOOP = (): void => {};

const WORKSPACE: Readonly<Record<string, string>> = {
  'src/define.ts': 'export function defineItem(t) { return t; }\n',
  'src/items.ts': [
    "import { defineItem } from './define';",
    'export const a = defineItem({ run: async (i) => { if (i) helper(); } });',
    'export const b = defineItem({ run: async (i) => { for (const x of i) helper(); } });',
    'function helper() {}',
    'run();',
    '',
  ].join('\n'),
  'src/app.ts':
    'export function createApp() { return { async fetch(r) { if (r) { return 1; } return 2; } }; }\n',
  'src/worker.ts': 'export default { fetch(r) { if (r) run(); } };\nfunction run() {}\n',
};

const wp = (s: string): WorkspacePath => {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

const fileOf = (n: GraphNode): unknown => n.data?.['file'];

describe('object-literal function members end to end (A1, decision 415)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-inline-'));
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

  it('8 METHODs: the 4 declared functions and the 4 inline members, each inline one with inline true', () => {
    const methods = indexed().nodes.filter((n) => n.type === 'METHOD');
    expect(methods.map((n) => n.id).toSorted()).toEqual([
      'file:src/app.ts:METHOD:createApp',
      'file:src/app.ts:METHOD:createApp.fetch',
      'file:src/define.ts:METHOD:defineItem',
      'file:src/items.ts:METHOD:a.run',
      'file:src/items.ts:METHOD:b.run',
      'file:src/items.ts:METHOD:helper',
      'file:src/worker.ts:METHOD:default.fetch',
      'file:src/worker.ts:METHOD:run',
    ]);
    expect(
      methods
        .filter((n) => n.data?.['inline'] === true)
        .map((n) => n.id)
        .toSorted(),
    ).toEqual([
      'file:src/app.ts:METHOD:createApp.fetch',
      'file:src/items.ts:METHOD:a.run',
      'file:src/items.ts:METHOD:b.run',
      'file:src/worker.ts:METHOD:default.fetch',
    ]);
  });

  it('4 decisions, one per inline METHOD (none before A1)', () => {
    const g = indexed();
    const contains = (target: string): string | undefined =>
      g.edges.find((e) => e.type === 'CONTAINS' && e.target === target)?.source;
    expect(
      g.nodes
        .filter((n) => n.type === 'CONTROL_STRUCTURE')
        .map((n) => `${String(contains(n.id))} ${String(n.data?.['control_structure_type'])}`)
        .toSorted(),
    ).toEqual([
      'file:src/app.ts:METHOD:createApp.fetch IF',
      'file:src/items.ts:METHOD:a.run IF',
      'file:src/items.ts:METHOD:b.run FOR',
      'file:src/worker.ts:METHOD:default.fetch IF',
    ]);
  });

  it('resolved calls IN_SCOPE to a MODULE: only the two defineItem calls (5 before A1)', () => {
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
    ).toEqual([
      'file:src/items.ts:CALL:$root:0 -> `src/define.ts`/defineItem().',
      'file:src/items.ts:CALL:$root:1 -> `src/define.ts`/defineItem().',
    ]);
  });

  it("an inline member's bare call resolves to its file's own function (rule 6, confidence 0.9)", () => {
    const g = indexed();
    const callsOf = (id: string) =>
      g.edges
        .filter((e) => e.type === 'CALLS' && e.source === id)
        .map((e) => [e.target, e.data?.['status'], e.data?.['resolvedBy'], e.data?.['confidence']]);
    expect([
      callsOf('file:src/worker.ts:CALL:default.fetch:0'),
      callsOf('file:src/items.ts:CALL:a.run:0'),
      callsOf('file:src/items.ts:CALL:b.run:0'),
    ]).toEqual([
      [['`src/worker.ts`/run().', 'resolved', 'ts-path', 0.9]],
      [['`src/items.ts`/helper().', 'resolved', 'ts-path', 0.9]],
      [['`src/items.ts`/helper().', 'resolved', 'ts-path', 0.9]],
    ]);
  });

  it('decision 399 holds: a module-level bare run() beside a `run` member is not captured', () => {
    const g = indexed();
    const run = g.nodes.find(
      (n) => n.type === 'CALL' && fileOf(n) === 'src/items.ts' && n.data?.['callee_name'] === 'run',
    );
    expect(run?.id).toBe('file:src/items.ts:CALL:$root:2');
    expect(g.edges.filter((e) => e.type === 'CALLS' && e.source === run?.id)).toEqual([]);
    // No SYMBOL for an inline member anywhere in the workspace.
    expect(
      g.nodes
        .filter((n) => n.type === 'SYMBOL')
        .map((n) => n.id)
        .filter((id) => id.includes('run().') || id.includes('fetch().'))
        .toSorted(),
    ).toEqual(['`src/worker.ts`/run().']);
  });
});

// The definition lookup over the extractions themselves: the inline member `run` is no definer of
// items.ts (no DEFINES), so symbolNamed answers nothing for it; worker.ts's function run is one.
describe('createDefinitionLookup sees no inline definer (A1, decision 415)', () => {
  const registry = createLanguageRegistry();
  for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
  registry.freeze();
  const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

  async function extract(path: string, text: string): Promise<ExtractedFile> {
    const bytes = new TextEncoder().encode(text);
    const result = await tier.run(
      {
        path: wp(path),
        parent: wp('src'),
        language: 'typescript',
        sizeBytes: bytes.byteLength,
        revision_id: createHash('sha256').update(bytes).digest('hex'),
      },
      bytes,
    );
    if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code}`);
    return result.file;
  }

  it('symbolNamed(items.ts, run) and symbolNamed(app.ts, fetch) are undefined; worker.ts run is its function', async () => {
    const files: ExtractedFile[] = [];
    for (const [path, text] of Object.entries(WORKSPACE)) {
      // oxlint-disable-next-line no-await-in-loop -- one tree at a time
      files.push(await extract(path, text));
    }
    const sealed = sealExtractedFiles(files);
    if (sealed.kind !== 'ok') throw new Error('duplicate paths');
    const lookup = createDefinitionLookup(sealed.set);
    expect([
      lookup.symbolNamed(wp('src/items.ts'), 'run'),
      lookup.symbolNamed(wp('src/app.ts'), 'fetch'),
      lookup.symbolNamed(wp('src/worker.ts'), 'fetch'),
      lookup.symbolNamed(wp('src/worker.ts'), 'run'),
    ]).toEqual([undefined, undefined, undefined, '`src/worker.ts`/run().']);
    // The inline METHODs are in the extraction, though: the lookup's silence is not their absence.
    expect(
      files
        .flatMap((f) => f.nodes)
        .filter((n) => n.label === 'METHOD' && n.properties.inline === true).length,
    ).toBe(4);
  });
});
