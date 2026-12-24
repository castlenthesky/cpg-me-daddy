// unused-function over saves (loop 13 decision 625): one file's save makes a function of another file
// named or not, and the finding goes or comes with it. What a file says of names is worked out from that
// file alone, so after each save the watched store equals a fresh index of the same tree, node for node and
// edge for edge, and the rule says of both what is written here by hand.
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXPORT_FACT_FILES,
  EXPORT_FACT_SAVES,
  FIRST_EXPORT_FACTS,
  type ExportFacts,
} from '../test/support/export-fact-cases';
import { ANALYZE_DEFAULTS } from './analyze/types';
import { unusedFunctions } from './analyze/unused-function';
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

/** `<file> <name>` of every finding, then `<reason> <count>` of what the rule skipped. */
function saidOf(graph: GraphPayload): string[] {
  const { findings, skipped } = unusedFunctions(graph, ANALYZE_DEFAULTS);
  return [
    ...findings.map(({ file, message }) => `${file} ${message.split(' ').at(-1) ?? ''}`),
    ...Object.entries(skipped.METHOD ?? {}).map((entry) => entry.join(' ')),
  ];
}

/** A watch over `files`; each save answers with what the rule then says of the watched graph. */
async function watching(files: Readonly<Record<string, string>>) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-watch-unused-'));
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
    expect(saidOf(fresh)).toEqual(saidOf(watched));
    return saidOf(watched);
  };
  return { save, said: async () => saidOf(await memory.readAll()), graph: () => memory.readAll() };
}

const LONE = ['a.py _f'];
const KEPT = ['name-read-elsewhere 1'];

describe('a save in one file and an unused function of another (loop 13 decision 625)', () => {
  it('Python: the finding goes when the other file names it, and comes back', async () => {
    const w = await watching({ 'a.py': 'def _f():\n    pass\n', 'b.py': 'X = 1\n' });
    expect(await w.said()).toEqual(LONE);
    expect(await w.save('b.py', 'X = "a._f"\n')).toEqual(KEPT);
    expect(await w.save('b.py', 'X = 1  # a._f\n')).toEqual(LONE);
    // A use the resolver links is no skip: there is an edge.
    expect(await w.save('b.py', 'from a import _f\n\n_f()\n')).toEqual([]);
    expect(await w.save('b.py', null)).toEqual(LONE);
  }, 60_000);

  it('Python: a save of the function keeps what the unsaved file says of names', async () => {
    const w = await watching({
      'a.py': 'def _g():\n    pass\n',
      'b.py': 'X = "_f"\n',
      'c.py': 'class C:\n    def _m(self):\n        pass\n',
    });
    expect(await w.said()).toEqual(['a.py _g', 'c.py _m']);
    expect(await w.save('a.py', 'def _f():\n    pass\n')).toEqual(['c.py _m', ...KEPT]);
    expect(await w.save('a.py', 'def _h():\n    pass\n\n\nY = ["_m"]\n')).toEqual([
      'a.py _h',
      ...KEPT,
    ]);
  }, 60_000);

  it('Python: a base of another file gains a base outside, and loses it', async () => {
    const child = 'from b import B\n\n\nclass C(B):\n    def _m(self):\n        pass\n';
    const w = await watching({ 'a.py': child, 'b.py': 'class B:\n    pass\n' });
    expect(await w.said()).toEqual(['a.py _m']);
    const outside = 'from lib import Base\n\n\nclass B(Base):\n    pass\n';
    expect(await w.save('b.py', outside)).toEqual(['outside-base 1']);
    expect(await w.save('b.py', 'class B:\n    pass\n')).toEqual(['a.py _m']);
  }, 60_000);

  it('pyproject.toml: a script names it, then no more', async () => {
    const project = '[project]\nname = "p"\n';
    const w = await watching({ 'a.py': 'def _f():\n    pass\n', 'pyproject.toml': project });
    expect(await w.said()).toEqual(LONE);
    const script = `${project}[project.scripts]\np = "a:_f"\n`;
    expect(await w.save('pyproject.toml', script)).toEqual(KEPT);
    expect(await w.save('pyproject.toml', project)).toEqual(LONE);
  }, 60_000);

  it('TypeScript: the file itself starts and stops naming it', async () => {
    const lone = 'export {};\nfunction f() {}\n';
    const w = await watching({ 'a.ts': lone, 'b.ts': "import './a';\n" });
    expect(await w.said()).toEqual(['a.ts f']);
    expect(await w.save('a.ts', `${lone}export const g = { f };\n`)).toEqual([]);
    expect(await w.save('a.ts', `${lone}// f()\n`)).toEqual(['a.ts f']);
    expect(await w.save('b.ts', 'export const f = 1;\n')).toEqual(['a.ts f']);
  }, 60_000);
});

/** The facts of exported functions as the graph holds them; `null` for a property its node has not. */
function factsIn({ nodes }: GraphPayload): Record<keyof ExportFacts, unknown> {
  const held = (type: string, file: string, property: string): unknown => {
    const found = nodes.filter((n) => n.type === type && n.data?.['file'] === file);
    expect([type, file, found.length]).toEqual([type, file, 1]);
    return found[0]?.data?.[property] ?? null;
  };
  return {
    npm: held('MANIFEST', 'package.json', 'entries'),
    pypi: held('MANIFEST', 'pyproject.toml', 'entries'),
    reexport: held('IMPORT', 'b.ts', 'is_reexport'),
    unread: held('METHOD', 'a.ts', 'name_unread'),
  };
}

describe('a save and the facts of exported functions (loop 14 decision 665)', () => {
  it('each save leaves what the files say now, and nothing of what they said', async () => {
    const w = await watching(EXPORT_FACT_FILES);
    let want = FIRST_EXPORT_FACTS;
    expect(factsIn(await w.graph())).toEqual(want);
    for (const [what, file, text, change] of EXPORT_FACT_SAVES) {
      want = { ...want, ...change };
      // oxlint-disable-next-line no-await-in-loop -- one save after the other; `save` compares a fresh index
      await w.save(file, text);
      // oxlint-disable-next-line no-await-in-loop -- as above
      expect([what, factsIn(await w.graph())]).toEqual([what, want]);
    }
  }, 60_000);
});
