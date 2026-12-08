// BMO-186 (controller decisions 347a, 347b; owner decision 346): a stored graph picks up extractor
// changes. index asks the engine's extractBuild, every replace-file carries it (C-STORE INV-30), so
// a FILE another build wrote is rewritten on the next index, and nothing is rewritten when the build
// is the one that wrote it. This is the unit's end proof in miniature: index with build A, index
// with build B (every covered file rewritten), index with B again (nothing rewritten). Expected
// values from EngineDeps.extractBuild's doc and C-STORE INV-30, never from a run.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeNodeId, type GraphPayload, type WorkspacePath, isWorkspacePath } from '@cpg/model';
import { createParseService } from '@cpg/parse';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineDeps } from './engine';
import { createEngine } from './engine';
import { EngineError } from './falkor-session';
import type { IndexReport, StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const never = new AbortController().signal;
const noop = (): void => {};
const BUILD_A = 'a0'.repeat(32);
const BUILD_B = 'b0'.repeat(32);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});
async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-extract-build-'));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  return root;
}
function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

/** One write the engine sent and what the store answered (undefined: it threw). */
interface Written {
  readonly op: WriteOp;
  readonly receipt: WriteReceipt | undefined;
}
/** A MemoryStore that records each write and its receipt. */
function recorded(memory: MemoryStore = createMemoryStore()) {
  const writes: Written[] = [];
  const sink: MemoryStore = {
    ...memory,
    async write(op) {
      const at = writes.push({ op, receipt: undefined }) - 1;
      const receipt = await memory.write(op);
      writes[at] = { op, receipt };
      return receipt;
    },
  };
  return { memory, sink, writes };
}

/** An engine on `sink` whose extractBuild answers `answer()`, counting the calls. */
function buildEngine(sink: MemoryStore, answer: () => Promise<string>, deps: EngineDeps = {}) {
  let calls = 0;
  const engine = createEngine(
    { version: '0', consumers: HEADLESS },
    {
      ...deps,
      memoryStore: sink,
      extractBuild: () => {
        calls += 1;
        return answer();
      },
    },
  );
  return { engine, calls: () => calls };
}
async function indexOnce(
  engine: ReturnType<typeof createEngine>,
  root: string,
): Promise<IndexReport> {
  const session = await engine.connect(TARGET, { readOnly: false });
  try {
    return await engine.index({ config: { root }, session, resumeFrom: null }, noop, never);
  } finally {
    await session.close();
  }
}
async function payloadOf(memory: MemoryStore): Promise<GraphPayload> {
  await memory.open();
  try {
    return await memory.readAll();
  } finally {
    await memory.close();
  }
}
const show = (value: unknown): string => (typeof value === 'string' ? value : '-');
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Every node (but its extract_build and version) and every edge, as sorted text. */
const strip = (p: GraphPayload): string[] =>
  [
    ...p.nodes.map((n) => {
      const { extract_build: _b, version: _v, ...rest } = n.data ?? {};
      const entries = Object.entries(rest).toSorted(([x], [y]) => byText(x, y));
      return JSON.stringify([n.id, n.type, n.name ?? null, entries]);
    }),
    ...p.edges.map((e) => JSON.stringify([e.source, e.type, e.target, e.data ?? {}])),
  ].toSorted(byText);
const fileData = (p: GraphPayload, path: string): Readonly<Record<string, unknown>> | undefined =>
  p.nodes.find((n) => n.id === makeNodeId({ form: 'file', path: wp(path) }))?.data;
/** FILE path -> [status, extract_build] ('-' for an absent property), code-unit order. */
async function fileBuilds(memory: MemoryStore): Promise<string[]> {
  const rows: string[] = [];
  for (const node of (await payloadOf(memory)).nodes) {
    if (node.type !== 'FILE') continue;
    const data = node.data ?? {};
    rows.push(`${show(data['path'])} ${show(data['status'])} ${show(data['extract_build'])}`);
  }
  return rows.toSorted(byText);
}
/** Each replace-file a run wrote, as `<file> <build> <applied|reason>`, in write order. */
const replaceLines = (writes: readonly Written[]): string[] =>
  writes
    .filter((w) => w.op.kind === 'replace-file')
    .map((w) => {
      const op = w.op.kind === 'replace-file' ? w.op : undefined;
      const answer =
        w.receipt === undefined
          ? 'threw'
          : w.receipt.applied
            ? 'applied'
            : (w.receipt.notApplied?.reason ?? 'not applied');
      return `${op?.file ?? ''} ${op?.build ?? ''} ${answer}`;
    });

// b.py imports a.py (so a resolve edge rides on b.py's op), c.ts is TypeScript, d.py fails to
// parse (planted below: an error FILE), notes.md has no extractor (a FILE the code tier never
// writes: no status, so no build).
const FILES = {
  'a.py': 'def f():\n    return 1\n',
  'b.py': 'from a import f\n\nf()\n',
  'c.ts': 'export const c = 1;\n',
  'd.py': 'x = 1\n',
  'notes.md': '# notes\n',
};
/** The real parse service, whose parse of d.py fails (an error FILE: C-STORE INV-26). */
const failingD: NonNullable<EngineDeps['createParseService']> = (options) => {
  const service = createParseService(options);
  return {
    ...service,
    parse: (request) =>
      request.key === 'd.py'
        ? Promise.resolve({
            ok: false,
            error: { code: 'no-tree', message: 'planted parse failure' },
          })
        : service.parse(request),
  };
};

