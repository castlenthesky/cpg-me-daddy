// A watched graph equals a fresh index of the same tree (BMO-147; owner decision 2026-11-29, stop-list
// 188). After every batch of a watch over a small Python workspace whose files import each other, the
// watched memory store holds exactly the node ids and edges (with their data) that indexing the tree
// on disk into a new store gives, and a host that folds every batch's deltas onto the snapshot it read
// after ready holds the same ids and edges. The oracle is that fresh index, plus, in the scripted case,
// the ids the owner's rule names: a write removes every SYMBOL it leaves with no incoming edge, and a
// SYMBOL another file still reaches stays. The seeded sequences use a test-local LCG (no fast-check in
// app tests), and their anti-vacuity counts prove they produce swept SYMBOLs of both cases, a SYMBOL
// kept by another file's reference, renames, re-pointed imports and imports left with no target.

import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyGraphDelta, type GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};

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
      return {
        capabilities,
        close: async () => {
          onEvents = undefined;
        },
      };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const edgeLine = (e: GraphPayload['edges'][number]): string =>
  `${e.source} -${String(e.type)}-> ${e.target} ${JSON.stringify(Object.entries(e.data ?? {}).toSorted(([x], [y]) => byText(x, y)))}`;

interface Shape {
  readonly ids: readonly string[];
  readonly edges: readonly string[];
}
/** Node ids, and edges with their data, each sorted; edges as a multiset. */
const shapeOf = (g: GraphPayload): Shape => ({
  ids: g.nodes.map((n) => n.id).toSorted(byText),
  edges: g.edges.map(edgeLine).toSorted(byText),
});

/** Indexes `root` into a new memory store with the engine's default resolvers. */
async function freshIndex(root: string): Promise<GraphPayload> {
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  return memory.readAll();
}

/** A test-local LCG: each draw is from the high bits (`>>> 16`), since the low bits alternate. */
function lcg(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % n;
  };
}
const unique = (xs: readonly string[]): string[] => [...new Set(xs)];
const incomingOf = (g: GraphPayload, id: string) => g.edges.filter((e) => e.target === id);
/** Each IMPORTS edge's source and target (an IMPORT site has at most one). */
const importTargets = (g: GraphPayload): Map<string, string> =>
  new Map(g.edges.filter((e) => e.type === 'IMPORTS').map((e) => [e.source, e.target]));

type BatchEvent = Extract<WatchEvent, { kind: 'batch' }>;
interface Written {
  readonly op: WriteOp;
  readonly receipt: WriteReceipt;
}

/** A watch over `root` whose memory store records every write and its receipt. */
async function watching(root: string, budget = 60_000) {
  const backend = fakeBackend();
  const memory = createMemoryStore();
  const writes: Written[] = [];
  const recording: MemoryStore = {
    ...memory,
    async write(op) {
      const receipt = await memory.write(op);
      writes.push({ op, receipt });
      return receipt;
    },
  };
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    { memoryStore: recording, watchBackend: backend },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  running.push(
    engine.watch(
      // Decision 264: by default a cascade budget no save here reaches, so a save resolves its whole
      // cascade.
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: budget }, session },
      (e) => events.push(e),
      controller.signal,
    ),
  );
  await until(() => events.some((e) => e.kind === 'ready'), 'ready');
  const batches = (): BatchEvent[] => events.filter((e): e is BatchEvent => e.kind === 'batch');
  // The host's picture: the snapshot read after ready, then every batch's deltas in order.
  let picture: GraphPayload = { ...(await memory.readAll()), seq: 0 };
  const outcomes: string[] = [];
  let folded = 0;
  const fire = async (...raws: RawWatchEvent[]): Promise<BatchEvent> => {
    const before = batches().length;
    backend.fire(...raws);
    await until(() => batches().length > before, 'a batch');
    for (const batch of batches().slice(folded)) {
      for (const delta of batch.deltas) {
        const result = applyGraphDelta(picture, delta);
        outcomes.push(result.outcome);
        if (result.outcome === 'applied') picture = result.payload;
      }
    }
    folded = batches().length;
    // Decision 264: the batch's own event, never the cascade event that follows it.
    const own = batches()
      .slice(before)
      .find((e) => e.cause !== 'cascade');
    if (own === undefined) throw new Error('no batch');
    return own;
  };
  /** The cascade event that follows `batch` at once (C-WATCH INV-33), if any. */
  const cascadeAfter = (batch: BatchEvent): BatchEvent | undefined => {
    const next = events[events.indexOf(batch) + 1];
    return next?.kind === 'batch' && next.cause === 'cascade' ? next : undefined;
  };
  return { memory, writes, events, fire, cascadeAfter, picture: () => picture, outcomes };
}

