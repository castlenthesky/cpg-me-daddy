// BMO-245 (controller decisions 464 and 465): a one-name call to a function declared in an
// enclosing function links to it, end to end through createEngine, the memory store and ts-path, on
// a planted workspace. Every expected value is worked by hand from local-functions.ts's rules
// (C-EXTRACT RefSite.localFunction: the nearest enclosing binding decides; a function declaration,
// hoisted, or a `const` arrow or function expression links; a parameter refuses), decision 399's
// SYMBOL ids for nested declarations (`outer().early().`) and decision 416's callback METHOD
// (`run.map()`), and ts-path's REFERENCE rule 4 as amended (resolved, confidence 0.9, in the site's
// own file; a classic script too) with rules 1, 4 and 6 otherwise unchanged:
// - src/a.ts (a module: it exports): `early()` before its declaration links (hoisting), `later()`
//   after its `const` arrow links, and `helper()` inside `early` links to `early`'s own `helper`,
//   the nearest binding, never the module-level `helper`;
// - src/b.js (a classic script: no import, no export): `go()` before its declaration links, `twice(v)`
//   inside an inline callback links to `run`'s `const twice = function ..`; `go()` in `wrap`, whose
//   parameter `go` decides, stays unresolved `no-definition`, and `list.map(..)` (two parts, `list` a
//   parameter) stays `receiver-unknown`.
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
  'src/a.ts': [
    'export function helper() {}',
    'export function outer() {',
    '  early();',
    '  const later = () => 1;',
    '  later();',
    '  function early() {',
    '    helper();',
    '    function helper() {}',
    '  }',
    '}',
    '',
  ].join('\n'),
  'src/b.js': [
    'function run(list) {',
    '  go();',
    '  const twice = function (n) {',
    '    return n * 2;',
    '  };',
    '  list.map(function (v) {',
    '    return twice(v);',
    '  });',
    '  function go() {}',
    '}',
    'function wrap(go) {',
    '  go();',
    '}',
    'function go() {}',
    '',
  ].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

describe('a call to a nested function links to the nearest declaration of its name (BMO-245, 465)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-local-fn-'));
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

  it('indexes with no warnings; every CALLS edge is a nested declaration the nearest binding names, at 0.9', () => {
    expect(indexed().warnings).toEqual([]);
    expect(
      indexed()
        .edges.filter((e) => e.type === 'CALLS')
        .map(
          (e) =>
            `${e.source} -> ${e.target} ${String(e.data?.['status'])} ${String(e.data?.['confidence'])}`,
        )
        .toSorted(),
    ).toEqual([
      'file:src/a.ts:CALL:outer.early:0 -> `src/a.ts`/outer().early().helper(). resolved 0.9',
      'file:src/a.ts:CALL:outer:0 -> `src/a.ts`/outer().early(). resolved 0.9',
      'file:src/a.ts:CALL:outer:1 -> `src/a.ts`/outer().later(). resolved 0.9',
      'file:src/b.js:CALL:run.map():0 -> `src/b.js`/run().twice(). resolved 0.9',
      'file:src/b.js:CALL:run:0 -> `src/b.js`/run().go(). resolved 0.9',
    ]);
  });

  /** `"<CALL id> <resolution_status> <resolution_reason>"` of one CALL. */
  const resolution = (id: string): string => {
    const data = indexed().nodes.find((n) => n.id === id)?.data;
    return `${id} ${String(data?.['resolution_status'])} ${String(data?.['resolution_reason'])}`;
  };

  it('a call its parameter decides and a parameter receiver stay unresolved with their reason', () => {
    expect(['file:src/b.js:CALL:wrap:0', 'file:src/b.js:CALL:run:1'].map(resolution)).toEqual([
      'file:src/b.js:CALL:wrap:0 unresolved no-definition',
      'file:src/b.js:CALL:run:1 unresolved receiver-unknown',
    ]);
  });
});