describe('index carries the extraction build (BMO-186, C-STORE INV-30)', () => {
  it('build A, then build B, then B again: B rewrites every covered file, the second B rewrites none', async () => {
    const root = await tree(FILES);
    const store = recorded();
    const deps = { createParseService: failingD };

    const a = buildEngine(store.sink, () => Promise.resolve(BUILD_A), deps);
    await indexOnce(a.engine, root);
    expect(a.calls()).toBe(1);
    expect(replaceLines(store.writes)).toEqual([
      `a.py ${BUILD_A} applied`,
      `b.py ${BUILD_A} applied`,
      `c.ts ${BUILD_A} applied`,
      `d.py ${BUILD_A} applied`,
    ]);
    expect(await fileBuilds(store.memory)).toEqual([
      `a.py ready ${BUILD_A}`,
      `b.py ready ${BUILD_A}`,
      `c.ts ready ${BUILD_A}`,
      `d.py error ${BUILD_A}`,
      'notes.md - -',
    ]);

    // Nothing on disk changed: only the build did.
    const b = buildEngine(store.sink, () => Promise.resolve(BUILD_B), deps);
    const firstB = store.writes.length;
    await indexOnce(b.engine, root);
    expect(b.calls()).toBe(1);
    expect(replaceLines(store.writes.slice(firstB))).toEqual([
      `a.py ${BUILD_B} applied`,
      `b.py ${BUILD_B} applied`,
      `c.ts ${BUILD_B} applied`,
      `d.py ${BUILD_B} applied`,
    ]);
    expect(await fileBuilds(store.memory)).toEqual([
      `a.py ready ${BUILD_B}`,
      `b.py ready ${BUILD_B}`,
      `c.ts ready ${BUILD_B}`,
      `d.py error ${BUILD_B}`,
      'notes.md - -',
    ]);

    const secondB = store.writes.length;
    const versions = (await payloadOf(store.memory)).nodes
      .filter((n) => n.type === 'FILE')
      .map((n) => [n.data?.['path'], n.data?.['version']]);
    await indexOnce(b.engine, root);
    expect(b.calls()).toBe(2);
    expect(replaceLines(store.writes.slice(secondB))).toEqual([
      `a.py ${BUILD_B} revision-unchanged`,
      `b.py ${BUILD_B} revision-unchanged`,
      `c.ts ${BUILD_B} revision-unchanged`,
      `d.py ${BUILD_B} revision-unchanged`,
    ]);
    expect(
      (await payloadOf(store.memory)).nodes
        .filter((n) => n.type === 'FILE')
        .map((n) => [n.data?.['path'], n.data?.['version']]),
    ).toEqual(versions);
  });

  it('a rewrite at another build leaves the graph as the first build wrote it but for each FILE build and version', async () => {
    const root = await tree(FILES);
    const store = recorded();
    await indexOnce(buildEngine(store.sink, () => Promise.resolve(BUILD_A)).engine, root);
    const before = await payloadOf(store.memory);
    await indexOnce(buildEngine(store.sink, () => Promise.resolve(BUILD_B)).engine, root);
    const after = await payloadOf(store.memory);
    expect(strip(after)).toEqual(strip(before));
    expect(fileData(after, 'a.py')?.['version']).toBe(
      Number(fileData(before, 'a.py')?.['version']) + 1,
    );
  });

  it('a run with no covered file never asks for the build', async () => {
    const root = await tree({ 'notes.md': '# n\n', 'data/x.txt': 'x\n' });
    const store = recorded();
    const run = buildEngine(store.sink, () => Promise.reject(new Error('never asked')));
    await indexOnce(run.engine, root);
    expect(run.calls()).toBe(0);
    expect(replaceLines(store.writes)).toEqual([]);
  });

  it('a build that rejects rejects the run before anything is written: EngineError engine-rejected, "extraction build: <message>"', async () => {
    const root = await tree(FILES);
    const store = recorded();
    const run = buildEngine(store.sink, () =>
      Promise.reject(new Error('no dist for @cpg/extract')),
    );
    let thrown: unknown;
    try {
      await indexOnce(run.engine, root);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(EngineError);
    expect(thrown instanceof EngineError ? thrown.failure : undefined).toEqual({
      kind: 'engine-rejected',
      message: 'extraction build: no dist for @cpg/extract',
    });
    expect(store.writes).toEqual([]);
    expect((await payloadOf(store.memory)).nodes).toEqual([]);
  });

  it('an EngineError from the build passes through as it is', async () => {
    const root = await tree(FILES);
    const store = recorded();
    const own = new EngineError({ kind: 'engine-rejected', message: 'extraction build: own' });
    const run = buildEngine(store.sink, () => Promise.reject(own));
    await expect(indexOnce(run.engine, root)).rejects.toBe(own);
    expect(store.writes).toEqual([]);
  });

  it('without an injected extractBuild, the default stamps every FILE with one 64-hex build, and a second index rewrites nothing', async () => {
    const root = await tree(FILES);
    const store = recorded();
    const engine = createEngine(
      { version: '0', consumers: HEADLESS },
      { memoryStore: store.sink, createParseService: failingD },
    );
    await indexOnce(engine, root);
    const builds = new Set(
      (await payloadOf(store.memory)).nodes
        .filter((n) => n.type === 'FILE' && n.data?.['status'] !== undefined)
        .map((n) => n.data?.['extract_build']),
    );
    expect(builds.size).toBe(1);
    expect([...builds][0]).toMatch(/^[0-9a-f]{64}$/);
    const second = store.writes.length;
    await indexOnce(engine, root);
    expect(
      replaceLines(store.writes.slice(second)).every((line) => line.endsWith('revision-unchanged')),
    ).toBe(true);
    expect(replaceLines(store.writes.slice(second))).toHaveLength(4);
  });
});
