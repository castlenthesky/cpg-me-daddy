// BMO-248 (controller decision 444): a default import of an anonymous default-exported function links
// to its METHOD `default`, end to end through createEngine, the memory store and ts-path, on a planted
// workspace. Every expected value is worked by hand from the extract rule (the anonymous function is
// METHOD `default`, SYMBOL `` `<path>`/default(). ``; its exports entry is `{ name: 'default', local:
// 'default' }` unless the file holds another default export entry) and ts-path's existing rules,
// unchanged (packages/resolve/src/ts-path.ts class doc):
// - rule 6, a call or `new` of one name bound by one import: the import's answer, NAME `default` IN M
//   rule 1 (entries named `default` whose locals are all `default`: `symbolNamed(M, 'default')`,
//   exported, one fqn: resolved), then resolved with confidence 0.8;
// - rule 7, `ns.default()` through `import * as ns`: NAME `default` IN M, then as rule 6;
// - an entry with no local (an object, a class, a call, a file with two default exports) is
//   unresolved `no-definition`; a call whose name a parameter binds is boundLocally and gets no edge;
// - `x.default()` on a parameter: no edge.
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
  'src/anon.js': 'export default function (a) { return a; }\n',
  'src/arrow.ts': 'export default async (b: number) => b;\n',
  'src/obj.js': 'export default { setup() { return 1; } };\n',
  'src/two.js':
    'export default function () { return 1; }\nexport default function () { return 2; }\n',
  'src/cls.js': 'export default class { run() {} }\n',
  'src/value.js': "export default String('x');\n",
  'src/shadow.js': 'function helper() {}\nexport default function (helper) { return helper(); }\n',
  'src/use.js': [
    "import Anon from './anon.js';",
    "import Obj from './obj.js';",
    "import Two from './two.js';",
    "import Cls from './cls.js';",
    "import Value from './value.js';",
    "import * as ns from './anon.js';",
    'export function main(x) {',
    '  Anon(1);',
    '  new Anon(2);',
    '  ns.default(3);',
    '  Obj();',
    '  Two();',
    '  new Cls();',
    '  Value();',
    '  x.default();',
    '}',
    '',
  ].join('\n'),
  'src/use.ts': "import Arrow from './arrow';\nexport async function run() { return Arrow(1); }\n",
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

describe('a default import of an anonymous default function links to METHOD default (BMO-248)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-default-'));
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

  /** Every CALLS edge as `"<CALL id> -> <target> <status> <confidence>"`, sorted. */
  const calls = (): string[] =>
    indexed()
      .edges.filter((e) => e.type === 'CALLS')
      .map(
        (e) =>
          `${e.source} -> ${e.target} ${String(e.data?.['status'])} ${String(e.data?.['confidence'])}`,
      )
      .toSorted();

  /** The CALL node `id`'s resolution status. */
  const status = (id: string): unknown =>
    indexed().nodes.find((n) => n.id === id)?.data?.['resolution_status'];

  // Decision 444 (sprint 11D) reverses A3 for JavaScript: obj.js's object member is METHOD
  // default.setup (decision 415's `default` anchor), TypeScript's answer for the same source; it is
  // inline, binds no name and defines no SYMBOL, so `Obj()` below still links to nothing.
  it('indexes with no warnings, each anonymous function is METHOD default, an object default member default.setup', () => {
    expect(indexed().warnings).toEqual([]);
    expect(
      indexed()
        .nodes.filter((n) => n.type === 'METHOD' && n.id.includes(':METHOD:default'))
        .map((n) => n.id)
        .toSorted(),
    ).toEqual([
      'file:src/anon.js:METHOD:default',
      'file:src/arrow.ts:METHOD:default',
      'file:src/cls.js:METHOD:default.run',
      'file:src/obj.js:METHOD:default.setup',
      'file:src/shadow.js:METHOD:default',
      'file:src/two.js:METHOD:default',
      'file:src/two.js:METHOD:default:1',
    ]);
  });

  it('a call, a `new` and `ns.default()` link to it at 0.8, from JavaScript and TypeScript alike', () => {
    expect(calls()).toEqual([
      'file:src/use.js:CALL:main:0 -> `src/anon.js`/default(). resolved 0.8',
      'file:src/use.js:CALL:main:1 -> `src/anon.js`/default(). resolved 0.8',
      'file:src/use.js:CALL:main:2 -> `src/anon.js`/default(). resolved 0.8',
      // `new Cls()`: the anonymous default class (loop 13 decision 617).
      'file:src/use.js:CALL:main:5 -> `src/cls.js`/default# resolved 0.8',
      'file:src/use.ts:CALL:run:0 -> `src/arrow.ts`/default(). resolved 0.8',
    ]);
    // A resolved CALL node carries no resolution status: its edge does.
    for (const id of [
      'file:src/use.js:CALL:main:0',
      'file:src/use.js:CALL:main:1',
      'file:src/use.js:CALL:main:2',
      'file:src/use.ts:CALL:run:0',
    ]) {
      expect(status(id)).toBeUndefined();
    }
  });

  it('stays unlinked: an object default, a two-default file, a default call, `x.default()`', () => {
    for (const n of [3, 4, 6, 7]) {
      expect(status(`file:src/use.js:CALL:main:${String(n)}`)).toBe('unresolved');
    }
  });

  it('a parameter that shadows a module-level function: its call gets no edge', () => {
    expect(status('file:src/shadow.js:CALL:default:0')).toBe('unresolved');
    expect(calls().filter((row) => row.startsWith('file:src/shadow.js'))).toEqual([]);
  });
});