const event = (root: string, kind: RawWatchEvent['kind'], path: string): RawWatchEvent => ({
  kind,
  path: join(root, path),
  entry: 'file',
  observedAt: Date.now(),
});

/** What every step must hold: the store equals a fresh index, and the picture equals the store. */
async function problemsAfter(
  root: string,
  w: Awaited<ReturnType<typeof watching>>,
  step: string,
): Promise<unknown[]> {
  const problems: unknown[] = [];
  const store = shapeOf(await w.memory.readAll());
  const fresh = shapeOf(await freshIndex(root));
  if (JSON.stringify(store) !== JSON.stringify(fresh)) {
    const onlyStore = store.ids.filter((id) => !fresh.ids.includes(id));
    const onlyFresh = fresh.ids.filter((id) => !store.ids.includes(id));
    const edgesOnlyStore = store.edges.filter((x) => !fresh.edges.includes(x));
    const edgesOnlyFresh = fresh.edges.filter((x) => !store.edges.includes(x));
    problems.push({ step, onlyStore, onlyFresh, edgesOnlyStore, edgesOnlyFresh });
  }
  const picture = shapeOf(w.picture());
  if (
    JSON.stringify(picture.ids) !== JSON.stringify(store.ids) ||
    JSON.stringify(unique(picture.edges)) !== JSON.stringify(unique(store.edges))
  ) {
    problems.push({
      step,
      pictureOnly: picture.ids.filter((id) => !store.ids.includes(id)),
      storeOnly: store.ids.filter((id) => !picture.ids.includes(id)),
    });
  }
  if (w.outcomes.some((o) => o !== 'applied')) problems.push({ step, outcomes: w.outcomes });
  return problems;
}

