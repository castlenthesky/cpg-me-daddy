// REFERENCES over saves (loop 13 decisions 596 and 597): after each save the watched memory store
// equals a fresh index of the same tree, edge for edge, and holds the REFERENCES written here by hand.
// A save resolves the saved file and the files whose answers it changed; every other file is held, and
// a held file's edges are written anew when its answers are asked again. So each step below changes
// the file of the function, and the edge checked is another file's.
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;

const roots: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

type Backend = WatchBackend & { fire(...events: RawWatchEvent[]): void };
function fakeBackend(): Backend {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  return {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const entries = (data: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify(Object.entries(data).toSorted(([x], [y]) => byText(x, y)));
/** Every node (but its write's `version` and `indexed_at`) and every edge, with their properties. */
const shapeOf = (g: GraphPayload): string[] =>
  [
    ...g.nodes.map((n) => {
      const { version: _version, indexed_at: _at, ...rest } = n.data ?? {};
      return `${n.id} ${entries(rest)}`;
    }),
    ...g.edges.map((e) => `${e.source} -${String(e.type)}-> ${e.target} ${entries(e.data)}`),
  ].toSorted(byText);

async function freshIndex(root: string): Promise<GraphPayload> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
  return memory.readAll();
}

/** `<file>:<line>:<column> -> <fqn>` of every REFERENCES edge; `?` for a target that is no node. */
function usesOf(g: GraphPayload): string[] {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  return g.edges
    .filter((e) => e.type === 'REFERENCES')
    .map((e) => {
      const file = String(byId.get(e.source)?.data?.['file']);
      const to = byId.get(e.target)?.data?.['fqn'];
      const at = `${String(e.data?.['line'])}:${String(e.data?.['column'])}`;
      return `${file}:${at} -> ${typeof to === 'string' ? to.replaceAll('`', '') : '?'}`;
    })
    .toSorted(byText);
}

/** A watch over `files`, each save followed by the REFERENCES and what a fresh index has otherwise. */
async function watching(files: Readonly<Record<string, string>>) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-watch-references-'));
  roots.push(root);
  await Promise.all(Object.entries(files).map(([f, text]) => writeFile(join(root, f), text)));
  const backend = fakeBackend();
  const memory = createMemoryStore();
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: memory, watchBackend: backend },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = (): number => events.filter((e) => e.kind === 'batch').length;

  /** Writes `text` at `file`, or deletes it, and waits for its batch. */
  const save = async (file: string, text: string | null): Promise<string[]> => {
    const before = batches();
    const path = join(root, file);
    await (text === null ? unlink(path) : writeFile(path, text));
    const kind = text === null ? 'deleted' : 'changed';
    backend.fire({ kind, path, entry: 'file', observedAt: Date.now() });
    await until(() => batches() > before, `the batch of ${file}`);
    const watched = await memory.readAll();
    const fresh = await freshIndex(root);
    expect(shapeOf(watched)).toEqual(shapeOf(fresh));
    return usesOf(watched);
  };
  return {
    save,
    uses: async () => usesOf(await memory.readAll()),
    graph: async () => memory.readAll(),
  };
}

const LANGUAGES = [
  {
    language: 'TypeScript',
    lib: 'lib.ts',
    use: 'use.ts',
    helper: 'export function helper() {}\n',
    moved: '// one line more\nexport function helper() {}\n',
    renamed: 'export function helped() {}\n',
    value: 'export const helper = 1;\n',
    using: "import { helper } from './lib';\nsetTimeout(helper, 1);\n",
    also: "import { helper } from './lib';\nsetTimeout(1, helper); setTimeout(helper, 1);\n",
    edge: 'use.ts:2:11 -> lib.ts/helper().',
    both: ['use.ts:2:14 -> lib.ts/helper().', 'use.ts:2:34 -> lib.ts/helper().'],
  },
  {
    // Loop 13, sprint 13Y-a: the function is the namespace's, and so is the edge.
    language: 'a TypeScript namespace',
    lib: 'lib.ts',
    use: 'use.ts',
    helper: 'export namespace A {\n  export function helper() {}\n}\n',
    moved: 'export namespace A {\n  const x = 1;\n  export function helper() {}\n}\n',
    renamed: 'export namespace A {\n  export function helped() {}\n}\n',
    value: 'export namespace A {\n  export const helper = 1;\n}\n',
    using: "import { A } from './lib';\nsetTimeout(A.helper, 1);\n",
    also: "import { A } from './lib';\nsetTimeout(1, A.helper); setTimeout(A.helper, 1);\n",
    edge: 'use.ts:2:13 -> lib.ts/A/helper().',
    both: ['use.ts:2:16 -> lib.ts/A/helper().', 'use.ts:2:38 -> lib.ts/A/helper().'],
  },
  {
    language: 'JavaScript',
    lib: 'lib.js',
    use: 'use.js',
    helper: 'export function helper() {}\n',
    moved: '// one line more\nexport function helper() {}\n',
    renamed: 'export function helped() {}\n',
    value: 'export const helper = 1;\n',
    using: "import { helper } from './lib.js';\nsetTimeout(helper, 1);\n",
    also: "import { helper } from './lib.js';\nsetTimeout(1, helper); setTimeout(helper, 1);\n",
    edge: 'use.js:2:11 -> lib.js/helper().',
    both: ['use.js:2:14 -> lib.js/helper().', 'use.js:2:34 -> lib.js/helper().'],
  },
  {
    language: 'Python',
    lib: 'lib.py',
    use: 'use.py',
    helper: 'def helper(): ...\n',
    moved: '# one line more\ndef helper(): ...\n',
    renamed: 'def helped(): ...\n',
    value: 'helper = 1\n',
    using: 'from lib import helper\nprint(helper)\n',
    also: 'from lib import helper\nprint(1, helper); print(helper)\n',
    edge: 'use.py:2:6 -> lib.py/helper().',
    both: ['use.py:2:24 -> lib.py/helper().', 'use.py:2:9 -> lib.py/helper().'],
  },
] as const;

