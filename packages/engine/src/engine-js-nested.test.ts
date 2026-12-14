// BMO-248 part 2 (controller decisions 444 and 449e): once JavaScript walks nested bodies and inline
// functions, their calls reach the resolver, and no CALLS edge may appear that a shadowing local
// binding forbids. End to end through createEngine, the memory store and ts-path, on a planted
// workspace. Every expected value is worked by hand from the extract rules (decision 399: a nested
// function is METHOD `outer.helper`, its calls its own region's; decision 416: the callback is
// METHOD `cb.map()`; Pass B's boundLocally: TypeScript's functionScope binds what a scope's whole
// subtree binds, so a nested declaration binds its name in the enclosing function and a callback's
// parameter in the callback) and ts-path's REFERENCE rules, unchanged (packages/resolve/src/ts-path.ts
// class doc):
// - rule 4, a `boundLocally` site with one name part: no module-level binding ever answers it. As
//   amended by BMO-245 (controller decisions 464 and 465), a `call` site whose nearest enclosing
//   binding is a nested function declaration carries `localFunction` (its SYMBOL fqn, decision 399's
//   `outer().helper().`), and rule 4 answers it resolved at 0.9 to that declaration; any other
//   binding (the callback parameter `x` shadowing the import `x`) stays unresolved `no-definition`;
// - rule 1, a computedReceiver site (`[1].map(..)`): unresolved `receiver-unknown`;
// - rule 6, one free name: a same-file definition (main.js has imports, so it is no classic script)
//   is resolved at 0.9; one import binding is the import's answer, resolved at 0.8.
// Reversed under decision 465 (BMO-245): the nested `helper()` calls (one recursive, one from
// `outer`) and the hoisted `local()` call were `no-definition` with no edge; each now links to the
// nested declaration that binds it (main.js imports, so it is a module: strict, no Annex B).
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
  'src/h.js': 'export function x() {}\nexport function helper() {}\n',
  'src/main.js': [
    "import { x } from './h.js';",
    'function helper() {}',
    'function top() {}',
    'export function outer() {',
    '  function helper() {',
    '    helper();',
    '    top();',
    '    x();',
    '  }',
    '  helper();',
    '  local();',
    '  function local() {}',
    '  return x();',
    '}',
    'export function cb() {',
    '  return [1].map((x) => x());',
    '}',
    '',
  ].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

describe('JavaScript nested bodies resolve with no edge a shadowing binding forbids (BMO-248, 449e)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-js-nested-'));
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

  const MAIN = 'file:src/main.js:';

  /** `"<CALL id> <resolution_status> <resolution_reason>"` of one main.js CALL. */
  const resolution = (id: string): string => {
    const data = indexed().nodes.find((n) => n.id === `${MAIN}${id}`)?.data;
    return `${id} ${String(data?.['resolution_status'])} ${String(data?.['resolution_reason'])}`;
  };

  it("indexes with no warnings; the nested function and the callback are main.js's METHODs", () => {
    expect(indexed().warnings).toEqual([]);
    expect(
      indexed()
        .nodes.filter((n) => n.type === 'METHOD' && n.id.startsWith(MAIN))
        .map((n) => n.id.slice(MAIN.length))
        .toSorted(),
    ).toEqual([
      'METHOD:cb',
      'METHOD:cb.map()',
      'METHOD:helper',
      'METHOD:outer',
      'METHOD:outer.helper',
      'METHOD:outer.local',
      'METHOD:top',
    ]);
  });

  it('the CALLS edges: the nested free top() and x(), the outer x(), and (reversed under 465) each call a nested declaration binds, to that declaration', () => {
    expect(
      indexed()
        .edges.filter((e) => e.type === 'CALLS')
        .map(
          (e) =>
            `${e.source} -> ${e.target} ${String(e.data?.['status'])} ${String(e.data?.['confidence'])}`,
        )
        .toSorted(),
    ).toEqual([
      `${MAIN}CALL:outer.helper:0 -> \`src/main.js\`/outer().helper(). resolved 0.9`,
      `${MAIN}CALL:outer.helper:1 -> \`src/main.js\`/top(). resolved 0.9`,
      `${MAIN}CALL:outer.helper:2 -> \`src/h.js\`/x(). resolved 0.8`,
      `${MAIN}CALL:outer:0 -> \`src/main.js\`/outer().helper(). resolved 0.9`,
      `${MAIN}CALL:outer:1 -> \`src/main.js\`/outer().local(). resolved 0.9`,
      `${MAIN}CALL:outer:2 -> \`src/h.js\`/x(). resolved 0.8`,
    ]);
  });

  it('a callback parameter and a computed receiver stay unresolved with their reason; the calls a nested declaration binds wrote an edge, so carry none (reversed under 465)', () => {
    expect(
      ['CALL:outer:0', 'CALL:outer:1', 'CALL:outer.helper:0', 'CALL:cb:0', 'CALL:cb.map():0'].map(
        resolution,
      ),
    ).toEqual([
      'CALL:outer:0 undefined undefined',
      'CALL:outer:1 undefined undefined',
      'CALL:outer.helper:0 undefined undefined',
      'CALL:cb:0 unresolved receiver-unknown',
      'CALL:cb.map():0 unresolved no-definition',
    ]);
  });
});