describe('a watched graph equals a fresh index (BMO-147)', () => {
  // Reworked for BMO-204: a.py's LOADS reaches b.py's module SYMBOL, so b.py's delete-file keeps it
  // and a.py's rewrite sweeps it with f (code-unit order).
  it("decision 264, review B8: at a budget of 0 the drain rewrites a.py, and its delta carries the SYMBOLs that write's sweep removed", async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-orphans-'));
    roots.push(root);
    await writeFile(join(root, 'a.py'), 'from b import f\n\n\nf()\n');
    await writeFile(join(root, 'b.py'), 'def f():\n    pass\n');
    const w = await watching(root, 0);
    await rm(join(root, 'b.py'));
    const deleted = await w.fire(event(root, 'deleted', 'b.py'));
    expect(deleted.deltas.map((d) => [d.producer, d.file, d.removedSymbolIds ?? []])).toEqual([
      ['filesystem', 'b.py', []],
      ['code', 'b.py', []],
    ]);
    const marked = w.cascadeAfter(deleted);
    expect([marked?.origins, marked?.deltas]).toEqual([['b.py'], []]);
    const at = w.events.indexOf(deleted);
    await until(() => w.events.length > at + 2, 'the drain step');
    const drain = w.events[at + 2];
    if (drain?.kind !== 'batch') throw new Error('no drain event');
    expect([drain.cause, drain.origins]).toEqual(['cascade', ['b.py']]);
    expect(drain.deltas.map((d) => [d.producer, d.file, d.removedSymbolIds ?? []])).toEqual([
      ['code', 'a.py', ['`b.py`/', '`b.py`/f().']],
    ]);
  }, 30_000);

  it("the controller's steps: delete a definer, rename a file, delete one caller, then the last", async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-orphans-'));
    roots.push(root);
    const files: Record<string, string> = {
      'a.py': 'from b import f\n\n\nf()\nlen([])\n',
      'b.py': 'def f():\n    pass\n',
      'c.py': 'len([])\n',
      'd.py': 'x = 1\n',
    };
    for (const [path, text] of Object.entries(files)) {
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      await writeFile(join(root, path), text);
    }
    const w = await watching(root);
    const ids = async (): Promise<string[]> => (await w.memory.readAll()).nodes.map((n) => n.id);
    const len = async (): Promise<string[]> =>
      (await w.memory.readAll()).nodes
        .filter((n) => n.type === 'SYMBOL' && n.id.endsWith('len().'))
        .map((n) => n.id);
    const problems: unknown[] = [];
    const [lenId] = await len();
    expect(lenId).toBeDefined();

    // 1. b.py goes: its module SYMBOL and f once a.py's rewrite drops the last edges into them
    //    (case 2; BMO-204: a.py's LOADS reached the module SYMBOL).
    await rm(join(root, 'b.py'));
    const deleted = await w.fire(event(root, 'deleted', 'b.py'));
    problems.push(...(await problemsAfter(root, w, 'delete b.py')));
    expect((await ids()).filter((id) => id.startsWith('`b.py`/'))).toEqual([]);
    // Round two (review R8): each delta carries the ids its own op's write swept. Reworked for
    // BMO-204: b.py's delete-file sweeps nothing (a.py's LOADS still reached its module SYMBOL, its
    // CALLS and IMPORTS f), then a.py's rewrite (a dependent) sweeps both, which decision 264 moves
    // to the cascade event that follows the batch's own.
    expect(deleted.deltas.map((d) => [d.producer, d.file, d.removedSymbolIds ?? []])).toEqual([
      ['filesystem', 'b.py', []],
      ['code', 'b.py', []],
    ]);
    const cascade = w.cascadeAfter(deleted);
    expect(cascade?.origins).toEqual(['b.py']);
    expect(cascade?.deltas.map((d) => [d.producer, d.file, d.removedSymbolIds ?? []])).toEqual([
      ['code', 'a.py', ['`b.py`/', '`b.py`/f().']],
    ]);

    // 2. d.py becomes e.py, one moved change: d's SYMBOLs go, e's arrive.
    await rename(join(root, 'd.py'), join(root, 'e.py'));
    const moved = await w.fire(event(root, 'deleted', 'd.py'), event(root, 'created', 'e.py'));
    expect(moved.changes.map((c) => c.kind)).toEqual(['moved']);
    problems.push(...(await problemsAfter(root, w, 'rename d.py e.py')));
    expect((await ids()).filter((id) => id.startsWith('`d.py`/'))).toEqual([]);
    expect(await ids()).toContain('`e.py`/x.');

    // 3. c.py goes: len() stays, since a.py still calls it (acceptance 2).
    await rm(join(root, 'c.py'));
    await w.fire(event(root, 'deleted', 'c.py'));
    problems.push(...(await problemsAfter(root, w, 'delete c.py')));
    expect(await len()).toEqual([lenId]);

    // 4. a.py stops calling len(): its last incoming edge goes, and the SYMBOL with it (case 2).
    await writeFile(join(root, 'a.py'), 'x = 2\n');
    await w.fire(event(root, 'changed', 'a.py'));
    problems.push(...(await problemsAfter(root, w, 'change a.py')));
    expect(await len()).toEqual([]);
    expect(problems).toEqual([]);
  });

  it('seeded sequences of create, change, delete and rename: every step equals a fresh index', async () => {
    const MODULES = ['a', 'b', 'c', 'd'];
    const NAMES = ['f', 'g', 'h'];
    /** A module that imports names from the others (some it never defines), defines some, calls some. */
    const source = (r: (n: number) => number, self: string): string => {
      const others = MODULES.filter((m) => m !== self);
      const lines: string[] = [];
      const imported: string[] = [];
      for (let i = 0; i < 1 + r(2); i += 1) {
        const name = NAMES[r(NAMES.length)] ?? 'f';
        lines.push(`from ${others[r(others.length)] ?? 'a'} import ${name}`);
        imported.push(name);
      }
      for (const name of NAMES) if (r(2) === 0) lines.push(`def ${name}():\n    pass`);
      for (const name of imported) if (r(2) === 0) lines.push(`${name}()`);
      if (r(3) === 0) lines.push('len([])');
      if (r(3) === 0) lines.push(`class K(${imported[0] ?? 'object'}):\n    pass`);
      return `${lines.join('\n')}\n`;
    };

    const seen = {
      sweptByDelete: 0,
      sweptByReplace: 0,
      sweptForeign: 0,
      keptReferenced: 0,
      moves: 0,
      repointed: 0,
      unresolvedImports: 0,
    };
    const problems: unknown[] = [];
    const steps: string[] = [];

    for (const seed of [11, 23, 37, 41, 53, 67, 79, 97]) {
      const r = lcg(seed);
      const root = await mkdtemp(join(tmpdir(), 'cpg-orphans-'));
      roots.push(root);
      const present = new Map<string, string>();
      for (const m of ['a', 'b']) {
        const text = source(r, m);
        present.set(`${m}.py`, text);
        // oxlint-disable-next-line no-await-in-loop -- one file after the other
        await writeFile(join(root, `${m}.py`), text);
      }
      // oxlint-disable-next-line no-await-in-loop -- one watch per seed
      const w = await watching(root);
      for (let step = 0; step < 12; step += 1) {
        const absent = MODULES.map((m) => `${m}.py`).filter((p) => !present.has(p));
        const held = [...present.keys()].toSorted(byText);
        const kinds = [
          ...(absent.length > 0 ? ['create'] : []),
          ...(held.length > 0 ? ['change', 'delete'] : []),
          ...(held.length > 0 && absent.length > 0 ? ['rename'] : []),
        ];
        const kind = kinds[r(kinds.length)];
        const from = held[r(Math.max(held.length, 1))] ?? 'a.py';
        const to = absent[r(Math.max(absent.length, 1))] ?? 'a.py';
        // oxlint-disable-next-line no-await-in-loop -- one step after the other
        const before = await w.memory.readAll();
        const writesBefore = w.writes.length;
        let fired: RawWatchEvent[];
        if (kind === 'create' || kind === 'change') {
          const path = kind === 'create' ? to : from;
          const text = source(r, path.slice(0, 1));
          present.set(path, text);
          // oxlint-disable-next-line no-await-in-loop -- one step after the other
          await writeFile(join(root, path), text);
          fired = [event(root, kind === 'create' ? 'created' : 'changed', path)];
          steps.push(`${String(seed)}: ${kind} ${path}`);
        } else if (kind === 'delete') {
          present.delete(from);
          // oxlint-disable-next-line no-await-in-loop -- one step after the other
          await rm(join(root, from));
          fired = [event(root, 'deleted', from)];
          steps.push(`${String(seed)}: delete ${from}`);
        } else {
          present.set(to, present.get(from) ?? '');
          present.delete(from);
          // oxlint-disable-next-line no-await-in-loop -- one step after the other
          await rename(join(root, from), join(root, to));
          fired = [event(root, 'deleted', from), event(root, 'created', to)];
          steps.push(`${String(seed)}: rename ${from} ${to}`);
        }
        // oxlint-disable-next-line no-await-in-loop -- one step after the other
        const batch = await w.fire(...fired);
        // oxlint-disable-next-line no-await-in-loop -- one step after the other
        problems.push(...(await problemsAfter(root, w, steps.at(-1) ?? '')));

        // Anti-vacuity: what this step did.
        // oxlint-disable-next-line no-await-in-loop -- one step after the other
        const after = await w.memory.readAll();
        if (batch.changes.some((c) => c.kind === 'moved')) seen.moves += 1;
        for (const { op, receipt } of w.writes.slice(writesBefore)) {
          const swept = receipt.removedSymbolIds ?? [];
          if (swept.length === 0 || (op.kind !== 'delete-file' && op.kind !== 'replace-file')) {
            continue;
          }
          if (op.kind === 'delete-file') seen.sweptByDelete += 1;
          else seen.sweptByReplace += 1;
          if (op.kind === 'replace-file' && swept.some((id) => !id.startsWith(`\`${op.file}\`/`))) {
            seen.sweptForeign += 1;
          }
        }
        for (const node of after.nodes) {
          if (node.type !== 'SYMBOL') continue;
          const now = incomingOf(after, node.id);
          const was = incomingOf(before, node.id);
          if (now.length > 0 && was.length > now.length && !now.some((e) => e.type === 'DEFINES')) {
            seen.keptReferenced += 1;
          }
        }
        for (const [importer, target] of importTargets(after)) {
          const was = importTargets(before).get(importer);
          if (was !== undefined && was !== target) seen.repointed += 1;
        }
        const imported = new Set(
          after.edges.filter((e) => e.type === 'IMPORTS').map((e) => e.source),
        );
        seen.unresolvedImports += after.nodes.filter(
          (n) => n.type === 'IMPORT' && !imported.has(n.id),
        ).length;
      }
    }

    expect(problems).toEqual([]);
    expect(steps).toHaveLength(96);
    // Every count below is a shape the property is about; each must have happened at least once.
    expect(Object.entries(seen).filter(([, count]) => count === 0)).toEqual([]);
  }, 120_000);
});