describe.each(LANGUAGES)('a save gives the REFERENCES of a fresh index: $language', (l) => {
  it('the function`s file replaced keeps the edge; the name gone, or no function, drops it', async () => {
    const w = await watching({ [l.lib]: l.helper, [l.use]: l.using });
    expect(await w.uses()).toEqual([l.edge]);
    expect(await w.save(l.lib, l.moved)).toEqual([l.edge]);
    expect(await w.save(l.lib, l.renamed)).toEqual([]);
    expect(await w.save(l.lib, l.helper)).toEqual([l.edge]);
    expect(await w.save(l.lib, l.value)).toEqual([]);
    expect(await w.save(l.lib, l.moved)).toEqual([l.edge]);
  });

  it('the function`s file deleted leaves no edge to nothing; made again, the edge is back', async () => {
    const w = await watching({ [l.lib]: l.helper, [l.use]: l.using });
    expect(await w.save(l.lib, null)).toEqual([]);
    expect(await w.save(l.lib, l.helper)).toEqual([l.edge]);
  });

  it('the using file saved: its edges are the ones it has now', async () => {
    const w = await watching({ [l.lib]: l.helper, [l.use]: l.using });
    expect(await w.save(l.use, l.also)).toEqual(l.both);
    expect(await w.save(l.use, l.using)).toEqual([l.edge]);
    expect(await w.save(l.use, null)).toEqual([]);
  });
});

describe.each(['ts', 'js'] as const)('a class field that holds a function (597, .%s)', (ext) => {
  const from = ext === 'js' ? './panel.js' : './panel';
  const holds = 'export class Panel { onUnload = () => {}; }\n';
  const plain = 'export class Panel { onUnload = 1; }\n';
  const files = {
    [`panel.${ext}`]: holds,
    [`app.${ext}`]: `import { Panel } from '${from}';\nconst panel = new Panel();\nsetTimeout(panel.onUnload, 1);\n`,
  };
  const edge = `app.${ext}:3:17 -> panel.${ext}/Panel#onUnload.`;

  it('turned into a plain value, the use in the other file goes; turned back, it returns', async () => {
    const w = await watching(files);
    expect(await w.uses()).toEqual([edge]);
    expect(await w.save(`panel.${ext}`, plain)).toEqual([]);
    expect(await w.save(`panel.${ext}`, holds)).toEqual([edge]);
  });

  it('the using file saved while the class is held keeps the use', async () => {
    const w = await watching(files);
    const text = files[`app.${ext}`] ?? '';
    expect(await w.save(`app.${ext}`, `${text}setTimeout(1);\n`)).toEqual([edge]);
  });
});

// Loop 13 decision 642: what an import of a namespace says changes with what the namespace holds, though the file may
// declare no other node.
it('a save that gives a namespace a value, or takes it, changes what its importers say', async () => {
  const w = await watching({
    'lib.ts': 'export namespace A { export type helper = 1 }\n',
    'use.ts': "import { A } from './lib';\nsetTimeout(A.helper, 1);\n",
  });
  const said = async (): Promise<unknown> => {
    const { nodes } = await w.graph();
    const data = nodes.find((n) => n.type === 'IMPORT')?.data;
    return data?.['resolution_reason'] ?? data?.['target_symbol'];
  };
  expect(await said()).toEqual(['type-only-namespace']);
  // `save` compares the whole graph with a fresh index of the same files.
  expect(await w.save('lib.ts', 'export namespace A { export function helper() {} }\n')).toEqual([
    'use.ts:2:13 -> lib.ts/A/helper().',
  ]);
  expect(await said()).toEqual(['`lib.ts`/A.']);
  expect(await w.save('lib.ts', 'export namespace A { function helper() {} }\n')).toEqual([]);
  expect(await w.save('lib.ts', 'export namespace A {}\n')).toEqual([]);
  expect(await said()).toEqual(['type-only-namespace']);
  expect(await w.save('lib.ts', 'export declare namespace A { const v: 1 }\n')).toEqual([]);
  expect(await said()).toEqual(['no-definition']);
  expect(await w.save('lib.ts', 'export const A = { helper() {} };\n')).toEqual([
    'use.ts:2:13 -> lib.ts/A.helper().',
  ]);
});
